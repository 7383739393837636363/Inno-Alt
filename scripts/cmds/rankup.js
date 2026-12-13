"use strict";

const fs = require("fs-extra");
const { buildRankCard, expToLevel, getDeltaNext } = require("./rank.js");

function cleanup(filePath) {
	try {
		if (filePath && fs.existsSync(filePath))
			fs.unlinkSync(filePath);
	}
	catch (e) {}
}

module.exports = {
	config: {
		name: "rankup",
		version: "2.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 5,
		role: 0,
		description: {
			en: "Turn rank-up notifications on or off. A rank card is sent when someone levels up."
		},
		category: "rank",
		guide: {
			en: "   {pn} on — enable rank-up notifications\n   {pn} off — disable rank-up notifications\n   {pn} status — show the current setting"
		},
		envConfig: {
			deltaNext: 5
		}
	},

	langs: {
		en: {
			syntaxError: "× Syntax error. Use {pn} on, {pn} off, or {pn} status.",
			turnedOn: "✅ Rank-up notifications are now ON. A rank card will be sent when someone levels up.",
			turnedOff: "✅ Rank-up notifications are now OFF.",
			statusOn: "Rank-up notifications are currently ON.",
			statusOff: "Rank-up notifications are currently OFF.",
			notiMessage: "🎉 𝐋𝐄𝐕𝐄𝐋 𝐔𝐏\n▸ @%1 reached level %2."
		}
	},

	onStart: async function ({ message, event, threadsData, args, getLang }) {
		const action = String(args[0] || "").toLowerCase();

		if (action === "status") {
			const enabled = await threadsData.get(event.threadID, "settings.sendRankupMessage", false);
			return message.reply(enabled ? getLang("statusOn") : getLang("statusOff"));
		}

		if (!["on", "off"].includes(action))
			return message.reply(getLang("syntaxError"));

		await threadsData.set(event.threadID, action === "on", "settings.sendRankupMessage");
		return message.reply(action === "on" ? getLang("turnedOn") : getLang("turnedOff"));
	},

	onChat: async function ({ api, event, threadsData, usersData, getLang }) {
		try {
			if (!event.senderID)
				return;

			const deltaNext = getDeltaNext();
			const userData = await usersData.get(event.senderID);
			const exp = Math.max(0, Number(userData.exp) || 0);
			const currentLevel = expToLevel(exp, deltaNext);
			const storedLevel = userData.data && userData.data.rankLevel;
			const oldLevel = storedLevel === undefined || storedLevel === null || storedLevel === "" ? NaN : Number(storedLevel);

			// First message after this update: remember the level without sending
			// an old notification.
			if (!Number.isFinite(oldLevel)) {
				await usersData.set(event.senderID, currentLevel, "data.rankLevel");
				return;
			}

			// EXP was reset or reduced: keep the stored level in sync quietly.
			if (currentLevel < oldLevel) {
				await usersData.set(event.senderID, currentLevel, "data.rankLevel");
				return;
			}

			if (currentLevel === oldLevel)
				return;

			// Save first so a failed send cannot spam the same level-up again.
			await usersData.set(event.senderID, currentLevel, "data.rankLevel");

			const threadData = await threadsData.get(event.threadID);
			if (!threadData.settings || !threadData.settings.sendRankupMessage)
				return;

			let body;
			const mentions = [{ tag: `@${userData.name}`, id: event.senderID }];
			const customMessage = threadData.data && threadData.data.rankup && threadData.data.rankup.message;

			if (customMessage) {
				body = String(customMessage)
					.replace(/{oldRank}/g, oldLevel)
					.replace(/{currentRank}/g, currentLevel);

				if (body.includes("{userNameTag}"))
					body = body.replace(/{userNameTag}/g, `@${userData.name}`);
				else
					body = body.replace(/{userName}/g, userData.name);
			}
			else {
				body = getLang("notiMessage", userData.name, currentLevel);
			}

			const card = await buildRankCard({
				userID: event.senderID,
				usersData,
				heading: "LEVEL UP",
				deltaNext
			});

			const stream = fs.createReadStream(card.filePath);
			const attachments = [stream];

			const customFiles = (threadData.data && threadData.data.rankup && threadData.data.rankup.attachments) || [];
			if (customFiles.length > 0 && global.utils && global.utils.drive && typeof global.utils.drive.getFile === "function") {
				const files = await Promise.allSettled(customFiles.map(file => global.utils.drive.getFile(file, "stream")));
				for (const file of files) {
					if (file.status === "fulfilled" && file.value)
						attachments.push(file.value);
				}
			}

			const form = { body, attachment: attachments, mentions };

			api.sendMessage(form, event.threadID, () => cleanup(card.filePath), event.messageID);
		}
		catch (error) {
			console.error("[RANKUP]", error && error.message ? error.message : error);
		}
	}
};
