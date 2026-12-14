const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const { pipeline } = require("stream/promises");

const supportedDomains = [
  "facebook.com", "fb.watch",
  "youtube.com", "youtu.be",
  "tiktok.com",
  "instagram.com", "instagr.am",
  "likee.com", "likee.video",
  "capcut.com",
  "spotify.com",
  "terabox.com",
  "twitter.com", "x.com",
  "drive.google.com",
  "soundcloud.com",
  "ndown.app",
  "pinterest.com", "pin.it"
];

const MAX_BYTES = 64 * 1024 * 1024;
const API_TIMEOUT = 30000;
const MEDIA_TIMEOUT = 120000;

function extractUrl(text) {
  const raw = String(text || "").trim();
  const match = raw.match(/https?:\/\/[^\s]+/i) || raw.match(/(?:www\.)?[^\s]+\.[^\s]+/i);
  if (!match) return null;
  let url = match[0].replace(/[),.;]+$/, "");
  if (url.startsWith("http://")) url = "https://" + url.slice(7);
  else if (!url.startsWith("https://")) url = "https://" + url;
  return url;
}

function extensionOf(url, contentType) {
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("audio")) return "mp3";
  const m = String(url || "").split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i);
  if (m && ["mp4", "mp3", "mov", "mkv", "webm", "m4a", "wav", "ogg"].includes(m[1].toLowerCase()))
    return m[1].toLowerCase();
  return "mp4";
}

module.exports = {
  config: {
    name: "autodl",
    version: "2.2",
    author: "Saan And Mahuya Adhikari",
    role: 0,
    shortDescription: "All-in-one video/media downloader",
    longDescription:
      "Automatically downloads videos or media from Facebook, YouTube, TikTok, Instagram, Likee, CapCut, Spotify, Terabox, Twitter, Google Drive, SoundCloud, NDown, Pinterest, and more.",
    category: "utility",
    guide: { en: "Just send any supported media link to auto-download." }
  },

  onStart: async function ({ api, event }) {
    api.sendMessage(
      "📥 Send a video/media link from any supported site (YouTube, Facebook, TikTok, Instagram, Likee, CapCut, Spotify, Terabox, Twitter, Google Drive, SoundCloud, NDown, Pinterest, etc.) to auto-download.",
      event.threadID,
      event.messageID
    );
  },

  onChat: async function ({ api, event }) {
    const content = event.body ? String(event.body).trim() : "";
    if (!content || content.toLowerCase().startsWith("auto")) return;
    if (content.startsWith("(")) return; // a command, not a bare link
    try { if (event.senderID === api.getCurrentUserID()) return; } catch (e) { /* ignore */ }

    const url = extractUrl(content);
    if (!url) return;
    if (!supportedDomains.some(domain => url.toLowerCase().includes(domain))) return;

    api.setMessageReaction("⌛️", event.messageID, () => {}, true);

    let filePath = null;
    try {
      const API = `https://xsaim8x-xxx-api.onrender.com/api/auto?url=${encodeURIComponent(url)}`;
      const res = await axios.get(API, { timeout: API_TIMEOUT });

      if (!res.data) throw new Error("No response from API");

      const mediaURL = res.data.high_quality || res.data.low_quality || res.data.url;
      const mediaTitle = res.data.title || "Unknown Title";
      if (!mediaURL || !/^https?:\/\//i.test(mediaURL)) throw new Error("Media not found");

      const mediaRes = await axios.get(mediaURL, {
        responseType: "stream",
        timeout: MEDIA_TIMEOUT,
        maxRedirects: 5,
        maxContentLength: MAX_BYTES,
        maxBodyLength: MAX_BYTES,
        headers: { "User-Agent": "Mozilla/5.0" }
      });

      const extension = extensionOf(mediaURL, mediaRes.headers["content-type"]);
      filePath = path.join(__dirname, "cache", `auto_media_${Date.now()}.${extension}`);
      await fs.ensureDir(path.dirname(filePath));
      await pipeline(mediaRes.data, fs.createWriteStream(filePath));

      const stat = await fs.stat(filePath);
      if (!stat.size) throw new Error("Downloaded file is empty");

      api.setMessageReaction("✅️", event.messageID, () => {}, true);

      const domain = supportedDomains.find(d => url.toLowerCase().includes(d)) || "Unknown Platform";
      const platformName = domain.replace(/(\.com|\.app|\.video|\.net|\.be)/, "").toUpperCase();

      const infoCard =
        `╭──${platformName}──⬣\n` +
        `│ 𝐌𝐚𝐝𝐞 𝐰𝐢𝐭𝐡 🤍 𝐛𝐲 --𝗦𝗮𝗮𝗻 𝗘𝘅𝗵𝗮𝘂𝘀𝘁𝗲𝗱\n` +
        `╰────────────────⬣`;

      await api.sendMessage(
        { body: infoCard, attachment: fs.createReadStream(filePath) },
        event.threadID,
        event.messageID
      );
    } catch (err) {
      api.setMessageReaction("❌️", event.messageID, () => {}, true);
      try {
        await api.sendMessage("❌ Auto-download failed for this link. Try again or download manually.", event.threadID, event.messageID);
      } catch (e) { /* ignore */ }
    } finally {
      if (filePath) {
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (e) { /* ignore */ }
      }
    }
  }
};
