const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function findUidFn() {
	try { return global.utils && typeof global.utils.findUid === "function" ? global.utils.findUid : null; }
	catch (e) { return null; }
}

// Pull a numeric UID out of any common Facebook link shape without a network
// call: profile.php?id=, people/name/UID, /UID, m.me/UID, messenger.com/t/UID.
function uidFromLink(raw) {
	const s = String(raw || "").trim();
	if (/^\d{5,}$/.test(s)) return s;
	const patterns = [
		/[?&]id=(\d{5,})/i,
		/\/people\/[^/?#]+\/(\d{5,})/i,
		/(?:messenger\.com\/t\/|m\.me\/)(\d{5,})/i,
		/(?:facebook\.com|fb\.com|fb\.me)\/(\d{5,})(?:[/?#]|$)/i,
		/(?:facebook\.com|fb\.com)\/(?:profile\.php|profile|user)\/(\d{5,})/i
	];
	for (const p of patterns) {
		const m = s.match(p);
		if (m) return m[1];
	}
	return null;
}

async function resolveUid(item, getLang, checkErrorAndPush) {
	const direct = uidFromLink(item);
	if (direct) return direct;

	const findUid = findUidFn();
	if (!findUid) {
		checkErrorAndPush(getLang("cannotGetUid"), item);
		return null;
	}
	const targets = [];
	const raw = String(item || "").trim();
	if (/^(?:www\.|m\.|mbasic\.|web\.)?(?:facebook|fb|messenger)\.com\//i.test(raw) && !/^https?:\/\//i.test(raw))
		targets.push("https://" + raw);
	targets.push(raw);
	if (!/^https?:\/\//i.test(raw))
		targets.push(`https://www.facebook.com/${raw.replace(/^@/, "")}`);

	let lastErr = null;
	for (const target of targets) {
		for (let i = 0; i < 5; i++) {
			try {
				const uid = await findUid(target);
				if (uid && /^\d{3,}$/.test(String(uid))) return String(uid);
				lastErr = new Error("empty result");
				break;
			}
			catch (err) {
				lastErr = err;
				if (err.name == "SlowDown" || err.name == "CannotGetData") {
					await sleep(1000 + i * 500);
					continue;
				}
				break;
			}
		}
		if (lastErr && lastErr.name == "InvalidLink") {
			checkErrorAndPush(getLang("invalidLink"), item);
			return null;
		}
	}
	// Last resort: the stalk profile API also accepts vanity names.
	try {
		const profileMedia = require("../../profileMedia.js");
		const profile = await profileMedia.getProfile(raw.replace(/^@/, "").replace(/^https?:\/\/(?:www\.|m\.)?(?:facebook|fb)\.com\//i, "").split(/[/?#]/)[0]);
		const uid = profile && (profile.userId || profile.id);
		if (uid && /^\d{3,}$/.test(String(uid))) return String(uid);
	}
	catch (e) { /* fall through */ }
	checkErrorAndPush(
		lastErr && lastErr.name == "LinkNotExist" ? getLang("linkNotExist") : getLang("cannotGetUid"),
		item
	);
	return null;
}

module.exports = {
	config: {
		name: "adduser",
		version: "5.0.0",
		author: "Saan And Mahuya Adhikari",
		countDown: 5,
		role: 1,
		description: {
			vi: "Thêm thành viên vào box chat của bạn",
			en: "Add user to box chat of you"
		},
		category: "box chat",
		guide: {
			en: "   {pn} [link profile | uid | @mention | reply]\n   Multiple links/UIDs at once are supported."
		}
	},

	langs: {
		vi: {
			alreadyInGroup: "Đã có trong nhóm",
			successAdd: "- Đã thêm thành công %1 thành viên vào nhóm",
			failedAdd: "- Không thể thêm %1 thành viên vào nhóm",
			approve: "- Đã thêm %1 thành viên vào danh sách phê duyệt",
			invalidLink: "Vui lòng nhập link facebook hợp lệ",
			cannotGetUid: "Không thể lấy được uid của người dùng này",
			linkNotExist: "Profile url này không tồn tại",
			cannotAddUser: "Bot bị chặn tính năng hoặc người dùng này chặn người lạ thêm vào nhóm",
			sentApproval: "- Đã gửi yêu cầu thêm %1 thành viên (nhóm cần duyệt hoặc người dùng chặn người lạ)",
			verifyFailed: "Facebook không xác nhận đã thêm được (nhóm có thể cần duyệt, hoặc quyền riêng tư của người dùng)"
		},
		en: {
			alreadyInGroup: "Already in group",
			successAdd: "- Successfully added %1 members to the group",
			failedAdd: "- Failed to add %1 members to the group",
			approve: "- Added %1 members to the approval list",
			invalidLink: "Please enter a valid facebook link",
			cannotGetUid: "Cannot get uid of this user",
			linkNotExist: "This profile url does not exist",
			cannotAddUser: "Bot is blocked or this user blocked strangers from adding to the group",
			sentApproval: "- Sent add request for %1 member(s) (group approval required, or the user limits who can add them)",
			verifyFailed: "Facebook did not confirm the add (group approval may be required, or the user's privacy settings block it)"
		}
	},

	onStart: async function ({ message, api, event, args, threadsData, usersData, getLang }) {
		const botID = String(api.getCurrentUserID());

		// Fresh membership from Facebook, not the cached thread record: a stale
		// cache used to report "already in group" for people who had left, and
		// missed people who had just joined.
		let participants = [];
		let approvalMode = false;
		try {
			const fresh = await api.getThreadInfo(event.threadID);
			participants = (fresh.participantIDs || []).map(String);
			approvalMode = fresh.approvalMode === true || fresh.approvalMode === "true";
		}
		catch (e) {
			try {
				const cached = await threadsData.get(event.threadID);
				participants = ((cached && cached.members) || []).map(m => String(m.userID || m.id || "")).filter(Boolean);
				approvalMode = !!(cached && cached.approvalMode);
			}
			catch (_e) { /* leave empty */ }
		}

		const success = [
			{ type: "success", uids: [] },
			{ type: "waitApproval", uids: [] }
		];
		const failed = [];

		function checkErrorAndPush(messageError, item) {
			const label = String(item || "").replace(/(?:https?:\/\/)?(?:www\.)?(?:facebook|fb|m\.facebook)\.(?:com|me)/i, '');
			const findType = failed.find(error => error.type == messageError);
			if (findType)
				findType.uids.push(label);
			else
				failed.push({ type: messageError, uids: [label] });
		}

		// Targets: explicit args, then @mentions, then the replied-to sender.
		const items = Array.isArray(args) ? args.filter(Boolean) : [];
		const mentionIDs = Object.keys(event.mentions || {}).filter(id => String(id) !== String(event.senderID));
		if (!items.length && mentionIDs.length) items.push(...mentionIDs);
		if (!items.length && event.messageReply && event.messageReply.senderID) items.push(String(event.messageReply.senderID));
		if (!items.length) return message.reply(getLang("invalidLink"));

		for (const item of items) {
			const uid = await resolveUid(item, getLang, checkErrorAndPush);
			if (!uid || String(uid) === botID) {
				if (uid) checkErrorAndPush(getLang("alreadyInGroup"), item);
				continue;
			}

			if (participants.includes(String(uid))) {
				checkErrorAndPush(getLang("alreadyInGroup"), item);
				continue;
			}

			let added = false;
			let lastErr = null;
			for (let attempt = 0; attempt < 2 && !added; attempt++) {
				try {
					await api.addUserToGroup(uid, event.threadID);
					added = true;
				}
				catch (err) {
					lastErr = err;
					if (attempt === 0) await sleep(2000);
				}
			}
			if (!added) {
				checkErrorAndPush(getLang("cannotAddUser"), item);
				continue;
			}

			// Verify what Facebook actually did: silent drops happen when the
			// group needs approval or the user's privacy blocks strangers.
			await sleep(1200);
			let verified = false;
			try {
				const after = await api.getThreadInfo(event.threadID);
				const afterIDs = (after.participantIDs || []).map(String);
				verified = afterIDs.includes(String(uid));
				if (verified) participants = afterIDs;
			}
			catch (e) { /* verification unavailable; trust the call */ verified = true; }

			if (verified) {
				if (approvalMode)
					success[1].uids.push(uid);
				else
					success[0].uids.push(uid);
			}
			else if (approvalMode) {
				success[1].uids.push(uid);
			}
			else {
				// Accepted without error but not in the member list: the add is
				// pending approval (or silently privacy-blocked). Report it as
				// sent-for-approval instead of claiming success.
				success[1].uids.push(uid);
				checkErrorAndPush(getLang("verifyFailed"), item);
				success[1].uids.pop();
				success[1].pending = (success[1].pending || 0) + 1;
			}
		}

		const lengthUserSuccess = success[0].uids.length;
		const lengthUserWaitApproval = success[1].uids.length;
		const lengthUserPending = success[1].pending || 0;
		const lengthUserError = failed.reduce((a, b) => a + b.uids.length, 0);

		let msg = "";
		if (lengthUserSuccess)
			msg += `${getLang("successAdd", lengthUserSuccess)}\n`;
		if (lengthUserWaitApproval)
			msg += `${getLang("approve", lengthUserWaitApproval)}\n`;
		if (lengthUserPending)
			msg += `${getLang("sentApproval", lengthUserPending)}\n`;
		if (lengthUserError)
			msg += `${getLang("failedAdd", lengthUserError)} ${failed.reduce((a, b) => a += `\n    + ${b.uids.join('\n       ')}:${b.type}`, "")}`;
		if (!msg) msg = getLang("cannotAddUser");
		await message.reply(msg);
	}
};
