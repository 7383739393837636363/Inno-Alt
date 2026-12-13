/**
 * Shared backoff for Facebook error 1357001 ("temporarily blocked from
 * sending"). Facebook applies the same block to the GraphQL call used when
 * the MQTT listener starts, so retrying every five minutes keeps the block
 * alive and looks like the bot logs out again and again.
 *
 * One block is recorded per burst. Repeated failures inside the same burst
 * grow the wait: 15m, 30m, 1h, 2h, 4h, 8h. A successful send clears the
 * counter. The state is also written to a small temp file, so a child process
 * restart during the block does not immediately knock on Facebook again.
 *
 * The first step is 15m, not 5m: logs on 2026-12-07 showed a retry at
 * block+5m10s still blocked by Facebook, and that extra knock escalated
 * the pause to 15m anyway. Starting at 15m wastes one cycle less and
 * knocks on Facebook's GraphQL endpoint less often while restricted.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const STEPS_MS = [15, 30, 60, 120, 240, 480].map(min => min * 60 * 1000);
const BURST_MS = 45 * 1000;
const RESET_AFTER_MS = 6 * 60 * 60 * 1000;
const MAX_BLOCK_MS = 12 * 60 * 60 * 1000;
const STATE_FILE = path.join(os.tmpdir(), "aliya-fb-block.json");

function state() {
	if (!global.__aliyaFbBlock)
		global.__aliyaFbBlock = { level: 0, blockedUntil: 0, lastAt: 0 };
	return global.__aliyaFbBlock;
}

function publish(s) {
	global.__aliyaSendBlockedUntil = Math.max(Number(global.__aliyaSendBlockedUntil || 0), s.blockedUntil);
	global.__aliyaListenerBlockedUntil = Math.max(Number(global.__aliyaListenerBlockedUntil || 0), s.blockedUntil);
}

function persist(s) {
	try {
		fs.writeFileSync(STATE_FILE, JSON.stringify({
			level: s.level,
			blockedUntil: s.blockedUntil,
			lastAt: s.lastAt
		}));
	}
	catch (_e) { /* the block guard must never break a command */ }
}

// Pick up a block recorded by the previous child process. This is best effort:
// the temp directory is not shared across a full deploy, but it is shared by
// supervisor restarts on the same host.
(function restore() {
	try {
		if (!fs.existsSync(STATE_FILE)) return;
		const saved = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
		const until = Number(saved && saved.blockedUntil) || 0;
		const level = Math.max(0, Number(saved && saved.level) || 0);
		const lastAt = Math.max(0, Number(saved && saved.lastAt) || 0);
		if (until > Date.now() && until - Date.now() <= MAX_BLOCK_MS) {
			const s = state();
			s.blockedUntil = until;
			s.level = Math.min(level, STEPS_MS.length);
			s.lastAt = lastAt;
			publish(s);
		}
	}
	catch (_e) { /* ignore a corrupt/stale guard file */ }
})();

function describe(ms) {
	const total = Math.max(0, Math.round(Number(ms) || 0) / 1000);
	if (total >= 3600) {
		const h = Math.floor(total / 3600);
		const m = Math.round((total % 3600) / 60);
		return m ? `${h}h ${m}m` : `${h}h`;
	}
	return `${Math.max(1, Math.round(total / 60))}m`;
}

/**
 * Record a 1357001 response. Multiple errors from the same request burst do
 * not advance the counter; only a later retry that is blocked again does.
 */
function noteBlock(where) {
	const s = state();
	const now = Date.now();
	if (!s.lastAt || now - s.lastAt > RESET_AFTER_MS)
		s.level = 0;
	const sameBurst = s.lastAt && now - s.lastAt < BURST_MS;
	if (!sameBurst) {
		const step = STEPS_MS[Math.min(s.level, STEPS_MS.length - 1)];
		s.level++;
		s.blockedUntil = Math.max(s.blockedUntil || 0, now + step);
	}
	else {
		// Keep the current step but push its end forward, never shorten it.
		const step = STEPS_MS[Math.min(Math.max(0, s.level - 1), STEPS_MS.length - 1)];
		s.blockedUntil = Math.max(s.blockedUntil || 0, now + step);
	}
	s.lastAt = now;
	if (s.blockedUntil - now > MAX_BLOCK_MS) s.blockedUntil = now + MAX_BLOCK_MS;
	publish(s);
	persist(s);
	return {
		where: String(where || "request"),
		level: s.level,
		until: s.blockedUntil,
		waitMs: Math.max(0, s.blockedUntil - now)
	};
}

function blockedUntil() {
	return Math.max(0, Number(state().blockedUntil) || 0);
}

function isBlocked() {
	return blockedUntil() > Date.now();
}

function remainingMs() {
	return Math.max(0, blockedUntil() - Date.now());
}

/** A send/reaction actually succeeded, so sending is no longer blocked. */
function noteSuccess() {
	const s = state();
	s.level = 0;
	s.blockedUntil = 0;
	s.lastAt = 0;
	global.__aliyaSendBlockedUntil = 0;
	global.__aliyaSendBlockWarnedUntil = 0;
	persist(s);
}

/** The MQTT listener connected; GraphQL is reachable again. */
function noteListenerSuccess() {
	const s = state();
	global.__aliyaListenerBlockedUntil = 0;
	if (s.blockedUntil && s.blockedUntil <= Date.now()) {
		s.blockedUntil = 0;
		s.lastAt = 0;
	}
	persist(s);
}

module.exports = {
	noteBlock,
	noteSuccess,
	noteListenerSuccess,
	blockedUntil,
	remainingMs,
	isBlocked,
	describe,
	STEPS_MS
};
