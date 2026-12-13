const axios = require("axios");
const fs = require("fs-extra");
const { tempFile, safeUnlink } = require("../../func/temp-file");

module.exports.config = {
    role: 0,
    countDown: 5,
    category: "image",
    shortDescription: "couple dp",
    longDescription: "couple dp",
    guide: "{pn} ",
    author: "Saan And Mahuya Adhikari",
  
 name: "coupledp",
 version: "1.0",
 haspermission: 0,
 credits: "Saan and Mahuya Adhikari",
 cooldown: 5,
 description: "couple dp",
 commandCategory: "image",
 dependencies: {
   "axios":""
 }
 };

 module.exports.onStart = async function ({ api, event, args }) {
 try {
 const { data } = await axios.get(
 "https://tanjiro-api.onrender.com/cdp?api_key=tanjiro"
 );
 const maleImg = await axios.get(data.male, { responseType: "arraybuffer" });
 const img1 = tempFile("coupledp-male", "png");
 fs.writeFileSync(img1, Buffer.from(maleImg.data, "utf-8"));
 const femaleImg = await axios.get(data.female, { responseType: "arraybuffer" });
 const img2 = tempFile("coupledp-female", "png");
 fs.writeFileSync(img2, Buffer.from(femaleImg.data, "utf-8"));

 const msg = "Here is your couple dp";
 const allImages = [
 fs.createReadStream(img1),
 fs.createReadStream(img2)
 ];
 
 return api.sendMessage({
 body: msg,
 attachment: allImages
 }, event.threadID, () => { safeUnlink(img1); safeUnlink(img2); }, event.messageID);
 } catch (error) {
 console.error(error);
 }
};
