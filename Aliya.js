/**
 * ============================================================================
 * ALIYA OFFICIAL V4 - MASTER PRIMARY ENGINE
 * Maintained by 0xMr_King x ┃ Tanin Islam | Single-Account Session & Self-Healing Architecture
 *
 * Exit codes (read by index.js):
 *   2 = planned restart (memory guard / scheduled / listener unstable)
 *   3 = single account failed -> index.js shows the offline page and retries
 *   4 = engine cannot run at all -> index.js retries with back-off
 *   5 = state file changed -> quick restart with the same account
 *   6 = a npm package is missing -> index.js runs "npm install" and restarts
 * ============================================================================
 */
"use strict";

const send = msg => { if (process.send) { try { process.send(msg); } catch (e) { /* supervisor gone */ } } };

// A single broken command must NOT take the whole bot down.
const crashTimes = [];
const blockGuard = require("./bot/login/blockGuard");
process.on("aliyaFacebookBlocked", where => {
	// 1357001 is Facebook's "temporarily blocked from sending". The MQTT
	// listener is usually still healthy, so killing it only made the bot
	// look offline. Keep receiving and pause outgoing messages instead;
	// the gate lives in bot/handler/typingSend.js. The pause grows on every
	// new blocked burst so a reconnect cannot keep resetting the block.
	const block = blockGuard.noteBlock(where);
	console.error(
		`[ALIYA] Facebook temporarily blocked sending (${where}). Keeping the listener online; ` +
		`outgoing messages and listener reconnects paused for ${blockGuard.describe(block.waitMs)}.`
	);
	try { global.statusAccountBot = "can't send"; } catch (e) { /* ignore */ }
});
process.on("unhandledRejection", error => {
	const text = String((error && (error.message || error.error)) || error || "");
	console.error("[ALIYA_UNHANDLED_REJECTION]", text);
	// A temporary Facebook "blocked login" / rate-limit response must not
	// take the whole bot offline. Stay alive and let the listener backoff work.
	if (/blocked login|facebook blocked login/i.test(text)) {
		console.error("[ALIYA] Facebook temporarily blocked a call. Keeping the bot online.");
	}
});
process.on("uncaughtException", error => {
	const text = String((error && (error.message || error.error)) || error || "");
	console.error("[ALIYA_UNCAUGHT_EXCEPTION]", text);
	if (error && error.stack) console.error(error.stack);

	const blockText = text;
	// A temporary Facebook "blocked login" / rate-limit response must never
	// take the whole bot offline. Stay alive and let the listener backoff work.
	if (/blocked login|facebook blocked login/i.test(blockText)) {
		console.error("[ALIYA] Facebook temporarily blocked a call. Keeping the bot online.");
		return;
	}

	// startup crash because a package is not installed -> let index.js install it
	const missing = String(error && error.message || "").match(/Cannot find module '([^'./][^']*)'/);
	if (error && error.code === "MODULE_NOT_FOUND" && missing && !(global.GoatBot && global.GoatBot.startupDone)) {
		console.error(`[ALIYA] Package "${missing[1]}" is missing - asking index.js to run npm install`);
		return process.exit(6);
	}

	// Once the bot is fully loaded, NO uncaught exception from a command,
	// handler, stream, timer, or Facebook API call may take the process
	// offline. A single bad command must never cause a logout/login cycle
	// that Facebook treats as session abuse. Log the error, stay alive.
	const started = !!(global.GoatBot && global.GoatBot.startupDone);
	if (started) {
		console.error("[ALIYA] Uncaught exception from runtime — logging and staying online, not logging out.");
		return;
	}

	// Before startup is complete, a hard crash is acceptable (fail fast).
	process.exit(1);
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

require("events").EventEmitter.defaultMaxListeners = 150;
process.setMaxListeners(150);

// heartbeat for index.js freeze detection (setInterval stops firing if the event loop is blocked)
setInterval(() => send({ type: "HEARTBEAT" }), 15000).unref();

// Memory guard: stay online. Canvas / ffmpeg / image buffers can push RSS up,
// and the old guard answered that with process.exit(2). Every exit costs a
// full Facebook login, so the account kept looking "off and on" and Facebook
// started treating the logins as abuse. Trim the heap in place instead; the
// host's own OOM killer remains the only hard stop.
const RSS_LIMIT_MB = Number(process.env.ALIYA_RSS_LIMIT_MB) || 0;
if (RSS_LIMIT_MB > 0) {
	let warned = 0;
	let lastLog = 0;
	setInterval(() => {
		const mb = process.memoryUsage().rss / 1048576;
		if (mb <= RSS_LIMIT_MB) {
			warned = 0;
			return;
		}
		warned++;
		if (Date.now() - lastLog > 300000) {
			lastLog = Date.now();
			console.warn(`[ALIYA_MEMORY] RSS ${Math.round(mb)}MB (soft limit ${RSS_LIMIT_MB}MB) - trimming caches, staying online.`);
		}
		try { if (typeof global.gc === "function") global.gc(); } catch (e) { /* ignore */ }
		try {
			if (global.GoatBot && global.GoatBot.msgCache && global.GoatBot.msgCache.clear)
				global.GoatBot.msgCache.clear();
		}
		catch (e) { /* ignore */ }
	}, 30000).unref();
}

// Long-term disk hygiene: command cache/tmp files older than 7 days are
// deleted daily so weeks of group activity cannot fill the host disk
// (Termux phone storage / small cloud containers). Best effort only.
const fs2 = require("fs");
const path2 = require("path");
function cleanupOldCacheFiles() {
	try {
		const dirs = [
			path2.join(__dirname, "scripts", "cmds", "cache"),
			path2.join(__dirname, "scripts", "cmds", "tmp"),
			path2.join(__dirname, "scripts", "cmds", "temp"),
			path2.join(__dirname, "scripts", "events", "cache"),
			path2.join(__dirname, "scripts", "events", "tmp"),
			path2.join(__dirname, "cache")
		];
		const cutoff = Date.now() - 7 * 86400000;
		for (const dir of dirs) {
			let entries = [];
			try { entries = fs2.readdirSync(dir); } catch (e) { continue; }
			for (const name of entries) {
				const filePath = path2.join(dir, name);
				try {
					const st = fs2.statSync(filePath);
					if (st.isFile() && st.mtimeMs < cutoff) fs2.unlinkSync(filePath);
				} catch (e) { /* best effort per file */ }
			}
		}
	} catch (e) { /* cleanup must never crash the bot */ }
}
setTimeout(cleanupOldCacheFiles, 5 * 60000).unref();
setInterval(cleanupOldCacheFiles, 86400000).unref();

const fs = require("fs-extra");
const path = require("path");
const log = require("./logger/log.js");

process.env.BLUEBIRD_W_FORGOTTEN_RETURN = 0;

function getConfigPath(baseName, ext = ".json") {
	const devPath = path.join(__dirname, `${baseName}.dev${ext}`);
	const normalPath = path.join(__dirname, `${baseName}${ext}`);
	if (fs.existsSync(devPath)) return devPath;
	if (fs.existsSync(normalPath)) return normalPath;
	throw new Error(`Missing ${baseName}${ext} or ${baseName}.dev${ext}`);
}

function validJSON(pathDir) {
	if (!fs.existsSync(pathDir)) throw new Error(`File "${pathDir}" not found`);
	try {
		JSON.parse(fs.readFileSync(pathDir, "utf-8"));
		return true;
	}
	catch (err) {
		throw new Error(`JSON Syntax Error in ${pathDir}: ${err.message}`);
	}
}

// Single-account mode: account.txt is the only login source.
// On cloud hosts ACCOUNT_TXT/FBSTATE only bootstraps a missing state or a
// deliberately different account. It must never overwrite rotated cookies of
// the same account on every restart, or the owner would have to paste a new
// state after every deploy.
try {
	const stateBackup = require("./bot/login/stateBackup");
	const envState = process.env.ACCOUNT_TXT || process.env.FBSTATE || process.env.FB_APPSTATE;
	if (envState) stateBackup.bootstrapFromEnv(envState);
	if (!fs.existsSync(path.join(__dirname, "account.txt"))) fs.writeFileSync(path.join(__dirname, "account.txt"), "[]");
	// Recover the newest known-good state instead of a deploy-reset old copy.
	stateBackup.prepare();
}
catch (e) { console.warn("[ALIYA] Could not prepare account.txt:", e.message); }

// One live session per Facebook account. Two processes that present the same
// cookies make Facebook invalidate the session and can suspend the ID. This
// lock only catches a duplicate on the SAME machine (Termux/PM2); cloud hosts
// run in separate containers, so never start a second host with this state.
try {
	const os = require("os");
	const accountRaw = fs.readFileSync(path.join(__dirname, "account.txt"), "utf8");
	const accountState = JSON.parse(accountRaw);
	const cUser = Array.isArray(accountState) && accountState.find(item => item && item.key === "c_user");
	const accountId = cUser && cUser.value != null ? String(cUser.value) : "";
	if (accountId && accountId !== "0") {
		const lockFile = path.join(os.tmpdir(), `aliya-bot-${accountId}.lock`);
		let holder = 0;
		try { holder = Number(fs.readFileSync(lockFile, "utf8").trim()) || 0; } catch (_) { /* no lock yet */ }
		let holderAlive = false;
		if (holder && holder !== process.pid) {
			try { process.kill(holder, 0); holderAlive = true; }
			catch (err) { holderAlive = err && err.code === "EPERM"; }
		}
		if (holderAlive) {
			console.error(`[ALIYA] Another bot process (PID ${holder}) is already using this Facebook account. Refusing to start a second session.`);
			process.exit(1);
		}
		try { fs.writeFileSync(lockFile, String(process.pid)); } catch (_) { /* best effort */ }
		const releaseLock = () => {
			try {
				if (fs.readFileSync(lockFile, "utf8").trim() === String(process.pid)) fs.unlinkSync(lockFile);
			}
			catch (_) { /* already gone */ }
		};
		process.on("exit", releaseLock);
	}
}
catch (_) { /* a lock problem must never stop the bot */ }

const dirConfig = getConfigPath("config", ".json");
const dirConfigCommands = getConfigPath("configCommands", ".json");
const dirAccount = path.join(__dirname, "account.txt");

for (const pathDir of [dirConfig, dirConfigCommands]) {
	try {
		validJSON(pathDir);
	}
	catch (err) {
		log.error("CONFIG", `${err.message}\nPlease fix JSON syntax and restart.`);
		process.exit(1);
	}
}

const config = require(dirConfig);
if (config.whiteListMode && Array.isArray(config.whiteListMode.whiteListIds)) {
	config.whiteListMode.whiteListIds = config.whiteListMode.whiteListIds.map(id => id.toString());
}
const configCommands = require(dirConfigCommands);

global.GoatBot = {
	startTime: Date.now() - process.uptime() * 1000,
	commands: new Map(),
	eventCommands: new Map(),
	commandFilesPath: [],
	eventCommandsFilesPath: [],
	aliases: new Map(),
	onFirstChat: [],
	onChat: [],
	onEvent: [],
	onReply: new Map(),
	onReaction: new Map(),
	onAnyEvent: [],
	config,
	configCommands,
	envCommands: configCommands.envCommands || {},
	envEvents: configCommands.envEvents || {},
	envGlobal: configCommands.envGlobal || {},
	reLoginBot: function () { },
	Listening: null,
	oldListening: [],
	callbackListenTime: {},
	storage5Message: [],
	fcaApi: null,
	botID: null,
	activeAccountFile: "account.txt",
	startupDone: false
};

global.db = {
	allThreadData: [],
	allUserData: [],
	allDashBoardData: [],
	allGlobalData: [],
	threadModel: null,
	userModel: null,
	dashboardModel: null,
	globalModel: null,
	threadsData: null,
	usersData: null,
	dashBoardData: null,
	globalData: null,
	receivedTheFirstMessage: {}
};

global.client = {
	dirConfig,
	dirConfigCommands,
	dirAccount,
	countDown: {},
	cache: {},
	database: {
		creatingThreadData: [],
		creatingUserData: [],
		creatingDashBoardData: [],
		creatingGlobalData: []
	},
	commandBanned: configCommands.commandBanned || []
};

// Legacy reply registry. Many older commands (menu, settings, config, theme,
// cricket, ...) push their pending reply into global.client.handleReply and
// export handleReply() instead of onReply(). GoatBot v2 only reads
// GoatBot.onReply, so without this array those commands crashed on the first
// push ("Cannot read properties of undefined (reading 'push')"). handlerEvents
// bridges this array back into the modern onReply flow.
global.client.handleReply = [];
const legacyReplyPush = global.client.handleReply.push;
global.client.handleReply.push = function (...items) {
	const now = Date.now();
	for (const item of items) {
		if (item && typeof item === "object" && !item.createdAt) item.createdAt = now;
		legacyReplyPush.call(this, item);
	}
	// Cap the list so a command that never gets a reply cannot grow it forever.
	if (this.length > 500) this.splice(0, this.length - 500);
	return this.length;
};

const utils = require("./utils.js");
global.utils = utils;
global.textEngine = require("./textEngine.js");
// Canvas safety layer: registers bundled fonts and makes every card draw plain,
// readable text instead of missing-glyph boxes for emoji / fancy Unicode names.
// This is fully local (no API/internet). It is optional on purpose: if the file
// or the canvas module is missing, the bot must still start normally.
try {
	global.cardRender = require("./cardRender.js");
}
catch (error) {
	console.error("[ALIYA] Card text helper unavailable, continuing without it:", error && error.message ? error.message : error);
}

// Some commands resolve their dependencies from global.nodemodule instead of require().
// Expose any installed/built-in module there so their onLoad hooks work.
global.nodemodule = new Proxy(Object.create(null), {
	get(_target, name) {
		if (typeof name !== "string")
			return undefined;
		try {
			return require(name);
		}
		catch (_e) {
			return undefined;
		}
	},
	has() {
		return true;
	}
});

global.temp = {
	createThreadData: [],
	createUserData: [],
	createThreadDataError: [],
	filesOfGoogleDrive: { arraybuffer: {}, stream: {}, fileNames: {} },
	contentScripts: { cmds: {}, events: {} }
};

// Safe hot-reloading of config files
for (const [dir, prop, name] of [[dirConfigCommands, "configCommands", "CONFIG COMMANDS"], [dirConfig, "config", "CONFIG"]]) {
	try {
		let lastModified = fs.statSync(dir).mtimeMs;
		fs.watch(dir, eventType => {
			if (eventType !== "change") return;
			setTimeout(() => {
				try {
					const currentMtime = fs.statSync(dir).mtimeMs;
					if (lastModified === currentMtime) return;
					lastModified = currentMtime;
					global.GoatBot[prop] = JSON.parse(fs.readFileSync(dir, "utf-8"));
					log.success(name, `Hot-reloaded ${path.basename(dir)}`);
				}
				catch (err) { log.warn(name, `Can't reload ${path.basename(dir)} (invalid JSON?) - keeping the old one`); }
			}, 250);
		});
	}
	catch (err) { /* fs.watch not supported on this host (Termux, Docker volume...) */ }
}

// Auto-restart scheduler: milliseconds OR a cron expression
if (config.autoRestart) {
	const time = config.autoRestart.time;
	if (!isNaN(time) && Number(time) > 0) {
		setTimeout(() => {
			utils.log.info("AUTO RESTART", "Scheduled restart triggered...");
			process.exit(2);
		}, Number(time));
	}
	else if (typeof time == "string" && time.match(/^((((\d+,)+\d+|(\d+(\/|-|#)\d+)|\d+L?|\*(\/\d+)?|L(-\d+)?|\?|[A-Z]{3}(-[A-Z]{3})?) ?){5,7})$/gmi)) {
		try {
			require("node-cron").schedule(time, () => {
				utils.log.info("AUTO RESTART", "Scheduled restart triggered...");
				process.exit(2);
			});
		}
		catch (e) { log.warn("AUTO RESTART", `Invalid cron "${time}": ${e.message}`); }
	}
}

// Optional, non-blocking Google services (a slow Google API must never delay the Facebook login)
const withTimeout = (promise, ms, label) => Promise.race([
	promise,
	new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms))
]);

async function initGoogleServices() {
	// Safe bypass: a dead/invalid Google token must never crash mail callers.
	global.utils.sendMail = async () => ({ skipped: true });

	try {
		const configGmail = (config.credentials || {}).gmailAccount || {};
		const gmailAccount = {
			email: process.env.GMAIL_EMAIL || configGmail.email,
			refreshToken: process.env.GMAIL_REFRESH_TOKEN || configGmail.refreshToken,
			clientId: process.env.GMAIL_CLIENT_ID || configGmail.clientId,
			clientSecret: process.env.GMAIL_CLIENT_SECRET || configGmail.clientSecret
		};
		if (gmailAccount.email && gmailAccount.refreshToken && gmailAccount.clientId && gmailAccount.clientSecret) {
			const { google } = require("googleapis");
			const nodemailer = require("nodemailer");
			const OAuth2_client = new google.auth.OAuth2(gmailAccount.clientId, gmailAccount.clientSecret);
			OAuth2_client.setCredentials({ refresh_token: gmailAccount.refreshToken });
			const accessToken = await withTimeout(OAuth2_client.getAccessToken(), 15000, "Gmail token");
			const transporter = nodemailer.createTransport({
				host: "smtp.gmail.com",
				service: "Gmail",
				auth: {
					type: "OAuth2",
					user: gmailAccount.email,
					clientId: gmailAccount.clientId,
					clientSecret: gmailAccount.clientSecret,
					refreshToken: gmailAccount.refreshToken,
					accessToken
				}
			});
			global.utils.sendMail = async ({ to, subject, text, html, attachments }) =>
				await transporter.sendMail({ from: gmailAccount.email, to, subject, text, html, attachments });
			global.utils.transporter = transporter;
		}
	}
	catch (err) {
		log.warn("GMAIL_INIT", "Skipped Gmail setup: " + err.message);
	}

	try {
		if (utils.drive && typeof utils.drive.checkAndCreateParentFolder === "function") {
			utils.drive.parentID = await withTimeout(utils.drive.checkAndCreateParentFolder("AliyaBot"), 20000, "Google Drive");
		}
	}
	catch (err) {
		log.warn("GDRIVE_INIT", "Skipped Google Drive setup: " + err.message);
	}
}

(async () => {
	initGoogleServices().catch(() => { });
	console.log("\x1b[35m\x1b[1m👑 ALIYA V4 MASTER CORE\x1b[0m \x1b[90m|\x1b[0m \x1b[36mInitializing Single-Account Login...\x1b[0m");
	require("./bot/login/login.js");
})();
