const path = require("path");
const fs = require("fs-extra");
const axios = require("axios");
const { ownerID: getOwnerID } = require("../../func/bot-uids");

// Owner details are kept in sync with scripts/cmds/owner.js.
const OWNER = {
    name: "Saan and Mahuya Adhikari",
    role: "Admin / Owner",
    bio: "Single ⚡",
    messenger: "https://m.me/0xmrking",
    mlbbIgn: "0xMr_King",
    mlbbId: "2251640751 (19633)",
    gc: "https://m.me/j/Zn54g9nr6FhhDAqC/?send_source=gc%3Acopy_invite_link_t",
    // Birthday: 01-03-2003 (1 March). Month is 0-based in Date().
    birthMonth: 2,
    birthDay: 1,
    birthYear: 2003
};

module.exports.config = {
    role: 0,
    countDown: 5,
    category: "bday",
    shortDescription: "See owner's birthday countdown",
    longDescription: "See owner's birthday countdown and details",
    guide: "{pn}",
    author: "Saan And Mahuya Adhikari",
    name: "bday",
    aliases: ["birthday", "bd"],
    version: "1.1.0",
    hasPermssion: 0,
    credits: "Saan and Mahuya Adhikari",
    description: "See owner's birthday",
    usePrefix: false,
    commandCategory: "bday",
    cooldowns: 5
};

const DAY_MS = 24 * 60 * 60 * 1000;
// Dhaka is UTC+6 all year (no DST). Using a fixed offset keeps the countdown
// correct even though Render servers run in UTC.
const TZ_OFFSET_MS = 6 * 60 * 60 * 1000;

function dhakaParts(ms) {
    const d = new Date(ms + TZ_OFFSET_MS);
    return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth(),
        day: d.getUTCDate()
    };
}

// UTC instant of Dhaka midnight on 1 March for the given year.
function birthdayAtUtcMs(year) {
    return Date.UTC(year, OWNER.birthMonth, OWNER.birthDay) - TZ_OFFSET_MS;
}

// Annual recurring birthday, so the command keeps working after 2003+.
function getNextBirthday(nowMs) {
    const { year, month, day } = dhakaParts(nowMs);
    const startOfToday = Date.UTC(year, month, day) - TZ_OFFSET_MS;
    let target = birthdayAtUtcMs(year);
    if (startOfToday > target) target = birthdayAtUtcMs(year + 1);
    return { target, startOfToday };
}

function ownerCard(extra) {
    return `🎀 ••••••Owner Info•••••🐇

🦢 𝖭𝖺𝗆𝖾 : ${OWNER.name}
🐦‍🔥 𝖱𝗈𝗅𝖾 : ${OWNER.role}
🐇 𝖡𝗂𝗈 : ${OWNER.bio}
🎂 𝖡𝗂𝗋𝗍𝗁𝖽𝖺𝗒 : 01-03-2003
🪐 𝖬𝖾𝗌𝗌𝖾𝗇𝗀𝖾𝗋 : ${OWNER.messenger}
🎮 ━━ Mlbb Info ━━🎮

🆔 𝖨𝖦𝖭 : ${OWNER.mlbbIgn}
🔢 𝖨𝖽 : ${OWNER.mlbbId}
🛡️ 𝖬𝖾𝗌𝗌𝖾𝗇𝗀𝖾𝗋 𝖦𝖢 : ${OWNER.gc}

${extra}
🪽••••••••••••••🪽`;
}

module.exports.onStart = async ({ api, event }) => {
    const { threadID, messageID } = event;
    const nowMs = Date.now();
    const { target, startOfToday } = getNextBirthday(nowMs);
    const daysLeft = Math.round((target - startOfToday) / DAY_MS);

    if (daysLeft === 0) {
        const msg = ownerCard(
`🎉 𝐇𝐀𝐏𝐏𝐘 𝐁𝐈𝐑𝐓𝐇𝐃𝐀𝐘 🎉
║ 🎂 আজ আমাদের Boss ${OWNER.name} এর জন্মদিন!
║ 🥳 সবাই মন থেকে উইশ করো!
║ ❤️ দোয়া রইলো, ভালো থাকো সবসময়।`
        );
        return api.sendMessage(msg, threadID, messageID).catch(() => {});
    }

    if (daysLeft === 1) {
        const msg = ownerCard(
`👉 Admin ${OWNER.name} এর জন্মদিন আগামীকাল!
⏰ উইশ করতে ভুলবে না কিন্তু...🥰😘`
        );
        return api.sendMessage(msg, threadID, messageID).catch(() => {});
    }

    const remaining = target - nowMs;
    const d = Math.floor(remaining / DAY_MS);
    const h = Math.floor((remaining % DAY_MS) / (60 * 60 * 1000));
    const m = Math.floor((remaining % (60 * 60 * 1000)) / (60 * 1000));
    const s = Math.floor((remaining % (60 * 1000)) / 1000);

    const msg = ownerCard(
`🎂 ${OWNER.name} এর জন্মদিন আসতে বাকি
║ 📅 Days : ${d}
║ ⏰ Hours : ${h}
║ 🕰️ Minutes : ${m}
║ ⏳ Seconds : ${s}`
    );

    // Send the owner avatar with the countdown. Any download problem must
    // never stop the text from being delivered.
    const ownerID = getOwnerID();
    const cacheDir = path.join(__dirname, "cache");
    const imgPath = path.join(cacheDir, `bday_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`);

    try {
        if (ownerID) {
            await fs.ensureDir(cacheDir);
            const res = await axios.get(
                `https://graph.facebook.com/${ownerID}/picture?height=720&width=720`,
                { responseType: "arraybuffer", timeout: 15000 }
            );
            await fs.writeFile(imgPath, Buffer.from(res.data));
            await api.sendMessage(
                { body: msg, attachment: fs.createReadStream(imgPath) },
                threadID,
                messageID
            );
            return;
        }
    } catch (_e) {
        // fall through to the text-only message below
    } finally {
        try { if (fs.existsSync(imgPath)) fs.removeSync(imgPath); } catch (_e) { /* ignore */ }
    }

    return api.sendMessage(msg, threadID, messageID).catch(() => {});
};
