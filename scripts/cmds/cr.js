module.exports = {
config: {
name: "cr",
version: "2.0",
author: "Saan And Mahuya Adhikari",
countDown: 5,
role: 2,
shortDescription: "Create group with mention",
longDescription: "Create messenger group using mention",
category: "group",
guide: "{pn} <group name> @mention"
},

onStart: async function ({ api, event, args }) {

const mentions = ((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : []));

if (mentions.length == 0) {
return api.sendMessage({ body: "⚠️ Please mention users\nExample:\n-cr Pookie Group @user" }, event.threadID);
}

const groupName = args.join(" ").replace(/@\S+/g, "").trim();

if (!groupName) {
return api.sendMessage({ body: "⚠️ Give group name" }, event.threadID);
}

const members = [...mentions, event.senderID];

api.createNewGroup(members, groupName, (err, info) => {

if (err) return api.sendMessage({ body: "❌ Group create failed!" }, event.threadID);

api.sendMessage(
{ body: `🎉 GROUP CREATED

👑 Owner: ${event.senderID}
👥 Members: ${members.length}
📌 Name: ${groupName}

♡┋ 𝙋𝙊𝙊𝙆𝙄𝙀 ᥫ᭡🎀🙂` },
info.threadID
);

});

}
};
