const fs = require("fs-extra");
const request = require("request");
const { tempFile, safeUnlink } = require("../../func/temp-file");

module.exports.config = {
    role: 0,
    countDown: 2,
    category: "Random-IMG",
    shortDescription: "Send a random Facebook boy profile picture",
    longDescription: "Send a random Facebook boy profile picture",
    guide: "{pn} boypp",
    author: "Saan And Mahuya Adhikari",
  
 name: "boypp",
 aliases: ["boypic", "boyphoto"],
 version: "1.0.1",
 hasPermssion: 0,
 credits: "Saan and Mahuya Adhikari",
 description: "Send a random Facebook boy profile picture",
 commandCategory: "Random-IMG",
 usages: "boypp",
 cooldowns: 2,
 dependencies: {
 "request": "",
 "fs-extra": ""
 }
};

module.exports.onStart = async ({ api, event }) => {
 const imgLinks = [
 "https://i.imgur.com/yCN9Piq.jpeg",
 "https://i.imgur.com/IpA5QUo.jpeg",
 "https://i.imgur.com/Sgz38xm.jpeg",
 "https://i.imgur.com/UZ7CiLk.jpeg",
 "https://i.imgur.com/jqZZm1C.jpeg",
 "https://i.imgur.com/stP854Y.jpeg",
 "https://i.imgur.com/pXzuhBu.jpeg",
 "https://i.imgur.com/iCboC1U.jpeg",
 "https://i.imgur.com/mh8RO7i.jpeg",
 "https://i.imgur.com/peKWGdr.jpeg",
 "https://i.imgur.com/YekeWRX.jpeg",
 "https://i.imgur.com/ktWIKXB.jpeg",
 "https://i.imgur.com/xoNjVNn.jpeg",
 "https://i.imgur.com/KLmB1w6.jpeg",
 "https://i.imgur.com/7tgT5rC.jpeg",
 "https://i.imgur.com/q0mTaXT.jpeg",
 "https://i.imgur.com/c832Y6X.jpeg",
 "https://i.imgur.com/xWiRrNz.jpeg",
 "https://i.imgur.com/e9tFkoc.jpeg",
 "https://i.imgur.com/0LNdctf.jpeg",
 "https://i.imgur.com/DfabYU0.jpeg",
 "https://i.imgur.com/d8E4g8n.png",
 "https://i.imgur.com/Ak3yB2r.jpeg",
 "https://i.imgur.com/Bm2zYuu.jpeg",
 "https://i.imgur.com/GQNt5Dm.jpeg",
 "https://i.imgur.com/VseMop0.jpeg",
 "https://i.imgur.com/pq7xQQz.jpeg",
 "https://i.imgur.com/e8y24F0.jpeg"
 ];

 const selectedImage = imgLinks[Math.floor(Math.random() * imgLinks.length)];
 const filePath = tempFile("boypp", "jpg");

 const callback = () => {
 api.sendMessage({
 body: " Facebook Boy Profile 🤌",
 attachment: fs.createReadStream(filePath)
 }, event.threadID, () => safeUnlink(filePath));
 };

 request(encodeURI(selectedImage)).pipe(fs.createWriteStream(filePath)).on("close", callback);
};