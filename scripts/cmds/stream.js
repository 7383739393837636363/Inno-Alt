"use strict";

const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const { spawn } = require("child_process");

const SUPPORTED_FORMATS = ["jpg", "jpeg", "png", "gif", "mp4", "mp3"];
const MAX_FILE_BYTES = 35 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20000;
const FFMPEG_TIMEOUT_MS = 30000;

// Facebook reactions are fire-and-forget. A dead callback or socket error must
// never become an uncaught exception (that used to kill the whole bot).
function react(api, emoji, messageID) {
	try {
		const result = api && typeof api.setMessageReaction === "function"
			? api.setMessageReaction(emoji, messageID, () => {}, true)
			: null;
		if (result && typeof result.catch === "function") result.catch(() => {});
	}
	catch (error) {
		console.error("Stream reaction skipped:", error && error.message ? error.message : error);
	}
}

let ffmpegChecked = false;
let ffmpegBinary = null;

// Resolve ffmpeg in order: system PATH (Termux `pkg install ffmpeg`,
// Docker apt), then the ffmpeg-static npm binary (Render/Railway/Replit
// Linux), then a locally cached binary. On Termux ffmpeg-static returns
// null (no Android build), so the system binary is the one that matters.
async function getFFmpegBinary() {
	if (ffmpegChecked) return ffmpegBinary;
	ffmpegChecked = true;
	const candidates = ["ffmpeg"];
	try {
		const staticPath = require("ffmpeg-static");
		if (staticPath) candidates.push(staticPath);
	} catch (e) { /* optional */ }
	candidates.push(path.join(__dirname, "cache", "bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"));
	for (const bin of candidates) {
		const ok = await new Promise((resolve) => {
			try {
				const proc = spawn(bin, ["-version"], { stdio: "ignore" });
				proc.on("error", () => resolve(false));
				proc.on("close", (code) => resolve(code === 0));
			} catch (e) { resolve(false); }
		});
		if (ok) {
			ffmpegBinary = bin;
			break;
		}
	}
	return ffmpegBinary;
}

async function hasFFmpeg() {
	return !!(await getFFmpegBinary());
}

async function runFFmpeg(args, timeoutMs = FFMPEG_TIMEOUT_MS) {
	const ffmpegBinary = await getFFmpegBinary();
	if (!ffmpegBinary) throw new Error("FFmpeg not found on this server");
	return new Promise((resolve, reject) => {
		const proc = spawn(ffmpegBinary, args, {
			stdio: ["ignore", "ignore", "pipe"]
		});

		let stderr = "";
		let settled = false;

		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				proc.kill("SIGKILL");
				reject(new Error("FFmpeg processing timed out"));
			}
		}, timeoutMs);

		if (proc.stderr) proc.stderr.on("data", (chunk) => {
			if (stderr.length < 4000) {
				stderr += chunk.toString();
			}
		});

		proc.on("error", (err) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				reject(err);
			}
		});

		proc.on("close", (code) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				if (code === 0) {
					resolve();
				} else {
					reject(new Error(stderr.trim().split("\n").pop() || `FFmpeg exited with code ${code}`));
				}
			}
		});
	});
}

function buildFFmpegArgs(inputPath, outputPath, format) {
	if (format === "jpg" || format === "jpeg") {
		return ["-y", "-i", inputPath, "-frames:v", "1", "-q:v", "3", outputPath];
	}
	if (format === "png") {
		return ["-y", "-i", inputPath, "-frames:v", "1", "-compression_level", "6", outputPath];
	}
	if (format === "gif") {
		return [
			"-y",
			"-i",
			inputPath,
			"-vf",
			"fps=12,scale=480:-1:flags=lanczos",
			"-loop",
			"0",
			outputPath
		];
	}
	if (format === "mp3") {
		return ["-y", "-i", inputPath, "-vn", "-ac", "1", "-ar", "44100", "-b:a", "128k", outputPath];
	}
	return [
		"-y",
		"-i",
		inputPath,
		"-c:v",
		"libx264",
		"-preset",
		"veryfast",
		"-crf",
		"26",
		"-maxrate",
		"1500k",
		"-bufsize",
		"3000k",
		"-vf",
		"scale='min(1280,iw)':-2",
		"-c:a",
		"aac",
		"-b:a",
		"128k",
		"-movflags",
		"+faststart",
		outputPath
	];
}

