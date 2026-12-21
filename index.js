const {
    default: makeWASocket,
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    Browsers,
    downloadMediaMessage,
    normalizeMessageContent,
    extractMessageContent,
    getContentType,
    jidNormalizedUser
} = require("@whiskeysockets/baileys");

const TelegramBot = require("node-telegram-bot-api");
const pino = require("pino");
const fs = require("fs");
const path = require("path");

const TG_TOKEN = "8677858317:AAHhBsza-wj3I_Rx1-iOD3_yKDINheBsU-w";
const OWNER_ID = 1783264503;
const bot = new TelegramBot(TG_TOKEN, { polling: true });
const log = pino({ level: "silent" });

const sessions = new Map();
const userState = new Map();

const MEDIA_MAP = {
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document",
    stickerMessage: "sticker"
};

function safeUnwrap(message) {
    if (!message) return undefined;
    try {
        const normalized = normalizeMessageContent(message) || message;
        return extractMessageContent(normalized) || normalized;
    } catch {
        return message;
    }
}

function mediaTypeOf(content) {
    if (!content) return null;
    return MEDIA_MAP[getContentType(content)] || null;
}

async function downloadMedia(sock, target) {
    const content = safeUnwrap(target.message);
    if (!content) return null;

    const mediaType = mediaTypeOf(content);
    if (!mediaType) return null;

    const buffer = await downloadMediaMessage(
        { key: target.key, message: content },
        "buffer",
        { reuploadRequest: sock.updateMediaMessage },
        { logger: log }
    );

    return { buffer, mediaType, content };
}

async function sendMedia(sock, jid, media, caption, quoted) {
    const { buffer, mediaType, content } = media;
    const payload = { [mediaType]: buffer };

    if (mediaType === "document") {
        payload.fileName = content.documentMessage?.fileName || "file";
    }

    if (["image", "video", "document"].includes(mediaType)) {
        payload.caption = caption;
    }

    return sock.sendMessage(jid, payload, quoted ? { quoted } : {});
}

async function startSession(sessionId, pairingPhone = null, ownerUid = null) {
    if (sessions.has(sessionId)) return;

    const sessionDir = path.join(__dirname, `session_${sessionId}`);

    try {
        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            logger: log,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, log)
            },
            browser: Browsers.ubuntu("Chrome"),
            markOnlineOnConnect: true,
            syncFullHistory: false,
            generateHighQualityLinkPreview: false
        });

        const session = {
            sock,
            status: "Connecting",
            pairingPhone,
            ownerUid,
            pairingRequested: false
        };

        sessions.set(sessionId, session);

        sock.ev.on("creds.update", saveCreds);

        sock.ev.on("messages.upsert", async ({ messages, type }) => {
            if (type && type !== "notify") return;

            for (const m of messages) {
                if (!m.message) continue;

                const remoteJid = m.key.remoteJid;
                if (!remoteJid) continue;

                const content = safeUnwrap(m.message) || {};
                const contentType = getContentType(content);

                const text = contentType === "conversation"
                    ? content.conversation
                    : content?.extendedTextMessage?.text
                        || content?.imageMessage?.caption
                        || content?.videoMessage?.caption
                        || "";

                const body = (text || "").toLowerCase().trim();

                if (body === ".admin") {
                    await sock.sendMessage(remoteJid, { text: "Ji Saeed bro hukum" }, { quoted: m });
                    continue;
                }

                if (body !== ".vv" && body !== ".dekhu!") continue;

                const ctx = content?.extendedTextMessage?.contextInfo
                    || m.message?.extendedTextMessage?.contextInfo;

                const quotedRaw = ctx?.quotedMessage;

                const target = quotedRaw
                    ? {
                        key: {
                            ...m.key,
                            id: ctx.stanzaId || m.key.id,
                            participant: ctx.participant || m.key.participant
                        },
                        message: quotedRaw
                    }
                    : m;

                try {
                    const media = await downloadMedia(sock, target);

                    if (!media) {
                        if (body === ".vv") {
                            await sock.sendMessage(remoteJid, { text: "Media nahi mila." }, { quoted: m });
                        }
                        continue;
                    }

                    if (body === ".dekhu!") {
                        const myJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
                        if (!myJid) continue;

                        await sendMedia(sock, myJid, media, "Saeed Bro, ye rahi file! ✅", null);
                    } else {
                        await sendMedia(sock, remoteJid, media, "Unlocked ✅", m);
                    }
                } catch (e) {
                    log.error({ e }, "media handling failed");
                    if (body === ".vv") {
                        await sock.sendMessage(remoteJid, { text: "Error unlocking." }, { quoted: m });
                    }
                }
            }
        });

        sock.ev.on("connection.update", async (update) => {
            const { connection, lastDisconnect, qr } = update;
            const current = sessions.get(sessionId);
            if (!current) return;

            if (qr) {
                if (current.pairingPhone && !sock.authState.creds.registered && !current.pairingRequested) {
                    current.pairingRequested = true;

                    try {
                        const code = await sock.requestPairingCode(current.pairingPhone);
                        if (current.ownerUid) {
                            await bot.sendMessage(
                                current.ownerUid,
                                `🔥 Your Code: \`${code}\``,
                                { parse_mode: "Markdown" }
                            ).catch(() => {});
                        }
                    } catch (e) {
                        current.pairingRequested = false;
                        log.error({ e }, "pairing code request failed");

                        if (current.ownerUid) {
                            await bot.sendMessage(current.ownerUid, `Pairing error: ${e.message}`).catch(() => {});
                        }
                    }
                }
            }

            if (connection === "open") {
                current.status = "Active ✅";
                current.pairingPhone = null;
                current.pairingRequested = false;
            }

            if (connection === "close") {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

                sessions.delete(sessionId);

                if (shouldReconnect) {
                    setTimeout(() => {
                        startSession(sessionId, current.pairingPhone, current.ownerUid);
                    }, 3000);
                } else if (fs.existsSync(sessionDir)) {
                    fs.rmSync(sessionDir, { recursive: true, force: true });
                }
            }
        });
    } catch (e) {
        log.error({ e }, "startSession failed");
        if (ownerUid) {
            await bot.sendMessage(ownerUid, `Session start error: ${e.message}`).catch(() => {});
        }
    }
}

