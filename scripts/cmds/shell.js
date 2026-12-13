const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

const AUTHOR = "Saan and Mahuya Adhikari";
const MAX_OUTPUT = 3800;
const PROCESS_TIMEOUT_MS = 30 * 60 * 1000;

let currentCwd = process.cwd();
let prevCwd = null;
let processNumber = 0;
const activeProcesses = new Map();
const commandHistory = [];

const ROOT = () => process.cwd();
const CONFIG_PATH = () => path.join(ROOT(), "config.json");

function prefixOf(event) {
	try {
		if (global.utils && typeof global.utils.getPrefix === "function")
			return global.utils.getPrefix(event && event.threadID) || (global.GoatBot && global.GoatBot.config && global.GoatBot.config.prefix) || "(";
	}
	catch (e) { /* ignore */ }
	return (global.GoatBot && global.GoatBot.config && global.GoatBot.config.prefix) || "(";
}

function restartSoon() {
	setTimeout(() => {
		try {
			if (process.send) process.exit(7);
			else if (global.GoatBot && typeof global.GoatBot.reLoginBot === "function") global.GoatBot.reLoginBot();
			else process.exit(0);
		}
		catch (e) { /* supervisor restarts us anyway */ }
	}, 1200);
}

function readConfig() {
	try { return JSON.parse(fs.readFileSync(CONFIG_PATH(), "utf8")); }
	catch (e) { return null; }
}

function writeConfig(cfg) {
	fs.writeFileSync(CONFIG_PATH(), JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

const DB_DATA_DIR = path.resolve(__dirname, "..", "..", "database", "data");
const STARTING_BALANCE = 10000000;

function jsonDbFile(name) {
	return path.join(DB_DATA_DIR, `${name}.json`);
}

function clearJsonDatabase() {
	for (const name of ["usersData", "threadsData", "dashBoardData", "globalData"])
		fs.writeFileSync(jsonDbFile(name), "[]\n", "utf8");
}

async function clearBalanceForEveryone() {
	const db = global.db || {};
	const usersData = db.usersData;
	if (!usersData || typeof usersData.getAll !== "function" || typeof usersData.set !== "function")
		throw new Error("The user database is not ready yet. Wait for the bot to finish starting.");

	const users = await usersData.getAll();
	let updated = 0, skipped = 0;
	for (const user of users) {
		// Skip junk records (non-numeric IDs) instead of aborting the whole reset.
		if (!user || user.userID == null || isNaN(user.userID)) { skipped++; continue; }
		try { await usersData.set(user.userID, { money: STARTING_BALANCE }); updated++; }
		catch (_e) { skipped++; }
	}
	return { total: updated, skipped };
}

async function clearActiveDatabase() {
	const db = global.db || {};
	const databaseType = db.databaseType || "json";

	if (databaseType === "mongodb") {
		const models = [db.threadModel, db.userModel, db.dashBoardModel, db.globalModel];
		for (const model of models)
			if (model && typeof model.deleteMany === "function") await model.deleteMany({});
	}
	else if (databaseType === "sqlite") {
		const models = [db.threadModel, db.userModel, db.dashBoardModel, db.globalModel];
		for (const model of models)
			if (model && typeof model.destroy === "function") await model.destroy({ where: {}, truncate: true });
	}
	else {
		clearJsonDatabase();
	}

	// Drop the in-memory copies too, so the next message starts from a clean state.
	for (const key of ["allUserData", "allThreadData", "allDashBoardData", "allGlobalData"])
		if (Array.isArray(db[key])) db[key].length = 0;

	return databaseType;
}

function stripAnsi(text) {
	return String(text).replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, "");
}

function collectSecrets(cfg) {
	const found = [];
	const walk = value => {
		if (typeof value === "string" && value.length >= 8) found.push(value);
		else if (value && typeof value === "object") Object.values(value).forEach(walk);
	};
	for (const key of ["credentials", "facebookAccount", "notiWhenListenMqttError", "serverUptime"])
		if (cfg && cfg[key]) walk(cfg[key]);
	return found;
}

function safeOutput(raw) {
	let text = stripAnsi(raw);
	for (const secret of collectSecrets(readConfig())) text = text.split(secret).join("[redacted]");
	if (text.length > MAX_OUTPUT * 4) text = text.slice(0, MAX_OUTPUT * 4) + "\n\n...[Buffer limit reached]";
	return text;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "cache", "tmp", "temp", "logs", ".pm2"]);
