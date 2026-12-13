"use strict";

const rolling = new Set();

function parseSmartAmount(str) {
	if (typeof str !== "string") return parseFloat(str);
	const units = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
	const match = str.toLowerCase().replace(/,/g, "").match(/^(\d+(?:\.\d+)?)([kmbt]?)$/);
	if (!match) return parseFloat(str);
	return parseFloat(match[1]) * (units[match[2]] || 1);
}

function formatNumber(num) {
	num = Number(num) || 0;
	if (num >= 1e12) return (num / 1e12).toFixed(2) + "T";
	if (num >= 1e9) return (num / 1e9).toFixed(2) + "B";
	if (num >= 1e6) return (num / 1e6).toFixed(2) + "M";
	if (num >= 1e3) return (num / 1e3).toFixed(2) + "K";
	return num.toLocaleString();
}

// Math-bold digits/letters keep the card-style numbers readable in Messenger.
function toBold(value) {
	return Array.from(String(value == null ? "" : value)).map(ch => {
		const code = ch.codePointAt(0);
		if (code >= 48 && code <= 57) return String.fromCodePoint(0x1D7CE + code - 48);
		if (code >= 65 && code <= 90) return String.fromCodePoint(0x1D400 + code - 65);
		if (code >= 97 && code <= 122) return String.fromCodePoint(0x1D41A + code - 97);
		return ch;
	}).join("");
}

function rollDie() {
	return Math.floor(Math.random() * 6) + 1;
}

function rollDicePair(shouldWin, winSum) {
	let a;
	let b;
	do {
		a = rollDie();
		b = rollDie();
	} while ((a + b >= winSum) !== shouldWin);
	return [a, b];
}

function diceFace(n) {
	return ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"][n - 1];
}

