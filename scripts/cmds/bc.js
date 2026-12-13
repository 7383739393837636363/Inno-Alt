const fs = require("fs-extra");
const path = require("path");

const compact = n => (global.utils && typeof global.utils.formatCompact === "function")
	? global.utils.formatCompact(n)
	: String(Math.round(Number(n) || 0));
const parseBet = v => {
	const parsed = (global.utils && typeof global.utils.parseMoney === "function")
		? global.utils.parseMoney(v)
		: Number(String(v).replace(/,/g, ""));
	const num = Number(parsed);
	return Number.isFinite(num) ? num : NaN;
};

const WIN_RATE = 30; // percent
const MIN_BET = 100;

const FACES = ["bau", "cua", "tom", "ca", "nai", "ga"];
const FACE_LINKS = {
	bau: "https://i.postimg.cc/SR3qy939/bau.png",
	cua: "https://i.postimg.cc/0jbPRnWx/cua.png",
	tom: "https://i.postimg.cc/tCnpBrnN/tom.png",
	ca: "https://i.postimg.cc/BnWskxx9/ca.png",
	nai: "https://i.postimg.cc/05B9dgjN/nai.png",
	ga: "https://i.postimg.cc/Kz9xHw5J/ga.png"
};
const FACE_COLORS = {
	bau: "#f59e0b", cua: "#ef4444", tom: "#f97316",
	ca: "#38bdf8", nai: "#a78bfa", ga: "#34d399"
};

module.exports.config = {
	name: "bc",
	version: "2.0.0",
	role: 0,
	countDown: 3,
	category: "Game",
	shortDescription: { en: "Play Bầu Cua (fish/crab/shrimp/etc.)" },
	longDescription: { en: "Bet on one of the six faces and win when it appears." },
	guide: { en: "{pn} [bau/cua/tom/ca/nai/ga] <amount>" },
	author: "Saan And Mahuya Adhikari",
	hasPermssion: 0,
	credits: "Saan and Mahuya Adhikari",
	description: "Bau cua dice game",
	commandCategory: "Game",
	usages: "[bau/cua/tom/ca/nai/ga] <amount>",
	cooldowns: 0
};

module.exports.onStart = async function ({ api, event, args, usersData }) {
	const { threadID, messageID, senderID } = event;
	const send = (body, attachment) => {
		if (attachment?.path)
			setTimeout(() => safeUnlink(attachment.path), 120000).unref?.();
		return api.sendMessage(
			attachment ? { body, attachment } : { body },
			threadID,
			() => {},
			messageID
		);
	};

	if (args.length < 2)
		return send(`Usage: ${module.exports.config.guide.en.replace("{pn}", "/")}`);

	const betChoice = String(args[0]).toLowerCase();
	if (!FACES.includes(betChoice))
		return send(`Invalid choice "${betChoice}". Choose: ${FACES.join(", ")}.`);

	const betAmount = parseBet(args[1]);
	if (!Number.isFinite(betAmount) || betAmount < 1)
		return send("Invalid bet amount.");
	if (betAmount < MIN_BET)
		return send(`Minimum bet is $${compact(MIN_BET)}.`);

	const money = Number(await (usersData?.getMoney
		? usersData.getMoney(senderID)
		: usersData?.get(senderID).then(u => u?.money))) || 0;
	if (betAmount > money)
		return send(`You only have $${compact(money)}. Cannot bet $${compact(betAmount)}.`);

	const pool = [...FACES];
	if (Math.floor(Math.random() * 100) + 1 > WIN_RATE) {
		const idx = pool.indexOf(betChoice);
		if (idx !== -1) pool.splice(idx, 1);
	}
	const result = [0, 1, 2].map(() => pool[Math.floor(Math.random() * pool.length)]);
	const count = result.filter(face => face === betChoice).length;
	const change = count === 0 ? -betAmount : betAmount * count;

	if (count === 0) {
		if (usersData?.subtractMoney) await usersData.subtractMoney(senderID, betAmount);
	}
	else if (usersData?.addMoney) {
		await usersData.addMoney(senderID, betAmount * count);
	}

	const body = `🎲 BẦU CUA\n` +
		`• Result: ${result.join(" | ")}\n` +
		`• You picked: ${betChoice}\n` +
		`• Matched: ${count}\n` +
		`• Balance change: ${change >= 0 ? "+" : "-"}$${compact(Math.abs(change))}`;

	let attachment = null;
	try {
		attachment = fs.createReadStream(await drawBoard(result));
	}
	catch (e) {
		// Image generation is decorative; the game result is still delivered.
		attachment = null;
	}

	return send(body, attachment);
};

