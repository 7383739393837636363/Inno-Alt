const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const https = require("https");

const CACHE_ROOT = path.join(__dirname, "cache");
const BIN_DIR = path.join(CACHE_ROOT, "bin");
const MAX_RESULTS = 6;
const SEARCH_TIMEOUT_MS = 45000;
const DOWNLOAD_TIMEOUT_MS = 240000;
// Messenger rejects attachments above ~25 MB. Stop a little earlier and tell
// the user instead of uploading a file Facebook will refuse.
const MAX_FILE_BYTES = 24 * 1024 * 1024;
const YTDLP_URL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

let resolvedYtdlp = null;
let resolvedFfmpeg;
let ytdlpSetupPromise = null;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

function react(api, emoji, messageID) {
  try {
    if (api && typeof api.setMessageReaction === "function")
      api.setMessageReaction(emoji, messageID, () => {}, true);
  } catch (_) {}
}

function cleanFilePart(text) {
  return String(text || "audio")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 70) || "audio";
}

function formatDuration(seconds) {
  const n = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!n) return "--:--";
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = n % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function which(name) {
  // Manual PATH search: the external `which` binary is not installed on
  // stock Termux, and execFileSync("which") would always fail there.
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, name + (process.platform === "win32" ? ".exe" : ""));
    if (isFile(full)) return full;
  }
  return null;
}

function getFfmpegLocation() {
  if (resolvedFfmpeg !== undefined) return resolvedFfmpeg;
  const candidates = [process.env.FFMPEG_PATH, process.env.FFMPEG_BIN];
  try { candidates.push(require("ffmpeg-static")); } catch (_) {}
  candidates.push(which("ffmpeg"));
  if (process.platform !== "win32") {
    candidates.push("/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg",
      "/data/data/com.termux/files/usr/bin/ffmpeg");
  }
  resolvedFfmpeg = candidates.find(isFile) || null;
  return resolvedFfmpeg;
}

function downloadFile(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error("Too many redirects while downloading yt-dlp"));
    const req = https.get(url, { timeout: 60000, headers: { "User-Agent": "aliya-bot" } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(downloadFile(new URL(res.headers.location, url).toString(), dest, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
      }
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on("finish", () => out.close(() => {
        try {
          fs.renameSync(tmp, dest);
          resolve(dest);
        } catch (e) { reject(e); }
      }));
      out.on("error", reject);
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("Timed out downloading yt-dlp")));
    req.on("error", reject);
  });
}

async function installYtdlp() {
  ensureDir(BIN_DIR);
  const target = path.join(BIN_DIR, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  if (isFile(target) && fs.statSync(target).size > 1024 * 1024) return target;
  await downloadFile(YTDLP_URL, target);
  if (process.platform !== "win32") fs.chmodSync(target, 0o755);
  if (!isFile(target) || fs.statSync(target).size < 1024 * 1024)
    throw new Error("yt-dlp download was incomplete");
  return target;
}

// yt-dlp is not preinstalled on Render unless the build command installs it.
// Resolve it once, and if it is missing, download the standalone binary into
// the bot's own cache so `sing3` works without any build step.
function ensureYtdlp() {
  if (resolvedYtdlp) return Promise.resolve(resolvedYtdlp);
  if (ytdlpSetupPromise) return ytdlpSetupPromise;
  ytdlpSetupPromise = (async () => {
    const bundled = path.join(BIN_DIR, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
    const envBin = process.env.YTDLP_BIN;
    if (envBin && isFile(envBin)) return (resolvedYtdlp = { cmd: envBin, prefix: [] });
    if (isFile(bundled)) return (resolvedYtdlp = { cmd: bundled, prefix: [] });
    const found = which("yt-dlp");
    if (found) return (resolvedYtdlp = { cmd: found, prefix: [] });
    const py = which("python3") || which("python");
    if (py) {
      try {
        execFileSync(py, ["-m", "yt_dlp", "--version"], { stdio: "ignore", timeout: 10000 });
        return (resolvedYtdlp = { cmd: py, prefix: ["-m", "yt_dlp"] });
      } catch (_) { /* module not installed */ }
    }
    const downloaded = await installYtdlp();
    return (resolvedYtdlp = { cmd: downloaded, prefix: [] });
  })();
  return ytdlpSetupPromise.finally(() => { ytdlpSetupPromise = null; });
}

function isMissingBinaryError(err) {
  return /ENOENT|not found|Could not start|No such file/i.test(String(err && err.message || err || ""));
}

function runProcess(cmd, args, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGKILL"); } catch (_) {}
      reject(new Error(`${path.basename(String(cmd))} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on("data", chunk => { stdout += chunk.toString(); });
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.on("error", err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Could not start ${cmd}: ${err.message}`));
    });
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const msg = (stderr || stdout || `${cmd} exited with code ${code}`).trim();
        return reject(new Error(msg.slice(-1200)));
      }
      resolve({ stdout, stderr });
    });
  });
}

