"use strict";

// Developer-only database tools, matched with the bot's usersData layer
// (MongoDB/SQLite/JSON). Wallet = user.money, bank lives in user.data.bank,
// exp = user.exp, and message counts / gameplay data live inside
// user.data and move together with a full transfer.

function clone(value) {
	return value == null ? value : JSON.parse(JSON.stringify(value));
}

function parseAmount(value) {
	if (global.utils && typeof global.utils.parseMoney === "function") {
		const parsed = global.utils.parseMoney(value);
		if (Number.isFinite(parsed)) return Math.floor(parsed);
	}
	if (typeof value === "number") return Number.isFinite(value) ? Math.floor(value) : NaN;
	const raw = String(value == null ? "" : value).trim().replace(/[$,]/g, "").toLowerCase();
	const match = raw.match(/^(\d+(?:\.\d+)?)\s*([kmbt]?)$/);
	if (!match) return NaN;
	const multipliers = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
	return Math.floor(Number(match[1]) * (multipliers[match[2]] || 1));
}

function compact(value) {
	if (global.utils && typeof global.utils.formatCompact === "function")
		return global.utils.formatCompact(value);
	const n = Number(value) || 0;
	const abs = Math.abs(n);
	const units = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
	for (const [unit, suffix] of units)
		if (abs >= unit) return `${Number((n / unit).toFixed(2))}${suffix}`;
	return String(Math.round(n));
}

function bankOf(user) {
	const raw = (user && user.data && typeof user.data.bank === "object" && !Array.isArray(user.data.bank))
		? user.data.bank
		: {};
	return {
		balance: Math.max(0, Math.floor(Number(raw.balance) || 0)),
		lastInterest: Number(raw.lastInterest) || 0,
		loan: Math.max(0, Math.floor(Number(raw.loan) || 0)),
		loanAt: Number(raw.loanAt) || 0
	};
}

function clearedData(user) {
	const data = clone(user && user.data && typeof user.data === "object" ? user.data : {});
	data.bank = { balance: 0, lastInterest: 0, loan: 0, loanAt: 0 };
	return data;
}

function numericIDs(tokens) {
	return (tokens || []).map(t => String(t).trim()).filter(t => /^\d{5,}$/.test(t));
}

// Mention order in event.mentions is not guaranteed to match the order
// in the typed message, so derive the order from the args text first
// (matching @tokens against mention names), falling back to object order.
function orderedMentionIDs(mentions, tokens) {
	const entries = Object.entries(mentions || {}).map(([id, name]) => [String(id), String(name)]);
	if (entries.length < 2) return entries.map(e => e[0]);
	const ordered = [];
	for (const token of tokens || []) {
		const clean = String(token).replace(/^@/, "").toLowerCase();
		if (!clean) continue;
		const hit = entries.find(([id, name]) => !ordered.includes(id) && (name.toLowerCase() === clean || name.toLowerCase().startsWith(clean)));
		if (hit) ordered.push(hit[0]);
	}
	return ordered.length === entries.length ? ordered : entries.map(e => e[0]);
}

// Target resolution: explicit UID in args > reply sender > first mention > self.
function resolveTargetID(event, tokens) {
	const byToken = numericIDs(tokens)[0];
	if (byToken) return byToken;
	if (event.messageReply && event.messageReply.senderID) return String(event.messageReply.senderID);
	const mentions = orderedMentionIDs(event.mentions, tokens);
	if (mentions.length) return String(mentions[0]);
	return String(event.senderID);
}

const HELP = "🗄️ DATABASE (developer only)\n" +
	"━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n" +
	"• data clear balance — nijer wallet + bank = 0\n" +
	"• data clear balance @user | reply | <uid> — oi user = 0\n" +
	"• data clear balance all — SOB user-er wallet + bank = 0\n" +
	"• data setbalance @user|reply|<uid> <amount> — wallet set\n" +
	"• data setbalance all <amount> — sob user-er wallet = amount\n" +
	"• data transfer @from @to — full data move (wallet, bank, exp, msg data)\n" +
	"• data transfer <uid> to <uid> — same, UID diye\n" +
	"Amount: 1K / 2.5M / 3B / 1T";

