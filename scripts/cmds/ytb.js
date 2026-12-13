"use strict";

const axios = require("axios");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ytSearch = require("yt-search");
const { pipeline } = require("stream/promises");
const { Transform } = require("stream");

const SNAPTUBE = "https://snaptube.vercel.app";
// Downloads must NOT go into the repository directory. On Render the disk is
// small and the process needs that space for account.txt/session writes: a
// single 200MB video filled it, the next state save failed, the supervisor
// restarted the bot, the fresh deploy presented the old committed cookies and
// Facebook called it a logout. The OS temp dir is cleaned by the host.
const CACHE_DIR = path.join(os.tmpdir(), "aliya-ytb");
const VIDEO_QUALITY = 480;
// Messenger upload endpoint refuses large attachments and a big file only
// wastes the host's disk. Cap the stream while it downloads, in bytes.
const MAX_DOWNLOAD_BYTES = Math.max(5, Number(process.env.MAHUYA_YTB_MAX_MB) || 24) * 1024 * 1024;
const MAX_LABEL = `${Math.round(MAX_DOWNLOAD_BYTES / 1048576)}MB`;

function tooLargeError() {
  const err = new Error(`The file is larger than ${MAX_LABEL}. Try ytb -a for the audio version.`);
  err.code = "FILE_TOO_LARGE";
  return err;
}

// Delete leftovers from a previous run (process killed mid-download) so the
// temp dir cannot grow forever.
async function cleanupCache() {
  try {
    const entries = await fs.promises.readdir(CACHE_DIR);
    const cutoff = Date.now() - 30 * 60 * 1000;
    await Promise.all(entries.map(async name => {
      const filePath = path.join(CACHE_DIR, name);
      try {
        const stat = await fs.promises.stat(filePath);
        if (stat.isFile() && stat.mtimeMs < cutoff) await fs.promises.unlink(filePath).catch(() => {});
      } catch (_) { /* one bad entry must not stop the command */ }
    }));
  } catch (_) { /* the cache is best effort */ }
}

function byteLimit(maxBytes) {
  let total = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      total += chunk.length;
      if (total > maxBytes) return callback(tooLargeError());
      callback(null, chunk);
    }
  });
}

function react(api, event, emoji) {
  try {
    api.setMessageReaction(emoji, event.messageID, () => {}, true);
  } catch (_) { /* reaction failure must never take the bot offline */ }
}

function sendMessage(api, event, payload) {
  return new Promise((resolve, reject) => {
    api.sendMessage(
      payload,
      event.threadID,
      (error, info) => error ? reject(error) : resolve(info),
      event.messageID
    );
  });
}

function youtubeUrl(input) {
  const value = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return `https://youtu.be/${value}`;

  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) {
      return url.toString();
    }
  } catch (_) {}
  return null;
}

function trustedDownloadUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.origin === SNAPTUBE && url.pathname === "/api/download";
  } catch (_) {
    return false;
  }
}

function trustedThumbnailUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" &&
      (host === "ytimg.com" || host.endsWith(".ytimg.com") || host === "img.youtube.com");
  } catch (_) {
    return false;
  }
}

async function getThumbnailStream(value) {
  if (!trustedThumbnailUrl(value)) return null;

  const response = await axios.get(value, {
    responseType: "stream",
    timeout: 10000,
    maxRedirects: 2,
    headers: {
      Accept: "image/avif,image/webp,image/jpeg,image/*;q=0.8",
      "User-Agent": "Mozilla/5.0"
    }
  });
  const contentType = String(response.headers["content-type"] || "").toLowerCase();
  if (contentType && !contentType.startsWith("image/")) {
    response.data.destroy();
    return null;
  }
  return response.data;
}

async function getThumbnailStreams(videos) {
  const settled = await Promise.allSettled(
    videos.map(video => getThumbnailStream(video.thumbnail))
  );
  return settled
    .filter(result => result.status === "fulfilled" && result.value)
    .map(result => {
      // An unhandled stream error would take the process down.
      result.value.on("error", () => {});
      return result.value;
    });
}

function safeExtension(value, type) {
  const extension = String(value || "").toLowerCase();
  const allowed = type === "audio" ? ["mp3", "m4a", "webm"] : ["mp4"];
  return allowed.includes(extension) ? extension : (type === "audio" ? "mp3" : "mp4");
}

