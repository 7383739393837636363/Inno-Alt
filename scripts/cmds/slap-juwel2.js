module.exports.config = {
    role: 0,
    countDown: 5,
    category: "general",
    shortDescription: "Slap the friend tag",
    longDescription: "Slap the friend tag",
    guide: "{pn} slap [Tag someone you want to slap]",
    author: "Saan And Mahuya Adhikari",
  
  name: "slap-juwel2",
  version: "1.0.0",
  hasPermssion: 0,
  credits: "Saan and Mahuya Adhikari",
  description: "Slap the friend tag",
  commandCategory: "general",
  usages: "slap [Tag someone you want to slap]",
  cooldowns: 5,
};


module.exports.onStart = async ({ api, event, args }) => {
	const { tempFile, safeUnlink } = require("../../func/temp-file");
	const axios = require('axios');
	const request = require('request');
	const fs = require("fs");
    var out = (msg) => api.sendMessage(msg, event.threadID, event.messageID);
  if (!args.join("")) return out("Please tag someone");
  else
  return axios.get('https://api.waifu.pics/sfw/slap').then(res => {
        let getURL = res.data.url;
        let ext = getURL.substring(getURL.lastIndexOf(".") + 1);
        var mention = ((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : []))[0];
                  let tag = (event.mentions[mention] || "").replace("@", "") || "friend";
        let tmp = tempFile("slap", ext);
        
 let callback = function () {
            api.setMessageReaction("✅", event.messageID, (err) => {}, true);
        api.sendMessage({
						        body: "Slapped! " + tag + "\n\n*sorry, i thought there's mosquito*",
                                          mentions: [{
          tag: tag,
          id: ((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : []))[0]
        }],
						attachment: fs.createReadStream(tmp)
					}, event.threadID, () => safeUnlink(tmp), event.messageID)
				};
 //   }
        request(getURL).pipe(fs.createWriteStream(tmp)).on("close", callback);
			})
    .catch(err => {
                     api.sendMessage({ body: "Failed to generate gif, be sure that you've tag someone!" }, event.threadID, event.messageID);
    api.setMessageReaction("☹️", event.messageID, (err) => {}, true);
                  })     
}