function commonArgs() {
  const args = [
    "--no-warnings",
    "--no-progress",
    "--newline",
    "--retries", "5",
    "--fragment-retries", "5",
    "--socket-timeout", "30",
    "--no-check-certificate",
    "--force-ipv4",
    "--geo-bypass"
  ];
  // Datacenter IPs (Render) are often asked to "confirm you're not a bot".
  // These clients keep YouTube working without an account in most cases and
  // can be overridden with YTDLP_EXTRACTOR_ARGS.
  const extractorArgs = process.env.YTDLP_EXTRACTOR_ARGS || "youtube:player_client=android,web_safari,web";
  if (extractorArgs) args.push("--extractor-args", extractorArgs);
  const cookies = process.env.YTDLP_COOKIES;
  if (cookies && isFile(cookies)) args.push("--cookies", cookies);
  return args;
}

async function runYtdlp(args, opts) {
  const resolved = await ensureYtdlp();
  try {
    return await runProcess(resolved.cmd, [...resolved.prefix, ...args], opts);
  } catch (err) {
    if (!isMissingBinaryError(err)) throw err;
    // The cached binary disappeared (fresh container); reinstall once.
    resolvedYtdlp = null;
    const again = await ensureYtdlp();
    return runProcess(again.cmd, [...again.prefix, ...args], opts);
  }
}

async function searchYouTube(query, limit = MAX_RESULTS) {
  const { stdout } = await runYtdlp([
    ...commonArgs(),
    "--flat-playlist",
    "--dump-single-json",
    `ytsearch${Math.min(20, Math.max(1, limit))}:${query}`
  ], { timeoutMs: SEARCH_TIMEOUT_MS });

  let data;
  try { data = JSON.parse(stdout); }
  catch (_) { throw new Error("Could not read YouTube search results."); }

  return (data.entries || []).filter(Boolean).map((entry, i) => {
    const id = entry.id || "";
    const url = entry.url || (id ? `https://www.youtube.com/watch?v=${id}` : "");
    return {
      index: i + 1,
      id,
      title: String(entry.title || "Untitled").trim(),
      channel: String(entry.channel || entry.uploader || "Unknown").trim(),
      duration: Number(entry.duration) || 0,
      url
    };
  }).filter(item => item.url);
}

function findOutput(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(name => !name.endsWith(".part") && !name.endsWith(".ytdl"))
      .map(name => {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        return { full, size: stat.size, mtimeMs: stat.mtimeMs };
      })
      .filter(f => f.size > 2048)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0] || null;
  } catch (_) {
    return null;
  }
}

