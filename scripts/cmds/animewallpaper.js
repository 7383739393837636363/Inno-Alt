const axios = require("axios");
const path = require("path");
const fs = require("fs");

// Images are written to a UNIQUE scratch directory for this call only.
// The old code wrote into scripts/cmds/cache and then deleted that whole
// folder, which wiped every other command's cached files (ytb, autodl,
// girl, bank, ...). It also reused the names 1.jpg/2.jpg, so two people
// running the command at once overwrote each other's pictures.
function makeTempDir() {
  const dir = path.join(__dirname, "cache", `aniwall_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  config: {
    name: "animewallpaper",
    aliases: ["aniwall"],
    version: "1.1.0",
    author: "Saan And Mahuya Adhikari",
    role: 0,
    countDown: 5,
    longDescription: {
      en: "Fetch anime wallpapers and return specified number of images.",
    },
    category: "image",
    guide: {
      en: "{pn} <title> - <count>\nExample: {pn} Naruto - 10",
    },
  },

  onStart: async function ({ api, event, args }) {
    let tempDir = null;
    try {
      if (!args[0]) {
        return api.sendMessage(
          { body: `❌ Please provide an anime title.\nExample: /aniwall Naruto - 10` },
          event.threadID,
          event.messageID
        );
      }

      let input = args.join(" ");
      let count = 5;
      if (input.includes("-")) {
        const parts = input.split("-");
        input = parts[0].trim();
        const parsed = parseInt(parts[1].trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0) count = parsed;
      }
      if (!input) input = args.join(" ").trim();
      count = Math.max(1, Math.min(50, count));

      const apiUrl = `https://xsaim8x-xxx-api.onrender.com/api/anime?title=${encodeURIComponent(input)}`;
      const res = await axios.get(apiUrl, { timeout: 15000 });
      const data = Array.isArray(res.data?.wallpapers) ? res.data.wallpapers : [];

      if (data.length === 0) {
        return api.sendMessage(
          { body: `❌ No wallpapers found for "${input}".` },
          event.threadID,
          event.messageID
        );
      }

      tempDir = makeTempDir();
      const attachments = [];
      const wanted = Math.min(count, data.length);
      for (let i = 0; i < wanted; i++) {
        try {
          const imgRes = await axios.get(data[i], { responseType: "arraybuffer", timeout: 20000 });
          const imgPath = path.join(tempDir, `${i + 1}.jpg`);
          await fs.promises.writeFile(imgPath, imgRes.data);
          attachments.push(fs.createReadStream(imgPath));
        } catch (e) {
          console.warn(`⚠️ Failed to fetch image ${i + 1}:`, e.message);
        }
      }

      if (attachments.length === 0) {
        return api.sendMessage(
          { body: `❌ Couldn't download any wallpaper for "${input}". Try again later.` },
          event.threadID,
          event.messageID
        );
      }

      const bodyMsg = `✅ Here's your anime wallpapers for "${input}"\n🖼 Total Images: ${attachments.length}`;
      await api.sendMessage(
        { body: bodyMsg, attachment: attachments },
        event.threadID,
        event.messageID
      );
    } catch (err) {
      console.error("❌ AnimeWallpaper Command Error:", err);
      return api.sendMessage(
        { body: `⚠️ Error: ${err.message}` },
        event.threadID,
        event.messageID
      );
    } finally {
      // Only remove this call's own scratch directory, never the shared cache.
      if (tempDir) {
        try { await fs.promises.rm(tempDir, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
      }
    }
  }
};