module.exports = {
	config: {
		name: "database",
		aliases: ["data"],
		version: "1.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 5,
		role: 4,
		category: "System",
		shortDescription: { en: "Developer DB tools: clear/set balance, transfer full user data" },
		longDescription: { en: "Clear or set wallet+bank balance for one user or everyone, and transfer a user's full data (money, exp, bank, message data) to another user. Developer only (role 4)." },
		guide: { en: "{pn} help | {pn} clear balance [@user|reply|uid|all] | {pn} setbalance [@user|reply|uid|all] <amount> | {pn} transfer @from @to | {pn} transfer <uid> to <uid>" }
	},

	onStart: async function ({ api, event, args, usersData, message }) {
		const senderID = String(event.senderID || "");
		const developers = (global.GoatBot && global.GoatBot.config && global.GoatBot.config.developer) || [];
		const reply = (body) => message && typeof message.reply === "function"
			? message.reply(body)
			: api.sendMessage(body, event.threadID, event.messageID);

		// Belt-and-suspenders on top of role:4 enforcement in handlerEvents.
		if (!developers.map(String).includes(senderID))
			return reply("⛔ | This command is developer only.");

		const sub = String(args[0] || "").toLowerCase();

		try {
			if (!sub || sub === "help") return reply(HELP);

			// ---------- clear balance ----------
			if (sub === "clear") {
				if (String(args[1] || "").toLowerCase() !== "balance")
					return reply("Usage: data clear balance [@user | reply | <uid> | all]");
				const rest = args.slice(2);
				if (rest.some(t => String(t).toLowerCase() === "all")) {
					const allUsers = await usersData.getAll();
					let cleared = 0, skipped = 0;
					for (const user of allUsers) {
						// One junk record (e.g. an old self-test user) must never abort the whole clear.
						if (!user || isNaN(user.userID)) { skipped++; continue; }
						try { await usersData.set(user.userID, { money: 0, data: clearedData(user) }); cleared++; }
						catch (_e) { skipped++; }
					}
					return reply(`✅ | Cleared wallet + bank balance of ${cleared} users (balance = 0).${skipped ? `\n⚠️ Skipped ${skipped} invalid record(s).` : ""}`);
				}
				const targetID = resolveTargetID(event, rest);
				const target = await usersData.get(targetID);
				await usersData.set(targetID, { money: 0, data: clearedData(target) });
				return reply(`✅ | Balance cleared for ${target.name || targetID}\n💰 Wallet: $0\n🏦 Bank: $0`);
			}

			// ---------- setbalance ----------
			if (sub === "setbalance" || sub === "set" || sub === "balance") {
				const rest = args.slice(1);
				if (rest.length < 1)
					return reply("Usage: data setbalance [@user | reply | <uid> | all] <amount>");
				const amount = parseAmount(rest[rest.length - 1]);
				if (!Number.isFinite(amount) || amount < 0)
					return reply("❌ | Invalid amount. Example: data setbalance all 10M");
				const targetTokens = rest.slice(0, -1);
				if (targetTokens.some(t => String(t).toLowerCase() === "all")) {
					const allUsers = await usersData.getAll();
					let updated = 0, skipped = 0;
					for (const user of allUsers) {
						if (!user || isNaN(user.userID)) { skipped++; continue; }
						try { await usersData.set(user.userID, { money: amount }); updated++; }
						catch (_e) { skipped++; }
					}
					return reply(`✅ | Set wallet balance of ${updated} users to $${compact(amount)}.${skipped ? `\n⚠️ Skipped ${skipped} invalid record(s).` : ""}`);
				}
				const targetID = resolveTargetID(event, targetTokens);
				const target = await usersData.get(targetID);
				await usersData.set(targetID, { money: amount });
				return reply(`✅ | Wallet balance of ${target.name || targetID} set to $${compact(amount)}.\n🏦 Bank: $${compact(bankOf(target).balance)} (unchanged)`);
			}

			// ---------- transfer full data ----------
			if (sub === "transfer" || sub === "move") {
				const rest = args.slice(1);
				const mentionIDs = orderedMentionIDs(event.mentions, rest);
				const replyID = event.messageReply && event.messageReply.senderID ? String(event.messageReply.senderID) : null;
				let fromID = null, toID = null;
				const toIndex = rest.findIndex(t => String(t).toLowerCase() === "to");
				if (toIndex >= 0) {
					fromID = numericIDs(rest.slice(0, toIndex))[0] || mentionIDs[0] || null;
					toID = numericIDs(rest.slice(toIndex + 1))[0] || mentionIDs.find(id => id !== fromID) || null;
				} else if (mentionIDs.length >= 2) {
					fromID = mentionIDs[0];
					toID = mentionIDs[1];
				} else if (numericIDs(rest).length >= 2) {
					const ids = numericIDs(rest);
					fromID = ids[0];
					toID = ids[1];
				} else if (replyID && mentionIDs.length >= 1) {
					fromID = replyID;
					toID = mentionIDs[0];
				} else if (replyID && numericIDs(rest).length >= 1) {
					fromID = replyID;
					toID = numericIDs(rest)[0];
				}
				else if (!replyID && mentionIDs.length === 1) {
					// Single mention: transfer my data TO the mentioned user.
					fromID = senderID;
					toID = mentionIDs[0];
				} else if (!replyID && numericIDs(rest).length === 1) {
					fromID = senderID;
					toID = numericIDs(rest)[0];
				}
				if (!fromID || !toID || String(fromID) === String(toID))
					return reply("Usage: data transfer @from @to  |  data transfer <uid> to <uid>");
				if (typeof usersData.existsSync === "function" && !usersData.existsSync(fromID))
					return reply(`❌ | Source user ${fromID} not found in database.`);
				const fromUser = await usersData.get(fromID);
				const toUser = await usersData.get(toID); // ensure target exists
				const movedMoney = Math.max(0, Math.floor(Number(fromUser.money) || 0));
				const movedExp = Math.max(0, Math.floor(Number(fromUser.exp) || 0));
				const movedData = clone(fromUser.data && typeof fromUser.data === "object" ? fromUser.data : {});
				const movedSettings = clone(fromUser.settings && typeof fromUser.settings === "object" ? fromUser.settings : {});
				const movedBank = bankOf(fromUser);
				await usersData.set(toID, { money: movedMoney, exp: movedExp, data: movedData, settings: movedSettings });
				// Verify delivery BEFORE clearing the source: a transfer
				// must never clear without the target actually receiving.
				const verifyUser = await usersData.get(toID);
				if ((Number(verifyUser.money) || 0) !== movedMoney || (Number(verifyUser.exp) || 0) !== movedExp || bankOf(verifyUser).balance !== movedBank.balance)
					throw new Error("Transfer verification failed — source data was NOT cleared.");
				await usersData.set(fromID, { money: 0, exp: 0, data: {}, settings: {} });
				const msgCount = movedData.msgCount ?? movedData.messageCount ?? movedData.messages;
				return reply(
					`✅ | Full data transferred\n` +
					`👤 From: ${fromUser.name || fromID}\n` +
					`👤 To: ${toUser.name || toID}\n` +
					`💰 Wallet: $${compact(movedMoney)}\n` +
					`🏦 Bank: $${compact(movedBank.balance)}${movedBank.loan ? ` (loan $${compact(movedBank.loan)})` : ""}\n` +
					`⭐ Exp: ${compact(movedExp)}` +
					`${msgCount != null ? `\n💬 Messages: ${compact(msgCount)}` : ""}\n` +
					`↩️ Source reset to 0.`
				);
			}

			return reply(`❌ | Unknown subcommand "${args[0]}".\n${HELP}`);
		}
		catch (error) {
			console.error("DATABASE CMD ERROR", error);
			return reply("❌ | Database error: " + (error && error.message ? error.message : "try again"));
		}
	}
};
