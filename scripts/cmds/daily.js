"use strict";

const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");
const moment = require("moment-timezone");

const DAILY_REWARD = { coin: 5000, exp: 300 };
const DAY_KEY_FORMAT = "DD/MM/YYYY";

const BOLD_MAP = (() => {
	const map = {};
	const plain = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789");
	const glyphs = Array.from("𝐀𝐁𝐂𝐃𝐄𝐅𝐆𝐇𝐈𝐉𝐊𝐋𝐌𝐍𝐎𝐏𝐐𝐑𝐒𝐓𝐔𝐕𝐖𝐗𝐘𝐙𝐚𝐛𝐜𝐝𝐞𝐟𝐠𝐡𝐢𝐣𝐤𝐥𝐦𝐧𝐨𝐩𝐪𝐫𝐬𝐭𝐮𝐯𝐰𝐱𝐲𝐳𝟎𝟏𝟐𝟑𝟒𝟓𝟔𝟕𝟖𝟗");
	for (let i = 0; i < plain.length; i++) map[plain[i]] = glyphs[i];
	return map;
})();

function bold(text) {
	return Array.from(String(text == null ? "" : text)).map(c => BOLD_MAP[c] || c).join("");
}

// ---- Premium card typography (same font stack as rank.js) ----
let FONTS_READY = false;
function ensureFonts(Canvas) {
	if (FONTS_READY) return;
	FONTS_READY = true;
	const fontDir = path.join(__dirname, "assets", "font");
	const list = [
		["HindSiliguri-Regular.ttf", "HindSiliguri"],
		["BeVietnamPro-Bold.ttf", "BeVietnamPro-Bold"],
		["BeVietnamPro-SemiBold.ttf", "BeVietnamPro-SemiBold"],
		["BeVietnamPro-Regular.ttf", "BeVietnamPro-Regular"]
	];
	for (const [file, family] of list) {
		try {
			const filePath = path.join(fontDir, file);
			if (typeof Canvas.registerFont === "function")
				Canvas.registerFont(filePath, { family });
			else if (Canvas.GlobalFonts && typeof Canvas.GlobalFonts.registerFromPath === "function")
				Canvas.GlobalFonts.registerFromPath(filePath, family);
		}
		catch (e) { /* fall back to Arial */ }
	}
}

function font(size, weight = "700", family = "BeVietnamPro-Bold") {
	return `${weight} ${size}px "${family}", "HindSiliguri", "BeVietnamPro-Regular", Arial, sans-serif`;
}

function toGraphemes(text) {
	try {
		if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function")
			return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), item => item.segment);
	}
	catch (e) { /* fall through */ }
	return Array.from(text);
}

// Truncate without splitting emoji, surrogate pairs, or Bengali clusters.
function fitText(ctx, value, maxWidth) {
	const text = String(value == null ? "" : value).trim();
	if (!text) return "";
	if (ctx.measureText(text).width <= maxWidth) return text;
	const chars = toGraphemes(text);
	const suffix = "…";
	let low = 0;
	let high = chars.length;
	let best = "";
	while (low <= high) {
		const mid = (low + high) >> 1;
		const candidate = chars.slice(0, mid).join("");
		if (ctx.measureText(candidate + suffix).width <= maxWidth) {
			best = candidate;
			low = mid + 1;
		}
		else {
			high = mid - 1;
		}
	}
	return (best.trim() || chars[0] || "") + suffix;
}

// Full clear total is computed from TASKS below. Rewards are split by effort:
// 200 messages is the biggest grind, then the slot / dice marathons, then games.
const TASKS = [
	{ key: "slot", title: "Play Slot", detail: "Play slot 40 times", target: 40, reward: 2500000, match: n => n === "slot" },
	{ key: "dice", title: "Play Dice", detail: "Play dice 30 times", target: 30, reward: 2000000, match: n => n === "dice" || n === "roll" },
	{ key: "tictactoe", title: "Tic-Tac-Toe", detail: "Play tictactoe 10 times", target: 10, reward: 1000000, match: n => n === "tictactoe" },
	{ key: "msg200", title: "Msg 200 Times", detail: "Msg 200 times", target: 200, reward: 4000000, message: true },
	{ key: "animequiz", title: "Anime Quiz", detail: "Play animequiz 5 times", target: 5, reward: 600000, match: n => n === "animequiz" },
	{ key: "pair", title: "Use Pair Cmds", detail: "Use any pair command", target: 1, reward: 1000000, match: n => /^pair/.test(n) },
	{ key: "word", title: "Word Puzzle", detail: "Play word 20 times", target: 20, reward: 1000000, match: n => ["word", "wordle", "unscramble"].includes(n) },
	{ key: "math", title: "Math Duel", detail: "Play math 10 times", target: 10, reward: 800000, match: n => n === "math" },
	{ key: "wbquiz", title: "Weeb Quiz", detail: "Play wbquiz 10 times", target: 10, reward: 800000, match: n => n === "wbquiz" },
	{ key: "flagquiz", title: "Flag Quiz", detail: "Play flagquiz 10 times", target: 10, reward: 800000, match: n => n === "flagquiz" },
	{ key: "narutoquiz", title: "Naruto Quiz", detail: "Play narutoquiz 5 times", target: 5, reward: 600000, match: n => n === "narutoquiz" },
	{ key: "guessnumber", title: "Guess Number", detail: "Play guessnumber 10 times", target: 10, reward: 500000, match: n => n === "guessnumber" },
	{ key: "funksong", title: "Funk Song", detail: "Use funksong 5 times", target: 5, reward: 600000, match: n => n === "funksong" },
	{ key: "quiz", title: "Quiz", detail: "Play quiz 5 times", target: 5, reward: 500000, match: n => n === "quiz" },
	{ key: "sing", title: "Sing Song", detail: "Use sing 5 times", target: 5, reward: 600000, match: n => n === "sing" },
	{ key: "meme", title: "Meme", detail: "Use meme 5 times", target: 5, reward: 400000, match: n => n === "meme" }
];