async function removeFile(filePath) {
  if (!filePath) return;
  await fs.promises.unlink(filePath).catch(() => {});
}

async function assertValidFile(filePath, type) {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const bytes = Buffer.alloc(12);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead < 8) throw new Error("Downloader returned an empty file");
    if (type === "video" && bytes.subarray(4, 8).toString("ascii") !== "ftyp") {
      throw new Error("Downloader returned an invalid MP4 file");
    }
  } finally {
    await handle.close();
  }
}

function extractVideoId(input) {
  const value = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(value)) return value;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "youtu.be") return url.pathname.slice(1, 12) || null;
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      const v = url.searchParams.get("v");
      if (v) return v;
      const m = url.pathname.match(/\/(?:shorts|embed|v)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch (_) {}
  return null;
}

async function resolveMedia(url, type, quality, knownTitle) {
  const videoId = extractVideoId(url);
  if (!videoId) throw new Error("Could not extract a YouTube video id");

  const streamUrl = type === "video"
    ? `${SNAPTUBE}/api/download?id=${videoId}&height=${quality}`
    : `${SNAPTUBE}/api/download?id=${videoId}&media=m4a`;

  if (!trustedDownloadUrl(streamUrl)) {
    throw new Error("Failed to build a trusted media link");
  }

  const media = {
    downloadUrl: streamUrl,
    ext: type === "video" ? "mp4" : "m4a",
    quality: type === "audio" ? "m4a" : `${quality}p`
  };
  const metadata = {
    title: knownTitle || (type === "video" ? "YouTube Video" : "YouTube Audio"),
    ok: true
  };
  return { metadata, media };
}

async function downloadMedia(downloadUrl, filePath, type) {
  const response = await axios.get(downloadUrl, {
    responseType: "stream",
    timeout: 180000,
    maxRedirects: 5,
    maxContentLength: MAX_DOWNLOAD_BYTES + 1024 * 1024,
    maxBodyLength: MAX_DOWNLOAD_BYTES + 1024 * 1024,
    beforeRedirect: (options) => {
      if (options.protocol !== "https:") {
        throw new Error("Blocked an untrusted media redirect");
      }
    },
    headers: {
      Accept: type === "video" ? "video/mp4,*/*;q=0.5" : "audio/mpeg,audio/*;q=0.9,*/*;q=0.5",
      "User-Agent": "Mozilla/5.0"
    }
  });

  const contentType = String(response.headers["content-type"] || "").toLowerCase();
  const validType = !contentType || contentType === "application/octet-stream" ||
    (type === "video" ? contentType.startsWith("video/") : contentType.startsWith("audio/"));
  if (!validType) {
    response.data.destroy();
    throw new Error("Downloader returned an invalid media response");
  }

  const declared = Number(response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
    response.data.destroy();
    throw tooLargeError();
  }

  await pipeline(
    response.data,
    byteLimit(MAX_DOWNLOAD_BYTES),
    fs.createWriteStream(filePath, { flags: "wx" })
  );
  await assertValidFile(filePath, type);

  const match = String(response.headers["content-disposition"] || "").match(/filename\*=UTF-8''([^;]+)/i);
  return match ? decodeURIComponent(match[1]).replace(/\.[a-z0-9]+$/i, "") : null;
}

function apiError(error) {
  const value = error?.response?.data?.error || error?.message || "Unknown error";
  return String(value).substring(0, 160);
}

async function downloadAndSend(url, type, api, event, knownTitle) {
  const startedAt = Date.now();
  const qualities = type === "video" ? [VIDEO_QUALITY] : [null];
  let lastError;

  await fs.promises.mkdir(CACHE_DIR, { recursive: true });
  await cleanupCache();

  for (const quality of qualities) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let filePath;
      try {
        const { metadata, media } = await resolveMedia(url, type, quality, knownTitle);
        const extension = safeExtension(media.ext, type);
        filePath = path.join(
          CACHE_DIR,
          `ytb_${event.senderID || "user"}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${extension}`
        );

        const fileTitle = await downloadMedia(media.downloadUrl, filePath, type);
        const title = knownTitle || fileTitle || (type === "video" ? "YouTube Video" : "YouTube Audio");
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        const details = [
          type === "video" ? `🎬 ${title}` : `🎵 ${title}`,
          metadata.author ? `👤 ${metadata.author}` : null,
          type === "audio" ? `🎧 ${media.quality}` : null,
          `⚡ ${elapsed}s`
        ].filter(Boolean).join("\n");

        try {
          const stream = fs.createReadStream(filePath);
          stream.on("error", () => {});
          await sendMessage(api, event, {
            body: details,
            attachment: stream
          });
        } catch (error) {
          error.code = error.code || "SEND_FAILED";
          throw error;
        }
        await removeFile(filePath);
        return;
      } catch (error) {
        lastError = error;
        await removeFile(filePath);
        if (error.code === "SEND_FAILED") throw error;
        // A size limit or an invalid response will fail exactly the same way
        // on a second attempt; do not download it twice.
        if (error.code === "FILE_TOO_LARGE") throw error;
        if (attempt === 0) continue;
        throw error;
      }
    }
  }

  throw lastError || new Error("Download failed");
}