module.exports = {
	config: {
		name: "dice",
		aliases: ["roll"],
		version: "1.3.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 8,
		role: 0,
		shortDescription: { en: "Roll the dice with daily win rate and win/loss stats" },
		category: "Game",
		guide: {
			en: "{pn} <amount>   (1K - 15M, supports k/m/b/t)\n{pn} stats — view your stats\n{pn} stats @user / reply — view another user's stats"
		}
	},

	onStart: async function ({ args, message, event, usersData }) {
		const { senderID } = event;
		if (usersData && typeof usersData.get === "function") global.dailyUsersData = usersData;
		if (rolling.has(senderID))
			return message.reply({ body: "• 𝐁𝐚𝐛𝐲, 𝐩𝐥𝐞𝐚𝐬𝐞 𝐃𝐨𝐧'𝐭 𝐬𝐩𝐚𝐦, 𝐰𝐚𝐢𝐭 𝐚𝐧𝐝 𝐭𝐫𝐲 𝐚𝐠𝐚𝐢𝐧 <🥹>" });

		rolling.add(senderID);
		try {
			const MIN_BET = 1e3;
			const MAX_BET = 1.5e7;
			const WIN_RATE = 0.45;
			const PAYOUT = 2;
			const WIN_SUM = 8;

			const userData = await usersData.get(senderID);
			const money = userData.money || 0;
			const name = await usersData.getName(senderID);
			const targetID = resolveTargetID(event, senderID);
			const targetName = String(targetID) === String(senderID) ? name : await usersData.getName(targetID);

			// Stats-only mode
			if (/^(stats|info|record|history)$/i.test(args[0] || "")) {
				const targetData = String(targetID) === String(senderID) ? userData : await usersData.get(targetID);
				const targetDice = diceState(targetData);
				const targetQuota = global.utils.playQuotaStatus(targetDice.limit);
				return message.reply({ body: statsMessage(targetName, targetDice.stats, targetQuota) });
			}

			const betInput = findBetInput(args);
			if (!betInput) {
				return message.reply(
					">🎲 ( 𝐃𝐈𝐂𝐄 𝐆𝐀𝐌𝐄 )\n" +
					"━━━━━━━━━━━━━━━━━━\n" +
					"⚠️ | 𝐁𝐚𝐛𝐲, 𝐞𝐧𝐭𝐞𝐫 𝐚𝐧 𝐚𝐦𝐨𝐮𝐧𝐭! (𝐄𝐱: 𝟏𝐊 𝐨𝐫 𝟐𝟎𝐌)\n" +
					`🎯 | 𝐋𝐢𝐦𝐢𝐭: $${formatNumber(MIN_BET)} - $${formatNumber(MAX_BET)}\n` +
					"━━━━━━━━━━━━━━━━━━\n" +
					"🍀 | 𝐆𝐨𝐨𝐝 𝐥𝐮𝐜𝐤, 𝐛𝐚𝐛𝐲!"
				);
			}

			const betAmount = parseSmartAmount(betInput);
			if (!Number.isFinite(betAmount) || betAmount <= 0)
				return message.reply({ body: "⚠️ | 𝐁𝐚𝐛𝐲, 𝐞𝐧𝐭𝐞𝐫 𝐚 𝐯𝐚𝐥𝐢𝐝 𝐚𝐦𝐨𝐮𝐧𝐭!" });
			if (betAmount < MIN_BET || betAmount > MAX_BET)
				return message.reply({ body: `❌ | 𝐁𝐚𝐛𝐲, 𝐛𝐞𝐭 𝐥𝐢𝐦𝐢𝐭 𝐢𝐬 $${formatNumber(MIN_BET)} - $${formatNumber(MAX_BET)}!` });
			if (betAmount > money)
				return message.reply({ body: `❌ | 𝐁𝐚𝐛𝐲, 𝐲𝐨𝐮 𝐨𝐧𝐥𝐲 𝐡𝐚𝐯𝐞 $${formatNumber(money)}!` });

			const quota = global.utils.playQuotaStatus(diceState(userData).limit);
			if (!quota.allowed) {
				const wait = global.utils.formatDuration(Math.ceil((quota.resetAt - Date.now()) / 1000));
				return message.reply({ body: `>🎲 ( 𝐋𝐢𝐦𝐢𝐭 𝐑𝐞𝐚𝐜𝐡𝐞𝐝 )\n━━━━━━━━━━━━━━━━━━\n🚫 | 𝐁𝐚𝐛𝐲, 𝐲𝐨𝐮 𝐡𝐚𝐯𝐞 𝐟𝐢𝐧𝐢𝐬𝐡𝐞𝐝 𝐲𝐨𝐮𝐫 𝟒𝟎 𝐫𝐨𝐥𝐥𝐬!\n⏳ | 𝐂𝐨𝐦𝐞 𝐛𝐚𝐜𝐤 𝐚𝐟𝐭𝐞𝐫 ${wait}.` });
			}

			const isWin = Math.random() < WIN_RATE;
			const [d1, d2] = rollDicePair(isWin, WIN_SUM);
			const sum = d1 + d2;
			const balanceChange = isWin ? betAmount * (PAYOUT - 1) : -betAmount;
			const combo = isWin ? (sum <= 8 ? "mini" : sum <= 10 ? "medium" : "rare") : null;

			// Re-read right before writing and update only data.dice, so parallel
			// daily-task saves are preserved on every storage backend.
			const freshSender = await usersData.get(senderID);
			const freshTarget = String(targetID) === String(senderID) ? freshSender : await usersData.get(targetID);
			const stats = updateStats(diceState(freshTarget).stats, isWin, isWin ? balanceChange : 0, betAmount, combo);

			await usersData.addMoney(senderID, balanceChange);
			if (String(targetID) === String(senderID)) {
				await usersData.set(senderID, withDiceData(freshSender, { limit: quota.nextQuota, stats }).dice, "data.dice");
			}
			else {
				await usersData.set(senderID, withDiceData(freshSender, { limit: quota.nextQuota }).dice, "data.dice");
				await usersData.set(targetID, withDiceData(freshTarget, { stats }).dice, "data.dice");
			}

			const header = `>🎲\n`;
			const used = quota.nextQuota.count;
			const remaining = Math.max(0, quota.limit - used);
			const diceLine = `• 𝐆𝐚𝐦𝐞 𝐑𝐞𝐬𝐮𝐥𝐭𝐬: [ ${diceFace(d1)} | ${diceFace(d2)} ] = ${toBold(sum)}`;
			const rollLine = `• 𝐑𝐨𝐥𝐥𝐬: ${toBold(used)}/${toBold(quota.limit)} • 𝐑𝐞𝐦𝐚𝐢𝐧𝐢𝐧𝐠: ${toBold(remaining)}`;
			const dailyLine = `\n${winRateLine(stats)}`;

			if (isWin) {
				return message.reply(
					`${header}• 𝐁𝐚𝐛𝐲, 𝐘𝐨𝐮 𝐰𝐨𝐧 $${toBold(formatNumber(betAmount * PAYOUT))} (${toBold(PAYOUT)}x)\n` +
					`${diceLine}\n` +
					`${rollLine}${dailyLine}`
				);
			}

			return message.reply(
				`${header}• 𝐁𝐚𝐛𝐲, 𝐘𝐨𝐮 𝐥𝐨𝐬𝐭 $${toBold(formatNumber(betAmount))}\n` +
				`${diceLine}\n` +
				`${rollLine}${dailyLine}`
			);
		} finally {
			rolling.delete(senderID);
		}
	}
};

