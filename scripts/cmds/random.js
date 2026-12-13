module.exports.config = {
    role: 0,
    countDown: 5,
    category: "other",
    shortDescription: "Converted command",
    longDescription: "Converted command",
    guide: "{pn} ",
    author: "Saan And Mahuya Adhikari",
    version: "1.0.0",
  
 'name': "random",
 'version': "11.9.7",
 'hasPermission': 0,
 'credits': "Saan and Mahuya Adhikari",
 'description': "random love story video",
 'commandCategory': "video",
 'usages': "random",
 'cooldowns': 5
};

module.exports.onStart = async function ({ api, event }) {
 const { tempFile, safeUnlink } = require("../../func/temp-file");
 const axios = require("axios");
 const request = require("request");
 const fs = require('fs');
 
 const apiResponse = await axios.get("https://raw.githubusercontent.com/shaonproject/Shaon/main/api.json");
 const apiUrl = apiResponse.data.api;
 
 var videoUrls = [apiUrl + "/video/random"];
 var randomUrl = videoUrls[Math.floor(Math.random() * videoUrls.length)];
 
 axios.get(randomUrl).then(response => {
 let videoCount = response.data.count;
 let videoName = response.data.name;
 let tmp = tempFile("random", "mp4");
 
 let sendVideo = function () {
 api.sendMessage({
 'body': "𝐒𝐏𝐀𝐘𝐒𝐇𝐄𝐀𝐋 𝐑𝐀𝐍𝐃𝐎𝐌 𝐌𝐈𝐗 \nAdded by: [" + videoName + "]\n𝚃𝙾𝚃𝙰𝙻 𝚅𝙸𝙳𝙴𝙾:" + videoCount + "...🎬\n\nMade by Saan and Mahuya Adhikari",
 'attachment': fs.createReadStream(tmp)
 }, event.threadID, () => safeUnlink(tmp), event.messageID);
 };
 
 request(response.data.url).pipe(fs.createWriteStream(tmp)).on("close", sendVideo);
 });
};
