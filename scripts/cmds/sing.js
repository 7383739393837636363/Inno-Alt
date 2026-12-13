"use strict";

// Sing: search YouTube, show a numbered canvas poster of the results,
// then download the picked song as MP3 when the user replies with its
// number. (This replaces the old single-API flow: the FLVTO embed API
// is Cloudflare/Turnstile-gated for server clients, and the previous
// azadx69x API backend is broken, so search uses yt-search and audio
// extraction uses a locally resolved yt-dlp + ffmpeg, like sing3.)

const { spawn, spawnSync, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const https = require("https");
const axios = require("axios");
const Canvas = require("canvas");

const { createCanvas, loadImage, GlobalFonts } = Canvas;

const FONT_DIR = path.join(__dirname, "assets", "font");
for (const [file, family] of [
	[path.join(FONT_DIR, "HindSiliguri-Regular.ttf"), "HindSiliguri"],
	[path.join(FONT_DIR, "BeVietnamPro-Bold.ttf"), "BeVietnamPro-Bold"],
	[path.join(FONT_DIR, "BeVietnamPro-SemiBold.ttf"), "BeVietnamPro-SemiBold"],
	[path.join(FONT_DIR, "BeVietnamPro-Regular.ttf"), "BeVietnamPro-Regular"]
]) {
	try {
		if (typeof Canvas.registerFont === "function") Canvas.registerFont(file, { family });
		else if (GlobalFonts && typeof GlobalFonts.registerFromPath === "function") GlobalFonts.registerFromPath(file, family);
	} catch (e) { /* default font fallback */ }
}
const FONT_TITLE = s => `800 ${s}px BeVietnamPro-Bold, HindSiliguri, sans-serif`;
const FONT_TEXT = s => `600 ${s}px HindSiliguri, BeVietnamPro-SemiBold, sans-serif`;
const FONT_SUB = s => `500 ${s}px HindSiliguri, BeVietnamPro-Regular, sans-serif`;

const UA = "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
const HTTP = { timeout: 30000, headers: { "User-Agent": UA } };
const MAX_RESULTS = 8;
const MAX_FILE_BYTES = 24 * 1024 * 1024;
const SEARCH_TIMEOUT_MS = 45000;
const DOWNLOAD_TIMEOUT_MS = 240000;
const CACHE_ROOT = path.join(__dirname, "cache");
const BIN_DIR = path.join(CACHE_ROOT, "bin");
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
function usableCmd(cmd, prefix = []) {
	try {
		const r = spawnSync(cmd, [...prefix, "--version"], { timeout: 10000, encoding: "utf8" });
		if (r.error) return false;
		if (r.status === 0) return true;
		// Termux ffmpeg 9.1 prints its banner but exits with status 8 on
		// --version; a real banner in the output still proves it runs.
		const out = String(r.stdout || "") + String(r.stderr || "");
		return /ffmpeg version|yt-dlp \d/i.test(out);
	} catch (_) { return false; }
}
function ytDlpDownloadUrl() {
	if (process.env.YTDLP_DOWNLOAD_URL) return process.env.YTDLP_DOWNLOAD_URL;
	if (process.platform === "linux" && (process.arch === "arm64" || process.arch === "aarch64"))
		return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64";
	if (process.platform === "linux" && process.arch === "x64")
		return "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
	return YTDLP_URL;
}
function react(api, emoji, messageID) {
	try {
		const r = api && typeof api.setMessageReaction === "function" ? api.setMessageReaction(emoji, messageID, () => {}, true) : null;
		if (r && typeof r.catch === "function") r.catch(() => {});
	} catch (_) {}
}
function cleanFilePart(text) {
	return String(text || "audio").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 70) || "audio";
}
function formatDuration(seconds) {
	const n = Math.max(0, Math.floor(Number(seconds) || 0));
	if (!n) return "--:--";
	const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
	return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
function clipText(ctx, text, maxWidth, startSize, makeFont) {
	let size = startSize;
	ctx.font = makeFont(size);
	while (ctx.measureText(text).width > maxWidth && size > 18) {
		size -= 2;
		ctx.font = makeFont(size);
	}
	if (ctx.measureText(text).width > maxWidth) {
		let cut = String(text);
		while (cut.length > 1 && ctx.measureText(cut + "…").width > maxWidth) cut = cut.slice(0, -1);
		text = cut + "…";
	}
	return { text, size };
}

function mulberry32(seed) {
	return function () {
		seed |= 0; seed = seed + 0x6D2B79F5 | 0;
		let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}

// ---------- yt-dlp / ffmpeg resolution (same proven logic as sing3) ----------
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
		candidates.push("/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg", "/data/data/com.termux/files/usr/bin/ffmpeg");
	}
	resolvedFfmpeg = candidates.find(p => isFile(p) && usableCmd(p)) || null;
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
				try { fs.renameSync(tmp, dest); resolve(dest); }
				catch (e) { reject(e); }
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
	if (isFile(target) && fs.statSync(target).size > 1024 * 1024 && usableCmd(target)) return target;
	await downloadFile(ytDlpDownloadUrl(), target);
	if (process.platform !== "win32") fs.chmodSync(target, 0o755);
	if (!isFile(target) || fs.statSync(target).size < 1024 * 1024 || !usableCmd(target))
		throw new Error("Downloaded yt-dlp does not run on this server (architecture mismatch?)");
	return target;
}
function ensureYtdlp() {
	if (resolvedYtdlp) return Promise.resolve(resolvedYtdlp);
	if (ytdlpSetupPromise) return ytdlpSetupPromise;
	ytdlpSetupPromise = (async () => {
		const bundled = path.join(BIN_DIR, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
		const candidates = [];
		if (process.env.YTDLP_BIN) candidates.push({ cmd: process.env.YTDLP_BIN, prefix: [] });
		candidates.push({ cmd: bundled, prefix: [] });
		const found = which("yt-dlp");
		if (found) candidates.push({ cmd: found, prefix: [] });
		if (isFile("/data/data/com.termux/files/usr/bin/yt-dlp"))
			candidates.push({ cmd: "/data/data/com.termux/files/usr/bin/yt-dlp", prefix: [] });
		// On cloud hosts a stale/wrong-arch cached binary must not shadow a
		// working system one, so every candidate is actually executed once.
		for (const candidate of candidates) {
			if (isFile(candidate.cmd) && usableCmd(candidate.cmd, candidate.prefix))
				return (resolvedYtdlp = candidate);
		}
		const py = which("python3") || which("python");
		if (py) {
			try {
				execFileSync(py, ["-m", "yt_dlp", "--version"], { stdio: "ignore", timeout: 10000 });
				return (resolvedYtdlp = { cmd: py, prefix: ["-m", "yt_dlp"] });
			} catch (_) { /* module not installed */ }
		}
		// The standalone GitHub binary is a Linux/glibc build and cannot run
		// on Android/Termux — there the system package is the way.
		if (process.platform === "android")
			throw new Error("yt-dlp Termux e nai — age `pkg install yt-dlp ffmpeg` dao.");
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
		let stdout = "", stderr = "", settled = false;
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
function commonArgs(playerClients) {
	const args = [
		"--no-warnings", "--no-progress", "--newline",
		"--retries", "5", "--fragment-retries", "5",
		"--socket-timeout", "30", "--no-check-certificate",
		"--force-ipv4", "--geo-bypass"
	];
	let extractorArgs = "";
	if (playerClients === null) extractorArgs = "";
	else if (typeof playerClients === "string" && playerClients) extractorArgs = `youtube:player_client=${playerClients}`;
	else extractorArgs = process.env.YTDLP_EXTRACTOR_ARGS || "youtube:player_client=android,web_safari,web";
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
		resolvedYtdlp = null;
		const again = await ensureYtdlp();
		return runProcess(again.cmd, [...again.prefix, ...args], opts);
	}
}

// ---------- search ----------
async function searchVideos(query) {
	// Primary: yt-search package (fast, gives thumbnails).
	try {
		const ytSearch = require("yt-search");
		const res = await ytSearch(query);
		const videos = ((res && res.videos) || []).slice(0, MAX_RESULTS).map(v => ({
			id: v.videoId || "",
			title: String(v.title || "Untitled").trim(),
			channel: String((v.author && v.author.name) || "Unknown").trim(),
			duration: Number(v.duration && v.duration.seconds) || 0,
			durationText: String((v.duration && v.duration.timestamp) || formatDuration(v.duration && v.duration.seconds)),
			thumb: v.thumbnail || (v.videoId ? `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg` : ""),
			url: v.url || (v.videoId ? `https://www.youtube.com/watch?v=${v.videoId}` : "")
		})).filter(v => v.url);
		if (videos.length) return videos;
	} catch (e) { /* fall through to yt-dlp search */ }

	// Fallback: yt-dlp flat search.
	const { stdout } = await runYtdlp([
		...commonArgs(),
		"--flat-playlist",
		"--dump-single-json",
		`ytsearch${MAX_RESULTS}:${query}`
	], { timeoutMs: SEARCH_TIMEOUT_MS });
	let data;
	try { data = JSON.parse(stdout); } catch (_) { throw new Error("Could not read YouTube search results."); }
	return (data.entries || []).filter(Boolean).map(entry => {
		const id = entry.id || "";
		return {
			id,
			title: String(entry.title || "Untitled").trim(),
			channel: String(entry.channel || entry.uploader || "Unknown").trim(),
			duration: Number(entry.duration) || 0,
			durationText: formatDuration(entry.duration),
			thumb: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : "",
			url: entry.url || (id ? `https://www.youtube.com/watch?v=${id}` : "")
		};
	}).filter(v => v.url);
}

async function fetchThumb(url) {
	if (!url) return null;
	try {
		const data = (await axios.get(url, { ...HTTP, timeout: 10000, responseType: "arraybuffer" })).data;
		if (!data || !data.length) return null;
		return await loadImage(Buffer.from(data));
	} catch (e) {
		return null;
	}
}
async function fetchThumbs(videos) {
	const map = new Map();
	let index = 0;
	async function worker() {
		while (index < videos.length) {
			const v = videos[index++];
			map.set(v.id || v.url, await fetchThumb(v.thumb));
		}
	}
	await Promise.all(Array.from({ length: Math.min(6, videos.length) }, worker));
	return map;
}

function roundRectPath(ctx, x, y, w, h, r) {
	ctx.beginPath();
	if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, r);
	else ctx.rect(x, y, w, h);
}

async function drawResultsCanvas(query, videos) {
	const W = 1400;
	const ROW_H = 168;
	const headH = 190;
	const footH = 96;
	const H = headH + videos.length * ROW_H + footH;
	const canvas = createCanvas(W, H);
	const ctx = canvas.getContext("2d");

	// background: deep purple gradient + soft glows + sparkle dots
	// (same art direction as groupmemberpic)
	const bg = ctx.createLinearGradient(0, 0, 0, H);
	bg.addColorStop(0, "#0a0518");
	bg.addColorStop(0.45, "#1b0f3d");
	bg.addColorStop(1, "#0a0520");
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, W, H);

	const glow1 = ctx.createRadialGradient(W * 0.18, 260, 60, W * 0.18, 260, 760);
	glow1.addColorStop(0, "rgba(139,92,246,0.38)");
	glow1.addColorStop(1, "rgba(139,92,246,0)");
	ctx.fillStyle = glow1;
	ctx.fillRect(0, 0, W, H);
	const glow2 = ctx.createRadialGradient(W * 0.85, H - 320, 60, W * 0.85, H - 320, 820);
	glow2.addColorStop(0, "rgba(217,70,239,0.26)");
	glow2.addColorStop(1, "rgba(217,70,239,0)");
	ctx.fillStyle = glow2;
	ctx.fillRect(0, 0, W, H);

	const rand = mulberry32(20261205);
	for (let i = 0; i < 110; i++) {
		const x = rand() * W, y = rand() * H, r = 1.2 + rand() * 3.2;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, Math.PI * 2);
		ctx.fillStyle = rand() > 0.5 ? `rgba(255,255,255,${0.06 + rand() * 0.2})` : `rgba(192,132,252,${0.08 + rand() * 0.24})`;
		ctx.fill();
	}

	ctx.textAlign = "center";
	ctx.textBaseline = "middle";

	const titleGrad = ctx.createLinearGradient(W / 2 - 300, 0, W / 2 + 300, 0);
	titleGrad.addColorStop(0, "#c084fc");
	titleGrad.addColorStop(0.5, "#ffffff");
	titleGrad.addColorStop(1, "#e879f9");
	ctx.font = FONT_TITLE(76);
	ctx.fillStyle = titleGrad;
	ctx.shadowColor = "rgba(168,85,247,0.65)";
	ctx.shadowBlur = 24;
	ctx.fillText("SING SEARCH", W / 2, 92);
	ctx.shadowBlur = 0;

	const q = clipText(ctx, query, W - 240, 42, FONT_SUB);
	ctx.font = FONT_SUB(q.size);
	ctx.fillStyle = "#ddd6fe";
	ctx.fillText(q.text, W / 2, 152);

	const thumbs = await fetchThumbs(videos);

	videos.forEach((v, i) => {
		const rowY = headH + i * ROW_H;
		const thumbX = 56, thumbY = rowY + 16, thumbW = 248, thumbH = 140;
		const img = thumbs.get(v.id || v.url);

		// card background (groupmemberpic-style glassy purple card)
		ctx.save();
		ctx.shadowColor = "rgba(0,0,0,0.35)";
		ctx.shadowBlur = 18;
		ctx.shadowOffsetY = 6;
		const cardGrad = ctx.createLinearGradient(0, rowY, 0, rowY + ROW_H);
		cardGrad.addColorStop(0, "rgba(255,255,255,0.10)");
		cardGrad.addColorStop(1, "rgba(124,58,237,0.14)");
		ctx.fillStyle = cardGrad;
		roundRectPath(ctx, 36, rowY + 6, W - 72, ROW_H - 12, 24);
		ctx.fill();
		ctx.restore();
		const cardRing = ctx.createLinearGradient(36, rowY, W - 36, rowY + ROW_H);
		cardRing.addColorStop(0, "rgba(196,132,252,0.55)");
		cardRing.addColorStop(0.5, "rgba(168,85,247,0.22)");
		cardRing.addColorStop(1, "rgba(250,204,21,0.35)");
		ctx.strokeStyle = cardRing;
		ctx.lineWidth = 2.5;
		roundRectPath(ctx, 36, rowY + 6, W - 72, ROW_H - 12, 24);
		ctx.stroke();

		// thumbnail (rounded, cover-crop to 16:9 box)
		ctx.save();
		roundRectPath(ctx, thumbX, thumbY, thumbW, thumbH, 16);
		ctx.clip();
		if (img) {
			const targetAR = thumbW / thumbH;
			const srcAR = img.width / Math.max(1, img.height);
			let sw = img.width, sh = img.height, sx = 0, sy = 0;
			if (srcAR > targetAR) { sw = img.height * targetAR; sx = (img.width - sw) / 2; }
			else { sh = img.width / targetAR; sy = (img.height - sh) / 2; }
			ctx.drawImage(img, sx, sy, sw, sh, thumbX, thumbY, thumbW, thumbH);
		} else {
			const g = ctx.createLinearGradient(thumbX, thumbY, thumbX + thumbW, thumbY + thumbH);
			g.addColorStop(0, "#7c3aed");
			g.addColorStop(1, "#312e81");
			ctx.fillStyle = g;
			ctx.fillRect(thumbX, thumbY, thumbW, thumbH);
			ctx.font = FONT_TITLE(44);
			ctx.fillStyle = "rgba(255,255,255,0.85)";
			ctx.fillText("MP3", thumbX + thumbW / 2, thumbY + thumbH / 2);
		}
		// glossy top highlight (3D feel, same as groupmemberpic avatars)
		const hl = ctx.createLinearGradient(thumbX, thumbY, thumbX, thumbY + thumbH * 0.55);
		hl.addColorStop(0, "rgba(255,255,255,0.20)");
		hl.addColorStop(1, "rgba(255,255,255,0)");
		ctx.fillStyle = hl;
		ctx.fillRect(thumbX, thumbY, thumbW, thumbH * 0.7);
		ctx.restore();

		const thumbRing = ctx.createLinearGradient(thumbX, thumbY, thumbX + thumbW, thumbY + thumbH);
		thumbRing.addColorStop(0, "rgba(240,171,252,0.9)");
		thumbRing.addColorStop(0.55, "rgba(168,85,247,0.65)");
		thumbRing.addColorStop(1, "rgba(250,204,21,0.55)");
		ctx.strokeStyle = thumbRing;
		ctx.lineWidth = 3;
		roundRectPath(ctx, thumbX, thumbY, thumbW, thumbH, 16);
		ctx.stroke();

		// number badge
		const badgeX = thumbX + 34, badgeY = thumbY + 18;
		const badgeGrad = ctx.createLinearGradient(badgeX, badgeY, badgeX + 64, badgeY + 64);
		badgeGrad.addColorStop(0, "#f0abfc");
		badgeGrad.addColorStop(0.55, "#a855f7");
		badgeGrad.addColorStop(1, "#facc15");
		ctx.fillStyle = badgeGrad;
		ctx.shadowColor = "rgba(168,85,247,0.7)";
		ctx.shadowBlur = 16;
		ctx.beginPath();
		ctx.arc(badgeX + 32, badgeY + 32, 32, 0, Math.PI * 2);
		ctx.fill();
		ctx.shadowBlur = 0;
		ctx.font = FONT_TITLE(36);
		ctx.fillStyle = "#ffffff";
		ctx.fillText(String(i + 1), badgeX + 32, badgeY + 34);

		// title + meta
		const textX = thumbX + thumbW + 36;
		const maxW = W - textX - 48;
		ctx.textAlign = "left";
		const t = clipText(ctx, v.title, maxW, 40, FONT_TEXT);
		ctx.font = FONT_TEXT(t.size);
		ctx.fillStyle = "#ffffff";
		ctx.fillText(t.text, textX, thumbY + 48);

		ctx.font = FONT_SUB(32);
		ctx.fillStyle = "#a78bfa";
		const meta = `${v.channel || "Unknown"}  •  ${v.durationText || formatDuration(v.duration)}  •  MP3`;
		const m = clipText(ctx, meta, maxW, 32, FONT_SUB);
		ctx.font = FONT_SUB(m.size);
		ctx.fillText(m.text, textX, thumbY + 100);
		ctx.textAlign = "center";
	});

	ctx.font = FONT_TEXT(38);
	ctx.fillStyle = "#ffffff";
	ctx.fillText("Reply with number to download MP3", W / 2, H - footH + 34);
	ctx.font = FONT_SUB(28);
	ctx.fillStyle = "rgba(196,181,253,0.8)";
	ctx.fillText("Made with love by Mahuya Official", W / 2, H - footH + 72);

	return canvas.toBuffer("image/png");
}