async function downloadAudio(url, titleHint) {
  ensureDir(CACHE_ROOT);
  ensureDir(BIN_DIR);
  const workDir = path.join(CACHE_ROOT, `sing3_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(workDir, { recursive: true });

  const ffmpeg = getFfmpegLocation();
  const args = [
    ...commonArgs(),
    "--no-playlist",
    "--max-filesize", "24M",
    "--force-overwrites",
    "-o", path.join(workDir, "%(id)s.%(ext)s"),
    url
  ];

  if (ffmpeg) {
    // Insert options before the URL so they are always parsed as options.
    args.splice(args.indexOf(url), 0, "--extract-audio", "--audio-format", "mp3",
      "--audio-quality", "0", "--ffmpeg-location", path.dirname(ffmpeg));
  } else {
    // No ffmpeg on this host: download the original audio stream. Messenger
    // plays m4a/webm audio fine, so the command still works.
    args.splice(args.indexOf(url), 0, "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best");
  }

  try {
    await runYtdlp(args, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
  } catch (err) {
    // A "requested format is not available" retry without the audio-only filter.
    if (/format is not available|requested format/i.test(String(err && err.message))) {
      const fallback = [
        ...commonArgs(), "--no-playlist", "--max-filesize", "24M", "--force-overwrites",
        "-f", "bestaudio/best", "-o", path.join(workDir, "%(id)s.%(ext)s"), url
      ];
      await runYtdlp(fallback, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    } else {
      throw err;
    }
  }

  const found = findOutput(workDir);
  if (!found) throw new Error("The audio file was not created. YouTube may be blocking this server's IP.");
  if (found.size > MAX_FILE_BYTES) {
    throw new Error(`The audio is ${Math.round(found.size / 1048576)}MB, larger than Messenger's 25MB limit. Try a shorter video.`);
  }
  return { filePath: found.full, workDir, size: found.size, safeName: cleanFilePart(titleHint) };
}

function cleanup(filePath, workDir) {
  setTimeout(() => {
    try { if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
    try { if (workDir) fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
  }, 15000);
}

module.exports = {
  config: {
    name: "sing3",
    aliases: ["s3", "ytmp3"],
    version: "2.2.0",
    author: "Saan And Mahuya Adhikari",
    countDown: 5,
    role: 0,
    shortDescription: { en: "Search YouTube and send the first result as audio" },
    longDescription: { en: "Uses local yt-dlp (auto-installed) and ffmpeg when available to download real audio from YouTube." },
    category: "media",
    guide: { en: "{pn} <song name | YouTube URL>" }
  },

  onStart: async function ({ api, event, args, message }) {
    const query = args.join(" ").trim();
    if (!query)
      return message.reply("Please provide a song name or YouTube URL. Example: (sing3 Kalyani)");

    ensureDir(CACHE_ROOT);
    react(api, "🎵", event.messageID);
    let workDir = null;
    let filePath = null;

    try {
      let selected;
      if (/^https?:\/\//i.test(query)) {
        selected = { title: "YouTube audio", url: query, channel: "YouTube", duration: 0 };
      } else {
        const results = await searchYouTube(query, MAX_RESULTS);
        if (!results.length) {
          react(api, "❌", event.messageID);
          return message.reply("No YouTube results found. Try a different search.");
        }
        selected = results[0];
      }

      const downloaded = await downloadAudio(selected.url, selected.title || query);
      filePath = downloaded.filePath;
      workDir = downloaded.workDir;

      await api.sendMessage({
        body: `🎵 ${selected.title || downloaded.safeName}\n${selected.channel ? `👤 ${selected.channel}` : ""}${selected.duration ? `\n⏱ ${formatDuration(selected.duration)}` : ""}\n📁 Audio`,
        attachment: fs.createReadStream(filePath)
      }, event.threadID, event.messageID);

      react(api, "✅", event.messageID);
      cleanup(filePath, workDir);
    } catch (err) {
      console.error("sing3 error:", err && err.stack ? err.stack : err);
      react(api, "❌", event.messageID);
      if (filePath || workDir) cleanup(filePath, workDir);
      const reason = String(err && err.message || err || "Unknown error").slice(0, 300);
      const hint = isMissingBinaryError(err)
        ? "\nyt-dlp/ffmpeg could not be started on this host. Set YTDLP_BIN / FFMPEG_PATH or install them."
        : "";
      return message.reply(`Could not download audio.\n${reason}${hint}`);
    }
  }
};
