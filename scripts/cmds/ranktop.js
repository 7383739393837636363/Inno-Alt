"use strict";

const fs = require("fs-extra");
const path = require("path");
const rank = require("./rank");

const { createCanvas } = rank.helpers;
const { font, roundRect, fitText, formatNumber, drawGlow, getAvatarImage } = rank.helpers;
const expToLevel = rank.expToLevel;
const getDeltaNext = rank.getDeltaNext;

const WIDTH = 1080;
const PAD = 40;
const HEADER_H = 218;
const ROW_H = 112;
const ROW_BOX_H = 96;
const FOOTER_H = 84;
const DEFAULT_ROWS = 10;
const MAX_ROWS = 15;
const CARD_DIR = path.join(__dirname, "cache");

const MEDALS = [
	{ ring: ["#fbbf24", "#fde68a"], accent: "#fde68a", glow: "rgba(251,191,36,0.42)" },
	{ ring: ["#94a3b8", "#e2e8f0"], accent: "#e2e8f0", glow: "rgba(203,213,225,0.34)" },
	{ ring: ["#b45309", "#f59e0b"], accent: "#fbbf24", glow: "rgba(245,158,11,0.34)" }
];

function levelProgress(exp, deltaNext) {
	const level = expToLevel(exp, deltaNext);
	const base = Math.floor(((level * level - level) * deltaNext) / 2);
	const next = Math.floor(((level + 1) * (level + 1) - (level + 1)) * deltaNext / 2);
	const required = Math.max(1, next - base);
	const done = Math.max(0, Math.min(exp - base, required));
	return { level, base, next, required, done, progress: done / required };
}

async function mapLimit(items, limit, fn) {
	const results = new Array(items.length);
	let cursor = 0;
	const size = Math.max(1, Math.min(limit, items.length));
	const workers = Array.from({ length: size }, async () => {
		while (cursor < items.length) {
			const index = cursor++;
			try { results[index] = await fn(items[index], index); }
			catch (e) { results[index] = null; }
		}
	});
	await Promise.all(workers);
	return results;
}

function drawBackground(ctx, height) {
	const background = ctx.createLinearGradient(0, 0, WIDTH, height);
	background.addColorStop(0, "#050816");
	background.addColorStop(0.5, "#0c1530");
	background.addColorStop(1, "#1b0a2b");
	ctx.fillStyle = background;
	ctx.fillRect(0, 0, WIDTH, height);

	drawGlow(ctx, 150, 80, 380, "rgba(34,211,238,0.22)");
	drawGlow(ctx, 930, height - 140, 430, "rgba(168,85,247,0.22)");
	drawGlow(ctx, 540, 260, 320, "rgba(244,114,182,0.08)");

	ctx.strokeStyle = "rgba(125,175,255,0.06)";
	ctx.lineWidth = 1;
	for (let x = 0; x <= WIDTH; x += 45) {
		ctx.beginPath();
		ctx.moveTo(x, 0);
		ctx.lineTo(x, height);
		ctx.stroke();
	}
	for (let y = 0; y <= height; y += 45) {
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.lineTo(WIDTH, y);
		ctx.stroke();
	}
}

function drawTrophy(ctx, cx, cy, scale) {
	ctx.save();
	ctx.translate(cx, cy);
	ctx.scale(scale, scale);

	const gold = ctx.createLinearGradient(-30, -40, 30, 40);
	gold.addColorStop(0, "#fde68a");
	gold.addColorStop(0.5, "#f59e0b");
	gold.addColorStop(1, "#b45309");

	ctx.shadowColor = "rgba(251,191,36,0.55)";
	ctx.shadowBlur = 26;

	// cup
	ctx.beginPath();
	ctx.moveTo(-30, -38);
	ctx.lineTo(30, -38);
	ctx.bezierCurveTo(30, 2, 16, 20, 0, 20);
	ctx.bezierCurveTo(-16, 20, -30, 2, -30, -38);
	ctx.closePath();
	ctx.fillStyle = gold;
	ctx.fill();

	// handles
	ctx.lineWidth = 7;
	ctx.strokeStyle = gold;
	ctx.beginPath();
	ctx.arc(-34, -22, 15, Math.PI * 0.5, Math.PI * 1.5);
	ctx.stroke();
	ctx.beginPath();
	ctx.arc(34, -22, 15, Math.PI * 1.5, Math.PI * 0.5);
	ctx.stroke();

	// stem + base
	ctx.beginPath();
	ctx.moveTo(-7, 20);
	ctx.lineTo(7, 20);
	ctx.lineTo(7, 34);
	ctx.lineTo(-7, 34);
	ctx.closePath();
	ctx.fillStyle = gold;
	ctx.fill();

	roundRect(ctx, -30, 34, 60, 12, 6);
	ctx.fillStyle = gold;
	ctx.fill();

	ctx.restore();
}

