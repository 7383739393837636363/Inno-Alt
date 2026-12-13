'use strict';
// Shared core for all (pair) commands.
// Guarantees: offline font conversion, gender-safe match selection,
// timeout + fallback for every remote image, and safe output cleanup.

const axios = require('axios');
const { createCanvas, loadImage } = require('canvas');
const fs = require('fs');
const path = require('path');
const { convert: convertStyle } = require('./textEngine.js');
const profileMedia = require('./profileMedia.js');

const AVATAR_TOKEN = '6628568379%7Cc1e620fa708a1d5696fb991c1bde5662';
const IMAGE_TIMEOUT = 8000;
const CACHE_DIR = path.join(__dirname, 'scripts', 'cmds', 'cache');
const PAIR_MENTION_COST = 2000;
const PAIR_CUSTOM_COST = 5000000;

function isBotAdmin(userID) {
	const cfg = (global.GoatBot && global.GoatBot.config) || {};
	const ids = [].concat(cfg.adminBot || [], cfg.developer || []).map(String);
	return ids.includes(String(userID));
}

function extractUidFromToken(value) {
	const raw = decodeURIComponent(String(value == null ? '' : value).trim());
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
	let raw = String(value == null ? '' : value).trim();
	if (!raw) return '';

	if (/^m\.me\//i.test(raw))
		return 'https://www.facebook.com/' + raw.replace(/^m\.me\//i, '');

	const messengerUsername = raw.match(/messenger\.com\/t\/([^/?#]+)/i);
	if (messengerUsername && !/^\d{3,}$/.test(messengerUsername[1]))
		return 'https://www.facebook.com/' + messengerUsername[1];

	if (/^https?:\/\//i.test(raw)) return raw;
	if (/^(?:www\.|m\.|mbasic\.|web\.)?(?:facebook|fb|messenger)\.com\//i.test(raw))
		return 'https://' + raw;

	return raw;
}

async function resolveCustomTarget(event) {
	const body = String((event && event.body) || '').trim();
	const tokens = body.split(/\s+/).slice(1);
	for (const token of tokens) {
		const direct = extractUidFromToken(token);
		if (direct) return direct;

		if (/facebook\.com|fb\.com|messenger\.com|m\.me/i.test(token) && global.utils && typeof global.utils.findUid === 'function') {
			let timer = null;
			try {
				const timeout = new Promise(resolve => {
					timer = setTimeout(() => resolve(null), 10000);
				});
				const resolved = await Promise.race([
					global.utils.findUid(normalizeSocialLink(token)),
					timeout
				]);
				const text = String(resolved == null ? '' : resolved).trim();
				if (/^\d{3,}$/.test(text)) return text;
			}
			catch (_e) {}
			finally {
				if (timer) clearTimeout(timer);
			}
		}
	}
	return null;
}

function bold(text) {
	return convertStyle(text, 'bold');
}

function avatarUrl(id) {
	return `https://graph.facebook.com/${id}/picture?width=720&height=720&access_token=${AVATAR_TOKEN}`;
}

// Facebook returns gender as 1/2 (older API) or "male"/"female" (GraphQL).
function resolveGender(value) {
	if (value == null) return null;
	if (typeof value === 'number') {
		if (value === 2) return 'MALE';
		if (value === 1) return 'FEMALE';
		return null;
	}
	const s = String(value).trim().toUpperCase();
	if (s === 'MALE' || s === '2' || s === 'M') return 'MALE';
	if (s === 'FEMALE' || s === '1' || s === 'F') return 'FEMALE';
	return null;
}

// Pick an opposite-gender member when possible, otherwise any other member.
// This makes the command work even when gender data is missing entirely.
function pickMatch(users, senderID) {
	const list = Array.isArray(users) ? users.filter(u => u && u.id) : [];
	const others = list.filter(u => String(u.id) !== String(senderID));
	if (!others.length) return null;

	const me = list.find(u => String(u.id) === String(senderID));
	const myGender = resolveGender(me && me.gender);
	if (myGender) {
		const opposite = myGender === 'MALE' ? 'FEMALE' : 'MALE';
		const candidates = others.filter(u => resolveGender(u.gender) === opposite);
		if (candidates.length)
			return candidates[Math.floor(Math.random() * candidates.length)];
	}
	return others[Math.floor(Math.random() * others.length)];
}

function convertName(text, fallback) {
	const value = String(text || '').trim() || String(fallback || '');
	const clean = value
		.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
	// Mathematical-bold letters look fine for plain English names, but mixed
	// Bengali/emoji names can show missing-glyph boxes on some devices.
	return /^[\x20-\x7E]+$/.test(clean) ? convertStyle(clean, 'bold') : clean;
}

async function loadImageSafe(url) {
	if (!url) return null;
	try {
		const res = await axios.get(url, {
			responseType: 'arraybuffer',
			timeout: 12000,
			maxRedirects: 5,
			headers: { 'User-Agent': 'Mozilla/5.0' }
		});
		if (!res || !res.data || !res.data.length) return null;
		const buf = Buffer.from(res.data);
		const ct = String(res.headers && res.headers['content-type'] || '').toLowerCase();
		const magic = (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
			(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
			(buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46);
		if (!magic && !ct.startsWith('image/')) return null;
		return await loadImage(buf);
	}
	catch (_e) { return null; }
}

// Profile pictures come from the same stalk API that pfp.js uses.
// Falls back to the old Graph URL if that API has no usable image.
async function loadProfileAvatar(id) {
	try {
		const urls = await profileMedia.getImageUrls(id);
		for (const url of urls) {
			const img = await loadImageSafe(url);
			if (img) return img;
		}
	}
	catch (_e) { /* fall through */ }
	// Graph fallback at decreasing sizes: the largest size occasionally
	// 400s for restricted profiles while a smaller one still returns.
	for (const size of [720, 512, 256]) {
		const url = `https://graph.facebook.com/${id}/picture?width=${size}&height=${size}&access_token=${AVATAR_TOKEN}`;
		const img = await loadImageSafe(url);
		if (img) return img;
	}
	return null;
}

function gradient(ctx, width, height, from, to) {
	const g = ctx.createLinearGradient(0, 0, width, height);
	g.addColorStop(0, from);
	g.addColorStop(1, to);
	ctx.fillStyle = g;
	ctx.fillRect(0, 0, width, height);
}

function placeholder(ctx, x, y, size, letter) {
	ctx.save();
	ctx.fillStyle = 'rgba(255,255,255,0.25)';
	ctx.fillRect(x, y, size, size);
	ctx.fillStyle = '#ffffff';
	ctx.font = `bold ${Math.max(18, Math.floor(size / 2))}px sans-serif`;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(String(letter || '?').toUpperCase(), x + size / 2, y + size / 2);
	ctx.restore();
}

// shape: 'circle' | 'box'. border: css color or null.
function drawAvatar(ctx, img, x, y, size, border, shape, letter) {
	ctx.save();
	if (shape === 'circle') {
		ctx.beginPath();
		ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
		ctx.closePath();
		ctx.clip();
	}
	if (img) ctx.drawImage(img, x, y, size, size);
	else placeholder(ctx, x, y, size, letter);
	ctx.restore();

	if (border) {
		ctx.save();
		ctx.strokeStyle = border;
		ctx.lineWidth = Math.max(3, Math.floor(size / 22));
		if (shape === 'circle') {
			ctx.beginPath();
			ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
			ctx.stroke();
		}
		else ctx.strokeRect(x, y, size, size);
		ctx.restore();
	}
}

async function run({ api, event, style, usersData }) {
	let outputPath = null;
	const reply = text => api.sendMessage(bold(text), event.threadID, event.messageID);

	try {
		const threadData = await api.getThreadInfo(event.threadID);
		const users = (threadData && threadData.userInfo) || [];

		// A normal pair is free. Mentioning costs 2K. A custom Facebook URL,
		// Messenger URL or UID costs 5M. Bot admins use paid pairing for free.
		const customID = await resolveCustomTarget(event);
		const mentionID = Object.keys(event.mentions || {})
			.find(id => String(id) !== String(event.senderID));
		let match = null;
		let paidCost = 0;

		if (customID) {
			if (String(customID) === String(event.senderID))
				return reply('INVALID TARGET\nYou cannot pair with yourself.');

			match = users.find(u => String(u.id) === String(customID)) || { id: customID, name: null };
			if (!match.name && usersData && typeof usersData.get === 'function') {
				try {
					const targetData = await usersData.get(customID);
					match.name = targetData && targetData.name;
				}
				catch (_e) {}
			}
			if (!match.name) match.name = customID;
			paidCost = PAIR_CUSTOM_COST;
		}
		else if (mentionID) {
			match = users.find(u => String(u.id) === String(mentionID)) ||
				{ id: mentionID, name: event.mentions[mentionID] };
			paidCost = PAIR_MENTION_COST;
		}
		else {
			match = pickMatch(users, event.senderID);
		}

		if (paidCost > 0 && !isBotAdmin(event.senderID)) {
			if (!usersData || typeof usersData.get !== 'function' || typeof usersData.set !== 'function')
				return reply('WALLET UNAVAILABLE\nPaid pairing needs the wallet database.');

			const sender = await usersData.get(event.senderID) || {};
			const balance = Math.max(0, Math.floor(Number(sender.money) || 0));
			if (balance < paidCost) {
				const needed = paidCost.toLocaleString('en-US');
				return reply(`INSUFFICIENT BALANCE\nYou need ${needed} coins to pair with this Facebook URL, Messenger URL, or UID.`);
			}
			await usersData.set(event.senderID, { money: balance - paidCost });
		}

		if (!match)
			return reply('NO MEMBER FOUND\nNo group member was found.');

		const me = users.find(u => String(u.id) === String(event.senderID)) || {};
		const senderName = convertName(me.name || event.senderID, event.senderID);
		const matchName = convertName(match.name || match.id, match.id);

		const width = style.width;
		const height = style.height;
		const canvas = createCanvas(width, height);
		const ctx = canvas.getContext('2d');

		const bg = await loadImageSafe(style.background);
		if (bg) ctx.drawImage(bg, 0, 0, width, height);
		else gradient(ctx, width, height, style.from || '#ff9a9e', style.to || '#fad0c4');

		const [imgOne, imgTwo] = await Promise.all([
			loadProfileAvatar(event.senderID),
			loadProfileAvatar(match.id)
		]);

		if (typeof style.drawAvatars === 'function')
			style.drawAvatars(ctx, imgOne, imgTwo, width, height, senderName, matchName);

		const percent = style.percent
			? style.percent()
			: Math.floor(Math.random() * 31) + 70;
		// Keep the original pair caption syntax for every command. A mention
		// charge is silent - no public "2K deducted" line in the caption.
		const body = style.message(senderName, matchName, percent);

		if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
		outputPath = path.join(CACHE_DIR, `pair_${event.senderID}_${Date.now()}.png`);
		fs.writeFileSync(outputPath, canvas.toBuffer('image/png'));

		const payload = { body, attachment: fs.createReadStream(outputPath) };
		if (typeof style.mentions === 'function')
			payload.mentions = style.mentions(event.senderID, match.id, me.name, match.name);

		return api.sendMessage(
			payload,
			event.threadID,
			() => { try { if (outputPath && fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_e) {} },
			event.messageID
		);
	}
	catch (error) {
		try { if (outputPath && fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_e) {}
		try {
			return reply('PAIR ERROR\nPlease try again.');
		}
		catch (_e) {}
	}
}

module.exports = {
	resolveGender, pickMatch, convertName, loadImageSafe, loadProfileAvatar,
	gradient, drawAvatar, avatarUrl, extractUidFromToken, resolveCustomTarget,
	isBotAdmin, run
};
