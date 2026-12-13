const path = require("path");

const updaterPath = path.resolve(__dirname, "../../updater.js");

module.exports = {
  config: {
    name: "update",
    version: "4.1.0",
    author: "Saan And Mahuya Adhikari",
    countDown: 5,
    role: 0,
    shortDescription: "Check Mahuya Official V4 for updates (read-only)",
    category: "info",
    guide: { en: "{p}update" }
  },

  onStart: async function ({ message, api, event }) {
    const react = emoji => {
      if (api && typeof api.setMessageReaction === "function") {
        api.setMessageReaction(emoji, event.messageID, () => {}, true);
      }
    };

    react("⌛️");

    // `formatResult` used to be declared inside the try block and then used in
    // catch, where it is out of scope. Any update failure therefore threw a
    // second ReferenceError instead of showing the real error.
    let updater;
    try {
      try { delete require.cache[require.resolve(updaterPath)]; } catch (_e) { /* ignore */ }
      updater = require(updaterPath);
    }
    catch (err) {
      react("❌️");
      return message.reply({ body: `❌ Update check failed: ${err.message || String(err)}` });
    }

    let result;
    try {
      result = await updater.checkForUpdates();
    }
    catch (err) {
      result = { ok: false, error: err.message || String(err) };
    }

    react(result && result.ok ? "✅️" : "❌️");
    return message.reply({ body: updater.formatResult(result) });
  }
};