function drawAvatar(ctx, avatar, name, cx, cy, radius, medal) {
	const ringColors = medal ? medal.ring : ["#22d3ee", "#8b5cf6"];
	const ring = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
	ring.addColorStop(0, ringColors[0]);
	ring.addColorStop(1, ringColors[1]);

	ctx.save();
	ctx.beginPath();
	ctx.arc(cx, cy, radius + 5, 0, Math.PI * 2);
	ctx.lineWidth = 3;
	ctx.strokeStyle = ring;
	if (medal) {
		ctx.shadowColor = medal.glow;
		ctx.shadowBlur = 16;
	}
	ctx.stroke();
	ctx.restore();

	ctx.save();
	ctx.beginPath();
	ctx.arc(cx, cy, radius, 0, Math.PI * 2);
	ctx.clip();

	if (avatar) {
		ctx.drawImage(avatar, cx - radius, cy - radius, radius * 2, radius * 2);
	}
	else {
		const fallback = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
		fallback.addColorStop(0, "#0f2744");
		fallback.addColorStop(1, "#312e81");
		ctx.fillStyle = fallback;
		ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
		ctx.textAlign = "center";
		ctx.font = font(34, "700", "HindSiliguri");
		ctx.fillStyle = "#a5f3fc";
		const letter = Array.from(String(name || "?").replace(/[^\p{L}\p{N}]/gu, ""))[0] || "?";
		ctx.fillText(letter.toUpperCase(), cx, cy + 12);
	}
	ctx.restore();

	ctx.beginPath();
	ctx.arc(cx, cy, radius, 0, Math.PI * 2);
	ctx.lineWidth = 2;
	ctx.strokeStyle = "rgba(255,255,255,0.22)";
	ctx.stroke();
}