const FULL_CLEAR_REWARD = TASKS.reduce((sum, task) => sum + task.reward, 0);

const TASK_ICONS = { slot: "7", dice: "D", tictactoe: "X", guessnumber: "?", word: "W", math: "+", wbquiz: "B", flagquiz: "F", narutoquiz: "N", animequiz: "A", quiz: "Q", pair: "P", msg200: "#", funksong: "♪", sing: "S", meme: "M" };

const TASK_CAPTION = bold("Here is your daily task bby"); //[span_9](start_span)[span_9](end_span)

function dayKey() {
	return moment.tz("Asia/Dhaka").format(DAY_KEY_FORMAT); //[span_10](start_span)[span_10](end_span)
}

function safePrefix(prefix) {
	return String(prefix || (global.GoatBot && global.GoatBot.config && global.GoatBot.config.prefix) || "("); //[span_11](start_span)[span_11](end_span)
}

function moneyText(n) {
	if (global.utils && typeof global.utils.formatCompact === "function")
		return global.utils.formatCompact(n); //[span_12](start_span)[span_12](end_span)
	const v = Number(n) || 0; //[span_13](start_span)[span_13](end_span)
	if (v >= 1e12) return (v / 1e12).toFixed(2) + "T"; // extra guard
	if (v >= 1e9) return (v / 1e9).toFixed(2) + "B"; // extra guard
	if (v >= 1e6) return (v / 1e6).toFixed(2) + "M"; // extra guard
	if (v >= 1e3) return (v / 1e3).toFixed(2) + "K"; // extra guard
	return String(Math.round(v)); //[span_14](start_span)[span_14](end_span)
}

function ensureState(user) {
	if (!user.data || typeof user.data !== "object") user.data = {}; //[span_15](start_span)[span_15](end_span)
	const key = dayKey(); //[span_16](start_span)[span_16](end_span)
	let s = user.data.daily; //[span_17](start_span)[span_17](end_span)
	if (!s || s.day !== key) s = { day: key, progress: {}, claimed: {} }; //[span_18](start_span)[span_18](end_span)
	if (!s.progress || typeof s.progress !== "object") s.progress = {}; //[span_19](start_span)[span_19](end_span)
	if (!s.claimed || typeof s.claimed !== "object") s.claimed = {}; //[span_20](start_span)[span_20](end_span)
	user.data.daily = s; //[span_21](start_span)[span_21](end_span)
	return s; //[span_22](start_span)[span_22](end_span)
}

const writeLocks = new Map();
function withLock(id, worker) {
	const prev = writeLocks.get(id) || Promise.resolve(); //[span_23](start_span)[span_23](end_span)
	const next = prev.catch(() => {}).then(worker); //[span_24](start_span)[span_24](end_span)
	writeLocks.set(id, next); //[span_25](start_span)[span_25](end_span)
	next.then(() => { if (writeLocks.get(id) === next) writeLocks.delete(id); }).catch(() => {}); //[span_26](start_span)[span_26](end_span)
	return next; //[span_27](start_span)[span_27](end_span)
}

let usersDataRef = null;
function store(provided) {
	if (provided && typeof provided.get === "function") return provided;
	if (global.dailyUsersData && typeof global.dailyUsersData.get === "function") return global.dailyUsersData; //[span_28](start_span)[span_28](end_span)
	if (global.db && global.db.usersData && typeof global.db.usersData.get === "function") return global.db.usersData; //[span_29](start_span)[span_29](end_span)
	return usersDataRef; //[span_30](start_span)[span_30](end_span)
}

function bump(userID, keys, providedUsersData) {
	const usersData = store(providedUsersData); //[span_31](start_span)[span_31](end_span)
	if (providedUsersData && typeof providedUsersData.get === "function") global.dailyUsersData = providedUsersData;
	if (!usersData || typeof usersData.get !== "function" || !keys.length) return; //[span_32](start_span)[span_32](end_span)
	withLock(String(userID), async () => { //[span_33](start_span)[span_33](end_span)
		const user = await usersData.get(userID); //[span_34](start_span)[span_34](end_span)
		if (!user) return; //[span_35](start_span)[span_35](end_span)
		const state = ensureState(user); //[span_36](start_span)[span_36](end_span)
		let changed = false; //[span_37](start_span)[span_37](end_span)
		for (const t of TASKS) { //[span_38](start_span)[span_38](end_span)
			if (!keys.includes(t.key)) continue; //[span_39](start_span)[span_39](end_span)
			const current = Number(state.progress[t.key] || 0); //[span_40](start_span)[span_40](end_span)
			if (current >= t.target) continue; //[span_41](start_span)[span_41](end_span)
			state.progress[t.key] = current + 1; //[span_42](start_span)[span_42](end_span)
			changed = true; //[span_43](start_span)[span_43](end_span)
		}
		if (changed) await usersData.set(userID, user.data.daily, "data.daily"); //[span_44](start_span)[span_44](end_span)
	}).catch(err => console.error("[DAILY_TRACKER] save failed:", err && err.message ? err.message : err)); //[span_45](start_span)[span_45](end_span)
}

if (!global.__mahuyaDailyTaskTracker) {
	global.__mahuyaDailyTaskTracker = true; //[span_46](start_span)[span_46](end_span)
	global.dailyTaskTracker = function (userID, commandName, usersData) { //[span_47](start_span)[span_47](end_span)
		try {
			const name = String(commandName || "").toLowerCase(); //[span_48](start_span)[span_48](end_span)
			if (!name) return; //[span_49](start_span)[span_49](end_span)
			const keys = TASKS.filter(t => typeof t.match === "function" && t.match(name)).map(t => t.key); //[span_50](start_span)[span_50](end_span)
			if (keys.length) bump(userID, keys, usersData); //[span_51](start_span)[span_51](end_span)
		} catch (e) { console.error("[DAILY_TRACKER] task match failed:", e && e.message ? e.message : e); } //[span_52](start_span)[span_52](end_span)
	};
	global.dailyMessageTracker = function (userID, usersData) { //[span_53](start_span)[span_53](end_span)
		try { bump(userID, TASKS.filter(t => t.message).map(t => t.key), usersData); } //[span_54](start_span)[span_54](end_span)
		catch (e) { console.error("[DAILY_TRACKER] message match failed:", e && e.message ? e.message : e); } //[span_55](start_span)[span_55](end_span)
	};
}