function dayKey() {
	// Asia/Dhaka is UTC+6 all year (no DST), so this is stable.
	return new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function resolveTargetID(event, senderID) {
	const mentions = event && event.mentions && typeof event.mentions === "object" ? event.mentions : {};
	const mentionID = Object.keys(mentions)[0];
	const replyID = event && event.messageReply && event.messageReply.senderID;
	return String(replyID || mentionID || senderID);
}

// data.dice is the portable store across MongoDB, SQLite and JSON. Legacy
// top-level diceLimit/diceStats are used only as a one-time fallback.
function diceState(userData) {
	const data = userData && userData.data && typeof userData.data === "object" ? userData.data : {};
	const dice = data.dice && typeof data.dice === "object" ? data.dice : {};
	return {
		limit: dice.limit !== undefined ? dice.limit : (userData && userData.diceLimit),
		stats: dice.stats !== undefined ? dice.stats : (userData && userData.diceStats)
	};
}

function withDiceData(userData, patch) {
	const data = userData && userData.data && typeof userData.data === "object" ? userData.data : {};
	const dice = data.dice && typeof data.dice === "object" ? data.dice : {};
	return { ...data, dice: { ...dice, ...patch } };
}

function findBetInput(args) {
	if (!Array.isArray(args)) return null;
	const bet = args.find(arg => /^\d+(?:\.\d+)?[kmbt]?$/i.test(String(arg).replace(/,/g, "")));
	return bet || args[0];
}

function freshDaily(previous) {
	const day = dayKey();
	const old = previous && previous.day === day ? previous : {};
	return {
		day,
		wins: Number(old.wins) || 0,
		losses: Number(old.losses) || 0,
		won: Number(old.won) || 0,
		lost: Number(old.lost) || 0,
		plays: Number(old.plays) || 0
	};
}

function updateStats(previous, won, wonAmount, betAmount, combo) {
	const stats = {
		wins: Number(previous && previous.wins) || 0,
		losses: Number(previous && previous.losses) || 0,
		totalWon: Number(previous && previous.totalWon) || 0,
		totalLost: Number(previous && previous.totalLost) || 0,
		mini: Number(previous && previous.mini) || 0,
		medium: Number(previous && previous.medium) || 0,
		rare: Number(previous && previous.rare) || 0,
		daily: freshDaily(previous && previous.daily)
	};

	stats.daily.plays += 1;

	if (won) {
		stats.wins += 1;
		stats.totalWon += wonAmount;
		stats.daily.wins += 1;
		stats.daily.won += wonAmount;
		if (combo && stats[combo] !== undefined) stats[combo] += 1;
	}
	else {
		stats.losses += 1;
		stats.totalLost += betAmount;
		stats.daily.losses += 1;
		stats.daily.lost += betAmount;
	}
	return stats;
}

function readDaily(stats) {
	const day = dayKey();
	const d = stats && stats.daily;
	if (!d || d.day !== day) return { day, wins: 0, losses: 0, won: 0, lost: 0, plays: 0 };
	return {
		day,
		wins: Number(d.wins) || 0,
		losses: Number(d.losses) || 0,
		won: Number(d.won) || 0,
		lost: Number(d.lost) || 0,
		plays: Number(d.plays) || 0
	};
}

function winRateLine(stats) {
	const d = readDaily(stats);
	const rate = d.plays > 0 ? ((d.wins / d.plays) * 100).toFixed(1) : "0.0";
	return `🎯 | 𝐖𝐢𝐧 𝐑𝐚𝐭𝐞 𝐓𝐨𝐝𝐚𝐲: ${toBold(rate)}% (${toBold(d.wins)}/${toBold(d.plays)})`;
}

function rankOf(stats) {
	const s = stats || {};
	const plays = (Number(s.wins) || 0) + (Number(s.losses) || 0);
	if (plays >= 1000) return "Legend";
	if (plays >= 500) return "Diamond";
	if (plays >= 250) return "Platinum";
	if (plays >= 100) return "Gold";
	if (plays >= 50) return "Silver";
	if (plays >= 10) return "Bronze";
	return "Rookie";
}

function statsLine(name, stats) {
	const s = stats || {};
	return `📊 | 𝐒𝐭𝐚𝐭𝐬 (${name}): 𝐖𝐢𝐧𝐬 ${Number(s.wins) || 0} | 𝐋𝐨𝐬𝐬𝐞𝐬 ${Number(s.losses) || 0}\n💰 | 𝐓𝐨𝐭𝐚𝐥 𝐖𝐨𝐧: $${formatNumber(Number(s.totalWon) || 0)} | 𝐓𝐨𝐭𝐚𝐥 𝐋𝐨𝐬𝐭: $${formatNumber(Number(s.totalLost) || 0)}`;
}

function statsMessage(name, stats, quota) {
	const s = stats || {};
	const d = readDaily(s);
	const wins = Number(s.wins) || 0;
	const losses = Number(s.losses) || 0;
	const total = wins + losses;
	const profit = d.won - d.lost;
	const rate = d.plays > 0 ? ((d.wins / d.plays) * 100).toFixed(1) : "0.0";
	const limit = Number(quota && quota.limit) || 40;
	const used = Number(quota && quota.count) || 0;
	const remaining = Math.max(0, limit - used);

	return `# 𝐃𝐈𝐂𝐄 𝐑𝐀𝐍𝐊 𝐈𝐍𝐅𝐎
• 𝐑𝐚𝐧𝐤: ${rankOf(s)}
• 𝐖𝐢𝐧𝐬: ${wins}
• 𝐋𝐨𝐬𝐭: ${losses}
• 𝐓𝐨𝐭𝐚𝐥 𝐏𝐥𝐚𝐲: ${total}

# 𝐉𝐀𝐂𝐊𝐏𝐎𝐓 𝐈𝐍𝐅𝐎
• 𝐌𝐢𝐧𝐢: ${Number(s.mini) || 0}
• 𝐌𝐞𝐝𝐢𝐮𝐦: ${Number(s.medium) || 0}
• 𝐑𝐚𝐫𝐞: ${Number(s.rare) || 0}

# 𝐃𝐈𝐂𝐄 𝐃𝐀𝐈𝐋𝐘 𝐈𝐍𝐅𝐎
• 𝐃𝐚𝐢𝐥𝐲 𝐖𝐢𝐧: ${d.wins}
• 𝐃𝐚𝐢𝐥𝐲 𝐥𝐨𝐬𝐭: ${d.losses}
• 𝐃𝐚𝐢𝐥𝐲 𝐏𝐫𝐨𝐟𝐢𝐭: ${profit >= 0 ? "+" : "-"}$${formatNumber(Math.abs(profit))}
• 𝐃𝐚𝐢𝐥𝐲 𝐖𝐢𝐧 𝐑𝐚𝐭𝐞: ${toBold(rate)}% (${toBold(d.wins)}/${toBold(d.plays)})
• 𝐃𝐚𝐢𝐥𝐲 𝐥𝐢𝐦𝐢𝐭: ${toBold(used)}/${toBold(limit)} • 𝐑𝐞𝐦𝐚𝐢𝐧𝐢𝐧𝐠: ${toBold(remaining)}

• ${name}`;
}
