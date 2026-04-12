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

const TG_TOKEN = "8677858317:AAHhBsza-wj3I_Rx1-iOD3_yKDINheBsU-w";
const OWNER_ID = 1783264503; 
const bot = new TelegramBot(TG_TOKEN, { polling: true });

let sessions = {}; 
let userState = {};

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
        browser: ["Saeed-Bot", "Chrome", "1.0.0"],
        printQRInTerminal: false
    });

    sessions[sessionId] = { sock, status: "Connecting" };

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
        if (type !== 'notify') return;
        const m = messages[0];
        if (!m.message || m.key.fromMe) return;

        const remoteJid = m.key.remoteJid;
        const body = (m.message.conversation || m.message.extendedTextMessage?.text || "").toLowerCase().trim();
        const quoted = m.message.extendedTextMessage?.contextInfo?.quotedMessage;

        // 1. WhatsApp Admin Command
        if (body === ".admin") {
            await sock.sendMessage(remoteJid, { text: "Ji Saeed bro hukum" }, { quoted: m });
        }

        // 2. View Once Commands (.vv and .rv)
        if (body === ".vv" || body === ".rv") {
            // Check if it's a view once message or if the quoted one is
            let viewOnce = m.message.viewOnceMessageV2 || m.message.viewOnceMessage || quoted?.viewOnceMessageV2 || quoted?.viewOnceMessage;
            
            if (viewOnce) {
                try {
                    const msgContent = viewOnce.message || viewOnce;
                    const typeMedia = Object.keys(msgContent)[0];
                    const media = msgContent[typeMedia];
                    
                    const stream = await downloadContentFromMessage(media, typeMedia === 'imageMessage' ? 'image' : 'video');
                    let buffer = Buffer.from([]);
                    for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

                    await sock.sendMessage(remoteJid, { 
                        [typeMedia === 'imageMessage' ? 'image' : 'video']: buffer, 
                        caption: body === ".vv" ? "Unlocked View Once ✅" : "Converted to Repeatable ✅"
                    }, { quoted: m });
                } catch (e) { 
                    console.log("Error unlocking:", e);
                    await sock.sendMessage(remoteJid, { text: "Media unlock karne mein masla hua." }, { quoted: m });
                }
            } else {
                await sock.sendMessage(remoteJid, { text: "Bhai, kisi View Once message ko reply karke command likho." }, { quoted: m });
            }
        }
    });

    sock.ev.on("connection.update", (up) => {
        const { connection, lastDisconnect } = up;
        if (connection === "open") {
            sessions[sessionId].status = "Active ✅";
            bot.sendMessage(OWNER_ID, `✅ WhatsApp Session (${sessionId}) Connected!`);
        }
        if (connection === "close") {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startSession(sessionId);
            else {
                delete sessions[sessionId];
                bot.sendMessage(OWNER_ID, `❌ Session (${sessionId}) Logged Out.`);
            }
        }
    });
}

// Telegram Management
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
    bot.sendMessage(OWNER_ID, "🚀 Saeed's WhatsApp Bot Manager Started!", btns);
});

bot.on("callback_query", async (q) => {
    const data = q.data;
    if (data === "check_status") {
        let keys = Object.keys(sessions);
        if (keys.length === 0) return bot.sendMessage(OWNER_ID, "No active sessions. ❌");
        let statusText = keys.map(k => `${k}: ${sessions[k].status}`).join("\n");
        bot.sendMessage(OWNER_ID, `📊 Status:\n${statusText}`);
    }
    if (data === "add_sess") {
        userState[OWNER_ID] = "wait_num";
        bot.sendMessage(OWNER_ID, "📞 Number bhejen (e.g. 923xxxxxxxx):");
    }
    if (data === "list_del") {
        let keys = Object.keys(sessions);
        if (keys.length === 0) return bot.sendMessage(OWNER_ID, "Delete karne ke liye koi session nahi he.");
        let btns = keys.map(k => [{ text: `🗑 Delete ${k}`, callback_data: `do_del_${k}` }]);
        bot.sendMessage(OWNER_ID, "Session select karen:", { reply_markup: { inline_keyboard: btns } });
    }
    if (data.startsWith("do_del_")) {
        const id = data.replace("do_del_", "");
        if (fs.existsSync(`./session_${id}`)) fs.rmSync(`./session_${id}`, { recursive: true });
        if (sessions[id]) delete sessions[id];
        bot.sendMessage(OWNER_ID, `✅ Session ${id} deleted.`);
    }
});

bot.on("message", async (msg) => {
    if (msg.from.id !== OWNER_ID) return;
    if (userState[OWNER_ID] === "wait_num" && msg.text) {
        const num = msg.text.replace(/[^0-9]/g, "");
        bot.sendMessage(OWNER_ID, "⚡ Generating Pairing Code...");
        const slot = `s_${Date.now()}`; // Unique slot
        await startSession(slot);
        await delay(5000);
        if (sessions[slot]?.sock) {
            try {
                const code = await sessions[slot].sock.requestPairingCode(num);
                bot.sendMessage(OWNER_ID, `🔥 Your Code: \`${code}\``, { parse_mode: "Markdown" });
            } catch (e) { bot.sendMessage(OWNER_ID, "❌ Code generate nahi ho saka."); }
        }
        delete userState[OWNER_ID];
    }
});

// Start existing sessions
if (fs.existsSync("./")) {
    fs.readdirSync("./").forEach(f => {
        if (f.startsWith("session_") && fs.lstatSync(f).isDirectory()) {
            startSession(f.replace("session_", ""));
        }
    });
}
    
