"use strict";

const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const Canvas = require("canvas");

const { createCanvas, loadImage, GlobalFonts } = Canvas;

const WIDTH = 1080;
const HEIGHT = 460;
const CARD_DIR = path.join(__dirname, "cache");
const FONT_DIR = path.join(__dirname, "assets", "font");

const FONTS = [
	[path.join(FONT_DIR, "HindSiliguri-Regular.ttf"), "HindSiliguri"],
	[path.join(FONT_DIR, "BeVietnamPro-Bold.ttf"), "BeVietnamPro-Bold"],
	[path.join(FONT_DIR, "BeVietnamPro-SemiBold.ttf"), "BeVietnamPro-SemiBold"],
	[path.join(FONT_DIR, "BeVietnamPro-Regular.ttf"), "BeVietnamPro-Regular"]
];

for (const [file, family] of FONTS) {
	try {
		if (typeof Canvas.registerFont === "function")
			Canvas.registerFont(file, { family });
		else if (GlobalFonts && typeof GlobalFonts.registerFromPath === "function")
			GlobalFonts.registerFromPath(file, family);
	}
	catch (e) {}
}

function getDeltaNext() {
	const value = global?.GoatBot?.configCommands?.envCommands?.rank?.deltaNext;
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : 5;
}

function expToLevel(exp, deltaNext = getDeltaNext()) {
	const value = Math.max(0, Number(exp) || 0);
	return Math.floor((1 + Math.sqrt(1 + (8 * value) / deltaNext)) / 2);
}

function levelToExp(level, deltaNext = getDeltaNext()) {
	const value = Math.max(0, Number(level) || 0);
	return Math.floor(((value * value - value) * deltaNext) / 2);
}

function font(size, weight = "400", family = "HindSiliguri") {
	return `${weight} ${size}px "${family}", "HindSiliguri", "BeVietnamPro-Regular", Arial, sans-serif`;
}

function roundRect(ctx, x, y, width, height, radius) {
	const r = Math.min(radius, width / 2, height / 2);
	ctx.beginPath();
	ctx.moveTo(x + r, y);
	ctx.arcTo(x + width, y, x + width, y + height, r);
	ctx.arcTo(x + width, y + height, x, y + height, r);
	ctx.arcTo(x, y + height, x, y, r);
	ctx.arcTo(x, y, x + width, y, r);
	ctx.closePath();
}

function toGraphemes(text) {
	try {
		if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function")
			return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (item) => item.segment);
	}
	catch (e) {}
	return Array.from(text);
}

// Truncate without splitting emoji, surrogate pairs, or Bengali letter clusters.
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

function formatNumber(value) {
	return (Number(value) || 0).toLocaleString("en-US");
}

function formatCompact(value) {
	const number = Number(value) || 0;
	if (global?.utils && typeof global.utils.formatCompact === "function")
		return global.utils.formatCompact(number);
	if (Math.abs(number) < 1000)
		return String(number);
	const units = ["K", "M", "B", "T"];
	let index = -1;
	let rest = number;
	while (Math.abs(rest) >= 1000 && index < units.length - 1) {
		rest /= 1000;
		index++;
	}
	return rest.toFixed(rest >= 100 ? 0 : 1).replace(/\.0$/, "") + units[index];
}