const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".mp4", ".mp3", ".wav", ".zip", ".gz", ".tar", ".ttf", ".otf", ".woff", ".woff2", ".ico", ".pdf", ".exe", ".node", ".so", ".dll", ".bin", ".db", ".sqlite"]);

function resolveInRoot(inputPath) {
	const root = path.resolve(ROOT());
	const raw = String(inputPath || ".").replace(/^~/, process.env.HOME || "");
	const resolved = path.resolve(path.isAbsolute(raw) ? raw : path.join(currentCwd, raw));
	if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
	return resolved;
}

function splitText(text, max) {
	const lines = String(text).split("\n");
	const chunks = [];
	let current = "";
	for (const line of lines) {
		if (current && (current + "\n" + line).length > max) {
			chunks.push(current);
			current = line;
		} else {
			current = current ? current + "\n" + line : line;
		}
	}
	if (current) chunks.push(current);
	return chunks.length ? chunks : [""];
}

async function sendLong(api, event, text) {
	const cleaned = safeOutput(text);
	const allChunks = splitText(cleaned, 3400);
	const chunks = allChunks.slice(0, 6);
	if (allChunks.length > 6) chunks.push("...[output truncated, narrow your search]");
	for (const chunk of chunks)
		await api.sendMessage({ body: "```\n" + chunk + "\n```" }, event.threadID, event.messageID);
}

function walkTextFiles(dir, out = []) {
	let entries = [];
	try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) walkTextFiles(full, out);
		} else if (entry.isFile() && !BINARY_EXT.has(path.extname(entry.name).toLowerCase())) {
			out.push(full);
		}
	}
	return out;
}

function orderedCmdMatches(query) {
	const q = String(query || "").toLowerCase();
	const results = [];
	const registry = global.GoatBot && global.GoatBot.commands;
	if (!registry || typeof registry.forEach !== "function") return results;
	for (const [name, cmd] of registry.entries()) {
		const aliases = (cmd && cmd.config && Array.isArray(cmd.config.aliases)) ? cmd.config.aliases : [];
		if (name.toLowerCase() === q || aliases.some(a => String(a).toLowerCase() === q))
			results.push(`• ${name}${aliases.length ? ` (${aliases.join(", ")})` : ""} — ${cmd.location ? path.relative(ROOT(), cmd.location) : "-"}`);
	}
	return results;
}

// Runs a real shell command and streams the output back to Messenger.
function runShell(api, event, commandText, label) {
	const { threadID, messageID, senderID } = event;
	api.setMessageReaction("⏳", messageID, () => {}, true);

	const child = spawn(commandText, {
		shell: true,
		cwd: currentCwd,
		env: { ...process.env, TERM: "xterm-256color", PYTHONUNBUFFERED: "1" },
		stdio: ["pipe", "pipe", "pipe"]
	});

	let outputBuffer = "";
	let isFinished = false;
	let promptSent = false;
	let promptTimer = null;
	let timedOut = false;

	const id = ++processNumber;
	const procObj = { id, child, senderID, command: label || commandText, startedAt: Date.now(), isFinished: false };
	activeProcesses.set(messageID, procObj);

	const timeoutTimer = setTimeout(() => {
		timedOut = true;
		try { child.kill("SIGKILL"); } catch (e) { /* already gone */ }
	}, PROCESS_TIMEOUT_MS);

	const startLine = label ? `$ ${label}\n\n` : "";

	const sendOutputMessage = (text, isFinal) => {
		let cleanText = safeOutput(text).trim() || (isFinal ? "Command finished with no output." : "");
		if (!cleanText) return;
		if (cleanText.length > MAX_OUTPUT) cleanText = cleanText.slice(0, MAX_OUTPUT) + "\n\n...[Output Truncated]";

		const header = isFinal
			? `── SHELL OUTPUT [${id}] ──`
			: `── INPUT REQUIRED [${id}] (Reply with 'y', text, 'kill' or 'jobs') ──`;

		api.sendMessage({ body: `${header}\n\n\`\`\`bash\n${startLine}${cleanText}\n\`\`\`` }, threadID, (err, info) => {
			if (!err && info && !isFinal) {
				activeProcesses.set(info.messageID, procObj);
				global.GoatBot?.onReply?.set(info.messageID, {
					commandName: module.exports.config.name,
					messageID: info.messageID,
					author: senderID
				});
			}
		}, messageID);
	};

	const resetInputWaitTimer = () => {
		if (promptTimer) clearTimeout(promptTimer);
		promptTimer = setTimeout(() => {
			if (!isFinished && outputBuffer.trim()) {
				promptSent = true;
				const currentOut = outputBuffer;
				outputBuffer = "";
				sendOutputMessage(currentOut, false);
			}
		}, 3000);
	};

	child.stdout.on("data", data => { outputBuffer += data.toString(); resetInputWaitTimer(); });
	child.stderr.on("data", data => { outputBuffer += data.toString(); resetInputWaitTimer(); });
	// A killed child can EPIPE its stdio streams; an unhandled stream error
	// would crash the whole bot, so swallow them (close handler reports).
	if (child.stdout) child.stdout.on("error", () => {});
	if (child.stderr) child.stderr.on("error", () => {});
	if (child.stdin) child.stdin.on("error", () => {});

	const cleanupProc = () => {
		for (const [key, val] of activeProcesses.entries()) if (val === procObj) activeProcesses.delete(key);
	};
	child.on("close", code => {
		isFinished = true;
		procObj.isFinished = true;
		if (promptTimer) clearTimeout(promptTimer);
		clearTimeout(timeoutTimer);
		cleanupProc();
		try { api.setMessageReaction("✅", messageID, () => {}, true); } catch (_) {}
		const tail = timedOut ? `\n\nProcess timed out after ${PROCESS_TIMEOUT_MS / 60000} minutes.` : "";
		if (outputBuffer.trim() || !promptSent)
			sendOutputMessage(outputBuffer || `Process completed with exit code ${code}.`, true);
		if (tail) api.sendMessage(tail, threadID, messageID);
	});

	child.on("error", err => {
		isFinished = true;
		procObj.isFinished = true;
		if (promptTimer) clearTimeout(promptTimer);
		clearTimeout(timeoutTimer);
		activeProcesses.delete(messageID);
		api.setMessageReaction("❌", messageID, () => {}, true);
		api.sendMessage({ body: `Execution error:\n\`\`\`bash\n${stripAnsi(err.message)}\n\`\`\`` }, threadID, messageID);
	});
}

