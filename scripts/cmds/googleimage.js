const axios = require("axios");
const path = require("path");
const fs = require("fs-extra");

// Each call writes into its own scratch folder and removes ONLY that folder.
// The old version wrote 1.jpg/2.jpg into the shared scripts/cmds/cache and then
// deleted the whole cache directory, wiping every other command's files and
// letting two simultaneous searches overwrite each other's images.
function makeTempDir() {
  const dir = path.join(__dirname, "cache", `gimg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.ensureDirSync(dir);
  return dir;
}

module.exports = {
  config: {
    name: "googleimage",
    aliases: ["gimg", "googleimg", "gimage"],
    version: "1.1",
    author: "Saan And Mahuya Adhikari",
    role: 0,
    countDown: 5,
    description: { en: "Search or get images from Google Images." },
    category: "image",
    guide: { en: "{pn} <search query> - <number of images>\nExample: {pn} Naruto - 10" },
  },

  onStart: async function ({ api, event, args }) {
    let tempDir = null;
    try {
      const input = args.join(" ").trim();
      if (!input)
        return api.sendMessage(
          { body: `❌ Please provide a search query.\nExample: /googleimg Sakura Haruka - 10` },
          event.threadID,
          event.messageID
        );

      let query = input;
      let count = 5;

      if (input.includes("-")) {
        const parts = input.split("-");
        query = parts[0].trim();
        const parsed = parseInt(parts[1].trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0) count = parsed;
      }
      if (!query) query = input;
      count = Math.max(1, Math.min(25, count));

      const GITHUB_RAW = "https://raw.githubusercontent.com/Saim-x69x/sakura/main/ApiUrl.json";
      const rawRes = await axios.get(GITHUB_RAW, { timeout: 15000 });
      const apiBase = rawRes.data && rawRes.data.apiv1;
      if (!apiBase) throw new Error("Image API base URL missing");

      const apiUrl = `${apiBase}/api/googleimage?query=${encodeURIComponent(query)}`;
      const res = await axios.get(apiUrl, { timeout: 20000 });
      const data = Array.isArray(res.data && res.data.images) ? res.data.images : [];

      if (data.length === 0)
        return api.sendMessage(
          { body: `❌ No images found for "${query}". Try a different search.` },
          event.threadID,
          event.messageID
        );

      tempDir = makeTempDir();

      const validImages = [];
      for (const url of data) {
        if (validImages.length >= count) break;

        try {
          const headRes = await axios.head(url, { timeout: 10000 });
          const contentType = headRes.headers && headRes.headers["content-type"];
          if (!contentType || !contentType.startsWith("image")) continue;

          const imgRes = await axios.get(url, { responseType: "arraybuffer", timeout: 20000 });
          const imgPath = path.join(tempDir, `${validImages.length + 1}.jpg`);
          await fs.writeFile(imgPath, imgRes.data);
          validImages.push(fs.createReadStream(imgPath));
        } catch (err) {
          continue;
        }
      }

      if (validImages.length === 0)
        return api.sendMessage(
          { body: `❌ Couldn't find any valid images for "${query}".` },
          event.threadID,
          event.messageID
        );

      await api.sendMessage(
        { body: `✅ Here are your images for "${query}"`, attachment: validImages },
        event.threadID,
        event.messageID
      );
    } catch (error) {
      console.error("GoogleImg Error:", error.message);
      return api.sendMessage(
        { body: "❌ Something went wrong. Please try again later." },
        event.threadID,
        event.messageID
      );
    } finally {
      // Remove only this call's own folder, never the shared cache.
      if (tempDir) {
        try { await fs.remove(tempDir); } catch (_e) { /* ignore */ }
      }
    }
  },
};
