const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    downloadContentFromMessage, 
    delay, 
    makeCacheableSignalKeyStore,
    DisconnectReason,
    Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const TelegramBot = require('node-telegram-bot-api');

// --- Configuration ---
const TG_TOKEN = '8677858317:AAHhBsza-wj3I_Rx1-iOD3_yKDINheBsU-w'; // BotFather se lein
const TG_CHAT_ID = '1783264503'; // Apna ID dalen
const sessionPath = './auth_info_baileys';

const tgBot = new TelegramBot(TG_TOKEN, { polling: true });

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    
    const sock = makeWASocket({
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        printQRInTerminal: false,
        logger: pino({ level: 'silent' }),
        browser: Browsers.macOS("Desktop")
    });

    sock.ev.on('creds.update', saveCreds);

    // --- Telegram Control Logic ---
    tgBot.on('message', async (msg) => {
        const text = msg.text;
        const chatId = msg.chat.id;

        if (chatId.toString() !== TG_CHAT_ID.toString()) return;

        if (text === '/start') {
            tgBot.sendMessage(chatId, "Welcome! Apna WhatsApp number international format mein bhejen (e.g., 923001234567) taake main Pairing Code mangwa sakun.");
        } 
        else if (text === '/logout') {
            if (fs.existsSync(sessionPath)) {
                fs.rmSync(sessionPath, { recursive: true, force: true });
                tgBot.sendMessage(chatId, "Session delete ho gaya. Re-pairing ke liye number bhejen.");
                process.exit(0);
            }
        }
        else if (/^\d+$/.test(text)) { // Agar sirf numbers bheje jayen
            if (!sock.authState.creds.registered) {
                try {
                    tgBot.sendMessage(chatId, `Pairing code ke liye request bhej raha hoon: ${text}...`);
                    await delay(5000);
                    const code = await sock.requestPairingCode(text.trim());
                    tgBot.sendMessage(chatId, `🚀 *WhatsApp Pairing Code*: \`${code}\`\n\nIse apne WhatsApp ke 'Link with phone number' mein enter karen.`, { parse_mode: 'Markdown' });
                } catch (e) {
                    tgBot.sendMessage(chatId, "Error: Pairing code mangne mein masla hua. Shayad number sahi nahi ya connection issue hai.");
                }
            } else {
                tgBot.sendMessage(chatId, "Bot pehle se hi paired hai! Logout karne ke liye /logout likhen.");
            }
        }
    });

    // --- WhatsApp Anti-View Once Logic ---
    sock.ev.on('messages.upsert', async ({ messages }) => {
        const m = messages[0];
        if (!m.message || m.key.fromMe) return;

        let viewOnceContent = m.message.viewOnceMessageV2 || m.message.viewOnceMessage;
        if (viewOnceContent) {
            try {
                const type = Object.keys(viewOnceContent.message)[0];
                const media = viewOnceContent.message[type];
                const stream = await downloadContentFromMessage(media, type === 'imageMessage' ? 'image' : 'video');
                let buffer = Buffer.from([]);
                for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);

                if (type === 'imageMessage') {
                    await sock.sendMessage(m.key.remoteJid, { image: buffer, caption: '✅ Unlocked' }, { quoted: m });
                } else if (type === 'videoMessage') {
                    await sock.sendMessage(m.key.remoteJid, { video: buffer, caption: '✅ Unlocked' }, { quoted: m });
                }
            } catch (e) {
                console.log("Media download error");
            }
        }
    });

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'open') tgBot.sendMessage(TG_CHAT_ID, "✅ WhatsApp Bot Connected!");
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startBot();
        }
    });
}

startBot();