async function fetchBuffer(url, timeout) {
	const r = await axios.get(url, { responseType: "arraybuffer", timeout: timeout || 12000 }); //[span_56](start_span)[span_56](end_span)
	const buf = Buffer.from(r.data); //[span_57](start_span)[span_57](end_span)
	const contentType = String(r.headers?.["content-type"] || "").toLowerCase(); // extra guard
	const isImageType = contentType.startsWith("image/"); // extra guard
	const isJPEG = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff; // extra guard
	const isPNG = buf.length > 8 && buf.subarray(1, 4).toString() === "PNG"; // extra guard
	if (!isImageType && !isJPEG && !isPNG) throw new Error("Not an image response: " + contentType); // extra guard
	return buf;
}

async function getAvatarBuffer(usersData, uid) {
	const urls = []; //[span_63](start_span)[span_63](end_span)
	try {
		if (usersData && typeof usersData.getAvatarUrl === "function") { //[span_64](start_span)[span_64](end_span)
			const u = await usersData.getAvatarUrl(uid); //[span_65](start_span)[span_65](end_span)
			if (u) urls.push(u); //[span_66](start_span)[span_66](end_span)
		}
	} catch (e) { } //[span_67](start_span)[span_67](end_span)
	urls.push(`https://graph.facebook.com/${uid}/picture?width=512&height=512&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`); //[span_68](start_span)[span_68](end_span)
	for (const u of urls) { //[span_69](start_span)[span_69](end_span)
		try { return await fetchBuffer(u, 10000); } //[span_70](start_span)[span_70](end_span)
		catch (e) { } //[span_71](start_span)[span_71](end_span)
	}
	return null; //[span_72](start_span)[span_72](end_span)
}