async function drawBoard(result) {
	const { createCanvas, loadImage } = require("canvas");
	const canvas = createCanvas(1200, 760);
	const ctx = canvas.getContext("2d");

	const bg = ctx.createLinearGradient(0, 0, 1200, 760);
	bg.addColorStop(0, "#0f172a");
	bg.addColorStop(0.5, "#1e1b4b");
	bg.addColorStop(1, "#0c4a6e");
	ctx.fillStyle = bg;
	ctx.fillRect(0, 0, 1200, 760);

	ctx.strokeStyle = "rgba(148,163,184,0.18)";
	ctx.lineWidth = 1;
	for (let x = 0; x <= 1200; x += 60) {
		ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 760); ctx.stroke();
	}
	for (let y = 0; y <= 760; y += 60) {
		ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1200, y); ctx.stroke();
	}

	try {
		const background = await loadImage("https://i.postimg.cc/9fcVVWSb/background.png");
		ctx.globalAlpha = 0.35;
		ctx.drawImage(background, 0, 0, 1200, 760);
		ctx.globalAlpha = 1;
	}
	catch (e) { /* gradient background is enough */ }

	ctx.fillStyle = "#f8fafc";
	ctx.font = "bold 54px sans-serif";
	ctx.textAlign = "center";
	ctx.fillText("BẦU CUA", 600, 100);
	ctx.font = "28px sans-serif";
	ctx.fillStyle = "#7dd3fc";
	ctx.fillText("MAHUYA • GAME", 600, 145);

	const positions = [[250, 250], [600, 250], [950, 250]];
	for (let i = 0; i < result.length; i++) {
		const face = result[i];
		const [x, y] = positions[i];
		let drawn = false;
		try {
			const img = await loadImage(FACE_LINKS[face]);
			ctx.drawImage(img, x - 140, y, 280, 280);
			drawn = true;
		}
		catch (e) { /* local fallback below */ }
		if (!drawn) {
			ctx.fillStyle = FACE_COLORS[face] || "#334155";
			ctx.beginPath();
			ctx.arc(x, y + 140, 130, 0, Math.PI * 2);
			ctx.fill();
			ctx.fillStyle = "#ffffff";
			ctx.font = "bold 72px sans-serif";
			ctx.fillText(face.toUpperCase(), x, y + 165);
		}
	}

	ctx.fillStyle = "rgba(15,23,42,0.75)";
	ctx.fillRect(80, 590, 1040, 110);
	ctx.strokeStyle = "#22d3ee";
	ctx.lineWidth = 3;
	ctx.strokeRect(80, 590, 1040, 110);
	ctx.font = "bold 40px sans-serif";
	ctx.fillStyle = "#e2e8f0";
	ctx.fillText(result.join("   •   "), 600, 660);

	const cacheDir = path.join(__dirname, "cache");
	fs.ensureDirSync(cacheDir);
	const output = path.join(cacheDir, `baucua_${Date.now()}.png`);
	fs.writeFileSync(output, canvas.toBuffer("image/png"));
	return output;
}

function safeUnlink(filePath) {
	try { if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath); }
	catch (e) { /* ignore */ }
}
