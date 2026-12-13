"use strict";

/*
 * Aliya Official V4 update checker.
 *
 * Intentionally READ-ONLY. The old updater pulled files from another repo and
 * overwrote local config/source files. This version only reports what is
 * available upstream. Raw GitHub + the commits Atom feed are used because the
 * GitHub REST API is frequently rate-limited (403) on shared IPs.
 */

const axios = require("axios");
const path = require("path");
const { execFileSync } = require("child_process");

// The deployed repo is the source of truth. A hardcoded name breaks as soon
// as the repo is renamed (the old value missed the second hyphen and every
// request returned 404). Detect it from the git remote, with an env override
// and a safe fallback for hosts that ship without .git.
const DEFAULT_REPO = "mrking-svg/Aliya-Official--v4";
const BRANCH = process.env.UPDATE_BRANCH || "main";

function detectRepo() {
	if (process.env.UPDATE_REPO)
		return String(process.env.UPDATE_REPO).trim();
	try {
		const url = execFileSync("git", ["config", "--get", "remote.origin.url"], {
			cwd: __dirname,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"]
		}).trim();
		const match = url.match(/github\.com[:\/]([^\/\s]+\/[^\/\s]+?)(?:\.git)?$/i);
		if (match) return match[1];
	}
	catch (e) { /* no git on this host */ }
	return DEFAULT_REPO;
}

const REPO = detectRepo();
const RAW_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}`;
const COMMITS_URL = `https://github.com/${REPO}/commits/${BRANCH}.atom`;
const REQUEST_CONFIG = {
	timeout: 12000,
	headers: { "User-Agent": "Aliya-Official-v4-update-check" }
};
// Both bot repos are private. Raw GitHub returns 404 without a token, which
// made the update command look broken. Read a token from the host env when it
// is available; never print or store it.
const TOKEN = String(
	process.env.UPDATE_TOKEN ||
	process.env.GITHUB_TOKEN ||
	process.env.GH_TOKEN ||
	""
).trim();

function requestHeaders() {
	const headers = { ...REQUEST_CONFIG.headers };
	if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
	return headers;
}

function getLocalVersion() {
	try {
		return require("./package.json").version || "unknown";
	}
	catch (e) {
		return "unknown";
	}
}

function getLocalCommit() {
	try {
		return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
			cwd: __dirname,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"]
		}).trim();
	}
	catch (e) {
		return null;
	}
}

function firstLine(message) {
	return String(message || "").split(/\r?\n|\r/)[0] || "";
}

function decodeEntities(value) {
	return String(value || "")
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, "\"")
		.replace(/&#0?39;|&apos;/g, "'")
		.replace(/&amp;/g, "&")
		.trim();
}

function parseAtom(xml) {
	const entry = String(xml || "").match(/<entry>[\s\S]*?<\/entry>/)?.[0] || "";
	const sha = entry.match(/Grit::Commit\/([0-9a-f]{7,40})/i)?.[1] || entry.match(/\/commit\/([0-9a-f]{7,40})/i)?.[1] || "";
	const title = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
	const date = entry.match(/<updated>([\s\S]*?)<\/updated>/i)?.[1] || "";
	return {
		remoteCommit: sha.slice(0, 7) || "unknown",
		remoteCommitDate: decodeEntities(date) || "unknown",
		remoteCommitMessage: firstLine(decodeEntities(title)) || "no message"
	};
}