function drawGlow(ctx, x, y, radius, color) {
	const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
	g.addColorStop(0, color);
	g.addColorStop(1, "rgba(0,0,0,0)");
	ctx.fillStyle = g;
	ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function rr(ctx, x, y, w, h, r) {
	r = Math.min(r, w / 2, h / 2); //[span_73](start_span)[span_73](end_span)
	ctx.beginPath(); //[span_74](start_span)[span_74](end_span)
	ctx.moveTo(x + r, y); //[span_75](start_span)[span_75](end_span)
	ctx.arcTo(x + w, y, x + w, y + h, r); //[span_76](start_span)[span_76](end_span)
	ctx.arcTo(x + w, y + h, x, y + h, r); //[span_77](start_span)[span_77](end_span)
	ctx.arcTo(x, y + h, x, y, r); //[span_78](start_span)[span_78](end_span)
	ctx.arcTo(x, y, x + w, y, r); //[span_79](start_span)[span_79](end_span)
	ctx.closePath(); //[span_80](start_span)[span_80](end_span)
}

function pad2(n) {
	return String(n).padStart(2, "0");
}

function drawStatBox(ctx, x, y, width, height, label, value, accent) {
	const fill = ctx.createLinearGradient(x, y, x + width, y + height);
	fill.addColorStop(0, "rgba(255,255,255,0.060)");
	fill.addColorStop(1, "rgba(255,255,255,0.014)");
	rr(ctx, x, y, width, height, 14);
	ctx.fillStyle = fill;
	ctx.fill();
	rr(ctx, x, y, width, height, 14);
	ctx.strokeStyle = "rgba(148,190,255,0.15)";
	ctx.lineWidth = 1;
	ctx.stroke();

	ctx.textAlign = "left";
	ctx.font = font(11, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "rgba(190,215,245,0.70)";
	ctx.fillText(label, x + 14, y + 24);

	ctx.font = font(23, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = accent;
	ctx.fillText(fitText(ctx, value, width - 28), x + 14, y + 58);
}

function drawPill(ctx, x, y, width, height, fill, text, color) {
	rr(ctx, x, y, width, height, height / 2);
	ctx.fillStyle = fill;
	ctx.fill();
	ctx.textAlign = "center";
	ctx.font = font(12, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = color;
	ctx.fillText(text, x + width / 2, y + height / 2 + 4);
}

function shortName(name, max) {
	const s = String(name || "Facebook User"); //[span_81](start_span)[span_81](end_span)
	return s.length > max ? s.slice(0, max - 1) + "..." : s; //[span_82](start_span)[span_82](end_span)
}

const RED = "#ef4444";
const GREEN = "#22c55e";

function statusOf(task, state) {
	const done = Number(state.progress[task.key] || 0); //[span_83](start_span)[span_83](end_span)
	// Incomplete tasks are RED; complete tasks are GREEN.
	if (state.claimed[task.key]) return { label: "CLAIMED", color: GREEN, bg: "rgba(34, 197, 94, 0.22)", complete: true }; //[span_84](start_span)[span_84](end_span)
	if (done >= task.target) return { label: "READY", color: GREEN, bg: "rgba(34, 197, 94, 0.20)", complete: true }; //[span_85](start_span)[span_85](end_span)
	return { label: "IN PROGRESS", color: RED, bg: "rgba(239, 68, 68, 0.18)", complete: false }; //[span_86](start_span)[span_86](end_span)
}

async function imageCard(name, uid, tasks, state, prefix, avatarBuf, user) {
	let canvasLib;
	try { canvasLib = require("canvas"); }
	catch (e) { return null; }
	const { createCanvas, loadImage } = canvasLib;
	ensureFonts(canvasLib);

	const W = 1200;
	const M = 36;
	const innerW = W - M * 2;
	const headerY = 36;
	const headerH = 252;
	const statsY = headerY + headerH + 18;
	const statsH = 104;
	const headY = statsY + statsH + 40;
	const gridY = headY + 48;
	const gap = 16;
	const cardW = (innerW - gap * 2) / 3;
	const cardH = 152;
	const rowGap = 16;
	const rows = Math.max(1, Math.ceil(tasks.length / 3));
	const footerY = gridY + rows * cardH + (rows - 1) * rowGap + 22;
	const H = footerY + 62 + 30;

	const doneCount = tasks.filter(t => Number(state.progress[t.key] || 0) >= t.target || state.claimed[t.key]).length;
	const claimedCount = tasks.filter(t => state.claimed[t.key]).length;
	const readyCount = Math.max(0, doneCount - claimedCount);
	const remaining = Math.max(0, tasks.length - doneCount);
	const pct = Math.round((doneCount / Math.max(1, tasks.length)) * 100);
	const exp = Math.max(0, Math.floor(Number(user && user.exp) || 0));
	const lvl = 1 + Math.floor(exp / 10000);
	const rankTitle = lvl >= 25 ? "ELITE QUESTMASTER" : lvl >= 10 ? "QUESTMASTER" : "QUESTER";
	const cycle = moment.tz("Asia/Dhaka").format("DDD").padStart(3, "0");
	const dhakaNow = moment.tz("Asia/Dhaka");
	const toMidnight = moment.tz("Asia/Dhaka").endOf("day").diff(dhakaNow, "minutes");
	const resetText = `${Math.floor(toMidnight / 60)}h ${toMidnight % 60}m`;

	const canvas = createCanvas(W, H);
	const ctx = canvas.getContext("2d");

	// ---------------- background: dark slate blueprint ----------------
	const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
	bg.addColorStop(0, "#070b14");
	bg.addColorStop(0.45, "#0d131f");
	bg.addColorStop(1, "#131b2e");
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, W, H);

	drawGlow(ctx, 140, 90, 520, "rgba(34,211,238,0.16)");
	drawGlow(ctx, W - 120, 180, 560, "rgba(139,92,246,0.20)");
	drawGlow(ctx, W * 0.5, H - 60, 620, "rgba(244,114,182,0.10)");
	drawGlow(ctx, 80, H - 160, 380, "rgba(45,212,191,0.08)");

	ctx.save();
	ctx.strokeStyle = "rgba(125,180,255,0.045)";
	ctx.lineWidth = 1;
	for (let gx = 0; gx <= W; gx += 64) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
	for (let gy = 0; gy <= H; gy += 64) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }
	ctx.restore();

	let seed = 20260212;
	const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
	for (let i = 0; i < 90; i++) {
		const x = rand() * W, y = rand() * H, r = 0.8 + rand() * 2.2;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, Math.PI * 2);
		ctx.fillStyle = `rgba(${175 + Math.floor(rand() * 60)}, ${215 + Math.floor(rand() * 40)}, 255, ${0.06 + rand() * 0.22})`;
		ctx.fill();
	}

	// outer frame
	const frameGrad = ctx.createLinearGradient(0, 0, W, H);
	frameGrad.addColorStop(0, "rgba(34,211,238,0.75)");
	frameGrad.addColorStop(0.5, "rgba(139,92,246,0.65)");
	frameGrad.addColorStop(1, "rgba(244,114,182,0.75)");
	rr(ctx, 14, 14, W - 28, H - 28, 34);
	ctx.strokeStyle = frameGrad;
	ctx.lineWidth = 2;
	ctx.stroke();

	const panel = (y, h, r = 26) => {
		const g = ctx.createLinearGradient(M, y, M + innerW, y + h);
		g.addColorStop(0, "rgba(17,28,48,0.96)");
		g.addColorStop(1, "rgba(10,16,30,0.96)");
		rr(ctx, M, y, innerW, h, r);
		ctx.fillStyle = g;
		ctx.fill();
		rr(ctx, M, y, innerW, h, r);
		ctx.strokeStyle = "rgba(120,180,255,0.16)";
		ctx.lineWidth = 1.4;
		ctx.stroke();
	};

	// ---------------- header ----------------
	panel(headerY, headerH, 30);

	let avatar = null;
	if (avatarBuf) {
		try { avatar = await loadImage(avatarBuf); } catch (e) { avatar = null; }
	}
	const avCX = M + 102;
	const avCY = headerY + 102;
	const avR = 62;
	ctx.save();
	const avRing = ctx.createLinearGradient(avCX - avR, avCY - avR, avCX + avR, avCY + avR);
	avRing.addColorStop(0, "#22d3ee");
	avRing.addColorStop(0.55, "#a78bfa");
	avRing.addColorStop(1, "#f472b6");
	ctx.shadowColor = "rgba(139,92,246,0.55)";
	ctx.shadowBlur = 22;
	ctx.beginPath(); ctx.arc(avCX, avCY, avR + 6, 0, Math.PI * 2);
	ctx.lineWidth = 5; ctx.strokeStyle = avRing; ctx.stroke();
	ctx.restore();

	ctx.save();
	ctx.beginPath(); ctx.arc(avCX, avCY, avR, 0, Math.PI * 2); ctx.clip();
	if (avatar) {
		const sc = Math.min(avatar.width, avatar.height);
		ctx.drawImage(avatar, (avatar.width - sc) / 2, (avatar.height - sc) / 2, sc, sc, avCX - avR, avCY - avR, avR * 2, avR * 2);
	}
	else {
		const f = ctx.createLinearGradient(avCX - avR, avCY - avR, avCX + avR, avCY + avR);
		f.addColorStop(0, "#164e63");
		f.addColorStop(1, "#4c1d95");
		ctx.fillStyle = f;
		ctx.fillRect(avCX - avR, avCY - avR, avR * 2, avR * 2);
		ctx.fillStyle = "#a5f3fc";
		ctx.font = font(64, "700", "HindSiliguri");
		ctx.textAlign = "center";
		ctx.fillText(String(name || "?").trim().charAt(0).toUpperCase() || "?", avCX, avCY + 24);
	}
	ctx.restore();

	// level badge under avatar
	ctx.save();
	ctx.textAlign = "center";
	ctx.font = font(19, "800", "BeVietnamPro-Bold");
	const badgeText = `LVL ${lvl}`;
	const badgeW = ctx.measureText(badgeText).width + 34;
	const badgeX = avCX - badgeW / 2;
	const badgeY = avCY + avR + 18;
	const bgGrad = ctx.createLinearGradient(badgeX, badgeY, badgeX + badgeW, badgeY);
	bgGrad.addColorStop(0, "#7c3aed");
	bgGrad.addColorStop(1, "#d946ef");
	rr(ctx, badgeX, badgeY, badgeW, 36, 18);
	ctx.fillStyle = bgGrad;
	ctx.fill();
	ctx.fillStyle = "#ffffff";
	ctx.fillText(badgeText, avCX, badgeY + 25);
	ctx.restore();

	const ringCX = W - M - 116;
	const ringCY = headerY + 106;
	const ringR = 74;
	const textX = M + 196;
	const textMax = ringCX - ringR - 44 - textX;

	ctx.textAlign = "left";
	ctx.fillStyle = "#67e8f9";
	ctx.font = font(15, "700", "BeVietnamPro-Bold");
	ctx.fillText(fitText(ctx, "A L I Y A  V 4  //  O P E R A T I O N A L  D A I L Y  Q U E S T B O A R D  //  S Y S T E M _ O N L I N E", textMax), textX, headerY + 44);

	ctx.fillStyle = "#f8fafc";
	ctx.font = font(46, "700", "HindSiliguri");
	ctx.fillText(fitText(ctx, name || "Facebook User", textMax), textX, headerY + 96);

	ctx.fillStyle = "#f0abfc";
	ctx.font = font(21, "700", "BeVietnamPro-Bold");
	ctx.fillText(fitText(ctx, `LVL ${lvl}  •  ${rankTitle}`, textMax), textX, headerY + 130);

	ctx.fillStyle = "rgba(190,215,245,0.66)";
	ctx.font = font(18, "600", "BeVietnamPro-SemiBold");
	ctx.fillText(fitText(ctx, `UID ${uid}`, textMax), textX, headerY + 158);

	// status pills
	const pillTexts = [
		[`${doneCount}/${tasks.length} COMPLETED`, "rgba(34,211,238,0.14)", "#67e8f9"],
		[`${readyCount} READY TO CLAIM`, "rgba(251,191,36,0.14)", "#fcd34d"],
		[`TOTAL EARNED: $${moneyText(FULL_CLEAR_REWARD)}`, "rgba(244,114,182,0.14)", "#f9a8d4"]
	];
	let pillX = textX;
	for (const [t, bgc, fg] of pillTexts) {
		ctx.font = font(16, "700", "BeVietnamPro-Bold");
		const w = ctx.measureText(t).width + 30;
		drawPill(ctx, pillX, headerY + 178, w, 34, bgc, t, fg);
		pillX += w + 12;
		if (pillX > textX + textMax) break;
	}

	// progress ring
	ctx.save();
	ctx.lineWidth = 13;
	ctx.lineCap = "round";
	ctx.beginPath();
	ctx.arc(ringCX, ringCY, ringR, 0, Math.PI * 2);
	ctx.strokeStyle = "rgba(148,163,184,0.18)";
	ctx.stroke();
	if (pct > 0) {
		const rg = ctx.createLinearGradient(ringCX - ringR, ringCY - ringR, ringCX + ringR, ringCY + ringR);
		rg.addColorStop(0, "#22d3ee");
		rg.addColorStop(0.55, "#a78bfa");
		rg.addColorStop(1, "#f472b6");
		ctx.shadowColor = "rgba(139,92,246,0.6)";
		ctx.shadowBlur = 16;
		ctx.beginPath();
		ctx.arc(ringCX, ringCY, ringR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (pct / 100));
		ctx.strokeStyle = rg;
		ctx.stroke();
	}
	ctx.restore();

	ctx.textAlign = "center";
	ctx.fillStyle = "#ffffff";
	ctx.font = font(36, "800", "BeVietnamPro-Bold");
	ctx.fillText(`${pct}%`, ringCX, ringCY + 2);
	ctx.fillStyle = "rgba(190,215,245,0.72)";
	ctx.font = font(11, "700", "BeVietnamPro-Bold");
	ctx.fillText("TOTAL PROGRESS", ringCX, ringCY + 26);
	ctx.font = font(16, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "#a5b4fc";
	ctx.fillText(`${doneCount}/${tasks.length} QUESTS DONE`, ringCX, ringCY + ringR + 32);
	ctx.fillStyle = "rgba(190,215,245,0.60)";
	ctx.font = font(14, "600", "BeVietnamPro-SemiBold");
	ctx.fillText(`${remaining} REMAINING`, ringCX, ringCY + ringR + 54);

	// ---------------- stat cards ----------------
	const statGap = 16;
	const statW = (innerW - statGap * 3) / 4;
	[
		["QUESTS DONE", `${doneCount} / ${tasks.length}`, "#67e8f9"],
		["CLAIMED", `${claimedCount}`, "#34d399"],
		["READY TO CLAIM", `${readyCount}`, "#fbbf24"],
		["TOTAL REWARDS", `$${moneyText(FULL_CLEAR_REWARD)}`, "#f9a8d4"]
	].forEach((sd, i) => drawStatBox(ctx, M + i * (statW + statGap), statsY, statW, statsH, sd[0], sd[1], sd[2]));

	// ---------------- section header ----------------
	ctx.save();
	const headBar = ctx.createLinearGradient(M, headY - 24, M, headY + 8);
	headBar.addColorStop(0, "#22d3ee");
	headBar.addColorStop(1, "#a78bfa");
	rr(ctx, M, headY - 24, 5, 32, 2);
	ctx.fillStyle = headBar;
	ctx.fill();
	ctx.restore();

	ctx.textAlign = "left";
	ctx.fillStyle = "#f8fafc";
	ctx.font = font(26, "800", "BeVietnamPro-Bold");
	ctx.fillText(fitText(ctx, `TODAY'S ACTIVE QUESTS  //  CYCLE #${cycle}`, innerW - 340), M + 18, headY);

	ctx.fillStyle = "rgba(190,215,245,0.66)";
	ctx.font = font(17, "600", "BeVietnamPro-SemiBold");
	ctx.fillText(fitText(ctx, `${doneCount} Finished  •  ${readyCount} Ready  •  Daily Reset In ${resetText}`, innerW - 340), M + 18, headY + 26);

	{
		ctx.font = font(17, "700", "BeVietnamPro-Bold");
		const t = `${tasks.length} QUESTS AVAILABLE`;
		const w = ctx.measureText(t).width + 36;
		drawPill(ctx, W - M - w, headY - 22, w, 36, "rgba(139,92,246,0.16)", t, "#d8b4fe");
	}

	// ---------------- quest cards ----------------
	const ACCENTS = ["#22d3ee", "#a78bfa", "#f472b6", "#34d399", "#fbbf24", "#60a5fa"];
	tasks.forEach((t, i) => {
		const done = Math.min(Number(state.progress[t.key] || 0), t.target);
		const st = statusOf(t, state);
		const ratio = Math.max(0, Math.min(1, done / Math.max(1, t.target)));
		const col = i % 3;
		const row = Math.floor(i / 3);
		const x = M + col * (cardW + gap);
		const y = gridY + row * (cardH + rowGap);
		const accent = ACCENTS[i % ACCENTS.length];
		const cardPct = Math.round(ratio * 100);

		ctx.save();
		ctx.shadowColor = st.color;
		ctx.shadowBlur = st.complete ? 16 : 6;
		const cardFill = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
		cardFill.addColorStop(0, "rgba(16,26,46,0.97)");
		cardFill.addColorStop(1, "rgba(9,14,28,0.97)");
		rr(ctx, x, y, cardW, cardH, 20);
		ctx.fillStyle = cardFill;
		ctx.fill();
		ctx.restore();

		ctx.save();
		rr(ctx, x, y, cardW, cardH, 20);
		ctx.clip();
		const topAccent = ctx.createLinearGradient(x, y, x + cardW, y);
		topAccent.addColorStop(0, st.color);
		topAccent.addColorStop(1, "rgba(139,92,246,0.10)");
		ctx.fillStyle = topAccent;
		ctx.fillRect(x, y, cardW, 3);
		ctx.restore();

		const cardBorder = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
		cardBorder.addColorStop(0, st.color);
		cardBorder.addColorStop(1, "rgba(139,92,246,0.20)");
		rr(ctx, x, y, cardW, cardH, 20);
		ctx.strokeStyle = cardBorder;
		ctx.lineWidth = 1.4;
		ctx.stroke();

		// number + status
		ctx.textAlign = "left";
		ctx.fillStyle = accent;
		ctx.font = font(17, "800", "BeVietnamPro-Bold");
		ctx.fillText(`${pad2(i + 1)} //`, x + 16, y + 36);

		const labelW = st.label === "IN PROGRESS" ? 92 : (st.label === "CLAIMED" ? 78 : 62);
		const chipX = x + cardW - 16 - labelW;
		rr(ctx, chipX, y + 16, labelW, 24, 12);
		ctx.fillStyle = st.bg;
		ctx.fill();
		rr(ctx, chipX, y + 16, labelW, 24, 12);
		ctx.strokeStyle = st.color;
		ctx.globalAlpha = 0.55;
		ctx.lineWidth = 1;
		ctx.stroke();
		ctx.globalAlpha = 1;
		ctx.fillStyle = st.color;
		ctx.font = font(10.5, "700", "BeVietnamPro-Bold");
		ctx.textAlign = "center";
		ctx.fillText(st.label, chipX + labelW / 2, y + 32);
		ctx.textAlign = "left";

		// title + detail
		ctx.fillStyle = "#ffffff";
		ctx.font = font(21, "700", "HindSiliguri");
		ctx.fillText(fitText(ctx, t.title, cardW - 44), x + 16, y + 68);

		ctx.fillStyle = "rgba(203,225,255,0.72)";
		ctx.font = font(14.5, "600", "BeVietnamPro-SemiBold");
		ctx.fillText(fitText(ctx, t.detail, cardW - 44), x + 16, y + 92);

		// reward + progress
		ctx.fillStyle = st.color;
		ctx.font = font(15, "700", "BeVietnamPro-Bold");
		ctx.fillText(`$${moneyText(t.reward)}`, x + 16, y + 118);

		ctx.textAlign = "right";
		ctx.fillStyle = "rgba(235,246,255,0.88)";
		ctx.font = font(14, "700", "BeVietnamPro-Bold");
		ctx.fillText(`${done}/${t.target} • ${cardPct}%`, x + cardW - 44, y + 118);
		ctx.textAlign = "left";

		// theme glyph (bottom-right, decorative)
		ctx.fillStyle = accent;
		ctx.globalAlpha = 0.85;
		ctx.font = font(22, "800", "BeVietnamPro-Bold");
		ctx.textAlign = "right";
		ctx.fillText(TASK_ICONS[t.key] || "◆", x + cardW - 16, y + 144);
		ctx.globalAlpha = 1;
		ctx.textAlign = "left";

		// progress bar
		const bx = x + 16;
		const by = y + cardH - 18;
		const bw = cardW - 32;
		const bh = 8;
		ctx.fillStyle = "rgba(255,255,255,0.10)";
		rr(ctx, bx, by, bw, bh, bh / 2);
		ctx.fill();
		if (ratio > 0) {
			const fillW = Math.max(bh, bw * ratio);
			const barFill = ctx.createLinearGradient(bx, by, bx + fillW, by);
			barFill.addColorStop(0, st.color);
			barFill.addColorStop(1, st.complete ? "#86efac" : accent);
			ctx.save();
			ctx.shadowColor = st.color;
			ctx.shadowBlur = 9;
			ctx.fillStyle = barFill;
			rr(ctx, bx, by, fillW, bh, bh / 2);
			ctx.fill();
			ctx.restore();
		}
	});

	// ---------------- footer ----------------
	panel(footerY, 62, 20);
	ctx.textAlign = "left";
	ctx.fillStyle = "#f9a8d4";
	ctx.font = font(19, "800", "BeVietnamPro-Bold");
	ctx.fillText("CLAIM ALL REWARDS", M + 22, footerY + 39);
	const claimX = M + 22 + ctx.measureText("CLAIM ALL REWARDS").width + 22;
	ctx.fillStyle = "#67e8f9";
	ctx.font = font(17, "700", "BeVietnamPro-Bold");
	ctx.fillText(`(${prefix}daily claim all)`, claimX, footerY + 39);
	const claim2X = claimX + ctx.measureText(`(${prefix}daily claim all)`).width + 14;
	ctx.fillStyle = "rgba(235,246,255,0.82)";
	ctx.font = font(16, "600", "BeVietnamPro-SemiBold");
	ctx.fillText(`• (${prefix}daily claim 1-${tasks.length})`, claim2X, footerY + 39);

	ctx.fillStyle = "rgba(190,215,245,0.55)";
	ctx.font = font(13, "700", "BeVietnamPro-Bold");
	ctx.textAlign = "right";
	ctx.fillText("MAHUYA V4 // SYSTEM DAILY RESET // AUTOSAVE ACTIVE", W - M - 22, footerY + 39);
	ctx.textAlign = "left";

	return canvas.toBuffer("image/png");
}

module.exports = {
	config: {
		name: "daily",
		aliases: ["dailyreward", "dly"],
		version: "4.1.0",
		author: "Saan And Mahuya Adhikari", //[span_98](start_span)[span_98](end_span)
		countDown: 5,
		role: 0,
		description: { en: "Daily reward and daily task card" }, //[span_99](start_span)[span_99](end_span)
		category: "game", //[span_100](start_span)[span_100](end_span)
		guide: { en: `{pn} | {pn} task | {pn} claim all | {pn} claim <1-${TASKS.length}>` }
	},

	onStart: async function ({ api, event, args, message, usersData, prefix }) {
		const { senderID, messageID, threadID, messageReply, mentions } = event; //[span_102](start_span)[span_102](end_span)
		const p = safePrefix(prefix); //[span_103](start_span)[span_103](end_span)
		const sub = String(args[0] || "").toLowerCase(); //[span_104](start_span)[span_104](end_span)
		if (usersData && typeof usersData.get === "function") {
			usersDataRef = usersData; //[span_105](start_span)[span_105](end_span)
			global.dailyUsersData = usersData;
		}

		const reply = body => (message && typeof message.reply === "function")
			? message.reply(body)
			: api.sendMessage(body, threadID, messageID); //[span_106](start_span)[span_106](end_span)

		try {
			const date = dayKey(); //[span_107](start_span)[span_107](end_span)
			const user = await usersData.get(senderID) || {}; //[span_108](start_span)[span_108](end_span)
			const state = ensureState(user); //[span_109](start_span)[span_109](end_span)
			await usersData.set(senderID, user.data.daily, "data.daily"); //[span_110](start_span)[span_110](end_span)

			if (!sub || sub === "info") {
				if (sub === "info")
					return reply(
						bold("DAILY INFO") + "\n" +
						bold("Reward") + `: ${moneyText(DAILY_REWARD.coin)} coin, ${DAILY_REWARD.exp} exp once per day\n` + //[span_111](start_span)[span_111](end_span)
						bold("Tasks") + `: ${TASKS.length} fixed tasks (${Math.ceil(TASKS.length / 2)} left, ${Math.floor(TASKS.length / 2)} right) with quiz games, reset every day\n` +
						bold("Full clear") + `: $${moneyText(FULL_CLEAR_REWARD)} total task rewards\n` +
						bold("View") + `: ${p}daily task\n` +
						bold("Claim") + `: ${p}daily claim all | ${p}daily claim <1-${TASKS.length}>`
					);

				if (state.lastDaily === date)
					return reply(bold("ALREADY RECEIVED") + "\nYou already claimed today's " + moneyText(DAILY_REWARD.coin) + " coin and " + DAILY_REWARD.exp + " exp.\nCome back tomorrow."); //[span_115](start_span)[span_115](end_span)

				state.lastDaily = date; //[span_116](start_span)[span_116](end_span)
				await usersData.set(senderID, user.data.daily, "data.daily"); //[span_119](start_span)[span_119](end_span)
				await usersData.addMoney(senderID, DAILY_REWARD.coin); //[span_117](start_span)[span_117](end_span)
				await usersData.set(senderID, Number(user.exp || 0) + DAILY_REWARD.exp, "exp"); //[span_118](start_span)[span_118](end_span)

				return reply(
					bold("DAILY REWARD CLAIMED") + "\n" +
					bold("User") + ": " + (user.name || "Facebook User") + "\n" + //[span_120](start_span)[span_120](end_span)
					bold("Coin") + ": +" + moneyText(DAILY_REWARD.coin) + "\n" + //[span_121](start_span)[span_121](end_span)
					bold("Exp") + ": +" + DAILY_REWARD.exp + "\n" + //[span_122](start_span)[span_122](end_span)
					bold("Made with") + " 🤍 " + bold("by") + " Saan and Mahuya Adhikari" //[span_123](start_span)[span_123](end_span)
				);
			}

			if (sub === "task" || sub === "tasks") {
				let targetID = senderID; //[span_124](start_span)[span_124](end_span)
				if (mentions && Object.keys(mentions).length) targetID = Object.keys(mentions)[0]; //[span_125](start_span)[span_125](end_span)
				else if (args[1] && /^\d{5,}$/.test(args[1])) targetID = args[1]; //[span_126](start_span)[span_126](end_span)
				else if (messageReply && messageReply.senderID) { //[span_127](start_span)[span_127](end_span)
					const idInReply = String(messageReply.body || "").trim().match(/^\d{5,}$/); //[span_128](start_span)[span_128](end_span)
					targetID = idInReply ? idInReply[0] : String(messageReply.senderID); //[span_129](start_span)[span_129](end_span)
				}

				let target = user; //[span_130](start_span)[span_130](end_span)
				let targetState = state; //[span_131](start_span)[span_131](end_span)
				let name = user.name || "Facebook User"; //[span_132](start_span)[span_132](end_span)
				if (String(targetID) !== String(senderID)) { //[span_133](start_span)[span_133](end_span)
					target = await usersData.get(targetID) || {}; //[span_134](start_span)[span_134](end_span)
					targetState = ensureState(target); //[span_135](start_span)[span_135](end_span)
					name = (mentions && mentions[targetID]) || target.name || "Facebook User"; //[span_136](start_span)[span_136](end_span)
				}

				let buffer = null;
				try {
					const avatarBuf = await getAvatarBuffer(usersData, targetID); //[span_137](start_span)[span_137](end_span)
					buffer = await imageCard(name, targetID, TASKS, targetState, p, avatarBuf, target); //[span_138](start_span)[span_138](end_span)
				}
				catch (e) { buffer = null; } //[span_139](start_span)[span_139](end_span)

				if (buffer) {
					const cacheDir = path.join(__dirname, "cache"); //[span_140](start_span)[span_140](end_span)
					await fs.ensureDir(cacheDir); //[span_141](start_span)[span_141](end_span)
					const file = path.join(cacheDir, `daily_task_${Date.now()}.png`); //[span_142](start_span)[span_142](end_span)
					await fs.writeFile(file, buffer); //[span_143](start_span)[span_143](end_span)
					const payload = { body: TASK_CAPTION, attachment: fs.createReadStream(file) }; //[span_144](start_span)[span_144](end_span)
					return (message && typeof message.reply === "function")
						? message.reply(payload)
						: api.sendMessage(payload, threadID, messageID); //[span_145](start_span)[span_145](end_span)
				}
				return reply(TASK_CAPTION); //[span_146](start_span)[span_146](end_span)
			}

			if (sub === "claim") {
				const which = String(args[1] || "all").toLowerCase(); //[span_147](start_span)[span_147](end_span)
				let chosen;
				if (which === "all") chosen = TASKS; //[span_148](start_span)[span_148](end_span)
				else {
					const n = Number(which);
					if (!Number.isInteger(n) || n < 1 || n > TASKS.length)
						return reply(bold("INVALID TASK") + `\nUse ${p}daily claim all or ${p}daily claim 1 to ${TASKS.length}.`); //[span_149](start_span)[span_149](end_span)
					chosen = [TASKS[n - 1]]; //[span_150](start_span)[span_150](end_span)
				}

				const doneNames = [];
				let coin = 0;
				for (const t of chosen) { //[span_151](start_span)[span_151](end_span)
					const progress = Number(state.progress[t.key] || 0); //[span_152](start_span)[span_152](end_span)
					if (progress < t.target || state.claimed[t.key]) continue; //[span_153](start_span)[span_153](end_span)
					state.claimed[t.key] = true; //[span_154](start_span)[span_154](end_span)
					coin += t.reward; //[span_155](start_span)[span_155](end_span)
					doneNames.push(t); //[span_156](start_span)[span_156](end_span)
				}

				if (!doneNames.length)
					return reply(bold("NOTHING TO CLAIM") + "\nFinish the task first, or it was already claimed."); //[span_157](start_span)[span_157](end_span)

				await usersData.set(senderID, user.data.daily, "data.daily"); //[span_159](start_span)[span_159](end_span)
				await usersData.addMoney(senderID, coin); //[span_158](start_span)[span_158](end_span)

				let out = bold("TASK REWARD CLAIMED") + "\n"; //[span_160](start_span)[span_160](end_span)
				for (const t of doneNames) out += `  ${t.title} -> +${moneyText(t.reward)}\n`; //[span_161](start_span)[span_161](end_span)
				out += bold("Total") + `: +${moneyText(coin)}\n`; //[span_162](start_span)[span_162](end_span)
				out += bold("Made with") + " 🤍 " + bold("by") + " Saan and Mahuya Adhikari"; //[span_163](start_span)[span_163](end_span)
				return reply(out); //[span_164](start_span)[span_164](end_span)
			}

			return reply(bold("DAILY COMMANDS") + "\n" +
				`${p}daily - claim ${moneyText(DAILY_REWARD.coin)} coin and ${DAILY_REWARD.exp} exp\n` +
				`${p}daily task - view your ${TASKS.length} daily tasks (full clear $${moneyText(FULL_CLEAR_REWARD)})\n` +
				`${p}daily claim all - claim all finished tasks\n` +
				`${p}daily claim 1 - claim task 1 to ${TASKS.length}`);
		} catch (err) {
			console.error("[daily]", err); //[span_169](start_span)[span_169](end_span)
			try { api.setMessageReaction("❌", messageID, () => {}, true); } //[span_170](start_span)[span_170](end_span)
			catch (e) { } //[span_171](start_span)[span_171](end_span)
			return reply(bold("DAILY ERROR") + "\n" + (err.message || err)); //[span_172](start_span)[span_172](end_span)
		}
	}
};
