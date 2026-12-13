const util = require("util");
const Module = require("module");
const fs = require("fs-extra");
const os = require("os");
const path = require("path");
const { exec, execSync } = require("child_process");

let axios;
try { axios = require("axios"); } catch (_) { axios = null; }

const AUTHOR = "Saan and Mahuya Adhikari";
const MAX_LENGTH = 3800;
const TIMEOUT_MS = 60000;

function durationText(seconds) {
  try {
    if (global.utils && typeof global.utils.formatDuration === "function")
      return global.utils.formatDuration(seconds);
  } catch (_) {}
  seconds = Math.max(0, Math.floor(Number(seconds) || 0));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}min ${seconds % 60}s`;
}

function expandHome(value) {
  const s = String(value || "").trim();
  const home = process.env.HOME || os.homedir();
  if (s === "~") return home;
  if (s.startsWith("~/")) return path.join(home, s.slice(2));
  return s;
}

function loadCommand(file) {
  const abs = path.resolve(expandHome(file));
  if (!fs.existsSync(abs)) throw new Error(`Command file not found: ${abs}`);
  delete require.cache[require.resolve(abs)];
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    try {
      return originalResolve.call(this, request, parent, isMain, options);
    } catch (err) {
      if (!request.startsWith(".") && !path.isAbsolute(request)) {
        try { return originalResolve.call(this, request, module, isMain, options); } catch (_) {}
      }
      throw err;
    }
  };
  let mod;
  try { mod = require(abs); }
  finally { Module._resolveFilename = originalResolve; }
  const cmd = (mod && mod.config) ? mod : (mod && mod.default) || mod;
  if (!cmd || !cmd.config || !cmd.config.name) throw new Error(`No command config in ${abs}`);
  const name = String(cmd.config.name).toLowerCase();
  if (!global.GoatBot) throw new Error("GoatBot registry is not ready.");
  if (!global.GoatBot.commands) global.GoatBot.commands = new Map();
  if (!global.GoatBot.aliases) global.GoatBot.aliases = new Map();
  global.GoatBot.commands.set(name, cmd);
  const aliases = (cmd.config.aliases || []).map(a => String(a).toLowerCase());
  for (const alias of aliases) global.GoatBot.aliases.set(alias, name);
  return `Loaded ${cmd.config.name}${aliases.length ? ` (${aliases.join(", ")})` : ""} from ${abs}`;
}

function prepareCode(code) {
  // Print-style shorthand: `out "Hilu"` / `output 2+2` without parentheses
  // is what people naturally type; turn it into a real out(...) call.
  const printMatch = code.match(/^\s*(out|output)\s+(?!\()([\s\S]+)$/);
  if (printMatch) {
    const transformed = `${printMatch[1]}(${printMatch[2]})`;
    try {
      new Function(`return (async () => { ${transformed}\n})`);
      return transformed;
    } catch (_) { /* fall through to normal handling */ }
  }
  // A code block that already calls out(...) as a statement should not
  // also get an "EVAL RESULT" echo of out()'s promise afterwards.
  if (/^\s*(out|output)\s*\(/.test(code)) return code;
  if (/\breturn\b/.test(code)) return code;
  const expression = `return (${code})`;
  try {
    new Function(`return (async () => { ${expression}\n})`);
    return expression;
  } catch (_) {
    return code;
  }
}

function clean(text) {
  let out = String(text);
  if (process.env.HOME) out = out.split(process.env.HOME).join("~");
  out = out.split(process.cwd()).join(".");
  return out.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, "");
}

function format(value) {
  if (value === undefined) return "";
  if (typeof value === "string") return clean(value);
  if (typeof value === "bigint") return value.toString() + "n";
  if (typeof value === "function") return clean(value.toString());
  if (value instanceof Error) return clean(value.stack || value.message);
  if (Buffer.isBuffer(value)) return clean(value.toString("utf8"));
  if (value instanceof Map) {
    const obj = {};
    value.forEach((v, k) => { obj[String(k)] = v; });
    return clean(util.inspect(obj, { depth: 4, maxArrayLength: 50 }));
  }
  if (value instanceof Set) return clean(util.inspect([...value], { depth: 4, maxArrayLength: 50 }));
  return clean(util.inspect(value, { depth: 4, maxArrayLength: 50, breakLength: 120, colors: false, getters: false }));
}


// Human-readable dump of a message object (the replied-to message when
// replying, otherwise the current event): who sent it, where, what kind of
// content, mentions/attachments. Used by `(eval out` and inspect() in code.
function inspectData(msg) {
  if (!msg || typeof msg !== "object") return "(no message data)";
  const lines = [];
  const push = (k, v) => { if (v !== undefined && v !== null && v !== "") lines.push(`${k}: ${v}`); };
  push("type", msg.type);
  push("messageID", msg.messageID);
  push("senderID", msg.senderID || msg.author || msg.from);
  push("senderName", msg.senderName);
  push("threadID", msg.threadID);
  push("isGroup", msg.isGroup === undefined ? undefined : String(msg.isGroup));
  push("timestamp", msg.timestamp);
  if (msg.timestamp) {
    try { push("time", new Date(Number(msg.timestamp)).toISOString()); } catch (e) { /* ignore */ }
  }
  if (Array.isArray(msg.participantIDs) && msg.participantIDs.length)
    push("participants", `${msg.participantIDs.length} (${msg.participantIDs.slice(0, 8).join(", ")}${msg.participantIDs.length > 8 ? ", ..." : ""})`);
  if (msg.body !== undefined)
    push("body", String(msg.body).length > 600 ? String(msg.body).slice(0, 600) + "..." : String(msg.body));
  if (Array.isArray(msg.attachments) && msg.attachments.length) {
    push("attachments", msg.attachments.map(a => (a && a.type) || "unknown").join(", "));
    for (const a of msg.attachments)
      if (a && (a.url || a.previewUrl || a.largePreviewUrl)) push("  url", a.url || a.previewUrl || a.largePreviewUrl);
  }
  if (msg.mentions && typeof msg.mentions === "object" && Object.keys(msg.mentions).length)
    push("mentions", Object.entries(msg.mentions).map(([id, name]) => `${name} (${id})`).join(", "));
  if (msg.messageReply) push("repliedTo", `${msg.messageReply.senderID || "?"} / ${msg.messageReply.messageID || "?"}`);
  push("args", Array.isArray(msg.args) ? msg.args.join(" ") : undefined);
  return lines.length ? lines.join("\n") : clean(util.inspect(msg, { depth: 2, maxArrayLength: 30 }));
}

async function inspectTarget({ api, event, usersData, threadsData }) {
  const replied = event && event.messageReply && (event.messageReply.senderID || event.messageReply.body || event.messageReply.messageID)
    ? event.messageReply
    : null;
  const target = replied || event || {};
  const lines = [replied ? "📩 REPLIED MESSAGE" : "📩 CURRENT MESSAGE"];
  const nameOf = async (id) => {
    if (!id) return null;
    try {
      if (usersData && typeof usersData.getNameInDB === "function") {
        const n = usersData.getNameInDB(id);
        if (n) return n;
      }
      if (usersData && typeof usersData.getName === "function") {
        const n = await usersData.getName(id, false).catch(() => null);
        if (n) return n;
      }
      const u = usersData && typeof usersData.get === "function" ? await usersData.get(id).catch(() => null) : null;
      return (u && (u.name || u.fullName)) || null;
    } catch (e) { return null; }
  };
  const tid = target.threadID || event.threadID;
  let threadName = null;
  try {
    if (threadsData && typeof threadsData.get === "function") {
      const t = await threadsData.get(tid).catch(() => null);
      threadName = t && (t.name || t.threadName);
    }
  } catch (e) { /* ignore */ }
  if (!threadName) {
    try {
      const info = await api.getThreadInfo(tid);
      threadName = info && info.threadName;
    } catch (e) { /* ignore */ }
  }
  const senderID = target.senderID || target.author || target.from;
  if (senderID) {
    const n = await nameOf(senderID);
    lines.push(`👤 Author   : ${n ? `${n} ` : ""}(${senderID})`);
  }
  if (event.senderID && String(event.senderID) !== String(senderID || "")) {
    const n = await nameOf(event.senderID);
    lines.push(`💬 Asked by : ${n ? `${n} ` : ""}(${event.senderID})`);
  }
  lines.push(`🧵 Thread   : ${tid}${threadName ? ` — ${threadName}` : ""}`);
  if (target.isGroup !== undefined) lines.push(`👥 Group    : ${target.isGroup ? "yes" : "no"}`);
  lines.push(inspectData(target));
  return lines.join("\n");
}

function sendText(api, threadID, messageID, text, title) {
  let body = format(text);
  if (!body) body = "(empty)";
  const chunks = [];
  while (body.length > MAX_LENGTH) {
    chunks.push(body.slice(0, MAX_LENGTH));
    body = body.slice(MAX_LENGTH);
  }
  chunks.push(body);
  const header = title ? `${title}\n\n` : "";
  return Promise.all(chunks.map((chunk, index) => {
    const label = chunks.length > 1 ? `[${index + 1}/${chunks.length}]\n` : "";
    return api.sendMessage(`${header}${label}\`\`\`javascript\n${chunk}\n\`\`\``, threadID, messageID);
  }));
}

