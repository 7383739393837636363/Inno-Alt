"use strict";

const AUTHOR = "Saan and Mahuya Adhikari";
const MAX_WARNS = 3;
const STICKER_WINDOW_MS = 2000;
const STICKER_LIMIT = 3;
const AUTO_WARN_COOLDOWN_MS = 5000;
const BOT_BAN_MS = 30 * 60 * 1000;

const stickerHits = new Map();
const lastAutoWarn = new Map();

function hitKey(threadID, userID) {
	return `${threadID}:${userID}`;
}

function cleanupMaps(now) {
	if (stickerHits.size > 5000) {
		for (const [key, hits] of stickerHits) {
			if (!hits.some(time => now - time <= STICKER_WINDOW_MS))
				stickerHits.delete(key);
		}
	}
	if (lastAutoWarn.size > 5000) {
		for (const [key, time] of lastAutoWarn) {
			if (now - time > AUTO_WARN_COOLDOWN_MS * 2)
				lastAutoWarn.delete(key);
		}
	}
}

function currentBotID(api) {
	try { return String(api.getCurrentUserID()); }
	catch (e) { return ""; }
}

function adminIDs() {
	const cfg = (global.GoatBot && global.GoatBot.config) || {};
	const ids = [].concat(cfg.adminBot || [], cfg.developer || []).map(String);
	return Array.from(new Set(ids.filter(Boolean)));
}

function protectedUser(uid, api) {
	const botID = currentBotID(api);
	return adminIDs().includes(String(uid)) || (botID && String(uid) === botID);
}

function targetFrom(event, args, senderID) {
	if (Object.keys((event && event.mentions) || {}).length)
		return Object.keys(event.mentions)[0];
	if (event && event.messageReply && event.messageReply.senderID)
		return event.messageReply.senderID;
	if (args && args[1] && /^\d{3,}$/.test(String(args[1])))
		return String(args[1]);
	if (args && args[0] && /^\d{3,}$/.test(String(args[0])))
		return String(args[0]);
	return senderID;
}

function stickerCount(event) {
	const attachments = event && event.attachments;
	if (!attachments) return 0;
	const list = Array.isArray(attachments) ? attachments : Object.values(attachments);
	return list.filter(item => item && (
		String(item.type || "").toLowerCase() === "sticker" ||
		String(item.typeid || "").toLowerCase() === "sticker"
	)).length;
}

function warningReason(args, event) {
	const list = Array.isArray(args) ? args : [];
	const hasTargetToken = Object.keys((event && event.mentions) || {}).length > 0 ||
		/^\d{3,}$/.test(String(list[1] || ""));
	return list.slice(hasTargetToken ? 2 : 1).join(" ").trim() || "No reason given";
}

async function displayName(usersData, uid) {
	try {
		const name = await usersData.getName(uid, false);
		if (name) return String(name);
	}
	catch (e) {}
	return String(uid);
}

async function buildNotice({ uid, name, count, reason, note, threadData, api, usersData }) {
	const botAdmins = adminIDs().filter(id => id !== String(uid) && id !== currentBotID(api));
	const groupAdmins = ((threadData && threadData.adminIDs) || []).map(String)
		.filter(id => id !== String(uid) && /^\d{3,}$/.test(id));
	const notifiedIDs = Array.from(new Set([String(uid), ...groupAdmins, ...botAdmins]));

	const mentions = await Promise.all(notifiedIDs.map(async id => ({
		tag: `@${await displayName(usersData, id)}`,
		id
	})));

	const body =
		`⚠️ ${mentions[0].tag} received warning ${count}/${MAX_WARNS}.\n` +
		`Reason: ${reason}\n` +
		(note ? `${note}\n` : "") +
		`Notified admins: ${mentions.slice(1).map(item => item.tag).join(", ") || "none"}`;

	return { body, mentions, botAdmins };
}

async function notifyBotAdmins(api, botAdmins, text) {
	await Promise.allSettled(botAdmins.map(id => api.sendMessage(text, id)));
}

