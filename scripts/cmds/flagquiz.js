const axios = require("axios");
const { Readable } = require("stream");

// The quiz API's catbox image links expire (404 HTML). Fall back to flagcdn
// by country name, then restcountries, so the quiz always has a real flag.
const FLAG_CODES = {
  portugal: "pt", spain: "es", turkey: "tr", türkiye: "tr", oman: "om", myanmar: "mm", singapore: "sg",
  "sri lanka": "lk", bhutan: "bt", france: "fr", mexico: "mx", philippines: "ph", luxembourg: "lu",
  bangladesh: "bd", india: "in", pakistan: "pk", nepal: "np", "united states": "us", usa: "us",
  "united kingdom": "gb", uk: "gb", canada: "ca", australia: "au", germany: "de", italy: "it",
  japan: "jp", china: "cn", "south korea": "kr", korea: "kr", brazil: "br", argentina: "ar",
  egypt: "eg", "saudi arabia": "sa", "united arab emirates": "ae", uae: "ae", qatar: "qa",
  indonesia: "id", malaysia: "my", thailand: "th", vietnam: "vn", maldives: "mv", iran: "ir",
  iraq: "iq", afghanistan: "af", netherlands: "nl", holland: "nl", belgium: "be", switzerland: "ch",
  austria: "at", sweden: "se", norway: "no", denmark: "dk", finland: "fi", poland: "pl", greece: "gr",
  russia: "ru", ukraine: "ua", "south africa": "za", nigeria: "ng", kenya: "ke", morocco: "ma",
  algeria: "dz", tunisia: "tn", jordan: "jo", israel: "il", lebanon: "lb", kuwait: "kw", bahrain: "bh",
  yemen: "ye", kazakhstan: "kz", uzbekistan: "uz", tajikistan: "tj", turkmenistan: "tm",
  kyrgyzstan: "kg", azerbaijan: "az", georgia: "ge", armenia: "am", ireland: "ie", iceland: "is",
  estonia: "ee", latvia: "lv", lithuania: "lt", czechia: "cz", slovakia: "sk", hungary: "hu",
  romania: "ro", bulgaria: "bg", croatia: "hr", serbia: "rs", slovenia: "si", albania: "al",
  "new zealand": "nz", chile: "cl", peru: "pe", colombia: "co", venezuela: "ve", cuba: "cu",
  jamaica: "jm", haiti: "ht", "dominican republic": "do", panama: "pa", "costa rica": "cr"
};

