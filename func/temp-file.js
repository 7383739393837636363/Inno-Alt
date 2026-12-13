// Per-call cache paths for commands that download a file before sending it.
//
// These commands used fixed names like cache/1.png and cache/15.mp4. When two
// people used the same command at once, both writes went to one file: one user
// could receive the other user's media, and the first cleanup callback deleted
// the file while the second send was still reading it (ENOENT threw inside the
// callback and could take the whole process down).
const fs = require("fs");
const path = require("path");

const CACHE_DIR = path.join(__dirname, "..", "scripts", "cmds", "cache");
let counter = 0;

function tempFile(prefix, ext) {
	try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (_e) { /* best effort */ }
	counter = (counter + 1) % 1000000;
	const safePrefix = String(prefix || "tmp").replace(/[^a-z0-9_-]/gi, "") || "tmp";
	const safeExt = String(ext || "").replace(/[^a-z0-9]/gi, "");
	return path.join(
		CACHE_DIR,
		`${safePrefix}-${process.pid}-${Date.now()}-${counter}${safeExt ? "." + safeExt : ""}`
	);
}

// A cleanup callback must never throw: it runs after the API call, outside any
// try/catch the command owns, and a missing file is normal when two cleanups
// race.
function safeUnlink(file) {
	try { if (file) fs.unlinkSync(file); } catch (_e) { /* already gone */ }
}

module.exports = { tempFile, safeUnlink };