function drawPosition(ctx, cx, cy, position, medal) {
	const radius = medal ? 27 : 25;
	const fill = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
	if (medal) {
		fill.addColorStop(0, medal.ring[0]);
		fill.addColorStop(1, medal.ring[1]);
	}
	else {
		fill.addColorStop(0, "rgba(148,163,184,0.25)");
		fill.addColorStop(1, "rgba(148,163,184,0.12)");
	}

	ctx.save();
	ctx.beginPath();
	ctx.arc(cx, cy, radius, 0, Math.PI * 2);
	ctx.fillStyle = fill;
	if (medal) {
		ctx.shadowColor = medal.glow;
		ctx.shadowBlur = 18;
	}
	ctx.fill();
	ctx.restore();

	ctx.beginPath();
	ctx.arc(cx, cy, radius, 0, Math.PI * 2);
	ctx.lineWidth = 1.5;
	ctx.strokeStyle = medal ? "rgba(255,255,255,0.55)" : "rgba(148,190,255,0.25)";
	ctx.stroke();

	ctx.textAlign = "center";
	ctx.font = font(medal ? 22 : 20, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = medal ? "#0b1120" : "#cbd5e1";
	ctx.fillText(String(position), cx, cy + 8);
}

function drawRow(ctx, { index, user, avatar, deltaNext, rowY, rowW }) {
	const medal = MEDALS[index] || null;
	const rowX = PAD;
	const cy = rowY + ROW_BOX_H / 2;

	roundRect(ctx, rowX, rowY, rowW, ROW_BOX_H, 22);
	ctx.fillStyle = medal ? "rgba(255,255,255,0.055)" : "rgba(255,255,255,0.035)";
	ctx.fill();

	ctx.lineWidth = 1.5;
	if (medal) {
		const border = ctx.createLinearGradient(rowX, rowY, rowX + rowW, rowY + ROW_BOX_H);
		border.addColorStop(0, medal.ring[0]);
		border.addColorStop(1, medal.ring[1]);
		ctx.strokeStyle = border;
		ctx.shadowColor = medal.glow;
		ctx.shadowBlur = 18;
	}
	else {
		ctx.strokeStyle = "rgba(125,175,255,0.14)";
	}
	ctx.stroke();
	ctx.shadowBlur = 0;

	drawPosition(ctx, rowX + 50, cy, index + 1, medal);
	drawAvatar(ctx, avatar, user.name, rowX + 128, cy, 32, medal);

	const info = levelProgress(user.exp, deltaNext);
	const nameX = rowX + 182;
	const rightX = rowX + rowW - 30;
	const barMaxW = rowW - 182 - 200;
	const nameMaxW = rowW - 182 - 210;

	ctx.textAlign = "left";
	ctx.font = font(26, "700", "HindSiliguri");
	ctx.fillStyle = medal ? "#ffffff" : "#e2e8f0";
	ctx.fillText(fitText(ctx, user.name, nameMaxW), nameX, cy - 4);

	ctx.font = font(13, "700", "BeVietnamPro-SemiBold");
	ctx.fillStyle = medal ? medal.accent : "rgba(190,215,245,0.72)";
	ctx.fillText(`LEVEL ${info.level}`, nameX, cy + 21);

	const barX = nameX;
	const barY = cy + 29;
	const barW = Math.max(80, barMaxW);
	const barH = 7;

	roundRect(ctx, barX, barY, barW, barH, barH / 2);
	ctx.fillStyle = "rgba(148,163,184,0.18)";
	ctx.fill();

	if (info.progress > 0) {
		const fill = ctx.createLinearGradient(barX, barY, barX + barW, barY);
		fill.addColorStop(0, "#22d3ee");
		fill.addColorStop(0.55, "#818cf8");
		fill.addColorStop(1, "#f472b6");
		roundRect(ctx, barX, barY, Math.max(barH, barW * info.progress), barH, barH / 2);
		ctx.fillStyle = fill;
		ctx.fill();
	}

	ctx.textAlign = "right";
	ctx.font = font(24, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = medal ? medal.accent : "#67e8f9";
	ctx.fillText(formatNumber(user.exp), rightX, cy + 2);

	ctx.font = font(11, "600", "BeVietnamPro-SemiBold");
	ctx.fillStyle = "rgba(148,190,255,0.55)";
	ctx.fillText("TOTAL EXP", rightX, cy + 24);
}

async function buildRankTopCard({ usersData, limit = DEFAULT_ROWS, excludeID = null }) {
	const allUsers = await usersData.getAll();
	const seen = new Set();
	const ranked = (allUsers || [])
		.filter(user => user && user.userID)
		.map(user => ({
			userID: String(user.userID),
			name: String(user.name || "Facebook User").trim() || "Facebook User",
			exp: Math.max(0, Number(user.exp) || 0),
			money: Number(user.money) || 0
		}))
		.filter(user => {
			if (excludeID && user.userID === String(excludeID)) return false;
			if (seen.has(user.userID)) return false;
			seen.add(user.userID);
			return user.exp > 0;
		})
		.sort((a, b) => b.exp - a.exp || b.money - a.money);

	if (!ranked.length)
		throw new Error("No ranked users yet.");

	const total = ranked.length;
	const rows = ranked.slice(0, limit);
	const avatars = await mapLimit(rows, 6, user => getAvatarImage(user.userID, usersData));
	const deltaNext = getDeltaNext();
	const height = HEADER_H + rows.length * ROW_H + FOOTER_H;

	const canvas = createCanvas(WIDTH, height);
	const ctx = canvas.getContext("2d");

	drawBackground(ctx, height);

	const rowW = WIDTH - PAD * 2;

	roundRect(ctx, PAD, PAD, rowW, height - PAD * 2, 34);
	ctx.fillStyle = "rgba(5,10,24,0.80)";
	ctx.fill();

	const panelBorder = ctx.createLinearGradient(PAD, PAD, PAD + rowW, height - PAD);
	panelBorder.addColorStop(0, "rgba(34,211,238,0.55)");
	panelBorder.addColorStop(0.5, "rgba(139,92,246,0.45)");
	panelBorder.addColorStop(1, "rgba(244,114,182,0.45)");
	roundRect(ctx, PAD, PAD, rowW, height - PAD * 2, 34);
	ctx.strokeStyle = panelBorder;
	ctx.lineWidth = 2;
	ctx.stroke();

	// header
	const titleGradient = ctx.createLinearGradient(PAD + 10, 0, PAD + 620, 0);
	titleGradient.addColorStop(0, "#67e8f9");
	titleGradient.addColorStop(0.55, "#c4b5fd");
	titleGradient.addColorStop(1, "#f9a8d4");

	ctx.textAlign = "left";
	ctx.font = font(50, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = titleGradient;
	ctx.shadowColor = "rgba(34,211,238,0.35)";
	ctx.shadowBlur = 22;
	ctx.fillText("RANK LEADERBOARD", PAD + 34, 112);
	ctx.shadowBlur = 0;

	ctx.font = font(16, "600", "BeVietnamPro-SemiBold");
	ctx.fillStyle = "rgba(190,215,245,0.75)";
	ctx.fillText(`TOP ${rows.length} PLAYERS  •  SORTED BY TOTAL EXP`, PAD + 36, 146);

	const pillW = 236;
	roundRect(ctx, PAD + 34, 162, pillW, 34, 17);
	ctx.fillStyle = "rgba(34,211,238,0.12)";
	ctx.fill();
	ctx.strokeStyle = "rgba(34,211,238,0.28)";
	ctx.lineWidth = 1;
	ctx.stroke();
	ctx.textAlign = "center";
	ctx.font = font(13, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "#67e8f9";
	ctx.fillText(`${total} RANKED PLAYERS`, PAD + 34 + pillW / 2, 184);

	drawTrophy(ctx, WIDTH - PAD - 90, 108, 1.12);

	ctx.strokeStyle = "rgba(125,175,255,0.12)";
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(PAD + 34, HEADER_H - 12);
	ctx.lineTo(WIDTH - PAD - 34, HEADER_H - 12);
	ctx.stroke();

	rows.forEach((user, index) => {
		drawRow(ctx, {
			index,
			user,
			avatar: avatars[index],
			deltaNext,
			rowY: HEADER_H + index * ROW_H,
			rowW
		});
	});

	// footer
	const statusY = HEADER_H + rows.length * ROW_H + 34;
	ctx.textAlign = "left";
	ctx.font = font(12, "700", "BeVietnamPro-Bold");
	ctx.fillStyle = "rgba(148,190,255,0.45)";
	ctx.fillText("MAHUYA OFFICIAL V4  •  RANK SYSTEM", PAD + 34, statusY);

	ctx.textAlign = "right";
	ctx.font = font(12, "600", "BeVietnamPro-SemiBold");
	ctx.fillStyle = "rgba(148,190,255,0.40)";
	ctx.fillText("LIVE LEADERBOARD", WIDTH - PAD - 34, statusY);

	await fs.ensureDir(CARD_DIR);
	const filePath = path.join(CARD_DIR, `ranktop_${Date.now()}.png`);
	await fs.writeFile(filePath, canvas.toBuffer("image/png"));

	return {
		filePath,
		total,
		rows: rows.map((user, index) => ({
			position: index + 1,
			name: user.name,
			exp: user.exp,
			level: levelProgress(user.exp, deltaNext).level
		}))
	};
}

function parseLimit(args) {
	for (const value of args || []) {
		const raw = String(value == null ? "" : value).trim();
		if (!/^\d+$/.test(raw)) continue;
		const number = Number(raw);
		if (!Number.isFinite(number)) continue;
		return Math.max(3, Math.min(MAX_ROWS, number));
	}
	return DEFAULT_ROWS;
}

module.exports = {
	config: {
		name: "ranktop",
		aliases: ["toprank", "ranklist", "rankboard", "lvlboard"],
		version: "1.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 8,
		role: 0,
		description: {
			en: "Show a premium leaderboard card of the top ranked users."
		},
		category: "rank",
		guide: {
			en: "   {pn} — top 10 rank card\n   {pn} 15 — top 15 rank card (max 15)\n   rank top — same leaderboard from the rank command"
		}
	},

	onStart: async function ({ api, event, args, message, usersData }) {
		const limit = parseLimit(args);
		const excludeID = typeof api.getCurrentUserID === "function" ? api.getCurrentUserID() : null;

		let card;
		try {
			card = await buildRankTopCard({ usersData, limit, excludeID });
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
			catch (e) { /* ignore */ }
		};

		const champion = card.rows[0];
		return api.sendMessage({
			body: `🏆 𝐑𝐀𝐍𝐊 𝐋𝐄𝐀𝐃𝐄𝐑𝐁𝐎𝐀𝐑𝐃\n▸ Top ${card.rows.length} of ${card.total} players\n▸ #1 ${champion.name} — Level ${champion.level}  •  ${formatNumber(champion.exp)} EXP`,
			attachment: stream
		}, event.threadID, cleanup, event.messageID);
	},

	buildRankTopCard
};