function resultList(videos, type) {
  const lines = videos.map((video, index) => {
    const duration = video.timestamp || "Unknown duration";
    const channel = video.author?.name || "Unknown channel";
    return `${index + 1}. ${video.title}\n   👤 ${channel} | ⏱️ ${duration}`;
  });
  const label = type === "-v" ? "video" : "audio";
  return `🔎 YouTube Results (${label})\n\n${lines.join("\n\n")}\n\n💬 Reply with a number (1-${videos.length}).`;
}

module.exports = {
  config: {
    name: "ytb",
    aliases: ["ytdl"],
    version: "2.1.0",
    author: "Rafix4x",
    countDown: 5,
    role: 0,
    shortDescription: "Search and download YouTube media",
    longDescription: "Download YouTube video or MP3",
    category: "media",
    guide: { en: "{pn} -v <query|url>\n{pn} -a <query|url>" }
  },

  onStart: async function ({ api, args, event, commandName }) {
    const mode = args[0];
    const input = args.slice(1).join(" ").trim();
    if (!['-v', '-a'].includes(mode) || !input) {
      return sendMessage(api, event,
        "⚠️ Usage:\n• ytb -v <video name or URL>\n• ytb -a <song name or URL>"
      );
    }

    react(api, event, "⏳");
    const directUrl = youtubeUrl(input);
    if (directUrl) {
      try {
        await downloadAndSend(directUrl, mode === "-v" ? "video" : "audio", api, event);
        react(api, event, "✅");
      } catch (error) {
        react(api, event, "❌");
        await sendMessage(api, event, `❌ ${apiError(error)}`);
      }
      return;
    }

    try {
      const search = await ytSearch(input);
      const videos = (search.videos || []).slice(0, 6);
      if (!videos.length) throw new Error("No YouTube results found");

      const thumbnails = await getThumbnailStreams(videos);
      const payload = {
        body: resultList(videos, mode),
        ...(thumbnails.length ? { attachment: thumbnails } : {})
      };
      const info = await sendMessage(api, event, payload);
      global.GoatBot.onReply.set(info.messageID, {
        commandName,
        messageID: info.messageID,
        author: event.senderID,
        results: videos,
        mode
      });
      react(api, event, "✅");
    } catch (error) {
      react(api, event, "❌");
      await sendMessage(api, event, `❌ Search failed: ${apiError(error)}`);
    }
  },

  onReply: async function ({ api, event, Reply }) {
    if (event.senderID !== Reply.author) return;
    const choice = Number.parseInt(String(event.body || "").trim(), 10);
    if (!Number.isInteger(choice) || choice < 1 || choice > Reply.results.length) {
      return sendMessage(api, event, `❌ Reply with a valid number (1-${Reply.results.length}).`);
    }

    const selected = Reply.results[choice - 1];
    // One reply per result list: drop the entry so a later reply to the
    // same message cannot trigger a second download.
    if (typeof Reply.delete === "function") Reply.delete();
    else global.GoatBot.onReply.delete(Reply.messageID);
    try { api.unsendMessage(Reply.messageID, () => {}); } catch (_) { }
    react(api, event, "⏳");

    try {
      await downloadAndSend(selected.url, Reply.mode === "-v" ? "video" : "audio", api, event, selected.title);
      react(api, event, "✅");
    } catch (error) {
      react(api, event, "❌");
      await sendMessage(api, event, `❌ Download failed: ${apiError(error)}`);
    }
  }
};
