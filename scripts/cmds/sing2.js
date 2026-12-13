const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { resolveFfmpeg } = require("../../pinVideo.js");

const execFileAsync = promisify(execFile);
const API_BASE = "https://0x-mr-king-api-server-i73g.vercel.app";
const MAX_SIZE = 25 * 1024 * 1024; // Messenger attachment limit
const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const HTTP = { timeout: 30000, headers: { "User-Agent": CHROME_UA } };
const DL_CONCURRENCY = 8;
const MAX_RESULTS = 10;

const react = (api, event, emoji) => {
	try {
		if (api && typeof api.setMessageReaction === "function")
			api.setMessageReaction(emoji, event.messageID, () => {}, true);
	} catch (_) {}
};

const why = (err) =>
	err?.response ? `HTTP ${err.response.status}` : (err?.code === "ECONNABORTED" ? "timeout" : (err?.code || err?.message || "unknown"));

function releaseRaw(song) {
	return song?.release_date || song?.releaseDate || song?.release_year || song?.year || "";
}

function dateValue(song) {
	const s = String(releaseRaw(song));
	const full = s.match(/(19|20)\d{2}-\d{2}-\d{2}/);
	if (full) return Number(full[0].replace(/-/g, ""));
	const year = s.match(/(19|20)\d{2}/);
	return year ? Number(year[0]) * 10000 : 0;
}

function yearLabel(song) {
	const found = String(releaseRaw(song)).match(/(19|20)\d{2}(-\d{2}-\d{2})?/);
	return found ? found[0] : "";
}

function clip(text, max) {
	const s = String(text || "");
	return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

async function mapLimit(items, limit, fn) {
	const out = new Array(items.length);
	let i = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (i < items.length) {
			const idx = i++;
			out[idx] = await fn(items[idx], idx);
		}
	});
	await Promise.all(workers);
	return out;
}

async function downloadSegments(segments, outPath) {
	await fs.ensureDir(path.dirname(outPath));
	const urls = segments.map((s) => s?.url || s).filter(Boolean);
	if (!urls.length) throw new Error("No stream segments found");

	const buffers = await mapLimit(urls, DL_CONCURRENCY, async (url) => {
		const res = await axios.get(url, {
			...HTTP,
			timeout: 60000,
			responseType: "arraybuffer",
			maxContentLength: MAX_SIZE,
			maxBodyLength: MAX_SIZE
		});
		return Buffer.from(res.data);
	});

	let total = 0;
	for (const b of buffers) {
		total += b.length;
		if (total > MAX_SIZE) throw new Error("Audio file too large (25MB+)");
	}

	await fs.writeFile(outPath, Buffer.concat(buffers));
	const stat = await fs.stat(outPath).catch(() => null);
	if (!stat || !stat.size) throw new Error("Downloaded audio is empty");
	return { size: stat.size };
}