module.exports = {
	config: {
		name: "stream",
		version: "1.1.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 5,
		role: 0,
		description: {
			en: "Lightweight media converter and streamer (jpg, png, gif, mp4, mp3)"
		},
		category: "media",
		guide: {
			en: "   {pn} <format> (Reply to any video/gif/sticker/image)\n   Example: {pn} jpg\n   Example: {pn} gif\n   Example: {pn} mp3\n   Example: {pn} mp4"
		}
	},

	onStart: async ({ api, event, args, message, prefix }) => {
		const { messageReply, attachments, messageID } = event;
		const p = prefix || (global.GoatBot && global.GoatBot.config && global.GoatBot.config.prefix) || "";

		let targetFormat = (args[0] || "").toLowerCase().replace(/^\./, "");
		if (!targetFormat) {
			return message.reply({ body: `⚠️ | Format din! Example: ${p}stream jpg, ${p}stream gif, ${p}stream mp3, ${p}stream mp4` });
		}
		if (targetFormat === "jpeg") targetFormat = "jpg";

		if (!SUPPORTED_FORMATS.includes(targetFormat)) {
			return message.reply({ body: `⚠️ | Unsupported format "${targetFormat}". Use: jpg, png, gif, mp4, mp3` });
		}

		let targetAttachment = null;
		if (messageReply && Array.isArray(messageReply.attachments) && messageReply.attachments.length > 0) {
			targetAttachment = messageReply.attachments[0];
		} else if (Array.isArray(attachments) && attachments.length > 0) {
			targetAttachment = attachments[0];
		}

		if (!targetAttachment || !targetAttachment.url) {
			return message.reply({ body: "⚠️ | Kono video, gif, sticker ba photo te reply kore command ti use korun!" });
		}

		react(api, "🛜", messageID);

		const cacheDir = path.join(__dirname, "cache");
		const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		const rawPath = path.join(cacheDir, `in_${stamp}`);
		const outPath = path.join(cacheDir, `out_${stamp}.${targetFormat}`);

		try {
			await fs.ensureDir(cacheDir);

			const response = await axios({
				method: "GET",
				url: targetAttachment.url,
				responseType: "stream",
				timeout: REQUEST_TIMEOUT_MS,
				maxContentLength: MAX_FILE_BYTES,
				maxBodyLength: MAX_FILE_BYTES
			});

			const contentLength = Number(response.headers["content-length"] || 0);
			if (contentLength > MAX_FILE_BYTES) {
				response.data.destroy();
				throw new Error("File size exceeds 35MB limit");
			}

			let downloadedBytes = 0;
			let tooLarge = false;
			const writer = fs.createWriteStream(rawPath);

			response.data.on("data", (chunk) => {
				downloadedBytes += chunk.length;
				if (downloadedBytes > MAX_FILE_BYTES && !tooLarge) {
					tooLarge = true;
					response.data.destroy();
					writer.destroy();
				}
			});

			response.data.pipe(writer);

			await new Promise((resolve, reject) => {
				let settled = false;
				const done = (err) => {
					if (settled) return;
					settled = true;
					if (err) reject(err);
					else resolve();
				};
				writer.on("finish", () => done());
				// "close" also fires after destroy(); without this the promise
				// hangs forever when the size guard trips.
				writer.on("close", () => {
					if (!writer.writableFinished) done(tooLarge
						? new Error("File size exceeds 35MB limit")
						: new Error("Download interrupted"));
				});
				writer.on("error", done);
				response.data.on("error", done);
			});

			if (tooLarge || downloadedBytes > MAX_FILE_BYTES) {
				throw new Error("File size exceeds 35MB limit");
			}

			let sendPath = rawPath;
			const ffmpegAvailable = await hasFFmpeg();

			if (ffmpegAvailable) {
				await runFFmpeg(buildFFmpegArgs(rawPath, outPath, targetFormat));
				if (await fs.pathExists(outPath)) {
					sendPath = outPath;
				}
			} else {
				// Never silently send the raw file mislabeled as the target
				// format — that looks exactly like "the command is broken".
				throw new Error("FFmpeg ei server e nai, tai conversion hobe na. Termux e `pkg install ffmpeg` lagbe; cloud e ffmpeg-static auto use hobe.");
			}

			const stat = await fs.stat(sendPath);
			if (stat.size <= 0 || stat.size > MAX_FILE_BYTES) {
				throw new Error("Output file is empty or too large");
			}

			react(api, "🦢", messageID);

			await message.reply({
				body: `🐇 | Stream ready (.${targetFormat})`,
				attachment: fs.createReadStream(sendPath)
			});

			react(api, "🫈", messageID);
		} catch (error) {
			console.error("Stream Command Error:", error && error.message ? error.message : error);
			react(api, "❌", messageID);
			try {
				return await message.reply({ body: `❌ | Stream process korte somossha hoyeche: ${error && error.message ? error.message : error}` });
			}
			catch (replyError) {
				console.error("Stream reply failed:", replyError && replyError.message ? replyError.message : replyError);
			}
		} finally {
			await fs.remove(rawPath).catch(() => {});
			if (outPath !== rawPath) {
				await fs.remove(outPath).catch(() => {});
			}
		}
	}
};