function looksLikeImage(buf, contentType) {
  if (!buf || !buf.length) return false;
  if (String(contentType || "").toLowerCase().startsWith("image/")) return true;
  return (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
    (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47);
}

async function fetchImageStream(url) {
  const res = await axios.get(url, { responseType: "arraybuffer", timeout: 15000, maxRedirects: 5 });
  const buf = Buffer.from(res.data);
  if (!looksLikeImage(buf, res.headers && res.headers["content-type"])) throw new Error("not an image: " + url);
  return Readable.from([buf]);
}

async function fetchFlagImage(data) {
  const correctCountry = data && data.options && data.options[data.answer];
  const attempts = [];
  if (data && data.image) attempts.push(data.image);
  const code = correctCountry ? FLAG_CODES[String(correctCountry).trim().toLowerCase()] : null;
  if (code) attempts.push(`https://flagcdn.com/w640/${code}.png`);
  if (correctCountry) attempts.push(null); // restcountries marker
  for (const url of attempts) {
    try {
      if (url) return await fetchImageStream(url);
      const rc = await axios.get(`https://restcountries.com/v3.1/name/${encodeURIComponent(correctCountry)}?fields=flags`, { timeout: 15000, maxRedirects: 5 });
      const png = rc.data && rc.data[0] && rc.data[0].flags && rc.data[0].flags.png;
      if (png) return await fetchImageStream(png);
    } catch (e) { /* try next source */ }
  }
  throw new Error("No flag image available");
}

async function toFont(text, id = 3) {
  try {
    const apiUrl = `https://xsaim8x-xxx-api.onrender.com/api/font?id=${id}&text=${encodeURIComponent(text)}`;
    const { data } = await axios.get(apiUrl);
    return data.output || text;
  } catch (e) {
    console.error("Font API error:", e.message);
    return text;
  }
}

module.exports = {
  config: {
    name: "flagquiz",
    aliases: ["flag-base", "fqz", "flagguess"],
    version: "1.0",
    author: "Saan And Mahuya Adhikari",
    countDown: 10,
    role: 0,
    category: "game",
    guide: {
      en: "{pn} — Flag guessing quiz"
    }
  },

  onStart: async function ({ api, event }) {
    try {
      const apiUrl = "https://xsaim8x-xxx-api.onrender.com/api/flag";
      const { data } = await axios.get(apiUrl);

      const { options, answer } = data;

      const imageStream = await fetchFlagImage(data);

      const body = await toFont(`》 Flag Quiz 🚩
━━━━━━━━━━━━━━
📸 Guess the country of this flag!
🅐 ${options.A}
🅑 ${options.B}
🅒 ${options.C}
🅓 ${options.D}

⏳ You have 1 minute 30 seconds!
💡 You have 3 chances! Reply with A, B, C or D.`);

      api.sendMessage(
        {
          body,
          attachment: imageStream
        },
        event.threadID,
        async (err, info) => {
          if (err) return;
          
          global.GoatBot.onReply.set(info.messageID, {
            commandName: this.config.name,
            type: "reply",
            messageID: info.messageID,
            author: event.senderID,
            correctAnswer: answer,
            chances: 3,
            answered: false
          });

          setTimeout(async () => {
            const quizData = global.GoatBot.onReply.get(info.messageID);
            if (quizData && !quizData.answered) {
              await api.unsendMessage(info.messageID);
              const msg = await toFont(`⏰ Time's up!
✅ The correct option was: ${answer}`);
              api.sendMessage(msg, event.threadID);
              global.GoatBot.onReply.delete(info.messageID);
            }
          }, 90000);
        },
        event.messageID
      );
    } catch (err) {
      console.error(err);
      const failMsg = await toFont("❌ Failed to fetch flag data.");
      api.sendMessage(failMsg, event.threadID, event.messageID);
    }
  },

  onReply: async function ({ api, event, Reply, usersData }) {
    let { author, correctAnswer, messageID, chances } = Reply;
    const reply = event.body?.trim().toUpperCase();

    if (event.senderID !== author) {
      const msg = await toFont("⚠️ This is not your quiz!");
      return api.sendMessage(msg, event.threadID, event.messageID);
    }

    if (!reply || !["A", "B", "C", "D"].includes(reply)) {
      const msg = await toFont("❌ Please reply with A, B, C or D.");
      return api.sendMessage(msg, event.threadID, event.messageID);
    }

    if (reply === correctAnswer) {
      await api.unsendMessage(messageID);

      const rewardCoin = 300;
      const rewardExp = 100;
      const userData = await usersData.get(event.senderID);
      userData.money += rewardCoin;
      userData.exp += rewardExp;
      await usersData.set(event.senderID, userData);

      const correctMsg = await toFont(`🎉 Congratulations!

✅ You answered correctly!
💰 You earned ${global.utils?.formatCompact ? global.utils.formatCompact(rewardCoin) : rewardCoin} Coins
🌟 You gained ${rewardExp} EXP

🚩 You recognized the right flag, you are the true champion!`);

      if (global.GoatBot.onReply.has(messageID)) {
        global.GoatBot.onReply.get(messageID).answered = true;
        global.GoatBot.onReply.delete(messageID);
      }

      return api.sendMessage(correctMsg, event.threadID, event.messageID);
    } else {
      chances--;

      if (chances > 0) {
        global.GoatBot.onReply.set(messageID, {
          ...Reply,
          chances
        });

        const wrongTryMsg = await toFont(`❌ Wrong answer!
⏳ You still have ${chances} chance(s) left. Try again!`);
        return api.sendMessage(wrongTryMsg, event.threadID, event.messageID);
      } else {
        await api.unsendMessage(messageID);
        const wrongMsg = await toFont(`🥺 Out of chances!
✅ The correct option was: ${correctAnswer}`);
        return api.sendMessage(wrongMsg, event.threadID, event.messageID);
      }
    }
  }
};