module.exports = {
	config: {
		name: "shell",
		aliases: ["terminal", "bash", "$", "sh", "sys", "control"],
		version: "19.1.0",
		author: AUTHOR,
		countDown: 0,
		role: 2,
		category: "owner",
		shortDescription: "All-in-one terminal and bot control panel",
		guide: {
			en: "{pn} help                 show the full manual\n" +
				"{pn} <shell command>      run any terminal command\n" +
				"{pn} account             show single-account info\n" +
				"{pn} typing <on|off|status>\n" +
				"{pn} jobs | kill <id> | clearjobs | history | eval <code>\n" +
				"{pn} find <text> [in <path>] | cmds [query] | ls [path] | cat <file> [start] [end]"
		}
	},

	onStart: async function ({ api, event, args, message, role }) {
		const { threadID, messageID } = event;
		const commandText = args.join(" ").trim();
		const first = (args[0] || "").toLowerCase();
		const p = prefixOf(event);

		if (Number(role || 0) < 2)
			return api.sendMessage({ body: `⛔ Admin only.\nMade by ${AUTHOR}` }, threadID, messageID);

		if (!commandText || first === "help" || first === "manual") {
			const cfg = readConfig() || {};
			const manualText =
				`━━━ SHELL / CONTROL MANUAL ━━━\n\n` +
				`Current directory:\n\`${currentCwd}\`\n\n` +
				`SHORTCUTS\n` +
				`• ${p}shell deps              check missing npm packages\n` +
				`• ${p}shell install           repair / install npm packages\n` +
				`• ${p}shell rebuild <sqlite|canvas|all>\n` +
				`• ${p}shell status           bot, node, memory and config status\n` +
				`• ${p}shell account          show single account.txt info\n` +
				`• ${p}shell typing <on|off|status>   typing indicator control\n` +
				`• ${p}shell lang <en|bn|vi>  set language\n` +
				`• ${p}shell eval <code>      evaluate JavaScript\n` +
				`• ${p}shell jobs             list running shell processes\n` +
				`• ${p}shell kill <id|pid>    stop a running process\n` +
				`• ${p}shell clearjobs        stop every running process\n` +
				`• ${p}shell history          show recent commands\n` +
				`• ${p}shell dbclear balance [uid]  set balance(s) to 10M (one user if uid given)\n` +
				`• ${p}shell dbclear all      wipe the whole active database\n` +
				`• ${p}shell find <text> [in <path>]  search text/alias in cmds or full bot\n` +
				`• ${p}shell cmds [query]          list/search loaded commands by name/alias\n` +
				`• ${p}shell ls [path] | cat <file> [start] [end] | pwd\n` +
				`• ${p}shell restart          restart the same single account\n` +
				`• ${p}shell cd <path>        change working directory\n\n` +
				`RAW TERMINAL\n` +
				`• Any other text runs in the shell.\n` +
				`• Reply to an input prompt with 'y', text, 'kill', 'jobs' or 'history'.\n` +
				`• Processes stop automatically after ${PROCESS_TIMEOUT_MS / 60000} minutes.\n` +
				`• Secrets from config.json are redacted from all output.\n\n` +
				`Language: ${cfg.language || "en"} | Database: ${(cfg.database && cfg.database.type) || "sqlite"}\n` +
				`Made by ${AUTHOR}`;
			return api.sendMessage(manualText, threadID, messageID);
		}

		if (/^cd(\s+.*)?$/.test(commandText)) {
			const targetDir = commandText.replace(/^cd\s*/, "").trim() || process.env.HOME || "/";
			if (targetDir === "-") {
				if (!prevCwd) return api.sendMessage({ body: `No previous directory.` }, threadID, messageID);
				const back = currentCwd;
				currentCwd = prevCwd;
				prevCwd = back;
				return api.sendMessage({ body: `Directory changed to:\n\`${currentCwd}\`` }, threadID, messageID);
			}
			const resolvedPath = path.resolve(currentCwd, targetDir.replace(/^~/, process.env.HOME || ""));
			if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isDirectory()) {
				prevCwd = currentCwd;
				currentCwd = resolvedPath;
				return api.sendMessage({ body: `Directory changed to:\n\`${currentCwd}\`` }, threadID, messageID);
			}
			return api.sendMessage({ body: `Directory not found:\n\`${resolvedPath}\`` }, threadID, messageID);
		}

		if (["status", "info", "health"].includes(first) && !args[1]) {
			const cfg = readConfig() || {};
			const mb = Math.round(process.memoryUsage().rss / 1048576);
			const jobs = [...activeProcesses.values()].filter(p => !p.isFinished).length;
			const statusText =
				`MAHUYA CONTROL STATUS\n` +
				`Node      : ${process.version} (${process.platform}/${process.arch})\n` +
				`Memory    : ${mb} MB\n` +
				`Uptime    : ${global.utils.formatDuration(process.uptime())}\n` +
				`Directory : ${currentCwd}\n` +
				`Engine    : Mahuya main\n` +
				`Account   : account.txt (single-account mode)\n` +
				`Bot UID   : ${global.GoatBot?.botID || "unknown"}\n` +
				`Language  : ${cfg.language || "en"}\n` +
				`Database  : ${(cfg.database && cfg.database.type) || "sqlite"}\n` +
				`JSON fallback: ${cfg.database && cfg.database.fallbackToJson !== false ? "enabled" : "disabled"}\n` +
				`Running jobs: ${jobs}\n` +
				`Made by ${AUTHOR}`;
			return api.sendMessage(statusText, threadID, messageID);
		}

		if (first === "account" || first === "acc") {
			const accCmd = (global.GoatBot && global.GoatBot.commands && global.GoatBot.commands.get("account")) || require("./account.js");
			if (!accCmd || typeof accCmd.onStart !== "function")
				return api.sendMessage({ body: "Account command is not available." }, threadID, messageID);
			return accCmd.onStart({ api, event, args: args.slice(1), message, role });
		}

		if (first === "typing" || first === "typingindicator") {
			const typingCmd = (global.GoatBot && global.GoatBot.commands && global.GoatBot.commands.get("typing")) || require("./typing.js");
			if (!typingCmd || typeof typingCmd.onStart !== "function")
				return api.sendMessage({ body: "Typing command is not available." }, threadID, messageID);
			return typingCmd.onStart({ api, event, args: args.slice(1), message, role, usersData: (global.db || {}).usersData });
		}

		if (first === "eval") {
			const evalCmd = (global.GoatBot && global.GoatBot.commands && global.GoatBot.commands.get("eval")) || require("./eval.js");
			if (!evalCmd || typeof evalCmd.onStart !== "function")
				return api.sendMessage({ body: "Eval command is not available." }, threadID, messageID);
			const dbNow = global.db || {};
			return evalCmd.onStart({
				api, event, args: args.slice(1), message, role,
				usersData: dbNow.usersData, threadsData: dbNow.threadsData,
				globalData: dbNow.globalData, dashBoardData: dbNow.dashBoardData,
				models: dbNow
			});
		}

		if (first === "jobs") {
			const jobs = [...new Set(activeProcesses.values())].filter(job => !job.isFinished);
			if (!jobs.length) return api.sendMessage({ body: "No running shell processes." }, threadID, messageID);
			const lines = jobs.map(job =>
				`#${job.id}  pid ${job.child.pid}  ${job.command.slice(0, 60)}  ${global.utils.formatDuration((Date.now() - job.startedAt) / 1000)}`
			);
			return api.sendMessage({ body: `RUNNING JOBS\n${lines.join("\n")}` }, threadID, messageID);
		}

		if (first === "kill") {
			const key = String(args[1] || "");
			let target = [...new Set(activeProcesses.values())].find(job =>
				!job.isFinished && (String(job.id) === key || String(job.child.pid) === key)
			);
			if (!target) return api.sendMessage({ body: `Usage: ${p}shell kill <id|pid>. Use ${p}shell jobs to list them.` }, threadID, messageID);
			try { target.child.kill("SIGKILL"); } catch (e) { /* already gone */ }
			target.isFinished = true;
			for (const [k, val] of activeProcesses.entries()) if (val === target) activeProcesses.delete(k);
			return api.sendMessage({ body: `Process #${target.id} terminated.` }, threadID, messageID);
		}

		if (first === "clearjobs") {
			const jobs = [...new Set(activeProcesses.values())].filter(job => !job.isFinished);
			for (const job of jobs) {
				try { job.child.kill("SIGKILL"); } catch (e) { /* already gone */ }
				job.isFinished = true;
			}
			activeProcesses.clear();
			return api.sendMessage({ body: `${jobs.length} running process(es) terminated.` }, threadID, messageID);
		}

		if (first === "history" && String(args[1] || "").toLowerCase() === "clear") {
			commandHistory.length = 0;
			return api.sendMessage({ body: `Command history cleared.` }, threadID, messageID);
		}

		if (first === "history") {
			if (!commandHistory.length) return api.sendMessage({ body: "No command history yet." }, threadID, messageID);
			return api.sendMessage({ body: `COMMAND HISTORY\n${commandHistory.map((h, i) => `${i + 1}. ${h}`).join("\n")}` }, threadID, messageID);
		}

		if (["dbclear", "cleardb", "databaseclear"].includes(first)) {
			const what = String(args[1] || "").toLowerCase();
			const databaseType = (global.db && global.db.databaseType) || "json";
			if (!["balance", "all"].includes(what))
				return api.sendMessage({ body: `📚 𝐔𝐬𝐚𝐠𝐞\n━━━━━━━━━━━━━━━━━━\n• ${p}shell dbclear balance — set every user's balance to 𝐌𝟏𝟎,𝟎𝟎𝟎,𝟎𝟎𝟎\n• ${p}shell dbclear all — wipe the whole active database\n\nActive database: ${databaseType}` }, threadID, messageID);

			try {
				api.setMessageReaction("⏳", messageID, () => {}, true);
				if (what === "balance" && args[2]) {
					const targetUID = String(args[2]).trim();
					const usersDataDb = (global.db || {}).usersData;
					if (!usersDataDb || typeof usersDataDb.set !== "function")
						return api.sendMessage({ body: `❌ The user database is not ready yet. Wait for the bot to finish starting.` }, threadID, messageID);
					if (isNaN(targetUID))
						return api.sendMessage({ body: `Usage: ${p}shell dbclear balance [uid] — with a uid it resets only that user.` }, threadID, messageID);
					await usersDataDb.set(targetUID, { money: STARTING_BALANCE });
					api.setMessageReaction("✅", messageID, () => {}, true);
					return api.sendMessage({ body: `✅ 𝐁𝐀𝐋𝐀𝐍𝐂𝐄 𝐑𝐄𝐒𝐄𝐓 (single user)\n━━━━━━━━━━━━━━━━━━\n👤 𝐔𝐬𝐞𝐫: ${targetUID}\n💰 𝐍𝐞𝐰 𝐛𝐚𝐥𝐚𝐧𝐜𝐞: $${STARTING_BALANCE.toLocaleString()}\n🗄️ 𝐃𝐚𝐭𝐚𝐛𝐚𝐬𝐞: ${databaseType}` }, threadID, messageID);
				}
				if (what === "balance") {
					const { total, skipped } = await clearBalanceForEveryone();
					api.setMessageReaction("✅", messageID, () => {}, true);
					return api.sendMessage({ body: `✅ 𝐁𝐀𝐋𝐀𝐍𝐂𝐄 𝐑𝐄𝐒𝐄𝐓\n━━━━━━━━━━━━━━━━━━\n👥 𝐔𝐬𝐞𝐫𝐬 𝐮𝐩𝐝𝐚𝐭𝐞𝐝: ${total}${skipped ? `\n⚠️ Skipped ${skipped} invalid record(s)` : ""}\n💰 𝐍𝐞𝐰 𝐛𝐚𝐥𝐚𝐧𝐜𝐞: $${STARTING_BALANCE.toLocaleString()}\n🗄️ 𝐃𝐚𝐭𝐚𝐛𝐚𝐬𝐞: ${databaseType}` }, threadID, messageID);
				}
				const clearedType = await clearActiveDatabase();
				api.setMessageReaction("✅", messageID, () => {}, true);
				return api.sendMessage({ body: `✅ 𝐃𝐀𝐓𝐀𝐁𝐀𝐒𝐄 𝐂𝐋𝐄𝐀𝐑𝐄𝐃\n━━━━━━━━━━━━━━━━━━\n🗄️ 𝐃𝐚𝐭𝐚𝐛𝐚𝐬𝐞: ${clearedType}\n🧹 𝐀𝐥𝐥 𝐮𝐬𝐞𝐫, 𝐭𝐡𝐫𝐞𝐚𝐝, 𝐝𝐚𝐬𝐡𝐛𝐨𝐚𝐫𝐝 𝐚𝐧𝐝 𝐠𝐥𝐨𝐛𝐚𝐥 𝐝𝐚𝐭𝐚 𝐡𝐚𝐬 𝐛𝐞𝐞𝐧 𝐫𝐞𝐦𝐨𝐯𝐞𝐝.` }, threadID, messageID);
			}
			catch (err) {
				api.setMessageReaction("❌", messageID, () => {}, true);
				return api.sendMessage({ body: `❌ 𝐃𝐚𝐭𝐚𝐛𝐚𝐬𝐞 𝐜𝐥𝐞𝐚𝐫 𝐟𝐚𝐢𝐥𝐞𝐝.\n${err && err.message ? err.message : err}` }, threadID, messageID);
			}
		}

		if (first === "lang" || first === "language") {
			const code = String(args[1] || "").toLowerCase();
			if (!["en", "bn", "vi"].includes(code))
				return api.sendMessage({ body: `Usage: ${p}shell lang <en|bn|vi>` }, threadID, messageID);
			const cfg = readConfig();
			if (!cfg) return api.sendMessage({ body: "Cannot read config.json. Check the file and try again." }, threadID, messageID);
			cfg.language = code;
			try {
				writeConfig(cfg);
				await api.sendMessage({ body: `Language set to ${code}. Run ${p}shell restart to apply it everywhere.` }, threadID, messageID);
			}
			catch (e) {
				api.sendMessage({ body: `Could not save config.json: ${e.message}` }, threadID, messageID);
			}
			return;
		}

		if (["restart", "reboot", "relogin"].includes(first)) {
			await api.sendMessage({ body: "Restarting the engine now. It will be back in a few seconds." }, threadID, messageID);
			return restartSoon();
		}

		const shorthands = {
			deps: "node scripts/check-dependencies.js",
			checkdeps: "node scripts/check-dependencies.js",
			dependencies: "node scripts/check-dependencies.js",
			install: "npm install --omit=dev --no-audit --no-fund",
			fix: "npm install --omit=dev --no-audit --no-fund",
			npmfix: "npm install --omit=dev --no-audit --no-fund"
		};

		if (shorthands[first]) {
			const cmd = shorthands[first];
			commandHistory.push(cmd);
			if (commandHistory.length > 10) commandHistory.shift();
			return runShell(api, event, cmd, cmd);
		}

		if (first === "rebuild") {
			const what = (args[1] || "sqlite").toLowerCase();
			let cmd;
			if (["sqlite", "sql", "db"].includes(what))
				cmd = "npm rebuild sqlite3 --build-from-source --no-audit --no-fund";
			else if (what === "canvas")
				cmd = "npm rebuild canvas --build-from-source --no-audit --no-fund";
			else if (what === "all")
				cmd = "npm rebuild sqlite3 --build-from-source --no-audit --no-fund && npm rebuild canvas --build-from-source --no-audit --no-fund";
			else
				return api.sendMessage({ body: `Usage: ${p}shell rebuild <sqlite|canvas|all>` }, threadID, messageID);
			commandHistory.push(cmd);
			if (commandHistory.length > 10) commandHistory.shift();
			return runShell(api, event, cmd, cmd);
		}

		if (["find", "grep", "search"].includes(first)) {
			const rest = args.slice(1);
			const caseSensitive = rest.some(t => t === "-s" || t === "--case-sensitive");
			const tokens = rest.filter(t => !t.startsWith("-"));
			let queryTokens = tokens;
			let targetPath = null;
			const inIndex = tokens.findIndex(t => ["in", "in:"].includes(String(t).toLowerCase()));
			if (inIndex >= 0) {
				queryTokens = tokens.slice(0, inIndex);
				targetPath = tokens[inIndex + 1] || null;
			}
			if (!targetPath && queryTokens.length > 1) {
				const maybe = resolveInRoot(queryTokens[queryTokens.length - 1]);
				if (maybe && fs.existsSync(maybe) && fs.statSync(maybe).isDirectory()) targetPath = queryTokens.pop();
			}
			const query = queryTokens.join(" ").trim().replace(/^["']+|["']+$/g, "");
			if (!query) return api.sendMessage({ body: `Usage: ${p}shell find <text> [in <path>]\nExample: ${p}shell find ig\nExample: ${p}shell find registerFont in cmds\nExample: ${p}shell find "🌝" in full` }, threadID, messageID);

			let searchDir;
			const targetLower = String(targetPath || "").toLowerCase();
			if (!targetPath || ["cmds", "cmd", "commands", "scripts/cmds"].includes(targetLower)) searchDir = resolveInRoot("scripts/cmds");
			else if (["full", "root", "bot", "all", "."].includes(targetLower)) searchDir = resolveInRoot(".");
			else {
				searchDir = resolveInRoot(targetPath);
				if (!searchDir) return api.sendMessage({ body: `⛔ Path is outside the bot directory: ${targetPath}` }, threadID, messageID);
			}
			if (!searchDir || !fs.existsSync(searchDir)) return api.sendMessage({ body: `❌ Path not found: ${targetPath}` }, threadID, messageID);

			const qLower = query.toLowerCase();
			const sections = [];
			const cmdMatches = orderedCmdMatches(query);
			if (cmdMatches.length) sections.push(`🎯 COMMAND MATCH\n${cmdMatches.join("\n")}`);

			const stat = fs.statSync(searchDir);
			const files = stat.isDirectory() ? walkTextFiles(searchDir) : [searchDir];
			const matches = [];
			let stop = false;
			for (const file of files) {
				if (stop) break;
				const rel = path.relative(ROOT(), file);
				if (path.basename(file).toLowerCase().includes(qLower)) {
					matches.push(`📄 ${rel} (filename)`);
					if (matches.length >= 60) stop = true;
					continue;
				}
				let src;
				try {
					if (fs.statSync(file).size > 1500000) continue;
					src = fs.readFileSync(file, "utf8");
				} catch (e) { continue; }
				const lines = src.split(/\r?\n/);
				for (let i = 0; i < lines.length; i++) {
					const hit = caseSensitive ? lines[i].includes(query) : lines[i].toLowerCase().includes(qLower);
					if (hit) {
						matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
						if (matches.length >= 60) { stop = true; break; }
					}
				}
			}
			const relDir = path.relative(ROOT(), searchDir) || ".";
			sections.push(`🔎 FIND "${query}" in ${relDir} — ${matches.length} match${matches.length === 1 ? "" : "es"}${stop ? " (capped at 60)" : ""}`);
			sections.push(matches.length ? matches.join("\n") : "No matches. Tip: try `find <alias>` (e.g. ig) or `cmds <query>`.");
			return sendLong(api, event, sections.join("\n\n"));
		}

		if (["cmds", "commands", "cmd"].includes(first)) {
			const query = args.slice(1).join(" ").trim().toLowerCase();
			const registry = global.GoatBot && global.GoatBot.commands;
			if (!registry || typeof registry.forEach !== "function")
				return api.sendMessage({ body: "Command registry is not ready yet." }, threadID, messageID);
			const rows = [];
			for (const [name, cmd] of registry.entries()) {
				const cfg = (cmd && cmd.config) || {};
				const aliases = Array.isArray(cfg.aliases) ? cfg.aliases : [];
				if (query && !(name.toLowerCase().includes(query) || aliases.some(a => String(a).toLowerCase().includes(query)) || String(cfg.category || "").toLowerCase().includes(query))) continue;
				rows.push({
					name,
					aliases,
					category: cfg.category || "-",
					role: cfg.role != null ? JSON.stringify(cfg.role) : "-",
					file: cmd.location ? path.basename(cmd.location) : "-"
				});
			}
			rows.sort((a, b) => a.name.localeCompare(b.name));
			const header = query ? `🔎 COMMANDS matching "${query}" — ${rows.length} found` : `🔎 ALL COMMANDS — ${rows.length} loaded`;
			const body = header + "\n\n" + rows.slice(0, 120).map(r => `${r.name}${r.aliases.length ? ` (${r.aliases.join(", ")})` : ""} • ${r.category} • role ${r.role} • ${r.file}`).join("\n") + (rows.length > 120 ? `\n... +${rows.length - 120} more (narrow with a query)` : "");
			return sendLong(api, event, body);
		}

		if (first === "ls") {
			const rest = args.slice(1).filter(t => !t.startsWith("-"));
			const showHidden = args.some(t => t === "-a" || t === "--all");
			const target = resolveInRoot(rest[0] || ".");
			if (!target) return api.sendMessage({ body: `⛔ Path is outside the bot directory: ${rest[0] || "."}` }, threadID, messageID);
			if (!fs.existsSync(target)) return api.sendMessage({ body: `❌ Path not found: ${rest[0]}` }, threadID, messageID);
			const st = fs.statSync(target);
			if (!st.isDirectory()) return api.sendMessage({ body: `📄 ${path.relative(ROOT(), target)} (${st.size} bytes)` }, threadID, messageID);
			const names = fs.readdirSync(target).filter(n => showHidden || !n.startsWith("."));
			const rows = names.map(name => {
				try {
					const s = fs.statSync(path.join(target, name));
					return { name, isDir: s.isDirectory(), size: s.size };
				} catch (e) { return { name, isDir: false, size: 0 }; }
			}).sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name));
			const lines = rows.slice(0, 80).map(r => r.isDir ? `📁 ${r.name}/` : `📄 ${r.name}  (${r.size >= 1048576 ? (r.size / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(r.size / 1024)) + "KB"})`);
			if (rows.length > 80) lines.push(`... +${rows.length - 80} more`);
			return sendLong(api, event, `📂 ${path.relative(ROOT(), target) || "."} — ${rows.length} entries\n\n${lines.join("\n")}`);
		}

		if (first === "cat") {
			const fileArg = args[1];
			if (!fileArg) return api.sendMessage({ body: `Usage: ${p}shell cat <file> [startLine] [endLine]` }, threadID, messageID);
			const file = resolveInRoot(fileArg);
			if (!file) return api.sendMessage({ body: `⛔ Path is outside the bot directory: ${fileArg}` }, threadID, messageID);
			if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return api.sendMessage({ body: `❌ File not found: ${fileArg}` }, threadID, messageID);
			if (fs.statSync(file).size > 2000000) return api.sendMessage({ body: "❌ File too large (>2MB). Use find instead." }, threadID, messageID);
			const allLines = fs.readFileSync(file, "utf8").split(/\r?\n/);
			const start = Math.max(1, parseInt(args[2], 10) || 1);
			const end = Math.min(allLines.length, parseInt(args[3], 10) || Math.min(allLines.length, start + 149));
			const slice = allLines.slice(start - 1, end).map(l => l.slice(0, 500)).join("\n");
			return sendLong(api, event, `📄 ${path.relative(ROOT(), file)} (lines ${start}-${end} of ${allLines.length})\n\n${slice}`);
		}

		if (first === "pwd") {
			return api.sendMessage({ body: `📂 \`${currentCwd}\`` }, threadID, messageID);
		}

		commandHistory.push(commandText);
		if (commandHistory.length > 10) commandHistory.shift();
		return runShell(api, event, commandText, null);
	},

	onReply: async function ({ api, event, Reply }) {
		const { threadID, messageID, senderID, body } = event;
		const procData = activeProcesses.get(Reply.messageID);

		if (!procData || procData.isFinished || !procData.child || procData.child.killed)
			return api.sendMessage({ body: "This terminal process has already ended." }, threadID, messageID);
		if (senderID !== procData.senderID) return;

		const input = body.trim();
		if (["kill", "exit", "^C"].includes(input.toLowerCase())) {
			try { procData.child.kill("SIGKILL"); } catch (e) { /* already gone */ }
			procData.isFinished = true;
			for (const [key, val] of activeProcesses.entries()) if (val === procData) activeProcesses.delete(key);
			return api.sendMessage({ body: `Process #${procData.id} terminated.` }, threadID, messageID);
		}

		try {
			api.setMessageReaction("⌨️", messageID, () => {}, true);
			if (!procData.child.stdin || procData.child.stdin.destroyed)
				return api.sendMessage({ body: "Process stdin is not available." }, threadID, messageID);
			procData.child.stdin.write(input + "\n");
		}
		catch (err) {
			api.sendMessage({ body: `Failed to send input: ${err.message}` }, threadID, messageID);
		}
	}
};
