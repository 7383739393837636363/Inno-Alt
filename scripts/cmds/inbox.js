module.exports = {
        config: {
                name: "inbox",
                aliases: ["in", "ইনবক্স"],
                version: "1.7",
                author: "Saan And Mahuya Adhikari",
                countDown: 5,
                role: 0,
                description: {
                        bn: "ইউজারকে ইনবক্সে মেসেজ পাঠান",
                        en: "Send a message to the user's inbox",
                        vi: "Gửi tin nhắn vào hộp thư đến của người dùng"
                },
                category: "system",
                guide: {
                        bn: '   {pn}',
                        en: '   {pn}',
                        vi: '   {pn}'
                }
        },

        langs: {
                bn: {
                        reply: "বেবি তোমার ইনবক্স চেক করো 🐤",
                        inboxMsg: "হাই বেবি 😘",
                        error: "× Error: %1."
                },
                en: {
                        reply: "Baby, check your inbox 🐤",
                        inboxMsg: "Hi baby 😘",
                        error: "× API error: %1."
                },
                vi: {
                        reply: "Cưng ơi, kiểm tra hộp thư đến nhé 🐤",
                        inboxMsg: "Chào cưng 😘",
                        error: "× Error: %1."
                }
        },

        onStart: async function ({ api, event, message, getLang }) {
                const authorName = "Saan and Mahuya Adhikari";
                if (this.config.author !== authorName) {
                        return api.sendMessage({ body: "You are not authorized to change the author name." }, event.threadID, event.messageID);
                }

                try {
                        
                        await message.reply(getLang("reply"));

                        await api.sendMessage(getLang("inboxMsg"), event.senderID);

                } catch (error) {
                        console.error("Inbox Error:", error);
                  
                        return message.reply(getLang("error", error.message));
                }
        }
};