async function toMp3IfPossible(inputPath) {
	const mp3Path = inputPath.replace(/\.[^.]+$/, ".mp3");
	if (mp3Path === inputPath) return inputPath;
	try {
		await execFileAsync(
			resolveFfmpeg(),
			["-y", "-loglevel", "error", "-i", inputPath, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", mp3Path],
			{ timeout: 90000, maxBuffer: 1024 * 1024 }
		);
		const stat = await fs.stat(mp3Path).catch(() => null);
		if (stat?.size) {
			await fs.remove(inputPath).catch(() => {});
			return mp3Path;
		}
	} catch (_) {
		await fs.remove(mp3Path).catch(() => {});
	}
	return inputPath;
}

async function convertHlsToMp3(hlsUrl, outPath) {
	await fs.ensureDir(path.dirname(outPath));
	// Per-segment URLs are signed for a different path and can 403. The HLS
	// master playlist works, so ffmpeg reads it directly into a real MP3.
	await execFileAsync(
		resolveFfmpeg(),
		["-y", "-hide_banner", "-loglevel", "error", "-i", hlsUrl, "-vn", "-c:a", "libmp3lame", "-b:a", "128k", outPath],
		{ timeout: 180000, maxBuffer: 4 * 1024 * 1024 }
	);
	const stat = await fs.stat(outPath).catch(() => null);
	if (!stat || !stat.size) throw new Error("Converted audio is empty");
	if (stat.size > MAX_SIZE) throw new Error("Audio file too large (25MB+)");
	return { size: stat.size };
}

async function searchSongs(query, latest) {
	const params = { query, limit: MAX_RESULTS };
	if (latest) params.sort = "latest";
	let res = await axios.get(`${API_BASE}/api/gaana`, { ...HTTP, params });
	let results = res?.data?.data?.results || [];
	if (!results.length && !/\bsong\b/i.test(query)) {
		res = await axios.get(`${API_BASE}/api/gaana`, {
			...HTTP,
			params: { ...params, query: `${query} song` }
		});
		results = res?.data?.data?.results || [];
	}
	if (latest && results.length) {
		results = [...results].sort((a, b) => dateValue(b) - dateValue(a));
	}
	return results;
}

async function sendSong({ message, api, event, song, query }) {
	let filePath;
	try {
		const trackId = song?.track_id;
		if (!trackId) return message.reply("❌ | Gaana result missing track_id.");

		const streamRes = await axios.get(`${API_BASE}/api/gaana`, {
			...HTTP,
			params: { track_id: trackId, quality: "high" }
		});
		const stream = streamRes?.data?.data;
		if (!streamRes?.data?.success || (!stream?.hls_url && !stream?.segments?.length)) {
			return message.reply("❌ | Could not get Gaana stream for this song.");
		}

		filePath = path.join(__dirname, "cache", `sing2_${trackId}_${Date.now()}.mp3`);
		let ready = false;
		if (stream.hls_url) {
			try {
				await convertHlsToMp3(stream.hls_url, filePath);
				ready = true;
			} catch (hlsErr) {
				console.error("[sing2] HLS convert failed, trying segments:", why(hlsErr));
				await fs.remove(filePath).catch(() => {});
			}
		}
		if (!ready) {
			const isFmp4 = ["m4a", "mp4", "m4s"].includes(stream.format);
			const ext = isFmp4 ? "m4a" : "ts";
			const segments = [...(stream.segments || [])];
			if (isFmp4 && stream.init_url && !segments.some(s => (s?.url || s) === stream.init_url))
				segments.unshift({ url: stream.init_url });
			filePath = path.join(__dirname, "cache", `sing2_${trackId}_${Date.now()}.${ext}`);
			await downloadSegments(segments, filePath);
			filePath = await toMp3IfPossible(filePath);
		}

		react(api, event, "✅️");
		const year = yearLabel(song);
		const caption =
			`🎵 𝐆𝐀𝐀𝐍𝐀 𝐒𝐎𝐍𝐆\n` +
			`📌 𝐓𝐢𝐭𝐥𝐞: ${song.title || query}\n` +
			`🎤 𝐀𝐫𝐭𝐢𝐬𝐭: ${song.artists || "Unknown"}\n` +
			`💿 𝐀𝐥𝐛𝐮𝐦: ${song.album || "Unknown"}\n` +
			(year ? `📅 𝐘𝐞𝐚𝐫: ${year}\n` : "") +
			`🎚 𝐐𝐮𝐚𝐥𝐢𝐭𝐲: ${stream.quality || "high"} (${stream.bit_rate || "?"}kbps)\n\n` +
			`╭─────────────────────────────────⬣\n│ Made by Saan and Mahuya Adhikari\n╰─────────────────────────────────⬣`;

		const file = filePath;
		return message.reply({
			body: caption,
			attachment: fs.createReadStream(file)
		}, () => fs.remove(file).catch(() => {}));
	} catch (err) {
		console.error("[sing2] failed:", why(err), err?.message);
		if (filePath) fs.remove(filePath).catch(() => {});
		react(api, event, "❌️");
		const tooBig = /too large|25MB|maxContentLength|max content length/i.test(err?.message || "");
		if (tooBig) return message.reply("❌ | Audio file ta onek boro (25MB er beshi), onno gan try koro!");
		return message.reply(`❌ | Gaana theke gan ante somossa hoyeche, abar chesta koro! (${why(err)})`);
	}
}

module.exports = {
	config: {
		name: "sing2",
		aliases: ["gaana", "gsing"],
		version: "2.2.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 15,
		role: 0,
		shortDescription: "Search Gaana songs and pick one from a list",
		category: "music",
		guide: { en: "{p}sing2 <song name>  |  {p}sing2 latest <song name>\nReply with a number to pick a song." }
	},

	onStart: async function ({ message, args, api, event, commandName }) {
		let query = args.join(" ").trim();
		const latest = /^latest\b/i.test(query);
		if (latest) query = query.replace(/^latest\b/i, "").trim();

		if (!query) {
			const prefix = global.GoatBot?.config?.prefix || "/";
			return message.reply(
				`❌ | Song name daw.\n\nExample:\n${prefix}sing2 Kalyani song\n${prefix}sing2 latest Kalyani song\n\nTarpor reply diye number select koro.`
			);
		}

		react(api, event, "⌛️");
		try {
			const results = await searchSongs(query, latest);
			if (!results.length) {
				react(api, event, "❌️");
				return message.reply(`❌ | Gaana-te "${query}" er kono result pawa jayni. Onno name try koro.`);
			}

			const shown = results.slice(0, MAX_RESULTS);
			if (shown.length === 1) return sendSong({ message, api, event, song: shown[0], query });

			const lines = shown.map((s, i) => {
				const year = yearLabel(s);
				return `${i + 1}. ${clip(s.title, 52)}\n   🎤 ${clip(s.artists || "Unknown", 44)}${year ? `  • ${year}` : ""}`;
			});
			const body =
				`🎵 𝐆𝐀𝐀𝐍𝐀 𝐒𝐄𝐀𝐑𝐂𝐇 ${latest ? "(𝐋𝐀𝐓𝐄𝐒𝐓)" : ""}\n` +
				`🔎 ${clip(query, 60)}  •  ${shown.length} result\n` +
				`━━━━━━━━━━━━━━━━━━━━━━\n` +
				lines.join("\n") +
				`\n━━━━━━━━━━━━━━━━━━━━━━\n` +
				`👉 Reply with a number (1-${shown.length}) to download.`;

			message.reply({ body }, (err, info) => {
				if (err || !info?.messageID) return;
				const replyData = {
					commandName,
					messageID: info.messageID,
					author: event.senderID,
					results: shown,
					query,
					latest
				};
				if (global.GoatBot?.onReply) global.GoatBot.onReply.set(info.messageID, replyData);
				else if (global.client?.handleReply) global.client.handleReply.push({ ...replyData, name: commandName });
			});
		} catch (err) {
			console.error("[sing2] search failed:", why(err), err?.message);
			react(api, event, "❌️");
			return message.reply(`❌ | Search cholte somossa hoyeche. (${why(err)})`);
		}
	},

	onReply: async function ({ message, api, event, Reply, handleReply }) {
		const data = Reply || handleReply || {};
		const { author, results = [], messageID, query } = data;
		if (author && event.senderID !== author)
			return message.reply("❌ | Ei list tumi chao ni, nije search koro.");

		const choice = parseInt(String(event.body || "").trim(), 10);
		if (!Number.isInteger(choice) || choice < 1 || choice > results.length)
			return message.reply(`❌ | 1-${results.length} er moddhe ekta number reply koro.`);

		try { if (messageID) api.unsendMessage(messageID); } catch (_) {}
		react(api, event, "⌛️");
		return sendSong({ message, api, event, song: results[choice - 1], query });
	}
};
