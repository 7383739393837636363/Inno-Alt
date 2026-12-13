"use strict";

// Shared canvas safety layer.
// Facebook names often contain mathematical-bold Unicode, emoji, Zalgo marks and
// invisible direction controls. Canvas fonts usually do not contain those glyphs,
// so they turn into empty boxes and make a whole card look broken. This module
// registers the bundled fonts, rewrites missing font families to a bundled one,
// and sanitizes every text draw before it reaches Skia.

const path = require("path");
const fs = require("fs");

let reverseFancy = (value) => String(value == null ? "" : value);
try {
	const engine = require("./textEngine.js");
	if (engine && typeof engine.reverseFancy === "function")
		reverseFancy = engine.reverseFancy;
}
catch (_e) { /* text engine is optional */ }

const FONT_DIR = path.join(__dirname, "scripts", "cmds", "assets", "font");
const FALLBACK_FAMILY = "HindSiliguri";

// Emoji, flags, skin tones, keycaps and their joiners.
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200D\uFE0E\uFE0F\u20E3]/gu;
// Format/control characters that have no visible glyph.
const INVISIBLE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
// Common Zalgo combining marks. Bengali/Arabic/Devanagari marks are untouched.
const ZALGO_RE = /[\u0330-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]/g;
// Currency and math signs are safe to keep; other symbols are usually emoji leftovers.
const TEXT_SYMBOL_RE = /[\p{So}\p{Sk}]/gu;
// Surrogate halves that were split by a bad slice().
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function sanitize(value) {
	let text = String(value == null ? "" : value);
	text = text.replace(/\r\n?|\n/g, " ");
	try { text = reverseFancy(text); }
	catch (_e) { /* keep the original text */ }
	text = text.replace(EMOJI_RE, "");
	text = text.replace(TEXT_SYMBOL_RE, "");
	text = text.replace(INVISIBLE_RE, "").replace(ZALGO_RE, "");
	text = text.replace(LONE_SURROGATE_RE, "");
	text = text.replace(/[ \t\f\v]+/g, " ").trim();
	return text;
}

function graphemes(value) {
	const text = String(value == null ? "" : value);
	try {
		if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
			const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
			return Array.from(segmenter.segment(text), (item) => item.segment);
		}
	}
	catch (_e) { /* fall back below */ }
	return Array.from(text);
}

function measure(ctx, text) {
	try { return ctx.measureText(text).width || 0; }
	catch (_e) { return 0; }
}

// Grapheme-safe truncation: never cuts an emoji, surrogate pair or Bengali cluster.
function clipText(ctx, value, maxWidth, suffix = "…") {
	const text = sanitize(value);
	if (!text) return "";
	const limit = Math.max(1, Number(maxWidth) || 1);
	if (measure(ctx, text) <= limit) return text;

	const chars = graphemes(text);
	let low = 0;
	let high = chars.length;
	let best = "";
	while (low <= high) {
		const mid = (low + high) >> 1;
		const candidate = chars.slice(0, mid).join("");
		if (measure(ctx, candidate + suffix) <= limit) {
			best = candidate;
			low = mid + 1;
		}
		else {
			high = mid - 1;
		}
	}
	return (best.trim() || chars[0] || "") + suffix;
}

function registerFonts(Canvas) {
	if (!Canvas || !Canvas.GlobalFonts || typeof Canvas.GlobalFonts.registerFromPath !== "function")
		return;
	const files = [
		["HindSiliguri-Regular.ttf", "HindSiliguri"],
		["BeVietnamPro-Regular.ttf", "BeVietnamPro-Regular"],
		["BeVietnamPro-SemiBold.ttf", "BeVietnamPro-SemiBold"],
		["BeVietnamPro-Bold.ttf", "BeVietnamPro-Bold"],
		["Kanit-SemiBoldItalic.ttf", "Kanit"]
	];
	for (const [file, family] of files) {
		const full = path.join(FONT_DIR, file);
		if (!fs.existsSync(full)) continue;
		try { Canvas.GlobalFonts.registerFromPath(full, family); }
		catch (_e) { /* already registered or unsupported */ }
	}
}

const GENERIC_FAMILIES = new Set([
	"serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui",
	"ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "emoji", "math", "fangsong"
]);

let patched = false;

function patchCanvas() {
	if (patched) return true;
	let Canvas;
	try { Canvas = require("canvas"); }
	catch (_e) { return false; }

	registerFonts(Canvas);

	let proto;
	try {
		proto = Object.getPrototypeOf(Canvas.createCanvas(2, 2).getContext("2d"));
	}
	catch (_e) { return false; }
	if (!proto || typeof proto.fillText !== "function") return false;

	const known = new Set();
	try {
		for (const item of (Canvas.GlobalFonts.families || []))
			if (item && item.family) known.add(String(item.family).toLowerCase());
	}
	catch (_e) { /* keep empty */ }
	known.add(FALLBACK_FAMILY.toLowerCase());

	const fixFont = (value) => {
		const source = String(value == null ? "" : value);
		const match = source.match(/^([\s\S]*?\d+(?:\.\d+)?px)(\s*\/\s*[\w.%]+)?(\s+[\s\S]+)$/);
		if (!match) return source;
		const head = match[1] + (match[2] || "");
		const families = match[3].split(",").map((part) => part.trim()).filter(Boolean);
		if (!families.length) return source;
		const resolved = families.map((family) => {
			const name = family.replace(/^["']|["']$/g, "").trim();
			const key = name.toLowerCase();
			if (!name) return `"${FALLBACK_FAMILY}"`;
			if (GENERIC_FAMILIES.has(key)) return name;
			if (known.has(key)) return `"${name}"`;
			return `"${FALLBACK_FAMILY}"`;
		});
		return head + " " + Array.from(new Set(resolved)).join(", ");
	};

	const descriptor = Object.getOwnPropertyDescriptor(proto, "font");
	if (descriptor && typeof descriptor.set === "function" && descriptor.configurable) {
		const originalGet = descriptor.get;
		const originalSet = descriptor.set;
		try {
			Object.defineProperty(proto, "font", {
				configurable: true,
				enumerable: descriptor.enumerable,
				get: originalGet,
				set(value) { originalSet.call(this, fixFont(value)); }
			});
		}
		catch (_e) { /* some canvas builds lock this property */ }
	}

	const originalFillText = proto.fillText;
	const originalStrokeText = proto.strokeText;
	const originalMeasureText = proto.measureText;

	proto.fillText = function fillText(text, x, y, maxWidth) {
		const clean = sanitize(text);
		if (!clean) return;
		if (maxWidth === undefined) return originalFillText.call(this, clean, x, y);
		return originalFillText.call(this, clean, x, y, maxWidth);
	};
	proto.strokeText = function strokeText(text, x, y, maxWidth) {
		const clean = sanitize(text);
		if (!clean) return;
		if (maxWidth === undefined) return originalStrokeText.call(this, clean, x, y);
		return originalStrokeText.call(this, clean, x, y, maxWidth);
	};
	proto.measureText = function measureText(text) {
		return originalMeasureText.call(this, sanitize(text));
	};

	patched = true;
	return true;
}

const enabled = patchCanvas();

module.exports = { sanitize, graphemes, measure, clipText, registerFonts, patchCanvas, enabled, FALLBACK_FAMILY };
