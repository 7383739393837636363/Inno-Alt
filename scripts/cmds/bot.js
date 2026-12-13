// ══════════════════════════════════════════════
// Credit : Saan and Mahuya Adhikari
// Script/commands/bot.js — bot on / bot off (শুধু ADMINBOT)
// ══════════════════════════════════════════════
module.exports.config = {
    role: 0,
    countDown: 0,
    category: "system",
    shortDescription: "Bot ON/OFF — only works with ",
    longDescription: "Bot ON/OFF — only works with ",
    guide: "{pn} bot on | bot off | bot off 30m | bot status",
    author: "Saan And Mahuya Adhikari",
  
  name: "bot",
  version: "3.3.0",
  // IMPORTANT: 0 রাখতে হবে। 2 দিলে ফ্রেমওয়ার্ক run-এর আগেই
  // শুধু "bot" লিখলেও ACCESS DENIED পাঠিয়ে দেয়।
  // অ্যাডমিন চেক নিচে run-এর ভেতরেই আছে।
  hasPermssion: 0,
  credits: "Saan and Mahuya Adhikari",
  description: "Bot ON/OFF — only works with 'bot on' / 'bot off' / 'bot status'",
  commandCategory: "system",
  usages: "bot on | bot off | bot off 30m | bot status",
  cooldowns: 0
};

let power;
try {
  power = require("../../includes/power");
} catch (e) {
  console.log("[BOT CMD] includes/power.js failed to load:", e.message);
}

module.exports.onStart = ({ api, event, args }) => {
  const sub = String((args && args[0]) || "").toLowerCase().trim();

  // শুধু "bot" বা "bot কিছু-একটা" হলে একদম চুপ — বেবি কোড রিপ্লাই দিবে।
  if (sub !== "on" && sub !== "off" && sub !== "status") return;

  if (!power) return api.sendMessage({ body: "❌ includes/power.js not found." }, event.threadID, event.messageID);
  if (!power.creditOk()) return api.sendMessage({ body: "❌ Credit mismatch, system disabled.\n👑 Credit: Saan and Mahuya Adhikari" }, event.threadID, event.messageID);

  // শুধু on/off/status দিলেই অ্যাডমিন চেক হবে
  // অ্যাডমিন না হলে একদম চুপ — কোনো রিপ্লাই নেই
  if (!power.isAdmin(event.senderID)) return;

  if (sub === "status") return power.status(api, event);
  if (sub === "off") return power.isOn() ? power.turnOff(api, event, power.parseDuration(args.slice(1).join(" "))) : api.sendMessage(power.notice("💤 Bot is already OFF."), event.threadID, event.messageID);
  return power.isOn() ? power.status(api, event) : power.turnOn(api, event);
};