async function applyWarning({ api, message, event, threadsData, usersData, threadData, uid, reason, by, prefix }) {
	const threadID = event.threadID;
	const now = Date.now();
	const warnList = await threadsData.get(threadID, "data.warn", []);
	if (!Array.isArray(warnList)) warnList.length = 0;

	const userData = await usersData.get(uid).catch(() => null);
	const rawBan = Number((userData && userData.data && userData.data.warnGuard && userData.data.warnGuard.bannedUntil) || 0);

	// Active 30-minute bot ban: stay silent, the first notice was already sent.
	if (rawBan > now)
		return { count: MAX_WARNS, skipped: true, banned: true };

	// Ban expired: start fresh so the user can actually use the bot again.
	let entry = warnList.find(user => String(user.userID) === String(uid));
	if (rawBan && rawBan <= now) {
		if (entry) entry.list = [];
		try {
			await usersData.set(uid, { bannedUntil: 0, notifiedFor: 0, clearedAt: now }, "data.warnGuard");
		}
		catch (e) {}
	}

	if (!entry) {
		entry = { userID: String(uid), list: [] };
		warnList.push(entry);
	}
	if (!Array.isArray(entry.list)) entry.list = [];

	entry.list.push({
		reason: reason || "No reason given",
		dateTime: new Date().toLocaleString("en-GB"),
		by: by || uid
	});
	await threadsData.set(threadID, warnList, "data.warn");

	const count = Math.min(entry.list.length, MAX_WARNS);
	const name = await displayName(usersData, uid);
	let note = "";

	if (count >= MAX_WARNS) {
		let removed = false;
		try {
			await api.removeUserFromGroup(uid, threadID);
			removed = true;
		}
		catch (e) {
			removed = false;
		}

		if (removed) {
			note = "The member was removed from the group.";
		}
		else {
			const until = now + BOT_BAN_MS;
			try {
				await usersData.set(uid, {
					bannedUntil: until,
					notifiedFor: until,
					reason: reason || "Sticker spam",
					createdAt: now
				}, "data.warnGuard");
			}
			catch (e) {}
			note = `Bot could not remove the member, so they are banned from using the bot for 30 minutes. This notice is sent only once. Use ${prefix}warn remove (reply or mention) to clear it early.`;
		}
	}
	else {
		note = `${MAX_WARNS - count} more warning(s) before removal.`;
	}

	const notice = await buildNotice({
		uid, name, count, reason: reason || "No reason given", note, threadData, api, usersData
	});

	if (message && typeof message.reply === "function" && event.messageID) {
		try { await message.reply(notice); }
		catch (e) {
			try { await api.sendMessage(notice, threadID); }
			catch (err) {}
		}
	}
	else {
		try { await api.sendMessage(notice, threadID); }
		catch (e) {}
	}

	await notifyBotAdmins(api, notice.botAdmins, `[GROUP WARNING]\n${notice.body}`);

	return { count, removed: count >= MAX_WARNS && note.startsWith("The member"), banned: count >= MAX_WARNS && note.startsWith("Bot could not") };
}

