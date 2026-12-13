"use strict";

// Group members poster: bot owner hero (purple aura) in the middle,
// group admins big on top section, members in a smaller grid below —
// every avatar in a circle with the name underneath. HD canvas image.

const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const Canvas = require("canvas");

const { createCanvas, loadImage, GlobalFonts } = Canvas;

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
	} catch (e) { /* default font fallback */ }
}

const FONT_TITLE = (s) => `800 ${s}px BeVietnamPro-Bold, HindSiliguri, sans-serif`;
const FONT_NAME = (s) => `600 ${s}px HindSiliguri, BeVietnamPro-SemiBold, sans-serif`;
const FONT_SUB = (s) => `500 ${s}px HindSiliguri, BeVietnamPro-Regular, sans-serif`;

function fitFont(ctx, text, maxWidth, startSize, makeFont) {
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

function avatarUrl(id) {
	return `https://graph.facebook.com/${id}/picture?width=512&height=512&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`;
}

function avatarUrls(id) {
	return [
		`https://graph.facebook.com/${id}/picture?width=720&height=720&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`,
		avatarUrl(id),
		`https://graph.facebook.com/${id}/picture?width=256&height=256&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`
	];
}

function looksLikeImage(buf, contentType) {
	if (!buf || !buf.length) return false;
	if (String(contentType || "").toLowerCase().startsWith("image/")) return true;
	return (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
		(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47);
}

async function loadFromUrl(url) {
	const res = await axios.get(url, {
		responseType: "arraybuffer",
		timeout: 15000,
		maxRedirects: 5,
		headers: { "User-Agent": "Mozilla/5.0" }
	});
	const buf = Buffer.from(res.data);
	if (!looksLikeImage(buf, res.headers && res.headers["content-type"])) return null;
	return await loadImage(buf);
}

async function fetchAvatar(id) {
	// Stalk proxy first (same source pair/pfp use), then graph at 3 sizes.
	// One dead/slow source must not leave a purple hole in the poster.
	try {
		const profileMedia = require("../../profileMedia.js");
		for (const url of await profileMedia.getImageUrls(id)) {
			try {
				const img = await loadFromUrl(url);
				if (img) return img;
			} catch (e) { /* next source */ }
		}
	} catch (e) { /* fall through to graph */ }
	for (const url of avatarUrls(id)) {
		try {
			const img = await loadFromUrl(url);
			if (img) return img;
		} catch (e) { /* next size */ }
	}
	return null;
}

// Small concurrency pool so 50+ avatars do not take forever.
async function fetchAvatars(ids) {
	const map = new Map();
	let index = 0;
	async function worker() {
		while (index < ids.length) {
			const id = ids[index++];
			map.set(id, await fetchAvatar(id));
		}
	}
	await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
	return map;
}

function mulberry32(seed) {
	return function () {
		seed |= 0; seed = seed + 0x6D2B79F5 | 0;
		let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
		t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
		return ((t ^ t >>> 14) >>> 0) / 4294967296;
	};
}

function drawAvatar(ctx, img, cx, cy, r, ringGradient, glowColor, label) {
	ctx.save();
	if (glowColor) {
		ctx.shadowColor = glowColor;
		ctx.shadowBlur = r * 0.45;
	}
	ctx.beginPath();
	ctx.arc(cx, cy, r, 0, Math.PI * 2);
	ctx.fillStyle = "#241547";
	ctx.fill();
	ctx.restore();

	ctx.save();
	ctx.beginPath();
	ctx.arc(cx, cy, r, 0, Math.PI * 2);
	ctx.clip();
	if (img) {
		ctx.drawImage(img, cx - r, cy - r, r * 2, r * 2);
	} else {
		const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
		g.addColorStop(0, "#4c1d95");
		g.addColorStop(1, "#1e1b4b");
		ctx.fillStyle = g;
		ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
		// Initials instead of an empty purple hole when every source failed.
		const initial = String(label || "?").trim().charAt(0).toUpperCase() || "?";
		ctx.fillStyle = "#ffffff";
		ctx.font = `800 ${Math.round(r * 0.95)}px HindSiliguri, sans-serif`;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(initial, cx, cy + r * 0.05);
	}
	// glossy top highlight for a 3D feel
	const hl = ctx.createLinearGradient(cx, cy - r, cx, cy + r * 0.4);
	hl.addColorStop(0, "rgba(255,255,255,0.22)");
	hl.addColorStop(1, "rgba(255,255,255,0)");
	ctx.fillStyle = hl;
	ctx.fillRect(cx - r, cy - r, r * 2, r * 1.4);
	ctx.restore();

	ctx.save();
	ctx.beginPath();
	ctx.arc(cx, cy, r, 0, Math.PI * 2);
	ctx.lineWidth = Math.max(4, r * 0.045);
	ctx.strokeStyle = ringGradient;
	ctx.stroke();
	ctx.strokeStyle = "rgba(255,255,255,0.35)";
	ctx.lineWidth = Math.max(2, r * 0.018);
	ctx.beginPath();
	ctx.arc(cx, cy, r - ctx.lineWidth - 2, 0, Math.PI * 2);
	ctx.stroke();
	ctx.restore();
}

function drawName(ctx, text, cx, cy, maxWidth, size) {
	const fitted = fitFont(ctx, text, maxWidth, size, FONT_NAME);
	ctx.font = FONT_NAME(fitted.size);
	ctx.fillStyle = "#ffffff";
	ctx.shadowColor = "rgba(0,0,0,0.55)";
	ctx.shadowBlur = 6;
	ctx.fillText(fitted.text, cx, cy);
	ctx.shadowBlur = 0;
}

module.exports = {
	config: {
		name: "groupmemberpic",
		aliases: ["gmpic", "grouppic"],
		version: "1.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 15,
		role: 0,
		category: "Group",
		shortDescription: { en: "HD poster of group members: owner hero, admins, then members" },
		longDescription: { en: "Draws a high-quality group poster: bot owner in a big purple-aura circle, group admins big with names, then members in a smaller grid with names. Optional argument sets how many members to draw (10-120, default 50)." },
		guide: { en: "{pn} | {pn} <member limit 10-120>" }
	},

	onStart: async function ({ api, event, message, usersData }) {
		const threadID = event.threadID;
		const messageID = event.messageID;
		const send = (body, attachment) => api.sendMessage(
			attachment ? { body, attachment } : body,
			threadID,
			() => {},
			messageID
		);

		try {
			const threadInfo = await api.getThreadInfo(threadID);
			const participants = (threadInfo.participantIDs || []).map(String);
			if (!participants.length) return send("❌ | Ei group-er member list pawa jayni.");

			const botID = (() => { try { return String(api.getCurrentUserID()); } catch (e) { return null; } })();
			const cfg = global.GoatBot?.config || {};
			const ownerID = String((cfg.developer && cfg.developer[0]) || (cfg.adminBot && cfg.adminBot[0]) || "");

			const adminIDs = [...new Set((threadInfo.adminIDs || []).map(a => String((a && a.id) || a)))];
			const nameMap = new Map();
			for (const u of threadInfo.userInfo || []) {
				if (u && u.id != null) nameMap.set(String(u.id), String(u.name || ""));
			}
			const nameOf = (id) => {
				if (nameMap.get(id)) return nameMap.get(id);
				try {
					const dbName = usersData && typeof usersData.getNameInDB === "function" ? usersData.getNameInDB(id) : null;
					if (dbName) return dbName;
				} catch (e) { /* ignore */ }
				return "User " + String(id).slice(-4);
			};

			const requested = parseInt(argsLimit(event), 10);
			const maxMembers = Number.isFinite(requested) ? Math.min(120, Math.max(10, requested)) : 50;

			const shownAdmins = adminIDs.filter(id => id !== botID && id !== ownerID).slice(0, 12);
			let shownMembers = participants.filter(id => id !== botID && id !== ownerID && !shownAdmins.includes(id));
			const totalMembers = participants.length;
			if (shownMembers.length > maxMembers) shownMembers = shownMembers.slice(0, maxMembers);
			const hiddenCount = Math.max(0, participants.filter(id => id !== botID && id !== ownerID && !shownAdmins.includes(id)).length - shownMembers.length);

			const allIDs = [...new Set([ownerID, ...shownAdmins, ...shownMembers].filter(Boolean))];
			const avatars = await fetchAvatars(allIDs);

			// ---- layout ----
			const W = 1600;
			const PAD = 80;
			const heroR = 175;
			const adminCols = 4, adminR = 95, adminCellW = (W - PAD * 2) / adminCols, adminCellH = adminR * 2 + 82;
			const memberCols = 6, memberR = 70, memberCellW = (W - PAD * 2) / memberCols, memberCellH = memberR * 2 + 68;
			const adminRows = Math.max(1, Math.ceil(shownAdmins.length / adminCols) || 0);
			let memberRows = Math.max(0, Math.ceil(shownMembers.length / memberCols));

			function computeHeight(mRows) {
				let h = 70 + 96 + 60 + 48; // top pad + title + subtitle + stats
				h += 58; // owner label pill
				h += heroR * 2 + 92; // hero circle + name
				if (shownAdmins.length) h += 74 + adminRows * adminCellH + 26;
				h += 74 + mRows * memberCellH; // members title + grid
				if (hiddenCount > 0) h += 46;
				h += 84; // footer
				return h;
			}
			let H = computeHeight(memberRows);
			while (H > 4200 && shownMembers.length > 10) {
				shownMembers = shownMembers.slice(0, -10);
				memberRows = Math.max(0, Math.ceil(shownMembers.length / memberCols));
				H = computeHeight(memberRows);
			}

			const canvas = createCanvas(W, H);
			const ctx = canvas.getContext("2d");

			// background: deep purple gradient + soft glows + sparkle dots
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

			let cursor = 70;
			// title
			ctx.font = FONT_TITLE(82);
			const titleGrad = ctx.createLinearGradient(W / 2 - 320, 0, W / 2 + 320, 0);
			titleGrad.addColorStop(0, "#c084fc");
			titleGrad.addColorStop(0.5, "#ffffff");
			titleGrad.addColorStop(1, "#e879f9");
			ctx.fillStyle = titleGrad;
			ctx.shadowColor = "rgba(168,85,247,0.65)";
			ctx.shadowBlur = 26;
			ctx.fillText("GROUP MEMBERS", W / 2, cursor + 48);
			ctx.shadowBlur = 0;
			cursor += 96;

			// group name
			const grp = fitFont(ctx, threadInfo.threadName || "Facebook Group", W - PAD * 2 - 120, 46, FONT_SUB);
			ctx.font = FONT_SUB(grp.size);
			ctx.fillStyle = "#ddd6fe";
			ctx.fillText(grp.text, W / 2, cursor + 30);
			cursor += 60;

			// stats
			ctx.font = FONT_SUB(36);
			ctx.fillStyle = "#a78bfa";
			ctx.fillText(`${totalMembers} Members  •  ${adminIDs.length} Admins`, W / 2, cursor + 24);
			cursor += 48;

			// ---- bot owner hero (purple aura, middle top) ----
			if (ownerID) {
				const labelW = 300, labelH = 46;
				const lx = W / 2 - labelW / 2;
				const pill = ctx.createLinearGradient(lx, 0, lx + labelW, 0);
				pill.addColorStop(0, "#7c3aed");
				pill.addColorStop(1, "#d946ef");
				ctx.fillStyle = pill;
				ctx.beginPath();
				if (ctx.roundRect) ctx.roundRect(lx, cursor, labelW, labelH, 23); else ctx.rect(lx, cursor, labelW, labelH);
				ctx.fill();
				ctx.font = FONT_TITLE(28);
				ctx.fillStyle = "#ffffff";
				ctx.fillText("BOT OWNER", W / 2, cursor + labelH / 2 + 2);
				cursor += 58;

				const heroCX = W / 2;
				const heroCY = cursor + heroR;
				// aura layers
				const aura = ctx.createRadialGradient(heroCX, heroCY, heroR * 0.7, heroCX, heroCY, heroR * 1.55);
				aura.addColorStop(0, "rgba(168,85,247,0.50)");
				aura.addColorStop(0.6, "rgba(147,51,234,0.22)");
				aura.addColorStop(1, "rgba(147,51,234,0)");
				ctx.fillStyle = aura;
				ctx.beginPath();
				ctx.arc(heroCX, heroCY, heroR * 1.55, 0, Math.PI * 2);
				ctx.fill();

				const heroRing = ctx.createLinearGradient(heroCX - heroR, heroCY - heroR, heroCX + heroR, heroCY + heroR);
				heroRing.addColorStop(0, "#f0abfc");
				heroRing.addColorStop(0.5, "#a855f7");
				heroRing.addColorStop(1, "#facc15");
				drawAvatar(ctx, avatars.get(ownerID), heroCX, heroCY, heroR, heroRing, "rgba(168,85,247,0.85)", nameOf(ownerID));

				// sparkles around hero
				ctx.fillStyle = "rgba(250,204,21,0.9)";
				for (const [sx, sy, sr] of [[-1.25, -0.9, 7], [1.3, -0.7, 6], [-1.35, 0.55, 5], [1.28, 0.8, 7], [-0.5, -1.35, 5], [0.65, -1.3, 6]]) {
					ctx.beginPath();
					ctx.arc(heroCX + sx * heroR, heroCY + sy * heroR, sr, 0, Math.PI * 2);
					ctx.fill();
				}

				cursor = heroCY + heroR + 52;
				drawName(ctx, nameOf(ownerID), heroCX, cursor, W - PAD * 2 - 160, 54);
				cursor += 40;
			}

			const sectionTitle = (text, y) => {
				ctx.font = FONT_TITLE(44);
				ctx.fillStyle = "#ffffff";
				ctx.shadowColor = "rgba(168,85,247,0.5)";
				ctx.shadowBlur = 14;
				ctx.fillText(text, W / 2, y);
				ctx.shadowBlur = 0;
				const tw = ctx.measureText(text).width;
				const bar = ctx.createLinearGradient(W / 2 - tw / 2, 0, W / 2 + tw / 2, 0);
				bar.addColorStop(0, "rgba(168,85,247,0)");
				bar.addColorStop(0.5, "#a855f7");
				bar.addColorStop(1, "rgba(217,70,239,0)");
				ctx.fillStyle = bar;
				ctx.fillRect(W / 2 - tw / 2, y + 32, tw, 6);
			};

			// ---- group admins (big) ----
			if (shownAdmins.length) {
				cursor += 34;
				sectionTitle("GROUP ADMINS", cursor + 24);
				cursor += 74;
				const adminRing = ctx.createLinearGradient(0, 0, W, 0);
				adminRing.addColorStop(0, "#f59e0b");
				adminRing.addColorStop(0.5, "#facc15");
				adminRing.addColorStop(1, "#f59e0b");
				shownAdmins.forEach((id, i) => {
					const col = i % adminCols, row = Math.floor(i / adminCols);
					const cx = PAD + adminCellW * (col + 0.5);
					const cy = cursor + row * adminCellH + adminR;
					drawAvatar(ctx, avatars.get(id), cx, cy, adminR, adminRing, "rgba(250,204,21,0.35)", nameOf(id));
					drawName(ctx, nameOf(id), cx, cy + adminR + 42, adminCellW - 24, 36);
				});
				cursor += adminRows * adminCellH + 26;
			}

			// ---- members (smaller grid) ----
			sectionTitle("MEMBERS", cursor + 24);
			cursor += 74;
			const memberRing = ctx.createLinearGradient(0, 0, W, 0);
			memberRing.addColorStop(0, "#8b5cf6");
			memberRing.addColorStop(1, "#d946ef");
			shownMembers.forEach((id, i) => {
				const col = i % memberCols, row = Math.floor(i / memberCols);
				const cx = PAD + memberCellW * (col + 0.5);
				const cy = cursor + row * memberCellH + memberR;
				drawAvatar(ctx, avatars.get(id), cx, cy, memberR, memberRing, null, nameOf(id));
				drawName(ctx, nameOf(id), cx, cy + memberR + 36, memberCellW - 18, 30);
			});
			cursor += memberRows * memberCellH;
			if (hiddenCount > 0) {
				ctx.font = FONT_SUB(34);
				ctx.fillStyle = "#c4b5fd";
				ctx.fillText(`+ ${hiddenCount} more members`, W / 2, cursor + 26);
				cursor += 46;
			}

			// footer
			ctx.font = FONT_SUB(32);
			ctx.fillStyle = "rgba(221,214,254,0.75)";
			ctx.fillText("Made with love by Mahuya Official", W / 2, cursor + 42);

			const cacheDir = path.join(__dirname, "cache");
			fs.ensureDirSync(cacheDir);
			const filePath = path.join(cacheDir, `groupmemberpic_${Date.now()}.png`);
			fs.writeFileSync(filePath, canvas.toBuffer("image/png"));

			return api.sendMessage({
				body: `👥 GROUP MEMBERS • ${threadInfo.threadName || "Facebook Group"}\n👑 Bot Owner + ${adminIDs.length} Admins • ${totalMembers} Members\nMade with 🤍 by Mahuya Official`,
				attachment: fs.createReadStream(filePath)
			}, threadID, () => {
				try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (e) { /* ignore */ }
			}, messageID);
		} catch (error) {
			console.error("GROUPMEMBERPIC ERROR", error);
			return send("❌ | Group member pic banano jayni: " + (error && error.message ? error.message : "try again"));
		}
	}
};

function argsLimit(event) {
	// args are not passed in the destructure above for simplicity of the
	// original signature; read the raw body tokens instead.
	const body = String(event.body || "");
	const parts = body.trim().split(/\s+/);
	const last = parts[parts.length - 1];
	return /^\d+$/.test(last) ? last : "50";
}