function loadExistingSessions() {
    if (!fs.existsSync(__dirname)) return;

    for (const f of fs.readdirSync(__dirname)) {
        const full = path.join(__dirname, f);
        if (f.startsWith("session_") && fs.lstatSync(full).isDirectory()) {
            startSession(f.replace("session_", ""));
        }
    }
}

loadExistingSessions();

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
    const uid = q.from.id;

    if (data === "check_status") {
        const active = sessions.size > 0 ? "Active ✅" : "Active Nahi He ❌";
        await bot.sendMessage(uid, `Current Status: ${active}`);
    }

    if (data === "add_sess") {
        userState.set(uid, { action: "wait_num" });
        await bot.sendMessage(uid, "📞 Number (923xxxxxxxx):");
    }

    if (data === "list_del") {
        const keys = Array.from(sessions.keys());
        if (keys.length === 0) return bot.sendMessage(uid, "No sessions.");

        const btns = keys.map(k => [{ text: `Remove ${k}`, callback_data: `conf_del_${k}` }]);
        await bot.sendMessage(uid, "Select:", { reply_markup: { inline_keyboard: btns } });
    }

    if (data.startsWith("conf_del_") || data.startsWith("do_del_")) {
        const id = data.replace("conf_del_", "").replace("do_del_", "");
        const session = sessions.get(id);

        if (session?.sock) {
            try { await session.sock.logout(); } catch {}
        }

        const dir = path.join(__dirname, `session_${id}`);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });

        sessions.delete(id);
        await bot.sendMessage(uid, `Deleted ${id}.`);
    }
});

bot.on("message", async (msg) => {
    const uid = msg.from.id;
    const state = userState.get(uid);

    if (state?.action === "wait_num" && msg.text) {
        const num = msg.text.replace(/[^0-9]/g, "");

        if (num.length < 10 || num.length > 15) {
            return bot.sendMessage(uid, "❌ Invalid number. Country code ke saath digits only.");
        }

        const slot = `s_${uid}`;
        const dir = path.join(__dirname, `session_${slot}`);

        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });

        userState.delete(uid);

        await bot.sendMessage(uid, "⚡ Generating Pairing Code...");
        await startSession(slot, num, uid);
    }
});

process.on("unhandledRejection", (e) => log.error({ e }, "unhandledRejection"));
process.on("uncaughtException", (e) => log.error({ e }, "uncaughtException"));
