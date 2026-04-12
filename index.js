const {
    default: makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    delay,
    downloadContentFromMessage
} = require("@whiskeysockets/baileys");

const TelegramBot = require("node-telegram-bot-api");
const pino = require("pino");
const fs = require("fs");

// --- CONFIG ---
const TG_TOKEN = "8677858317:AAHhBsza-wj3I_Rx1-iOD3_yKDINheBsU-w"; // Updated Token
const OWNER_ID = 1783264503; 
const bot = new TelegramBot(TG_TOKEN, { polling: true });

let sessions = {}; 
let userState = {};

// --- WHATSAPP ENGINE ---
async function startSession(sessionId) {
    const { state, saveCreds } = await useMultiFileAuthState(`./session_${sessionId}`);
    const { version } = await fetchLatestBaileysVersion();
    
    const sock = makeWASocket({
        version,
        logger: pino({ level: "silent" }),
        auth: { 
            creds: state.creds, 
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "silent" })) 
        },
        browser: ["Ubuntu", "Chrome", "20.0.04"],
        printQRInTerminal: false
    });

    sessions[sessionId] = { sock, status: "Connecting" };

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("messages.upsert", async ({ messages }) => {
        const m = messages[0];
        if (!m.message) return;

        const remoteJid = m.key.remoteJid;
        const body = (m.message.conversation || m.message.extendedTextMessage?.text || "").toLowerCase().trim();
        const quoted = m.message.extendedTextMessage?.contextInfo?.quotedMessage;

        // --- COMMANDS LOGIC ---
        
        // 1. Admin Command
        if (body === ".admin") {
            await sock.sendMessage(remoteJid, { text: "Ji Saeed bro hukum" }, { quoted: m });
        }

        // 2. View Once Commands (.vv and .rv)
        if (body === ".vv" || body === ".rv") {
            // Self-chat aur groups dono mein check karega
            let viewOnce = quoted?.viewOnceMessageV2 || quoted?.viewOnceMessage || m.message.viewOnceMessageV2 || m.message.viewOnceMessage;
            
            if (viewOnce) {
                try {
                    const msgContent = viewOnce.message || viewOnce;
                    const type = Object.keys(msgContent)[0];
                    const media = msgContent[type];
                    
                    const stream = await downloadContentFromMessage(media, type === 'imageMessage' ? 'image' : 'video');
                    let buffer = Buffer.from([]);
                    for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

                    await sock.sendMessage(remoteJid, { 
                        [type === 'imageMessage' ? 'image' : 'video']: buffer, 
                        caption: body === ".vv" ? "Unlocked View Once ✅" : "Converted to Repeatable ✅"
                    }, { quoted: m });
                } catch (e) { 
                    console.log("Error unlocking media");
                }
            }
        }
    });

    sock.ev.on("connection.update", (up) => {
        const { connection, lastDisconnect } = up;
        if (connection === "open") sessions[sessionId].status = "Active ✅";
        if (connection === "close") {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startSession(sessionId);
            else delete sessions[sessionId];
        }
    });
}

// Auto-load sessions
if (fs.existsSync("./")) {
    fs.readdirSync("./").forEach(f => {
        if (f.startsWith("session_") && fs.lstatSync(f).isDirectory()) {
            startSession(f.replace("session_", ""));
        }
    });
}

// --- TELEGRAM LOGIC ---
bot.onText(/\/start/, (msg) => {
    if (msg.from.id !== OWNER_ID) return;
    const btns = {
        reply_markup: {
            inline_keyboard: [
                [{ text: "📊 Status", callback_data: "check_status" }],
                [{ text: "➕ Add Session", callback_data: "add_sess" }],
                [{ text: "🗑 Delete Session", callback_data: "list_del" }]
            ]
        }
    };
    bot.sendMessage(OWNER_ID, "🚀 Bot Started!", btns);
});

bot.on("callback_query", async (q) => {
    const data = q.data;
    const uid = q.from.id;

    if (data === "check_status") {
        let active = Object.keys(sessions).length > 0 ? "Active ✅" : "Active Nahi He ❌";
        bot.sendMessage(uid, `Current Status: ${active}`);
    }

    if (data === "add_sess") {
        userState[uid] = "wait_num";
        bot.sendMessage(uid, "📞 WhatsApp number bhejen (International format):");
    }

    if (data === "list_del") {
        let keys = Object.keys(sessions);
        if (keys.length === 0) return bot.sendMessage(uid, "Koi session nahi he.");
        let btns = keys.map(k => [{ text: `Remove ${k}`, callback_data: `conf_del_${k}` }]);
        bot.sendMessage(uid, "Konsa session remove karna he?", { reply_markup: { inline_keyboard: btns } });
    }

    if (data.startsWith("conf_del_")) {
        const id = data.replace("conf_del_", "");
        bot.sendMessage(uid, `Waqai delete karna hai?`, {
            reply_markup: {
                inline_keyboard: [[{ text: "✅ OK", callback_data: `do_del_${id}` }, { text: "❌ NO", callback_data: "list_del" }]]
            }
        });
    }

    if (data.startsWith("do_del_")) {
        const id = data.replace("do_del_", "");
        if (fs.existsSync(`./session_${id}`)) fs.rmSync(`./session_${id}`, { recursive: true });
        delete sessions[id];
        bot.sendMessage(uid, `Session deleted.`);
    }
});

bot.on("message", async (msg) => {
    const uid = msg.from.id;
    if (userState[uid] === "wait_num") {
        const num = msg.text.replace(/[^0-9]/g, "");
        bot.sendMessage(uid, "⚡ Generating Pairing Code...");
        const slot = `s_${uid}`;
        await startSession(slot);
        await delay(5000);
        if (sessions[slot]?.sock) {
            try {
                const code = await sessions[slot].sock.requestPairingCode(num);
                bot.sendMessage(uid, `🔥 Your Code: \`${code}\``, { parse_mode: "Markdown" });
            } catch(e) { bot.sendMessage(uid, "Code generate nahi hua."); }
        }
        delete userState[uid];
    }
});
