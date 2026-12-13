"use strict";

// Tic-Tac-Toe ❌ vs 🅾️
//  (ttt            -> vs bot. Win +5k, tie +2.5k, lose -1k (needs 1k balance)
//  (ttt @user       -> challenge that user (or reply to their message).
//  (ttt reply       -> challenge the replied-to user.
// PvP: both pay 2k entry on accept. Winner gets 7k, loser loses the 2k fee,
// tie refunds both fees.
// Play by replying to the board message with a number 1-9, or directly
// with (ttt <1-9> in the same thread.

const WIN_LINES = [
	[0, 1, 2], [3, 4, 5], [6, 7, 8],
	[0, 3, 6], [1, 4, 7], [2, 5, 8],
	[0, 4, 8], [2, 4, 6]
];
const BOT_WIN = 5000;
const BOT_TIE = 2500;
const BOT_LOSE = 1000;
const PVP_FEE = 2000;
const PVP_WIN = 7000;

const activeGames = new Map(); // `${threadID}:${playerID}` -> game object

function cellText(board, i) {
	if (board[i] === "X") return "❌";
	if (board[i] === "O") return "🅾️";
	const nums = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣"];
	return nums[i];
}

function boardText(game) {
	const b = game.board;
	const rows = [0, 1, 2].map(r => `${cellText(b, r * 3)} | ${cellText(b, r * 3 + 1)} | ${cellText(b, r * 3 + 2)}`);
	let head;
	if (game.phase === "pending")
		head = `⚔️ ${game.challengerName} challenged ${game.opponentName}!\n💰 Entry: $2k each — winner takes $7k\n${game.opponentName}, reply "accept" to start, "decline" to refuse.`;
	else if (game.mode === "bot")
		head = `🎮 You ❌ vs Bot 🅾️\nWin +$5k • Tie +$2.5k • Lose -$1k`;
	else
		head = `🎮 ${game.xName} ❌ vs ${game.oName} 🅾️\nWinner takes $7k`;
	const turn = game.phase === "playing"
		? `\n${game.turn === "X" ? "❌" : "🅾️"} turn — reply with 1-9`
		: "";
	return `${head}\n\n${rows.join("\n")}${turn}`;
}

function winnerOf(board) {
	for (const line of WIN_LINES) {
		const [a, b, c] = line;
		if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
	}
	return board.every(Boolean) ? "draw" : null;
}

function botPick(board) {
	const free = board.map((v, i) => v ? -1 : i).filter(i => i >= 0);
	if (!free.length) return -1;
	const tryWin = (mark) => {
		for (const i of free) {
			board[i] = mark;
			const w = winnerOf(board) === mark;
			board[i] = null;
			if (w) return i;
		}
		return -1;
	};
	let pick = tryWin("O");
	if (pick >= 0) return pick;
	pick = tryWin("X");
	if (pick >= 0) return pick;
	if (free.includes(4)) return 4;
	const corners = free.filter(i => [0, 2, 6, 8].includes(i));
	if (corners.length) return corners[Math.floor(Math.random() * corners.length)];
	return free[Math.floor(Math.random() * free.length)];
}

async function moneyOf(usersData, userID) {
	try {
		const u = await usersData.get(userID);
		return Math.max(0, Math.floor(Number(u && u.money) || 0));
	} catch (e) { return 0; }
}

async function addMoney(usersData, userID, delta) {
	try {
		if (typeof usersData.addMoney === "function") return await usersData.addMoney(userID, delta);
	}
	catch (e) { /* fall through to set */ }
	const bal = await moneyOf(usersData, userID);
	await usersData.set(userID, { money: Math.max(0, bal + delta) });
}

function nameOf(userID, usersData) {
	try {
		if (usersData && typeof usersData.getNameInDB === "function") {
			const n = usersData.getNameInDB(userID);
			if (n) return n;
		}
	} catch (e) { /* ignore */ }
	return String(userID).slice(-6);
}

function registerReply(game, messageID) {
	if (game.messageID && game.messageID !== messageID)
		global.GoatBot.onReply.delete(game.messageID);
	game.messageID = messageID;
	global.GoatBot.onReply.set(messageID, {
		commandName: "tictactoe",
		messageID,
		author: game.mode === "bot" ? game.playerID : game.challengerID,
		opponentID: game.mode === "pvp" ? game.opponentID : null,
		game
	});
	activeGames.set(`${game.threadID}:${game.mode === "bot" ? game.playerID : game.challengerID}`, game);
	if (game.mode === "pvp")
		activeGames.set(`${game.threadID}:${game.opponentID}`, game);
}

