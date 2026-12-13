const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const { createCanvas, loadImage } = require("canvas");

module.exports = {
  config: {
    name: "handsome",
    aliases: ["hero", "smart"],
    version: "1.0.0",
    author: "Saan And Mahuya Adhikari",
    role: 0,
    cooldown: 5,
    shortDescription: "Handsome meme with profile picture overlay on face",
    longDescription: "Overlay user profile picture on the handsome guy meme template with funny captions.",
    category: "fun",
    guide: { en: "{pn} or {pn} @mention or reply to message" }
  },

  onStart: async function ({ api, event, messageID, usersData }) {
    const { threadID, senderID, mentions, messageReply } = event;
    const cacheDir = path.join(__dirname, "cache");
    const filePath = path.join(cacheDir, `handsome_${Date.now()}.png`);
    await fs.ensureDir(cacheDir);

    // React with 😎 on trigger
    api.setMessageReaction("😎", messageID, (err) => {}, true);

    // Target Selection: Mention -> Reply -> Random Group Member
    let targetID = senderID;
    if (mentions && Object.keys(mentions).length > 0) {
      targetID = Object.keys(mentions)[0];
    } else if (messageReply) {
      targetID = messageReply.senderID;
    } else {
      try {
        const threadInfo = await api.getThreadInfo(threadID);
        const participantIDs = threadInfo.participantIDs || [];
        if (participantIDs.length > 0) {
          targetID = participantIDs[Math.floor(Math.random() * participantIDs.length)];
        }
      } catch (e) {
        targetID = senderID;
      }
    }

    // 5 Random Funny Handsome Meme Captions
    const memeMessages = [
      "এত হ্যান্ডসাম কেন আপনি? ক্রাশ তো এক দেখাতেই কাইত! 😎🔥",
      "বডি বিল্ডারদেরও এখন আপনার কাছ থেকে জিম টিপস নেওয়া দরকার! 💪🤣",
      "মেয়েদের ঘুম হারাম করে দেওয়া জাতীয় ক্রাশের আগমন ঘটেছে! 🕶️✨",
      "মডেলিং এজেন্সিগুলা আপনার পেছনে এখন সিরিয়াল ধরবে! 📸💥",
      "গ্লাসটা যা মানাইছে না ভাই, পুরা আগুন লুক! 🕶️🔥"
    ];

    const randomMsg = memeMessages[Math.floor(Math.random() * memeMessages.length)];

    try {
      // Base Handsome Image URL
      const baseImgUrl = "https://i.imgur.com/U5irWeu.jpeg";
      const baseResponse = await axios.get(baseImgUrl, { 
        responseType: "arraybuffer",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
        }
      });
      const baseImg = await loadImage(Buffer.from(baseResponse.data, "binary"));

      const width = baseImg.width;
      const height = baseImg.height;

      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");

      // Draw Base Image
      ctx.drawImage(baseImg, 0, 0, width, height);

      // Safe Token-less Profile Picture Fetching
      let avtBuffer = null;
      const avatarSources = [];

      if (usersData && typeof usersData.getAvatarUrl === "function") {
        try {
          const goatAvatar = await usersData.getAvatarUrl(targetID);
          if (goatAvatar) avatarSources.push(goatAvatar);
        } catch (e) {}
      }

      avatarSources.push(`https://www.facebook.com/p/a/${targetID}`);
      avatarSources.push(`https://unavatar.io/facebook/${targetID}`);
      avatarSources.push(`https://graph.facebook.com/${targetID}/picture?type=large`);

      for (const url of avatarSources) {
        try {
          const res = await axios.get(url, {
            responseType: "arraybuffer",
            timeout: 8000,
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/119.0"
            }
          });
          if (res.data && res.data.byteLength > 500) {
            avtBuffer = Buffer.from(res.data, "binary");
            break;
          }
        } catch (e) {
          continue;
        }
      }

      if (!avtBuffer) {
        api.setMessageReaction("❌", messageID, (err) => {}, true);
        return api.sendMessage({ body: "❌ User-er Profile Picture load kora jayni!" }, threadID, messageID);
      }

      // Face position relative to the base photo (centered on head area)
      const faceX = Math.floor(width * 0.515);
      const faceY = Math.floor(height * 0.175);
      const faceRadius = Math.floor(width * 0.16);

      // Crop Avatar into Circle
      // Circle-crop avatar with canvas clip (sharp has no android-arm64 build)
      const avtSrcImg = await loadImage(avtBuffer);
      const circleCanvas = createCanvas(faceRadius * 2, faceRadius * 2);
      const circleCtx = circleCanvas.getContext("2d");
      circleCtx.beginPath();
      circleCtx.arc(faceRadius, faceRadius, faceRadius, 0, Math.PI * 2);
      circleCtx.clip();
      circleCtx.drawImage(avtSrcImg, 0, 0, faceRadius * 2, faceRadius * 2);
      const userFaceImg = await loadImage(circleCanvas.toBuffer("image/png"));

      // Draw Profile Picture over Face Area
      ctx.drawImage(userFaceImg, faceX - faceRadius, faceY - faceRadius, faceRadius * 2, faceRadius * 2);

      // Save Image and Send
      const buffer = canvas.toBuffer("image/png");
      fs.writeFileSync(filePath, buffer);

      return api.sendMessage({
        body: randomMsg,
        attachment: fs.createReadStream(filePath)
      }, threadID, () => {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        if (global.gc) global.gc();
      }, messageID);

    } catch (error) {
      console.error(error);
      api.setMessageReaction("❌", messageID, (err) => {}, true);
      return api.sendMessage({ body: `❌ | Error generating handsome meme: ${error.message}` }, threadID, messageID);
    }
  }
};