async function runCode({ api, event, code, args, role, context = {} }) {
  const threadID = event?.threadID;
  const messageID = event?.messageID;
  const senderID = event?.senderID;

  if (Number(role || 0) < 2)
    return api.sendMessage(`⛔ Admin only.\nMade by ${AUTHOR}`, threadID, messageID);

  code = String(code || "").replace(/^\s*```(?:js|javascript)?\s*/i, "").replace(/```\s*$/, "");
  code = code.replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g, "$2");
  if (!code.trim()) return;

  const out = data => sendText(api, threadID, messageID, data);
  const output = out;
  const react = emoji => { try { api.setMessageReaction(emoji, messageID, () => {}, true); } catch (_) {} };
  const reply = text => api.sendMessage(clean(text), threadID, messageID);
  const send = (text, targetID = threadID) => api.sendMessage(clean(text), targetID);

  const db = global.db || {};
  const base = {
    api, event, args, message: context.message, role, threadID, messageID, senderID,
    loadCommand, expandHome,
    models: context.models || db,
    usersData: context.usersData || db.usersData,
    threadsData: context.threadsData || db.threadsData,
    globalData: context.globalData || db.globalData,
    dashBoardData: context.dashBoardData || db.dashBoardData,
    envCommands: global.GoatBot?.envCommands,
    envGlobal: global.GoatBot?.envGlobal,
    envEvents: global.GoatBot?.envEvents,
    envReplies: global.GoatBot?.envReplies,
    utils: global.utils,
    GoatBot: global.GoatBot,
    client: global.client,
    db,
    textEngine: global.textEngine,
    getPrefix: tid => {
      try { return global.utils?.getPrefix ? global.utils.getPrefix(tid || threadID) : (global.GoatBot?.config?.prefix || "("); }
      catch (_) { return global.GoatBot?.config?.prefix || "("; }
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0))),
    out, output, react, reply, send,
    repliedMessage: (event && event.messageReply) || null,
    targetMessage: (event && event.messageReply) || event,
    inspect: msg => inspectData(msg || (event && event.messageReply) || event),
    axios, fs, path, exec, execSync, util, require, Module, process, global
  };

  let timer;
  try {
    const names = Object.keys(base);
    const values = Object.values(base);
    const body = prepareCode(code);
    const fn = eval(`(async (${names.join(", ")}) => { ${body}\n})`);
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Evaluation timed out after ${durationText(TIMEOUT_MS / 1000)}.`)), TIMEOUT_MS);
    });
    const result = await Promise.race([fn(...values), guard]);
    if (result === undefined) return;
    return sendText(api, threadID, messageID, result, "✨ EVAL RESULT");
  } catch (err) {
    return sendText(api, threadID, messageID, err.stack || err.message || err, "❌ EVAL ERROR");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  config: {
    name: "eval",
    version: "7.2.0",
    author: AUTHOR,
    countDown: 0,
    role: 2,
    description: { en: "Advanced JavaScript evaluation with async support, timeout and reply mode" },
    category: "owner",
    guide: { en: "   {pn} <javascript_code>\n   {pn} reply to a message with code\n   {pn} out (reply) — inspect a message\n   {pn} help" }
  },

  onStart: async function ({ api, event, args, message, models, usersData, threadsData, globalData, dashBoardData, role }) {
    const first = String(args[0] || "").toLowerCase();
    if (!args.length || first === "help" || first === "manual") {
      const p = (() => { try { return global.utils?.getPrefix?.(event.threadID) || "("; } catch (_) { return "("; } })();
      const manual =
        `━━━ EVAL MANUAL ━━━\n\n` +
        `• Run JavaScript: ${p}eval 2 + 2\n` +
        `• Reply to a message with ${p}eval out — who sent it, to whom, which group/thread, content/attachments.\n` +
        `• In code: repliedMessage / targetMessage / inspect(msg) are available.\n` +
        `• Reply to a message with code to evaluate it.\n` +
        `• Fenced JavaScript code blocks are accepted.\n\n` +
        `CONTEXT\n` +
        `api, event, args, message, role, threadID, messageID, senderID\n` +
        `usersData, threadsData, globalData, dashBoardData, models, db\n` +
        `utils, GoatBot, client, textEngine, envCommands, envGlobal\n` +
        `axios, fs, path, exec, execSync, util, require, process, global\n` +
        `out(data), output(data), reply(text), send(text, threadID), react(emoji)\n` +
        `sleep(ms), getPrefix(threadID), expandHome(path), loadCommand(path)\n\n` +
        `• A single expression is returned automatically; use return for multi-line code.\n` +
        `• Long results are split into chunks. Async/await supported.\n` +
        `• Timeout: ${durationText(TIMEOUT_MS / 1000)}.\n\n` +
        `Made by ${AUTHOR}`;
      return api.sendMessage(manual, event.threadID, event.messageID);
    }

    // `(eval out` with no code: inspect the replied-to message (who sent it,
    // to whom, which group/thread, what content) instead of running JS.
    // `out <expr>` still prints JS, handled by prepareCode below.
    if ((first === "out" || first === "output" || first === "inspect" || first === "info") && args.length === 1) {
      if (Number(role || 0) < 2)
        return api.sendMessage(`⛔ Admin only.\nMade by ${AUTHOR}`, event.threadID, event.messageID);
      const text = await inspectTarget({ api, event, usersData, threadsData });
      return sendText(api, event.threadID, event.messageID, text, "🔍 MESSAGE INFO");
    }

    const code = args.join(" ");
    if (global.GoatBot?.onReply && event?.messageID) {
      global.GoatBot.onReply.set(event.messageID, {
        commandName: this.config.name,
        messageID: event.messageID,
        author: event.senderID
      });
    }
    return runCode({ api, event, code, args, role, context: { message, models, usersData, threadsData, globalData, dashBoardData } });
  },

  onReply: async function ({ api, event, Reply, role, message, models, usersData, threadsData, globalData, dashBoardData }) {
    if (String(event.senderID) !== String(Reply?.author)) return;
    const body = String(event.body || "").replace(/^\s*```(?:js|javascript)?\s*/i, "").replace(/```\s*$/, "");
    if (!body.trim()) return;
    return runCode({ api, event, code: body, args: body.split(/\s+/), role, context: { message, models, usersData, threadsData, globalData, dashBoardData } });
  }
};
