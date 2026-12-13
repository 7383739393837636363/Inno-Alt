module.exports = {
        config: {
                name: "ping",
                version: "1.7",
                author: "Saan And Mahuya Adhikari",
                countDown: 5,
                role: 0,
                description: {
                        bn: "বোটের রেসপন্স টাইম বা পিং চেক করুন",
                        en: "Check the bot's response time or ping",
                        vi: "Kiểm tra thời gian phản hồi hoặc ping của bot"
                },
                category: "general",
                guide: {
                        bn: '   {pn}: পিং চেক করতে',
                        en: '   {pn}: To check ping',
                        vi: '   {pn}: Để kiểm tra ping'
                }
        },

        onStart: async function ({ api, message, event }) {
                const authorName = "Saan and Mahuya Adhikari"; 
                if (this.config.author !== authorName) {
                        return api.sendMessage({ body: "You are not authorized to change the author name." }, event.threadID, event.messageID);
                }

                const timeStart = Date.now();
                const checkingMsg = await message.reply({ body: "⏳ Checking bot ping..." });
                const ping = Date.now() - timeStart;

                const response = `✅ 𝐏𝐢𝐧𝐠 𝐂𝐡𝐞𝐜𝐤 𝐑𝐞𝐬𝐮𝐥𝐭\n` +
                                 `───────────────\n` +
                                 `📶 𝐑𝐞𝐬𝐩𝐨𝐧𝐬𝐞 𝐓𝐢𝐦𝐞: ${ping}ms`;

                return api.editMessage(response, checkingMsg.messageID);
        }
};