module.exports = {
	config: {
		name: "warn",
		version: "3.0.0",
		author: AUTHOR,
		countDown: 5,
		role: 0,
		category: "group",
		shortDescription: "Warn members with automatic 3-strike removal and sticker-spam guard",
		guide: {
			en: "{pn} @user <reason>   warn a member\n" +
				"{pn} list              list warned members\n" +
				"{pn} listban           list members at 3 warnings\n" +
				"{pn} info [@user|uid]  show warning details\n" +
				"{pn} unwarn [@user|uid] remove the last warning\n" +
				"{pn} unban [@user|uid]  clear all warnings\n" +
				"{pn} remove [@user|uid] bot admin: clear warnings and bot ban\n" +
				"{pn} reset             clear all warning data"
		}
	},

	langs: {
		en: {
			stickerSpam: "Sticker spam"
		}
	},

	onChat: async function ({ api, message, event, threadsData, usersData, getLang }) {
		try {
			const count = stickerCount(event);
			if (!count || !event.senderID) return;
			if (protectedUser(event.senderID, api)) return;

			const key = hitKey(event.threadID, event.senderID);
			const now = Date.now();
			cleanupMaps(now);
			const hits = (stickerHits.get(key) || []).filter(time => now - time <= STICKER_WINDOW_MS);
			for (let i = 0; i < count; i++) hits.push(now);

			if (hits.length < STICKER_LIMIT) {
				stickerHits.set(key, hits);
				return;
			}

			stickerHits.delete(key);
			const lastWarn = lastAutoWarn.get(key) || 0;
			if (now - lastWarn < AUTO_WARN_COOLDOWN_MS) return;
			lastAutoWarn.set(key, now);

			const threadData = await threadsData.get(event.threadID);
			const reason = (getLang && getLang("stickerSpam")) || "Sticker spam";
			await applyWarning({
				api, message, event, threadsData, usersData, threadData,
				uid: event.senderID, reason, by: event.senderID,
				prefix: (global.utils && global.utils.getPrefix && global.utils.getPrefix(event.threadID)) || "/"
			});
		}
		catch (err) {
			console.error("[WARN AUTO]", err && err.message ? err.message : err);
		}
	},

	onStart: async function ({ api, message, event, args, threadsData, usersData, prefix, role, getLang }) {
		const threadID = event.threadID;
		const workingArgs = Array.prototype.slice.call(args || []);
		const knownModes = ["help", "list", "listban", "info", "check", "unwarn", "unban", "remove", "reset", "warn"];
		let mode = String(workingArgs[0] || "").toLowerCase();

		// {pn} @user <reason> and {pn} <uid> <reason> are also valid warn calls.
		if (!knownModes.includes(mode) && (
			Object.keys(event.mentions || {}).length ||
			(event.messageReply && event.messageReply.senderID) ||
			/^\d{3,}$/.test(mode)
		)) {
			workingArgs.unshift("warn");
			mode = "warn";
		}

		const warnList = await threadsData.get(threadID, "data.warn", []);
		if (!Array.isArray(warnList)) warnList.length = 0;
		const save = () => threadsData.set(threadID, warnList, "data.warn");

		if (!mode || mode === "help")
			return message.reply(
				`Warn system by ${AUTHOR}\n` +
				`Usage:\n${prefix}warn @user <reason>\n${prefix}warn list\n${prefix}warn listban\n` +
				`${prefix}warn info [@user|uid]\n${prefix}warn unwarn [@user|uid]\n` +
				`${prefix}warn unban [@user|uid]\n${prefix}warn remove [@user|uid]\n${prefix}warn reset`
			);

		if (mode === "list" || mode === "listban") {
			const rows = await Promise.all(warnList.map(async user => {
				const count = (user.list || []).length;
				if (mode === "listban" && count < MAX_WARNS) return null;
				const name = await displayName(usersData, user.userID);
				return `• ${name} (${user.userID}): ${count} warning${count === 1 ? "" : "s"}`;
			}));
			const lines = rows.filter(Boolean);
			if (!lines.length) return message.reply({ body: `No ${mode === "listban" ? "banned" : "warned"} members.` });
			return message.reply({ body: `${mode === "listban" ? "Banned" : "Warned"} members:\n${lines.join("\n")}` });
		}

		if (mode === "info" || mode === "check") {
			const uid = targetFrom(event, workingArgs, event.senderID);
			if (!uid || !/^\d{3,}$/.test(String(uid))) return message.reply({ body: "Please tag a user, reply, or give a valid UID." });
			const entry = warnList.find(user => String(user.userID) === String(uid));
			const name = await displayName(usersData, uid);
			if (!entry || !(entry.list || []).length)
				return message.reply({ body: `${name} (${uid}) has no warnings.` });
			const rows = entry.list.map((w, i) => `${i + 1}. ${w.reason || "No reason"} — ${w.dateTime}`);
			return message.reply({ body: `Warnings for ${name} (${uid}):\n${rows.join("\n")}` });
		}

		if (mode === "remove") {
			if (Number(role || 0) < 3 && !protectedUser(event.senderID, api))
				return message.reply({ body: "Only bot admins can clear a bot ban." });
			const uid = targetFrom(event, workingArgs, null);
			if (!uid || !/^\d{3,}$/.test(String(uid))) return message.reply({ body: "Please reply to the user, mention them, or give a valid UID." });
			const index = warnList.findIndex(user => String(user.userID) === String(uid));
			if (index !== -1) warnList.splice(index, 1);
			await save();
			try {
				await usersData.set(uid, {
					bannedUntil: 0,
					notifiedFor: 0,
					clearedBy: event.senderID,
					clearedAt: Date.now()
				}, "data.warnGuard");
			}
			catch (e) {}
			stickerHits.delete(hitKey(threadID, uid));
			lastAutoWarn.delete(hitKey(threadID, uid));
			const name = await displayName(usersData, uid);
			return message.reply({ body: `✅ ${name} (${uid}) can use the bot again. All warnings and the bot ban were cleared.` });
		}

		if (Number(role || 0) < 1)
			return message.reply({ body: "Only group admins can manage warnings." });

		if (mode === "reset") {
			await threadsData.set(threadID, [], "data.warn");
			return message.reply({ body: "All warning data has been cleared." });
		}

		if (mode === "unwarn" || mode === "unban") {
			const uid = targetFrom(event, workingArgs, event.senderID);
			if (!uid || !/^\d{3,}$/.test(String(uid))) return message.reply({ body: "Please tag a user, reply, or give a valid UID." });
			const index = warnList.findIndex(user => String(user.userID) === String(uid));
			if (index === -1) return message.reply({ body: `No warning data found for ${uid}.` });

			if (mode === "unban") {
				if ((warnList[index].list || []).length < MAX_WARNS)
					return message.reply({ body: `${uid} is not at the warning threshold.` });
				warnList.splice(index, 1);
				await save();
				return message.reply({ body: `${uid} has been unbanned and all warnings were cleared.` });
			}

			const list = warnList[index].list || [];
			if (!list.length) {
				warnList.splice(index, 1);
				await save();
				return message.reply({ body: `${uid} has no warnings to remove.` });
			}
			list.pop();
			if (!list.length) warnList.splice(index, 1);
			await save();
			return message.reply({ body: `Removed the last warning from ${uid}. ${list.length} warning(s) remain.` });
		}

		if (mode === "warn") {
			const uid = targetFrom(event, workingArgs, event.messageReply ? event.messageReply.senderID : null);
			if (!uid || !/^\d{3,}$/.test(String(uid)))
				return message.reply({ body: "Please tag a user, reply to their message, or give a valid UID." });
			if (protectedUser(uid, api))
				return message.reply({ body: "That user is protected and cannot be warned." });

			const reason = warningReason(workingArgs, event);
			const threadData = await threadsData.get(threadID);
			await applyWarning({
				api, message, event, threadsData, usersData, threadData,
				uid, reason, by: event.senderID, prefix
			});
			return;
		}

		return message.reply({ body: `Unknown option "${mode}". Use ${prefix}warn for the command list.` });
	}
};
