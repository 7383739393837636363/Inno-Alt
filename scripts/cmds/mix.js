const { tempFile, safeUnlink } = require("../../func/temp-file");

module.exports.config = {
    role: 0,
    countDown: 0,
    category: "image",
    shortDescription: "Mix emoji",
    longDescription: "Mix emoji",
    guide: "{pn} [emoji1] [emoji2]",
    author: "Saan And Mahuya Adhikari",
  
 name: "mix",
 version: "1.0.1",
 hasPermssion: 0,
 credits: "Saan and Mahuya Adhikari",
 description: "Mix emoji",
 commandCategory: "image",
 usages: "[emoji1] [emoji2]",
 cooldowns: 0,
 dependencies: {
 "fs-extra": "",
 "request": ""
 }
};

module.exports.onStart = async ({ api, event, args }) => {
 const fs = require("fs-extra");
 const request = require("request");
 const { threadID, messageID } = event;

 if (args.length < 2) {
 return api.sendMessage(
 { body: `Wrong format!\nUse: ${global.config.PREFIX}${this.config.name} ${this.config.usages}` },
 threadID,
 messageID
 );
 }

 let emoji1 = args[0];
 let emoji2 = args[1];

 const savePath = tempFile("emojimix", "png");

 try {
 const url = encodeURI(`https://web-api-delta.vercel.app/emojimix?emoji1=${emoji1}&emoji2=${emoji2}`);

 // Download image and save to cache
 const callback = () => {
 api.sendMessage(
 {
 body: "",
 attachment: fs.createReadStream(savePath)
 },
 threadID,
 () => safeUnlink(savePath),
 messageID
 );
 };

 request(url)
 .pipe(fs.createWriteStream(savePath))
 .on("close", callback);
 } catch (err) {
 return api.sendMessage(
 { body: `Can't mix ${emoji1} and ${emoji2}` },
 threadID,
 messageID
 );
 }
};