function endGame(game) {
	if (game.messageID) global.GoatBot.onReply.delete(game.messageID);
	activeGames.delete(`${game.threadID}:${game.mode === "bot" ? game.playerID : game.challengerID}`);
	if (game.mode === "pvp") activeGames.delete(`${game.threadID}:${game.opponentID}`);
}

async function sendBoard({ api, message, event }, game) {
	const body = boardText(game);
	let sentInfo = null;
	if (message && typeof message.reply === "function") {
		try { sentInfo = await message.reply(body); } catch (e) { /* ignore */ }
	}
	if (!sentInfo || !sentInfo.messageID) {
		try { sentInfo = await api.sendMessage(body, game.threadID, event.messageID); } catch (e) { /* ignore */ }
	}
	if (sentInfo && sentInfo.messageID) registerReply(game, sentInfo.messageID);
	return sentInfo;
}

async function finishGame({ api, message, event, game, result, usersData }) {
	endGame(game);
	const b = game.board;
	const rows = [0, 1, 2].map(r => `${cellText(b, r * 3)} | ${cellText(b, r * 3 + 1)} | ${cellText(b, r * 3 + 2)}`).join("\n");
	let text;
	if (game.mode === "bot") {
		if (result === "X") {
			await addMoney(usersData, game.playerID, BOT_WIN);
			text = `🎉 You win! +$5k\n\n${rows}`;
		}
		else if (result === "draw") {
			await addMoney(usersData, game.playerID, BOT_TIE);
			text = `🤝 Tie! +$2.5k\n\n${rows}`;
		}
		else {
			await addMoney(usersData, game.playerID, -BOT_LOSE);
			text = `😢 Bot wins. -$1k\n\n${rows}`;
		}
	}
	else {
		const xID = game.turn === "X" || result === "X" ? game.xID : game.oID;
		if (result === "draw") {
			await addMoney(usersData, game.xID, PVP_FEE);
			await addMoney(usersData, game.oID, PVP_FEE);
			text = `🤝 Tie! Entry fees refunded.\n\n${rows}`;
		}
		else {
			const winnerID = result === "X" ? game.xID : game.oID;
			const loserID = result === "X" ? game.oID : game.xID;
			await addMoney(usersData, winnerID, PVP_WIN);
			const wName = winnerID === game.xID ? game.xName : game.oName;
			const lName = loserID === game.xID ? game.xName : game.oName;
			text = `🏆 ${wName} wins $7k!\n💸 ${lName} loses $2k entry.\n\n${rows}`;
		}
	}
	try {
		if (message && typeof message.reply === "function") return await message.reply(text);
	} catch (e) { /* ignore */ }
	return api.sendMessage(text, game.threadID, event.messageID);
}

async function applyMove(ctx, game, index) {
	const { message, event, usersData } = ctx;
	if (!Number.isInteger(index) || index < 0 || index > 8) return false;
	if (game.board[index]) {
		try { await message.reply("That cell is taken, pick another."); } catch (e) { /* ignore */ }
		return false;
	}
	const oldMessageID = game.messageID;
	game.board[index] = game.turn;
	let result = winnerOf(game.board);

	if (!result && game.mode === "bot") {
		const pick = botPick(game.board);
		if (pick >= 0) {
			game.board[pick] = "O";
			result = winnerOf(game.board);
		}
	}
	if (result) {
		if (oldMessageID) {
			try { await ctx.api.unsendMessage(oldMessageID); } catch (e) { /* ignore */ }
		}
		await finishGame({ ...ctx, game, result, usersData });
		return true;
	}
	// Vs bot the human is always X: after the bot replied it is their turn
	// again. PvP alternates.
	if (game.mode !== "bot") game.turn = game.turn === "X" ? "O" : "X";
	if (oldMessageID) {
		try { await ctx.api.unsendMessage(oldMessageID); } catch (e) { /* ignore */ }
	}
	await sendBoard(ctx, game);
	return true;
}

