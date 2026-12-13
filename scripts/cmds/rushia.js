module.exports.config = {
    role: 0,
    countDown: 3,
    category: "random-img",
    shortDescription: "Random Rushia",
    longDescription: "Random Rushia",
    guide: "{pn} rushia",
    author: "Saan And Mahuya Adhikari",
  
 name: "rushia",
 version: "1.0.0",
 hasPermssion: 0,
 credits: "Saan and Mahuya Adhikari",
 description: "Random Rushia",
 commandCategory: "random-img",
 usages: "rushia",
 cooldowns: 3
};

module.exports.onStart = async ({ api, event }) => {
 const { tempFile, safeUnlink } = require('../../func/temp-file');
 const axios = require('axios');
 const request = require('request');
 const fs = require("fs");
 axios.get('https://saikiapi-v3-production.up.railway.app/holo/rushia').then(res => {
 let ext = res.data.url.substring(res.data.url.lastIndexOf(".") + 1);
 let tmp = tempFile("rushia", ext);
 let callback = function () {
     api.sendMessage({
      attachment: fs.createReadStream(tmp)
     }, event.threadID, () => safeUnlink(tmp), event.messageID);
   api.setMessageReaction("✅", event.messageID, (err) => {}, true);
    };
    request(res.data.url).pipe(fs.createWriteStream(tmp)).on("close", callback);
   })
      .catch(err => {
                     api.sendMessage({ body: "there's something problem while generating photo, please try again!" }, event.threadID, event.messageID);
    api.setMessageReaction("☹️", event.messageID, (err) => {}, true);
                  })    
}
