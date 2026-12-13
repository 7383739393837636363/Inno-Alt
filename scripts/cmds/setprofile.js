module.exports.config = {
    role: 2,
    countDown: 5,
    category: "Admin",
    shortDescription: "Reply to a photo to set it as bot",
    longDescription: "Reply to a photo to set it as bot",
    guide: "{pn} [reply to image]",
    author: "Saan And Mahuya Adhikari",
  
  name: "setprofile",
  version: "1.0.0",
  hasPermssion: 2,
  credits: "Saan and Mahuya Adhikari",
  description: "Reply to a photo to set it as bot's profile picture",
  commandCategory: "Admin",
  usages: "[reply to image]",
  cooldowns: 5
};

module.exports.onStart = async function({ api, event }) {
  try {
    // Check if reply message exists
    if (!event.messageReply || !event.messageReply.attachments || event.messageReply.attachments.length === 0)
      return api.sendMessage({ body: "⚠️ দয়া করে একটি ছবিতে রিপ্লাই করে এই কমান্ড দিন!" }, event.threadID, event.messageID);

    const attachment = event.messageReply.attachments[0];
    if (attachment.type !== "photo")
      return api.sendMessage({ body: "⚠️ দয়া করে শুধুমাত্র ছবিতে রিপ্লাই করুন!" }, event.threadID, event.messageID);

    const imageUrl = attachment.url;

    // Inform user
    api.sendMessage({ body: "⏳ প্রোফাইল ছবি সেট করা হচ্ছে..." }, event.threadID, event.messageID);

    // Use FCA's built-in function
    api.changeAvatarV2(imageUrl, "Made by Saan and Mahuya Adhikari", (err, res) => {
      if (err) {
        console.error(err);
        return api.sendMessage({ body: "❌ প্রোফাইল ছবি পরিবর্তন ব্যর্থ হয়েছে!" }, event.threadID, event.messageID);
      }
      api.sendMessage({ body: "✅ সফলভাবে প্রোফাইল ছবি আপডেট হয়েছে!" }, event.threadID, event.messageID);
    });

  } catch (error) {
    console.error(error);
    api.sendMessage({ body: "❌ কোনো একটি সমস্যা ঘটেছে!" }, event.threadID, event.messageID);
  }
};
