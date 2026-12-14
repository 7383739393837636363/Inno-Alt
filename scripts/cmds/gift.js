"use strict";

// Gift: wallet + bank combined must be $2M or less. Max 3 claims/day.
// Reward goes to the wallet. Messages stay short on purpose.
const LIMIT_TOTAL = 2000000;
const REWARD = 10000000;
const DAILY_LIMIT = 3;
const SETTING_KEY = "gift_enabled";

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

function isAdmin(senderID) {
	const list = global.GoatBot && global.GoatBot.config && Array.isArray(global.GoatBot.config.adminBot)
		? global.GoatBot.config.adminBot
		: [];
	return list.map(String).includes(String(senderID));
}

function reply(ctx, body) {
	if (ctx.message && typeof ctx.message.reply === "function")
		return ctx.message.reply(body);
	return ctx.api.sendMessage(body, ctx.event.threadID, ctx.event.messageID);
}

function bankBalanceOf(user) {
	const bank = user && user.data && typeof user.data === "object" && user.data.bank && typeof user.data.bank === "object"
		? user.data.bank
		: {};
	return Math.max(0, Math.floor(Number(bank.balance) || 0));
}

function todayKey() {
	const tz = (global.GoatBot && global.GoatBot.config && global.GoatBot.config.timeZone) || "Asia/Dhaka";
	try {
		return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
	}
	catch (_e) {
		return new Date().toISOString().slice(0, 10);
	}
}

function giftState(user) {
	const gift = (user && user.data && typeof user.data === "object" && user.data.gift && typeof user.data.gift === "object")
		? user.data.gift
		: {};
	const today = todayKey();
	return {
		today,
		countToday: gift.day === today ? Math.max(0, Math.floor(Number(gift.count) || 0)) : 0
	};
}

module.exports = {
	config: {
		name: "gift",
		aliases: ["dailygift"],
		version: "1.2.0",
		author: "𝙎𝘼𝘼𝙉 𝙀𝙓𝙃𝘼𝙐𝙎𝙏𝙀𝘿",
		countDown: 5,
		role: 0,
		shortDescription: { en: "Claim gift (max 3/day)" },
		longDescription: { en: "Gift claim, max 3 per day." },
		category: "economy",
		guide: {
			en: "{pn} - claim\n{pn} status\n{pn} on/off (admin)"
		}
	},

	onStart: async function ({ api, event, args, usersData, globalData, message }) {
		const ctx = { api, event, message };
		const sub = String(args[0] || "").toLowerCase();
		const enabled = (await globalData.get(SETTING_KEY, "data", true)) !== false;

		if (sub === "on" || sub === "off") {
			if (!isAdmin(event.senderID))
				return reply(ctx, "Admin only.");
			const next = sub === "on";
			await globalData.set(SETTING_KEY, next, "data");
			return reply(ctx, next ? "Gift ON." : "Gift OFF.");
		}

		const senderID = event.senderID;
		const user = (await usersData.get(senderID)) || {};
		const wallet = Math.max(0, Math.floor(Number(user.money) || 0));
		const bank = bankBalanceOf(user);
		const total = wallet + bank;
		const { today, countToday } = giftState(user);

		if (sub === "status") {
			return reply(ctx,
				"🎁 Gift\n" +
				"Reward: $" + compact(REWARD) + "\n" +
				"Today: " + countToday + "/" + DAILY_LIMIT + "\n" +
				"System: " + (enabled ? "ON" : "OFF")
			);
		}

		if (!enabled)
			return reply(ctx, "Gift is off right now.");

		if (countToday >= DAILY_LIMIT)
			return reply(ctx, "Daily limit reached. Come back tomorrow.");

		if (total > LIMIT_TOTAL)
			return reply(ctx, "Not eligible right now.");

		const newWallet = wallet + REWARD;
		const newCount = countToday + 1;
		await usersData.set(senderID, {
			money: newWallet,
			data: {
				...(user.data && typeof user.data === "object" ? user.data : {}),
				gift: { day: today, count: newCount, lastAt: Date.now() }
			}
		});

		return reply(ctx,
			"🎁 +$" + compact(REWARD) + " received.\n" +
			"Claims left today: " + (DAILY_LIMIT - newCount)
		);
	}
};
