const axios = require("axios");

const FOLDER_ID = "1fHz_usXfyN9zPsEOQUOT2f4k7Lb_X77r";
const AUDIO_EXTS = [".mp3", ".wav", ".m4a", ".ogg", ".aac", ".flac"];

// Tracks recently played file IDs per thread so the same track isn't repeated right away
const recentByThread = new Map();

function isAudioFile(name = "") {
  const lower = String(name).toLowerCase();
  return AUDIO_EXTS.some((ext) => lower.endsWith(ext));
}

function pickUniqueFileId(threadID, candidates) {
  if (!candidates || candidates.length === 0) return "";
  if (candidates.length === 1) return candidates[0];

  const key = String(threadID);
  const history = recentByThread.get(key) || [];

  // Keep history window slightly smaller than total pool so tracks can eventually cycle
  const maxRemember = Math.max(1, Math.min(history.length, candidates.length - 1));
  const blocked = new Set(history.slice(-maxRemember));

  let pool = candidates.filter((id) => !blocked.has(id));
  if (pool.length === 0) {
    recentByThread.set(key, []);
    pool = candidates;
  }

  const chosen = pool[Math.floor(Math.random() * pool.length)];
  const updated = [...history, chosen].slice(-Math.max(1, candidates.length - 1));
  recentByThread.set(key, updated);

  return chosen;
}

module.exports = {
  config: {
    name: "funksong",
    aliases: ["funklofi"],
    version: "4.2.0",
    author: "𝙎𝘼𝘼𝙉 𝙀𝙓𝙃𝘼𝙐𝙎𝙏𝙀𝘿 Tanin Islam",
    role: 0,
    category: "media",
    guide: {
      en: "Use {p}funksong, {p}funksong sync, or send 🗿"
    }
  },

  onChat: async function ({ api, event }) {
    if (event.senderID == api.getCurrentUserID()) return;
    const msg = event.body ? event.body.trim() : "";
    if (msg === "🗿") {
      return handleDriveAudio(api, event);
    }
  },

  onStart: async function ({ api, event, args }) {
    if (args && args[0] && args[0].toLowerCase() === "sync") {
      return handleDriveSync(api, event);
    }
    return handleDriveAudio(api, event);
  }
};

async function fetchFolderHtml(folderId) {
  try {
    const res = await axios.get(`https://drive.google.com/embeddedfolderview?id=${folderId}`);
    return res.data;
  } catch (_) {
    const res = await axios.get(`https://docs.google.com/uc?export=list&id=${folderId}`);
    return res.data;
  }
}

async function handleDriveSync(api, event) {
  const { threadID, messageID } = event;
  try {
    api.setMessageReaction("⏳", messageID, () => {}, true);

    const htmlData = await fetchFolderHtml(FOLDER_ID);
    const matches = [...htmlData.matchAll(/"([^"]+)"\s*,\s*\[\s*"([^"]+)"\s*,\s*([0-9]+)\s*,\s*"([^"]+)"/g)];

    let totalFiles = 0;
    let audioCount = 0;

    if (matches.length > 0) {
      totalFiles = matches.length;
      for (const m of matches) {
        if (isAudioFile(m[2])) audioCount++;
      }
    } else {
      const fallbackMatches = [...htmlData.matchAll(/\/file\/d\/([a-zA-Z0-9_-]+)\/view/g)];
      totalFiles = fallbackMatches.length;
      audioCount = totalFiles;
    }

    api.setMessageReaction("✅", messageID, () => {}, true);

    const report =
      `📁 Sync Successful!\n\n` +
      `• Total Files: ${totalFiles}\n` +
      `• MP3 / Audio Files: ${audioCount}`;

    return api.sendMessage(report, threadID, messageID);
  } catch (err) {
    console.error(err);
    api.setMessageReaction("❌", messageID, () => {}, true);
    return api.sendMessage("❌ Failed to sync Google Drive folder.", threadID, messageID);
  }
}

async function handleDriveAudio(api, event) {
  const { threadID, messageID } = event;
  try {
    api.setMessageReaction("🛜", messageID, () => {}, true);

    const htmlData = await fetchFolderHtml(FOLDER_ID);
    const matches = [...htmlData.matchAll(/"([^"]+)"\s*,\s*\[\s*"([^"]+)"\s*,\s*([0-9]+)\s*,\s*"([^"]+)"/g)];

    let candidateIds = [];

    if (matches.length === 0) {
      const fallbackMatches = [...htmlData.matchAll(/\/file\/d\/([a-zA-Z0-9_-]+)\/view/g)];
      candidateIds = [...new Set(fallbackMatches.map((m) => m[1]))];
    } else {
      const audioMatches = matches.filter((m) => isAudioFile(m[2]));
      candidateIds = [...new Set(audioMatches.map((m) => m[1]))];
    }

    if (candidateIds.length === 0) {
      api.setMessageReaction("❌", messageID, () => {}, true);
      return api.sendMessage("🎵 No MP3/Audio files found in the folder.", threadID, messageID);
    }

    const fileId = pickUniqueFileId(threadID, candidateIds);

    api.setMessageReaction("🗿", messageID, () => {}, true);
    const downloadUrl = `https://docs.google.com/uc?export=download&id=${fileId}`;
    const stream = await global.utils.getStreamFromURL(downloadUrl, "funk.mp3");

    return api.sendMessage(
      {
        body: "Here is a funk audio from Mr.King 🗿",
        attachment: [stream]
      },
      threadID,
      (err) => {
        if (!err) {
          api.setMessageReaction("🔥", messageID, () => {}, true);
        } else {
          api.setMessageReaction("❌", messageID, () => {}, true);
          api.sendMessage("❌ Failed to send the audio file.", threadID, messageID);
        }
      },
      messageID
    );
  } catch (err) {
    console.error(err);
    api.setMessageReaction("❌", messageID, () => {}, true);
    return api.sendMessage("❌ Failed to load audio from Google Drive.", threadID, messageID);
  }
}