async function handleMoveText(ctx, game, text, senderID) {
	const { message } = ctx;
	const clean = String(text || "").trim().toLowerCase();

	if (game.phase === "pending") {
		if (String(senderID) !== String(game.opponentID)) return false;
		if (["decline", "no", "reject"].includes(clean)) {
			endGame(game);
			await message.reply(`❌ ${game.opponentName} declined the challenge.`);
			return true;
		}
		if (!["accept", "yes", "ok", "start"].includes(clean)) return false;
		// Collect both entry fees now.
		const ctxUsers = ctx.usersData;
		const oppBal = await moneyOf(ctxUsers, game.opponentID);
		if (oppBal < PVP_FEE) {
			endGame(game);
			await message.reply(`${game.opponentName} needs $2k to accept. Challenge cancelled.`);
			return true;
		}
		const chalBal = await moneyOf(ctxUsers, game.challengerID);
		if (chalBal < PVP_FEE) {
			endGame(game);
			await message.reply(`${game.challengerName} no longer has the $2k entry. Challenge cancelled.`);
			return true;
		}
		await addMoney(ctxUsers, game.challengerID, -PVP_FEE);
		await addMoney(ctxUsers, game.opponentID, -PVP_FEE);
		game.phase = "playing";
		game.xID = game.challengerID;
		game.oID = game.opponentID;
		game.xName = game.challengerName;
		game.oName = game.opponentName;
		game.turn = "X";
		if (game.messageID) { try { await ctx.api.unsendMessage(game.messageID); } catch (e) { /* ignore */ } }
		await sendBoard(ctx, game);
		return true;
	}

	// playing
	const isX = String(senderID) === String(game.mode === "bot" ? game.playerID : game.xID);
	const isO = game.mode === "pvp" && String(senderID) === String(game.oID);
	if (game.mode === "bot" && !isX) return false;
	if (game.mode === "pvp" && !(isX || isO)) return false;
	const myMark = game.mode === "bot" ? "X" : (isX ? "X" : "O");
	if (game.turn !== myMark) {
		await message.reply(`Not your turn yet.`);
		return false;
	}
	const m = clean.match(/^(\d)$/);
	if (!m) return false;
	return applyMove(ctx, game, Number(m[1]) - 1);
}

module.exports = {
	config: {
		name: "tictactoe",
		aliases: ["ttt"],
		version: "1.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 3,
		role: 0,
		category: "game",
		shortDescription: { en: "Tic-Tac-Toe ❌🅾️ — vs bot or a friend, winner takes the purse" },
		guide: { en: "{pn} - vs bot (win +5k / tie +2.5k / lose -1k)\n{pn} @user - challenge a friend (2k entry each, winner 7k)\nReply with 1-9, or {pn} <1-9>" }
	},

	onStart: async function ({ api, event, args, message, usersData }) {
		const ctx = { api, event, message, usersData };
		const senderID = String(event.senderID);
		const threadID = String(event.threadID);
		const argText = (args || []).join(" ").trim();

		// Direct move: (ttt 5 with an active game in this thread.
		const direct = argText.match(/^(\d)$/);
		if (direct) {
			const key = `${threadID}:${senderID}`;
			const game = activeGames.get(key);
			if (!game)
				return message.reply("No active game. Start with (ttt");
			return handleMoveText(ctx, game, direct[1], senderID);
		}

		// Opponent: mention, or the sender of the replied-to message.
		let opponentID = null;
		const mentionIDs = Object.keys(event.mentions || {}).filter(id => String(id) !== senderID);
		if (mentionIDs.length) opponentID = String(mentionIDs[0]);
		else if (event.messageReply && event.messageReply.senderID && String(event.messageReply.senderID) !== senderID)
			opponentID = String(event.messageReply.senderID);
		if (argText && /^\d{5,}$/.test(argText.split(/\s+/)[0]))
			opponentID = argText.split(/\s+/)[0];

		if (opponentID) {
			const bal = await moneyOf(usersData, senderID);
			if (bal < PVP_FEE)
				return message.reply(`You need $2k to challenge.`);
			const existing = activeGames.get(`${threadID}:${senderID}`) || activeGames.get(`${threadID}:${opponentID}`);
			if (existing && existing.phase === "playing")
				return message.reply("Finish the current game first.");
			const game = {
				mode: "pvp",
				phase: "pending",
				threadID,
				board: Array(9).fill(null),
				turn: "X",
				challengerID: senderID,
				opponentID,
				challengerName: nameOf(senderID, usersData),
				opponentName: nameOf(opponentID, usersData),
				messageID: null
			};
			await sendBoard(ctx, game);
			setTimeout(() => {
				if (game.phase === "pending") {
					endGame(game);
					api.sendMessage("⏰ Challenge expired.", threadID).catch(() => {});
				}
			}, 3 * 60 * 1000).unref?.();
			return;
		}

		// Vs bot.
		const bal = await moneyOf(usersData, senderID);
		if (bal < BOT_LOSE)
			return message.reply(`You need $1k to play vs bot.`);
		const existing = activeGames.get(`${threadID}:${senderID}`);
		if (existing)
			return message.reply("Finish the current game first — reply with 1-9.");
		const game = {
			mode: "bot",
			phase: "playing",
			threadID,
			board: Array(9).fill(null),
			turn: "X",
			playerID: senderID,
			xID: senderID,
			oID: null,
			messageID: null
		};
		return sendBoard(ctx, game);
	},

	onReply: async function ({ api, event, Reply, message, usersData }) {
		const game = Reply && Reply.game;
		if (!game) return;
		return handleMoveText({ api, event, message, usersData }, game, event.body, event.senderID);
	}
};