function drawGlow(ctx, x, y, radius, color) {
	const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
	gradient.addColorStop(0, color);
	gradient.addColorStop(1, "rgba(0,0,0,0)");
	ctx.fillStyle = gradient;
	ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function drawStatBox(ctx, x, y, width, height, label, value, accent) {
	roundRect(ctx, x, y, width, height, 14);
	ctx.fillStyle = "rgba(255,255,255,0.045)";
	ctx.fill();
	ctx.strokeStyle = "rgba(148,190,255,0.13)";
	ctx.lineWidth = 1;
	ctx.stroke();

	ctx.textAlign = "left";
	ctx.font = font(12, "600", "BeVietnamPro-SemiBold");
	ctx.fillStyle = "rgba(190,215,245,0.72)";
	ctx.fillText(label, x + 16, y + 23);

	ctx.font = font(23, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = accent;
	ctx.fillText(fitText(ctx, value, width - 30), x + 16, y + 53);
}

function drawPill(ctx, x, y, width, height, fill, text, color) {
	roundRect(ctx, x, y, width, height, height / 2);
	ctx.fillStyle = fill;
	ctx.fill();
	ctx.textAlign = "center";
	ctx.font = font(17, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = color;
	ctx.fillText(text, x + width / 2, y + height / 2 + 6);
}

async function getAvatarImage(userID, usersData) {
	let url;
	try {
		url = await usersData.getAvatarUrl(userID);
	}
	catch (e) {}
	if (!url)
		url = `https://graph.facebook.com/${userID}/picture?width=512&height=512&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`;
	try {
		const response = await axios.get(url, { responseType: "arraybuffer", timeout: 8000 });
		return await loadImage(Buffer.from(response.data));
	}
	catch (e) {
		return null;
	}
}

function drawAvatar(ctx, avatar, name, centerX, centerY, radius) {
	const ring = ctx.createLinearGradient(centerX - radius, centerY - radius, centerX + radius, centerY + radius);
	ring.addColorStop(0, "#22d3ee");
	ring.addColorStop(0.55, "#8b5cf6");
	ring.addColorStop(1, "#f472b6");

	ctx.save();
	ctx.beginPath();
	ctx.arc(centerX, centerY, radius + 9, 0, Math.PI * 2);
	ctx.lineWidth = 5;
	ctx.strokeStyle = ring;
	ctx.shadowColor = "#22d3ee";
	ctx.shadowBlur = 22;
	ctx.stroke();
	ctx.restore();

	ctx.save();
	ctx.beginPath();
	ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
	ctx.clip();

	if (avatar) {
		ctx.drawImage(avatar, centerX - radius, centerY - radius, radius * 2, radius * 2);
	}
	else {
		const fallback = ctx.createLinearGradient(centerX - radius, centerY - radius, centerX + radius, centerY + radius);
		fallback.addColorStop(0, "#0f2744");
		fallback.addColorStop(1, "#312e81");
		ctx.fillStyle = fallback;
		ctx.fillRect(centerX - radius, centerY - radius, radius * 2, radius * 2);
		ctx.textAlign = "center";
		ctx.font = font(72, "700", "HindSiliguri");
		ctx.fillStyle = "#a5f3fc";
		const letter = Array.from(String(name || "?").replace(/[^\p{L}\p{N}]/gu, ""))[0] || "?";
		ctx.fillText(letter.toUpperCase(), centerX, centerY + 26);
	}
	ctx.restore();

	ctx.beginPath();
	ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
	ctx.lineWidth = 3;
	ctx.strokeStyle = "rgba(255,255,255,0.24)";
	ctx.stroke();
}

async function buildRankCard({
	userID,
	usersData,
	heading = "RANK CARD",
	deltaNext = getDeltaNext()
}) {
	const userData = await usersData.get(userID);
	const allUsers = await usersData.getAll();

	const exp = Math.max(0, Number(userData.exp) || 0);
	const level = expToLevel(exp, deltaNext);
	const currentLevelExp = levelToExp(level, deltaNext);
	const nextLevelExp = levelToExp(level + 1, deltaNext);
	const requiredExp = Math.max(1, nextLevelExp - currentLevelExp);
	const progressExp = Math.max(0, Math.min(exp - currentLevelExp, requiredExp));
	const progress = Math.max(0, Math.min(1, progressExp / requiredExp));

	const sorted = allUsers
		.slice()
		.sort((a, b) => (Number(b.exp) || 0) - (Number(a.exp) || 0));
	const rank = Math.max(1, sorted.findIndex(user => String(user.userID) === String(userID)) + 1);
	const total = Math.max(1, sorted.length);

	const canvas = createCanvas(WIDTH, HEIGHT);
	const ctx = canvas.getContext("2d");

	const background = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
	background.addColorStop(0, "#050816");
	background.addColorStop(0.5, "#0c1530");
	background.addColorStop(1, "#1b0a2b");
	ctx.fillStyle = background;
	ctx.fillRect(0, 0, WIDTH, HEIGHT);

	drawGlow(ctx, 150, 70, 360, "rgba(34,211,238,0.22)");
	drawGlow(ctx, 930, 390, 420, "rgba(168,85,247,0.22)");
	drawGlow(ctx, 520, 230, 300, "rgba(244,114,182,0.08)");

	ctx.strokeStyle = "rgba(125,175,255,0.07)";
	ctx.lineWidth = 1;
	for (let x = 0; x <= WIDTH; x += 45) {
		ctx.beginPath();
		ctx.moveTo(x, 0);
		ctx.lineTo(x, HEIGHT);
		ctx.stroke();
	}
	for (let y = 0; y <= HEIGHT; y += 45) {
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(WIDTH, y);
		ctx.stroke();
	}

	const panelX = 32;
	const panelY = 32;
	const panelW = WIDTH - 64;
	const panelH = HEIGHT - 64;

	roundRect(ctx, panelX, panelY, panelW, panelH, 34);
	ctx.fillStyle = "rgba(5,10,24,0.84)";
	ctx.fill();

	ctx.save();
	roundRect(ctx, panelX, panelY, panelW, panelH, 34);
	ctx.clip();
	ctx.fillStyle = "rgba(255,255,255,0.035)";
	ctx.beginPath();
	ctx.moveTo(-120, HEIGHT + 20);
	ctx.lineTo(250, -60);
	ctx.lineTo(390, -60);
	ctx.lineTo(20, HEIGHT + 20);
	ctx.closePath();
	ctx.fill();
	ctx.restore();

	const border = ctx.createLinearGradient(panelX, panelY, panelX + panelW, panelY + panelH);
	border.addColorStop(0, "#22d3ee");
	border.addColorStop(0.5, "#8b5cf6");
	border.addColorStop(1, "#f472b6");
	roundRect(ctx, panelX, panelY, panelW, panelH, 34);
	ctx.strokeStyle = border;
	ctx.lineWidth = 2;
	ctx.stroke();

	ctx.textAlign = "left";
	ctx.font = font(15, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "#67e8f9";
	ctx.fillText(heading.toUpperCase(), 292, 91);

	const avatar = await getAvatarImage(userID, usersData);
	drawAvatar(ctx, avatar, userData.name, 162, 232, 88);

	ctx.textAlign = "left";
	ctx.font = font(44, "700", "HindSiliguri");
	ctx.fillStyle = "#f8fafc";
	ctx.shadowColor = "rgba(34,211,238,0.45)";
	ctx.shadowBlur = 18;
	ctx.fillText(fitText(ctx, userData.name || "Facebook User", 590), 292, 145);
	ctx.shadowBlur = 0;

	const levelFill = ctx.createLinearGradient(292, 170, 442, 214);
	levelFill.addColorStop(0, "#0891b2");
	levelFill.addColorStop(1, "#22d3ee");
	drawPill(ctx, 292, 170, 150, 44, levelFill, `LEVEL ${level}`, "#04131f");

	const rankFill = ctx.createLinearGradient(456, 170, 690, 214);
	rankFill.addColorStop(0, "#7c3aed");
	rankFill.addColorStop(1, "#ec4899");
	drawPill(ctx, 456, 170, 234, 44, rankFill, `RANK #${rank} / ${total}`, "#ffffff");

	ctx.textAlign = "left";
	ctx.font = font(13, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "rgba(190,215,245,0.78)";
	ctx.fillText("EXP PROGRESS", 292, 254);

	ctx.textAlign = "right";
	ctx.font = font(15, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "#c4b5fd";
	ctx.fillText(`${formatNumber(progressExp)} / ${formatNumber(requiredExp)} EXP`, 972, 254);
	ctx.textAlign = "left";

	const barX = 292;
	const barY = 270;
	const barW = 680;
	const barH = 24;

	roundRect(ctx, barX, barY, barW, barH, barH / 2);
	ctx.fillStyle = "rgba(148,163,184,0.18)";
	ctx.fill();
	ctx.strokeStyle = "rgba(148,163,184,0.2)";
	ctx.lineWidth = 1;
	ctx.stroke();

	if (progress > 0) {
		const barFill = ctx.createLinearGradient(barX, barY, barX + barW, barY);
		barFill.addColorStop(0, "#22d3ee");
		barFill.addColorStop(0.55, "#818cf8");
		barFill.addColorStop(1, "#f472b6");
		roundRect(ctx, barX, barY, Math.max(barH, barW * progress), barH, barH / 2);
		ctx.fillStyle = barFill;
		ctx.shadowColor = "#22d3ee";
		ctx.shadowBlur = 15;
		ctx.fill();
		ctx.shadowBlur = 0;
	}

	ctx.textAlign = "center";
	ctx.font = font(12, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "rgba(248,250,252,0.92)";
	if (progress >= 0.14)
		ctx.fillText(`${Math.floor(progress * 100)}%`, barX + (barW * progress) / 2, barY + 17);
	ctx.textAlign = "left";

	const statY = 318;
	const statW = 160;
	const statH = 68;
	const statGap = 10;
	const statX = 292;

	drawStatBox(ctx, statX, statY, statW, statH, "TOTAL EXP", formatNumber(exp), "#67e8f9");
	drawStatBox(ctx, statX + statW + statGap, statY, statW, statH, "COINS", formatCompact(userData.money), "#fbbf24");
	drawStatBox(ctx, statX + (statW + statGap) * 2, statY, statW, statH, "NEXT LEVEL", formatNumber(nextLevelExp), "#c4b5fd");
	drawStatBox(ctx, statX + (statW + statGap) * 3, statY, statW, statH, "POSITION", `#${rank}`, "#f472b6");

	ctx.textAlign = "right";
	ctx.font = font(11, "600", "BeVietnamPro-SemiBold");
	ctx.fillStyle = "rgba(148,190,255,0.45)";
	ctx.fillText("MAHUYA OFFICIAL V4  •  RANK SYSTEM", 1016, 412);

	await fs.ensureDir(CARD_DIR);
	const filePath = path.join(CARD_DIR, `rank_${userID}_${Date.now()}.png`);
	await fs.writeFile(filePath, canvas.toBuffer("image/png"));

	return {
		filePath,
		name: userData.name || "Facebook User",
		level,
		exp,
		rank,
		total,
		money: Number(userData.money) || 0,
		currentLevelExp,
		nextLevelExp,
		requiredExp,
		progressExp,
		progress
	};
}

async function makeRankCard(userID, usersData, threadsData, threadID, deltaNext) {
	const card = await buildRankCard({ userID, usersData, deltaNext });
	return fs.createReadStream(card.filePath);
}

function extractUidFromText(value) {
	const raw = decodeURIComponent(String(value == null ? "" : value).trim());
	if (!raw) return null;

	if (/^\d{3,}$/.test(raw)) return raw;

	const idMatch = raw.match(/[?&]id=(\d{3,})/i);
	if (idMatch) return idMatch[1];

	const messengerMatch = raw.match(/(?:messenger\.com\/t\/|m\.me\/)(\d{3,})/i);
	if (messengerMatch) return messengerMatch[1];

	const profileMatch = raw.match(/(?:facebook\.com|fb\.com)\/(?:profile\.php|profile|user)\/(\d{3,})/i);
	if (profileMatch) return profileMatch[1];

	const peopleMatch = raw.match(/(?:facebook\.com|fb\.com)\/people\/[^/?#]+\/(\d{3,})/i);
	if (peopleMatch) return peopleMatch[1];

	const pathID = raw.match(/(?:facebook\.com|fb\.com)\/(\d{3,})(?:[/?#]|$)/i);
	if (pathID) return pathID[1];

	return null;
}

function normalizeSocialLink(value) {
	let raw = String(value == null ? "" : value).trim();
	if (!raw) return "";

	if (/^m\.me\//i.test(raw))
		return "https://www.facebook.com/" + raw.replace(/^m\.me\//i, "");

	const messengerUsername = raw.match(/messenger\.com\/t\/([^/?#]+)/i);
	if (messengerUsername && !/^\d{3,}$/.test(messengerUsername[1]))
		return "https://www.facebook.com/" + messengerUsername[1];

	if (/^https?:\/\//i.test(raw)) return raw;
	if (/^(?:www\.|m\.|mbasic\.|web\.)?(?:facebook|fb|messenger)\.com\//i.test(raw))
		return "https://" + raw;

	return raw;
}

async function resolveTarget(event, args) {
	const mentions = event && event.mentions ? Object.keys(event.mentions) : [];
	if (mentions.length > 0)
		return mentions[0];

	if (event && event.messageReply && event.messageReply.senderID)
		return event.messageReply.senderID;

	for (const value of (args || [])) {
		const uid = extractUidFromText(value);
		if (uid) return uid;

		if (/facebook\.com|fb\.com|messenger\.com|m\.me/i.test(String(value)) && global.utils && typeof global.utils.findUid === "function") {
			try {
				const resolved = await global.utils.findUid(normalizeSocialLink(value));
				const text = String(resolved == null ? "" : resolved).trim();
				if (/^\d{3,}$/.test(text)) return text;
			}
			catch (e) {}
		}
	}

	return event && event.senderID;
}

module.exports = {
	config: {
		name: "rank",
		aliases: ["rankcard", "level", "lvl"],
		version: "1.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 5,
		role: 0,
		description: {
			en: "Show a custom rank card with level, EXP, coins and position."
		},
		category: "rank",
		guide: {
			en: "   {pn} — your rank card\n   {pn} @mention — someone else's card\n   {pn} <uid> — card by user ID\n   {pn} (reply) — card for the replied user\n   {pn} top — top rank leaderboard card\n   {pn} top 15 — top 15 leaderboard"
		},
		envConfig: {
			deltaNext: 5
		}
	},

	onStart: async function ({ api, event, args, message, usersData }) {
		const firstArg = String((args && args[0]) || "").toLowerCase();
		if (/^(top|board|leaderboard|list|rank)$/.test(firstArg))
			return require("./ranktop").onStart({ api, event, args: (args || []).slice(1), message, usersData });

		const targetID = await resolveTarget(event, args);
		if (!targetID)
			return message.reply("× Error: Could not find the user.");

		let card;
		try {
			card = await buildRankCard({ userID: targetID, usersData });
		}
		catch (error) {
			return message.reply(`× Error: ${error.message}`);
		}

		const stream = fs.createReadStream(card.filePath);

		const cleanup = () => {
			try {
				if (fs.existsSync(card.filePath))
					fs.unlinkSync(card.filePath);
			}
			catch (e) {}
		};

		return api.sendMessage({
			body: `𝐑𝐀𝐍𝐊 𝐂𝐀𝐑𝐃\n▸ ${card.name}\n▸ Level ${card.level}  •  Rank #${card.rank} / ${card.total}\n▸ EXP ${formatNumber(card.exp)}`,
			attachment: stream
		}, event.threadID, cleanup, event.messageID);
	},
	buildRankCard,
	makeRankCard,
	expToLevel,
	levelToExp,
	getDeltaNext,
	helpers: {
		WIDTH,
		HEIGHT,
		createCanvas,
		loadImage,
		font,
		roundRect,
		fitText,
		formatNumber,
		formatCompact,
		drawGlow,
		drawPill,
		getAvatarImage,
		drawAvatar
	}
};
