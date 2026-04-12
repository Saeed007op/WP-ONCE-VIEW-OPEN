const {
    default: makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    delay,
    downloadContentFromMessage,
    Browsers
} = require("@whiskeysockets/baileys");

const TelegramBot = require("node-telegram-bot-api");
const pino = require("pino");
const fs = require("fs");

// --- CONFIG ---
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
        // --- NOTIFICATION FIX: Stable Browser Info ---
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
        const contextInfo = m.message.extendedTextMessage?.contextInfo;
        const quotedMsg = contextInfo?.quotedMessage;

        // 1. Admin Command
        if (body === ".admin") {
            await sock.sendMessage(remoteJid, { text: "Ji Saeed bro hukum" }, { quoted: m });
        }

        // 2. View Once Commands
        if (body === ".vv" || body === ".rv") {
            let viewOnce = quotedMsg?.viewOnceMessageV2 || quotedMsg?.viewOnceMessage || 
                           m.message.viewOnceMessageV2 || m.message.viewOnceMessage || 
                           quotedMsg?.imageMessage || quotedMsg?.videoMessage;
            
            if (viewOnce) {
                try {
                    const realMsg = viewOnce.message || viewOnce;
                    const type = realMsg.imageMessage ? 'imageMessage' : (realMsg.videoMessage ? 'videoMessage' : Object.keys(realMsg)[0]);
                    const media = realMsg[type];

                    if (media) {
                        const stream = await downloadContentFromMessage(media, type === 'imageMessage' ? 'image' : 'video');
                        let buffer = Buffer.from([]);
                        for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

                        await sock.sendMessage(remoteJid, { 
                            [type === 'imageMessage' ? 'image' : 'video']: buffer, 
                            caption: body === ".vv" ? "Unlocked ✅" : "Converted to Repeatable ✅"
                        }, { quoted: m });
                    }
                } catch (e) { 
                    console.log("Error unlocking");
                }
            } else {
                await sock.sendMessage(remoteJid, { text: "Bhai, View Once photo ko reply kar ke likho." }, { quoted: m });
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

// Auto-load
if (fs.existsSync("./")) {
    fs.readdirSync("./").forEach(f => {
        if (f.startsWith("session_") && fs.lstatSync(f).isDirectory()) {
            startSession(f.replace("session_", ""));
        }
    });
}

// --- TELEGRAM COMMANDS ---
bot.onText(/\/start/, (msg) => {
    if (msg.from.id !== OWNER_ID) return;
    bot.sendMessage(OWNER_ID, "🚀 Bot Started!", {
        reply_markup: {
            inline_keyboard: [
                [{ text: "📊 Status", callback_data: "check_status" }],
                [{ text: "➕ Add Session", callback_data: "add_sess" }],
                [{ text: "🗑 Delete Session", callback_data: "list_del" }]
            ]
        }
    });
});

bot.on("callback_query", async (q) => {
    const data = q.data;
    if (data === "check_status") {
        let active = Object.keys(sessions).length > 0 ? "Active ✅" : "Active Nahi He ❌";
        bot.sendMessage(q.from.id, `Current Status: ${active}`);
    }
    if (data === "add_sess") {
        userState[q.from.id] = "wait_num";
        bot.sendMessage(q.from.id, "📞 Number (923xxxxxxxx):");
    }
    if (data === "list_del") {
        let keys = Object.keys(sessions);
        if (keys.length === 0) return bot.sendMessage(q.from.id, "No sessions.");
        let btns = keys.map(k => [{ text: `Remove ${k}`, callback_data: `conf_del_${k}` }]);
        bot.sendMessage(q.from.id, "Select:", { reply_markup: { inline_keyboard: btns } });
    }
    if (data.startsWith("conf_del_")) {
        const id = data.replace("conf_del_", "");
        bot.sendMessage(q.from.id, `Delete ${id}?`, {
            reply_markup: {
                inline_keyboard: [[{ text: "✅ OK", callback_data: `do_del_${id}` }, { text: "❌ NO", callback_data: "list_del" }]]
            }
        });
    }
    if (data.startsWith("do_del_")) {
        const id = data.replace("do_del_", "");
        if (fs.existsSync(`./session_${id}`)) fs.rmSync(`./session_${id}`, { recursive: true });
        delete sessions[id];
        bot.sendMessage(q.from.id, `Deleted.`);
    }
});

bot.on("message", async (msg) => {
    const uid = msg.from.id;
    if (userState[uid] === "wait_num" && msg.text) {
        const num = msg.text.replace(/[^0-9]/g, "");
        bot.sendMessage(uid, "⚡ **Generating Pairing Code...**");
        const slot = `s_${uid}`;
        
        // --- RE-PAIRING FIX ---
        if (fs.existsSync(`./session_${slot}`)) fs.rmSync(`./session_${slot}`, { recursive: true });
        
        await startSession(slot);
        await delay(6000); // 6 Sec delay for socket stability
        
        if (sessions[slot]?.sock) {
            try {
                const code = await sessions[slot].sock.requestPairingCode(num);
                bot.sendMessage(uid, `🔥 Your Code: \`${code}\` \n\nWhatsApp Notification par click karen aur ye code dalen.`, { parse_mode: "Markdown" });
            } catch(e) { 
                bot.sendMessage(uid, "❌ Pairing request fail ho gayi. Dobara try karen."); 
            }
        }
        delete userState[uid];
    }
});
