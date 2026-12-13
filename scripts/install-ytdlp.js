#!/usr/bin/env node
// Best-effort build step: put a standalone yt-dlp binary in the bot's cache so
// the `sing3` command works on Render without a custom build command.
// This never fails the install - sing3 can also download it on first use.
"use strict";

const fs = require("fs");
const path = require("path");
const https = require("https");
const { spawnSync } = require("child_process");

const BIN_DIR = path.join(__dirname, "cmds", "cache", "bin");
const TARGET = path.join(BIN_DIR, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
// yt-dlp_linux is a single self-contained binary; the plain `yt-dlp` asset
// needs a system Python on the host, which Render's Node image lacks.
const YTDLP_URL = process.env.YTDLP_DOWNLOAD_URL ||
  (process.platform === "linux" && (process.arch === "arm64" || process.arch === "aarch64")
    ? "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64"
    : process.platform === "linux" && process.arch === "x64"
      ? "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
      : "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp");

function ok(file) {
  try {
    if (!fs.statSync(file).isFile() || fs.statSync(file).size <= 1024 * 1024) return false;
    return spawnSync(file, ["--version"], { timeout: 10000, stdio: "ignore" }).status === 0;
  } catch (_) { return false; }
}

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error("too many redirects"));
    const req = https.get(url, { timeout: 60000, headers: { "User-Agent": "aliya-bot" } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), dest, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const tmp = `${dest}.part`;
      const out = fs.createWriteStream(tmp);
      res.pipe(out);
      out.on("finish", () => out.close(() => {
        try { fs.renameSync(tmp, dest); resolve(dest); } catch (e) { reject(e); }
      }));
      out.on("error", reject);
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

(async () => {
  try {
    if (process.platform === "android")
      return console.log("[yt-dlp] Android/Termux: standalone binary skip kora holo, `pkg install yt-dlp` use hobe");
    if (ok(TARGET)) return console.log("[yt-dlp] already present");
    fs.mkdirSync(BIN_DIR, { recursive: true });
    await download(YTDLP_URL, TARGET);
    if (process.platform !== "win32") fs.chmodSync(TARGET, 0o755);
    console.log(ok(TARGET) ? "[yt-dlp] downloaded" : "[yt-dlp] download incomplete (sing3 will retry at runtime)");
  }
  catch (err) {
    console.warn(`[yt-dlp] skipped: ${err.message} (sing3 will retry at runtime)`);
  }
  process.exit(0);
})();