function parseVersion(value) {
	const match = String(value || "").match(/(\d+)\.(\d+)\.(\d+)/);
	return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

// Numeric compare only. The manifest mixes build suffixes ("4.0.13-bot1")
// with legacy 1.x entries and is not sorted, so array position is meaningless.
function compareVersions(a, b) {
	const pa = parseVersion(a);
	const pb = parseVersion(b);
	if (!pa && !pb) return 0;
	if (!pa) return -1;
	if (!pb) return 1;
	for (let i = 0; i < 3; i++)
		if (pa[i] !== pb[i]) return pa[i] - pb[i];
	return 0;
}

function describeManifest(versions, localVersion) {
	if (!versions || !Array.isArray(versions))
		return "versions.json unavailable";
	if (versions.length === 0)
		return "remote versions.json is empty";

	const entries = versions.filter(entry => parseVersion(entry && entry.version));
	if (!entries.length)
		return "versions.json has no valid version entries";

	const latestEntry = entries.reduce((best, entry) =>
		compareVersions(entry.version, best.version) > 0 ? entry : best
	);
	const latest = latestEntry.version;
	const diff = compareVersions(latest, localVersion);

	if (diff < 0)
		return `local version is newer than manifest latest (${latest})`;
	if (diff === 0)
		return `local version matches manifest latest (${latest})`;

	const newer = entries.filter(entry => compareVersions(entry.version, localVersion) > 0).length;
	return `${newer} newer version(s) listed (latest: ${latest})`;
}

async function getRaw(url) {
	const res = await axios.get(url, { ...REQUEST_CONFIG, headers: requestHeaders() });
	return res.data;
}

// With a token the REST API is the most reliable commit source. Without one,
// the public Atom feed is used (only works for public repos).
async function fetchLatestCommit() {
	if (TOKEN) {
		try {
			const res = await axios.get(`https://api.github.com/repos/${REPO}/commits`, {
				...REQUEST_CONFIG,
				headers: requestHeaders(),
				params: { sha: BRANCH, per_page: 1 }
			});
			const entry = Array.isArray(res.data) ? res.data[0] : null;
			if (entry && entry.sha) {
				return {
					remoteCommit: String(entry.sha).slice(0, 7),
					remoteCommitDate: entry.commit?.author?.date || entry.commit?.committer?.date || "unknown",
					remoteCommitMessage: firstLine(entry.commit?.message) || "no message"
				};
			}
		}
		catch (e) { /* fall back to the Atom feed */ }
	}
	return parseAtom(await getRaw(COMMITS_URL));
}

async function checkForUpdates() {
	const localVersion = getLocalVersion();
	const [versionsResult, packageResult, commitsResult] = await Promise.allSettled([
		getRaw(`${RAW_URL}/versions.json`),
		getRaw(`${RAW_URL}/package.json`),
		fetchLatestCommit()
	]);

	const sources = [versionsResult, packageResult, commitsResult].filter(r => r.status === "fulfilled");
	if (!sources.length) {
		const first = [versionsResult, packageResult, commitsResult].find(r => r.status === "rejected");
		const reason = first?.reason;
		const status = reason?.response?.status;
		if (!TOKEN && (status === 404 || status === 401 || status === 403))
			throw new Error("The update repository is private. Set GITHUB_TOKEN (or UPDATE_TOKEN) on this host to enable update checks.");
		throw reason || new Error("Could not reach GitHub");
	}

	const versions = versionsResult.status === "fulfilled" ? versionsResult.value : null;
	const remoteVersion = packageResult.status === "fulfilled"
		? (packageResult.value?.version || "unknown")
		: "unknown";
	const commit = commitsResult.status === "fulfilled"
		? commitsResult.value
		: { remoteCommit: "unknown", remoteCommitDate: "unknown", remoteCommitMessage: "commit feed unavailable" };

	return {
		ok: true,
		repo: REPO,
		localVersion,
		remoteVersion,
		versionStatus: remoteVersion === "unknown" ? "unknown" : (remoteVersion === localVersion ? "same" : "different"),
		manifest: describeManifest(versions, localVersion),
		localCommit: getLocalCommit(),
		...commit,
		applied: false,
		note: "Read-only check. No files were changed."
	};
}

function formatResult(result) {
	if (!result.ok)
		return `❌ Update check failed: ${result.error}`;

	const lines = [
		"🔄 Aliya V4 update check (read-only)",
		`Repo: ${result.repo}`,
		`Version: local ${result.localVersion} | remote ${result.remoteVersion} (${result.versionStatus})`,
		`Manifest: ${result.manifest}`,
		`Latest commit: ${result.remoteCommit} — ${result.remoteCommitMessage || "no message"}`
	];

	if (result.localCommit)
		lines.push(`Local commit: ${result.localCommit}`);

	lines.push(result.note);
	return lines.join("\n");
}

module.exports = { checkForUpdates, formatResult, REPO, BRANCH };

if (require.main === module) {
	checkForUpdates()
		.then(result => console.log(formatResult(result)))
		.catch(err => console.error(formatResult({ ok: false, error: err.message || String(err) })));
}
