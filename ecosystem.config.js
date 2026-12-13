// PM2 entrypoint (Termux/local long-running use).
// Always starts index.js (the supervisor), never Aliya.js directly.
// supervisor (index.js) already caps heap/RSS per host and restarts the
// bot child with backoff, so PM2 must stay hands-off: slow restarts and
// a crash-loop stop protect the Facebook account from login hammering
// (every supervisor restart = one new Facebook login).
// Cloud hosts (Render/Railway/Replit) run `npm start` instead of PM2.
module.exports = {
	apps: [{
		name: "aliya",
		script: "index.js",
		cwd: __dirname,
		instances: 1,
		exec_mode: "fork",
		autorestart: true,
		watch: false,
		// If the supervisor itself crash-loops, PM2 backs off and stops
		// after 10 quick restarts instead of forcing a login every few
		// seconds. The bot then waits for a human instead of hammering FB.
		min_uptime: "60s",
		max_restarts: 10,
		restart_delay: 5000,
		exp_backoff_restart_delay: 2000,
		kill_timeout: 10000,
		env: {
			NODE_ENV: "production"
		}
	}]
};
