module.exports.config = {
    role: 0,
    countDown: 5,
    shortDescription: " ",
    longDescription: " ",
    guide: "{pn} reply qrcode",
    author: "Saan And Mahuya Adhikari",
  
  name: "scan",
  version: "1.0.0",
  permission: 0,
  credits: "Saan and Mahuya Adhikari",
  description: " ",
  prefix: true, 
  category: "user", 
  usages: "reply qrcode",
  cooldowns: 5,
  dependencies: {
    "jimp": "",
    "qrcode-reader": "",
    "image-downloader": ""
  }
};

module.exports.onStart = async function({ api, event, args }) {
  const fs = require('fs');
  const jimp = require('jimp');
  const QrCode = require('qrcode-reader');
  const { tempFile, safeUnlink } = require("../../func/temp-file");
  const path = tempFile("scan_qr", "png");

  const { threadID, messageID, type, messageReply } = event;
  if (type != "message_reply" || messageReply.attachments.length > 1) return api.sendMessage({ body: "[⚜️]➜ Bạn phải reply ảnh qrcode cần quét!" }, threadID, messageID);

  if (messageReply.attachments[0].type == 'photo') {
    try {
      await require("image-downloader").image({ url: messageReply.attachments[0].url, dest: path })
      const img = await jimp.read(fs.readFileSync(path));
      const qr = new QrCode();
      const value = await new Promise((resolve, reject) => {
        qr.callback = (err, v) => err != null ? reject(err) : resolve(v);
        qr.decode(img.bitmap);
      });
      return api.sendMessage({ body: `[✅]➜ Result: ${value.result}` }, threadID, messageID);
    } finally {
      safeUnlink(path);
    }
  }
  return api.sendMessage({ body: "[❌]➜ Error! An error occurred. Please try again later!" }, threadID, messageID);
}