// ---------- download ----------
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
	} catch (_) { return null; }
}

async function downloadAudio(url) {
	ensureDir(CACHE_ROOT);
	ensureDir(BIN_DIR);
	const workDir = path.join(CACHE_ROOT, `sing_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
	fs.mkdirSync(workDir, { recursive: true });

	const ffmpeg = getFfmpegLocation();
	const outputTemplate = path.join(workDir, "%(id)s.%(ext)s");
	const baseArgs = ["--no-playlist", "--max-filesize", "24M", "--force-overwrites", "-o", outputTemplate];

	// Some videos expose formats only to certain YouTube clients (others
	// get storyboard-only responses), so try a few client sets in order:
	// default clients, android_vr (combined mp4), the legacy combo, web.
	// Format failures are fast; a network timeout aborts the whole thing.
	const attempts = [];
	for (const clients of [null, "android_vr", "android,web_safari,web", "web"]) {
		const args = [...commonArgs(clients), ...baseArgs];
		if (ffmpeg) {
			args.push("--extract-audio", "--audio-format", "mp3",
				"--audio-quality", "128K", "--ffmpeg-location", path.dirname(ffmpeg));
		} else {
			args.push("-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best");
		}
		args.push(url);
		attempts.push(args);
	}
	// Last resort: any combined file (<=480p), converted to MP3 below.
	attempts.push([...commonArgs(null), ...baseArgs, "-f", "best[height<=480]/best", url]);

	let found = null;
	let lastErr = null;
	for (const args of attempts) {
		try {
			await runYtdlp(args, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
		} catch (err) {
			lastErr = err;
			if (/timed out/i.test(String(err && err.message))) throw err;
		}
		found = findOutput(workDir);
		if (found) break;
	}
	if (!found) throw lastErr || new Error("Audio file banano jayni. YouTube ei server-er IP block korte pare.");

	// If yt-dlp fell back to a video container, convert the audio to a real
	// MP3 ourselves so the user always receives an .mp3 attachment.
	if (ffmpeg && !found.full.toLowerCase().endsWith(".mp3")) {
		const mp3Path = path.join(workDir, `sing_${Date.now()}.mp3`);
		try {
			await runProcess(ffmpeg, ["-y", "-loglevel", "error", "-i", found.full, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", mp3Path], { timeoutMs: 120000 });
			const st = fs.statSync(mp3Path);
			if (st.isFile() && st.size > 2048 && st.size <= MAX_FILE_BYTES)
				return { filePath: mp3Path, workDir, size: st.size };
		} catch (convErr) {
			console.error("[sing] mp3 conversion fallback failed:", convErr && convErr.message ? convErr.message : convErr);
		}
	}
	if (found.size > MAX_FILE_BYTES)
		throw new Error(`Audio ta ${Math.round(found.size / 1048576)}MB — Messenger limit (25MB) er beshi. Chhoto video try koro.`);
	return { filePath: found.full, workDir, size: found.size };
}

function cleanupWork(filePath, workDir) {
	setTimeout(() => {
		try { if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
		try { if (workDir) fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
	}, 15000);
}

async function deliverAudio(api, event, selected) {
	let workDir = null, filePath = null;
	try {
		react(api, "⌛️", event.messageID);
		const downloaded = await downloadAudio(selected.url);
		filePath = downloaded.filePath;
		workDir = downloaded.workDir;
		const ext = path.extname(filePath).replace(".", "").toLowerCase() || "mp3";
		const audioStream = fs.createReadStream(filePath);
		audioStream.on("error", () => {});
		await api.sendMessage({
			body: `🎵 ${selected.title || "Song"}\n👤 ${selected.channel || "Unknown"}${selected.durationText ? `\n⏱ ${selected.durationText}` : ""}\n📁 Audio (.${ext})\nMade with 🤍 by Mahuya Official`,
			attachment: audioStream
		}, event.threadID, event.messageID);
		cleanupWork(filePath, workDir);
		// Lobster goes on the requester's own message (the command /
		// number reply), replacing the ⌛️ waiting reaction there —
		// reacting to the bot's own MP3 message looks wrong in the group.
		react(api, "🦞", event.messageID);
		return true;
	} catch (err) {
		console.error("[sing] download failed:", err && err.message ? err.message : err);
		react(api, "❌", event.messageID);
		if (filePath || workDir) cleanupWork(filePath, workDir);
		try {
			await api.sendMessage({ body: `❌ Gan download korte somossa hoyeche: ${String(err && err.message || err).slice(0, 300)}` }, event.threadID, event.messageID);
		} catch (_) {}
		return false;
	}
}

module.exports = {
	config: {
		name: "sing",
		aliases: ["playaudio", "song-base", "audio-base"],
		version: "3.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 8,
		role: 0,
		shortDescription: { en: "Search songs, pick a number, get the MP3" },
		longDescription: { en: "Searches YouTube, shows a numbered canvas poster of results, and downloads the picked song as MP3 (yt-dlp + ffmpeg) when you reply with its number. FLVTO-style flow with a server-friendly backend." },
		category: "media",
		guide: { en: "{pn} <song name> — reply with number to download\n{pn} <youtube url> — download directly" }
	},

	onStart: async function ({ api, event, args }) {
		const query = args.join(" ").trim();
		if (!query) {
			try { await api.sendMessage({ body: "⚠️ Ganer nam dao! Jemon: (sing kalyani" }, event.threadID, event.messageID); } catch (_) {}
			return;
		}

		// Direct YouTube URL: download immediately.
		if (/^https?:\/\/(www\.)?(youtube\.com\/watch|youtu\.be\/)/i.test(query)) {
			return deliverAudio(api, event, { title: "YouTube audio", channel: "YouTube", url: query, durationText: "" });
		}

		react(api, "⌛️", event.messageID);
		let results;
		try {
			results = await searchVideos(query);
		} catch (err) {
			console.error("[sing] search failed:", err && err.message ? err.message : err);
			react(api, "❌", event.messageID);
			try { await api.sendMessage({ body: "❌ Search korte somossa hoyeche, abar try koro!" }, event.threadID, event.messageID); } catch (_) {}
			return;
		}
		if (!results.length) {
			react(api, "❌", event.messageID);
			try { await api.sendMessage({ body: `❌ "${query}" er kono result pai nai. Onno keyword try koro!` }, event.threadID, event.messageID); } catch (_) {}
			return;
		}

		let imageBuffer;
		try {
			imageBuffer = await drawResultsCanvas(query, results);
		} catch (err) {
			console.error("[sing] canvas failed:", err && err.message ? err.message : err);
			imageBuffer = null;
		}

		const listText = results.map((v, i) => `${i + 1}. ${v.title} (${v.durationText || formatDuration(v.duration)})`).join("\n");
		const caption = `🎵 SING SEARCH — "${query}"\nReply with number (1-${results.length}) to download MP3`;

		const register = (info) => {
			const mid = info && info.messageID;
			if (mid && global.GoatBot && global.GoatBot.onReply) {
				global.GoatBot.onReply.set(mid, {
					commandName: "sing",
					messageID: mid,
					author: event.senderID,
					results: results.map(v => ({ id: v.id, title: v.title, channel: v.channel, duration: v.duration, durationText: v.durationText, url: v.url }))
				});
			}
		};

		ensureDir(CACHE_ROOT);
		const imgPath = path.join(CACHE_ROOT, `sing_results_${Date.now()}.png`);
		if (imageBuffer) {
			try {
				fs.writeFileSync(imgPath, imageBuffer);
				const imageStream = fs.createReadStream(imgPath);
				// A delayed/failed upload must never turn a lazy stream open
				// into an unhandled ENOENT that crashes the bot process.
				imageStream.on("error", () => {});
				await api.sendMessage(
					{ body: caption, attachment: imageStream },
					event.threadID,
					(err, info) => {
						if (!err) register(info);
						setTimeout(() => {
							try { if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath); } catch (_) {}
						}, 15000).unref?.();
					},
					event.messageID
				);
			} catch (err) {
				console.error("[sing] send results failed:", err && err.message ? err.message : err);
				try { await api.sendMessage({ body: caption + "\n\n" + listText }, event.threadID, event.messageID); } catch (_) {}
			}
		} else {
			try { await api.sendMessage({ body: caption + "\n\n" + listText }, event.threadID, event.messageID); } catch (_) {}
		}
		react(api, "✅", event.messageID);
	},

	onReply: async function ({ api, event, Reply }) {
		if (!Reply || String(event.senderID) !== String(Reply.author)) return;
		const results = Array.isArray(Reply.results) ? Reply.results : [];
		const match = String(event.body || "").match(/\d+/);
		const num = match ? parseInt(match[0], 10) : NaN;
		if (!Number.isFinite(num) || num < 1 || num > results.length) {
			try { await api.sendMessage({ body: `⚠️ Sothik number dao (1-${results.length}).` }, event.threadID, event.messageID); } catch (_) {}
			return; // keep the session alive for a retry
		}
		const selected = results[num - 1];
		// The canvas poster is single-use: as soon as a valid number is
		// picked, unsend it right away (it is the bot's own message, so
		// unsend works). The user's number reply itself can NOT be
		// unsent by the bot ("Only the sender can unsend this
		// message", 5200002), so never attempt that — it only spams
		// ERROR logs. Callback form keeps any poster-unsend failure
		// out of the log too.
		try { if (typeof api.unsendMessage === "function" && Reply.messageID) api.unsendMessage(Reply.messageID, () => {}); } catch (_) {}
		const ok = await deliverAudio(api, event, selected);
		if (ok && global.GoatBot && global.GoatBot.onReply && Reply.messageID)
			global.GoatBot.onReply.delete(Reply.messageID);
	}
};
