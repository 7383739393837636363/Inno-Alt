module.exports = {
  config: {
    name: "slot",
    version: "5.3.0",
    author: "Saan And Mahuya Adhikari",
    countDown: 5,
    role: 0,
    shortDescription: { en: "Slots with daily win rate, jackpot info and win/loss stats" },
    category: "Game",
    guide: { en: "{pn} <amount> | reply or mention someone to track their stats\n{pn} stats — view your stats\n{pn} stats @user / reply — view another user's stats" }
  },

  onStart: async function ({ args, api, event, usersData, message }) {
    const { senderID } = event;
    if (usersData && typeof usersData.get === "function") global.dailyUsersData = usersData;

    const userData = await usersData.get(senderID);
    const money = userData.money || 0;
    const name = await usersData.getName(senderID);

    const targetID = resolveTargetID(event, senderID);
    const targetName = String(targetID) === String(senderID) ? name : await usersData.getName(targetID);

    // Stats-only mode
    if (/^(stats|info|record|history)$/i.test(args[0] || "")) {
      const targetData = String(targetID) === String(senderID) ? userData : await usersData.get(targetID);
      const targetSlot = slotState(targetData);
      const targetQuota = global.utils.playQuotaStatus(targetSlot.limit);
      return message.reply({ body: statsMessage(targetName, targetSlot.stats, targetQuota) });
    }

    // 1. Economy Parsing
    const betInput = findBetInput(args);
    if (!betInput) return message.reply({ body: ">🎀 ( 𝐒𝐥𝐨𝐭 𝐌𝐚𝐜𝐡𝐢𝐧𝐞 )\n━━━━━━━━━━━━━━━━━━\n⚠️ | 𝐁𝐚𝐛𝐲, 𝐞𝐧𝐭𝐞𝐫 𝐚𝐧 𝐚𝐦𝐨𝐮𝐧𝐭! (𝐄𝐱: 𝟏𝐌)" });

    const betAmount = parseSmartAmount(betInput);

    // 2. Bet Limit Check
    const maxBet = 15000000;
    if (isNaN(betAmount) || betAmount <= 0) return message.reply({ body: "⚠️ | 𝐁𝐚𝐛𝐲, 𝐞𝐧𝐭𝐞𝐫 𝐚 𝐯𝐚𝐥𝐢𝐝 𝐚𝐦𝐨𝐮𝐧𝐭!" });
    if (betAmount > maxBet) return message.reply({ body: `❌ | 𝐁𝐚𝐛𝐲, 𝐭𝐡𝐞 𝐦𝐚𝐱𝐢𝐦𝐮𝐦 𝐬𝐥𝐨𝐭 𝐥𝐢𝐦𝐢𝐭 𝐢𝐬 $${formatNumber(maxBet)}!` });
    if (betAmount > money) return message.reply({ body: `❌ | 𝐁𝐚𝐛𝐲, 𝐲𝐨𝐮 𝐨𝐧𝐥𝐲 𝐡𝐚𝐯𝐞 $${formatNumber(money)}!` });

    // 3. Per-user quota: 40 spins, refreshed 5 hours after the first spin of the window.
    const quota = global.utils.playQuotaStatus(slotState(userData).limit);
    if (!quota.allowed) {
      const wait = global.utils.formatDuration(Math.ceil((quota.resetAt - Date.now()) / 1000));
      return message.reply({ body: ">🎀 ( 𝐋𝐢𝐦𝐢𝐭 𝐑𝐞𝐚𝐜𝐡𝐞𝐝 )\n━━━━━━━━━━━━━━━━━━\n🚫 | 𝐁𝐚𝐛𝐲, 𝐲𝐨𝐮 𝐡𝐚𝐯𝐞 𝐟𝐢𝐧𝐢𝐬𝐡𝐞𝐝 𝐲𝐨𝐮𝐫 𝟒𝟎 𝐬𝐩𝐢𝐧𝐬!\n⏳ | 𝐂𝐨𝐦𝐞 𝐛𝐚𝐜𝐤 𝐚𝐟𝐭𝐞𝐫 " + wait + "." });
    }

    // 4. Slot payout table (house edge ~6%):
    //    5x 3% | 3x 11% | 2x 23% | loss 63%
    //    A 2x win shows a matching pair; 3x/5x show three of a kind.
    const rng = Math.random();
    const slots = ["🍒", "💎", "⭐", "💰", "🍀"];
    let s1, s2, s3;
    let gameResult = "loss";
    let multiplier = 0;
    let jackpot = null;

    if (rng < 0.03) {
      gameResult = "big_jackpot";
      jackpot = "rare";
      s1 = s2 = s3 = "👑";
      multiplier = 5;
    }
    else if (rng < 0.14) {
      gameResult = "small_jackpot";
      jackpot = "mini";
      const winSymbol = slots[Math.floor(Math.random() * slots.length)];
      s1 = s2 = s3 = winSymbol;
      multiplier = 3;
    }
    else if (rng < 0.37) {
      gameResult = "win";
      const winSymbol = slots[Math.floor(Math.random() * slots.length)];
      let other = slots[Math.floor(Math.random() * slots.length)];
      while (other === winSymbol) other = slots[Math.floor(Math.random() * slots.length)];
      s1 = s2 = winSymbol;
      s3 = other;
      multiplier = 2;
    }
    else {
      gameResult = "loss";
      s1 = slots[Math.floor(Math.random() * slots.length)];
      s2 = slots[Math.floor(Math.random() * slots.length)];
      s3 = slots[Math.floor(Math.random() * slots.length)];
      if (s1 === s2 && s2 === s3) s3 = "💔";
    }

    // 5. Balance calculation
    const won = gameResult !== "loss";
    const balanceChange = won ? betAmount * (multiplier - 1) : -betAmount;

    // 6. Update balance and per-user stats for the tracked target.
    // Re-read right before writing and write only the "data.slot" path so a
    // concurrent daily-task save can never be overwritten by stale user data.
    const freshSender = await usersData.get(senderID);
    const freshTarget = String(targetID) === String(senderID) ? freshSender : await usersData.get(targetID);
    const stats = updateStats(slotState(freshTarget).stats, won, won ? balanceChange : 0, betAmount, jackpot);

    await usersData.addMoney(senderID, balanceChange);
    if (String(targetID) === String(senderID)) {
      await usersData.set(senderID, withSlotData(freshSender, { limit: quota.nextQuota, stats }).slot, "data.slot");
    }
    else {
      await usersData.set(senderID, withSlotData(freshSender, { limit: quota.nextQuota }).slot, "data.slot");
      await usersData.set(targetID, withSlotData(freshTarget, { stats }).slot, "data.slot");
    }

    const used = quota.nextQuota.count;
    const remaining = Math.max(0, quota.limit - used);
    const header = `>🎀\n`;
    const resultLine = `• 𝐆𝐚𝐦𝐞 𝐑𝐞𝐬𝐮𝐥𝐭𝐬: [ ${s1} | ${s2} | ${s3} ]`;
    const spinLine = `• 𝐒𝐩𝐢𝐧𝐬: ${toBold(used)}/${toBold(quota.limit)} • 𝐑𝐞𝐦𝐚𝐢𝐧𝐢𝐧𝐠: ${toBold(remaining)}`;
    const dailyLine = `\n${winRateLine(stats)}`;

    if (gameResult === "big_jackpot") {
      return message.reply({ body: `${header}• 𝐁𝐚𝐛𝐲, 𝐁𝐈𝐆 𝐉𝐀𝐂𝐊𝐏𝐎𝐓! 𝐘𝐨𝐮 𝐰𝐨𝐧 $${toBold(formatNumber(betAmount * multiplier))} (${toBold(multiplier)}x)\n${resultLine}\n${spinLine}${dailyLine}` });
    } else if (gameResult === "small_jackpot" || gameResult === "win") {
      return message.reply({ body: `${header}• 𝐁𝐚𝐛𝐲, 𝐘𝐨𝐮 𝐰𝐨𝐧 $${toBold(formatNumber(betAmount * multiplier))} (${toBold(multiplier)}x)\n${resultLine}\n${spinLine}${dailyLine}` });
    } else {
      return message.reply({ body: `${header}• 𝐁𝐚𝐛𝐲, 𝐘𝐨𝐮 𝐥𝐨𝐬𝐭 $${toBold(formatNumber(betAmount))}\n${resultLine}\n${spinLine}${dailyLine}` });
    }
  }
};

function dayKey() {
  // Asia/Dhaka is UTC+6 all year (no DST), so this is stable.
  return new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function resolveTargetID(event, senderID) {
  const mentions = event && event.mentions && typeof event.mentions === "object" ? event.mentions : {};
  const mentionID = Object.keys(mentions)[0];
  const replyID = event && event.messageReply && event.messageReply.senderID;
  return String(replyID || mentionID || senderID);
}

// data.slot is the portable store. Legacy top-level slotLimit/slotStats are
// still read once so users who already played keep their stats.
function slotState(userData) {
  const data = userData && userData.data && typeof userData.data === "object" ? userData.data : {};
  const slot = data.slot && typeof data.slot === "object" ? data.slot : {};
  return {
    limit: slot.limit !== undefined ? slot.limit : (userData && userData.slotLimit),
    stats: slot.stats !== undefined ? slot.stats : (userData && userData.slotStats)
  };
}

function withSlotData(userData, patch) {
  const data = userData && userData.data && typeof userData.data === "object" ? userData.data : {};
  const slot = data.slot && typeof data.slot === "object" ? data.slot : {};
  return { ...data, slot: { ...slot, ...patch } };
}

function findBetInput(args) {
  if (!Array.isArray(args)) return null;
  const bet = args.find(arg => /^\d+(?:\.\d+)?[kmbt]?$/i.test(String(arg).replace(/,/g, "")));
  return bet || args[0];
}

function freshDaily(previous) {
  const day = dayKey();
  const old = previous && previous.day === day ? previous : {};
  return {
    day,
    wins: Number(old.wins) || 0,
    losses: Number(old.losses) || 0,
    won: Number(old.won) || 0,
    lost: Number(old.lost) || 0,
    plays: Number(old.plays) || 0
  };
}

function updateStats(previous, won, wonAmount, betAmount, jackpot) {
  const stats = {
    wins: Number(previous && previous.wins) || 0,
    losses: Number(previous && previous.losses) || 0,
    totalWon: Number(previous && previous.totalWon) || 0,
    totalLost: Number(previous && previous.totalLost) || 0,
    mini: Number(previous && previous.mini) || 0,
    medium: Number(previous && previous.medium) || 0,
    rare: Number(previous && previous.rare) || 0,
    daily: freshDaily(previous && previous.daily)
  };

  stats.daily.plays += 1;

  if (won) {
    stats.wins += 1;
    stats.totalWon += wonAmount;
    stats.daily.wins += 1;
    stats.daily.won += wonAmount;
    if (jackpot && stats[jackpot] !== undefined) stats[jackpot] += 1;
  }
  else {
    stats.losses += 1;
    stats.totalLost += betAmount;
    stats.daily.losses += 1;
    stats.daily.lost += betAmount;
  }
  return stats;
}

function readDaily(stats) {
  const day = dayKey();
  const d = stats && stats.daily;
  if (!d || d.day !== day) return { day, wins: 0, losses: 0, won: 0, lost: 0, plays: 0 };
  return {
    day,
    wins: Number(d.wins) || 0,
    losses: Number(d.losses) || 0,
    won: Number(d.won) || 0,
    lost: Number(d.lost) || 0,
    plays: Number(d.plays) || 0
  };
}

function winRateLine(stats) {
  const d = readDaily(stats);
  const rate = d.plays > 0 ? ((d.wins / d.plays) * 100).toFixed(1) : "0.0";
  return `🎯 𝐖𝐢𝐧 𝐑𝐚𝐭𝐞 𝐓𝐨𝐝𝐚𝐲: ${toBold(rate)}% (${toBold(d.wins)}/${toBold(d.plays)})`;
}

function rankOf(stats) {
  const s = stats || {};
  const plays = (Number(s.wins) || 0) + (Number(s.losses) || 0);
  if (plays >= 1000) return "Legend";
  if (plays >= 500) return "Diamond";
  if (plays >= 250) return "Platinum";
  if (plays >= 100) return "Gold";
  if (plays >= 50) return "Silver";
  if (plays >= 10) return "Bronze";
  return "Rookie";
}

function statsLine(name, stats) {
  const s = stats || {};
  return `📊 | 𝐒𝐭𝐚𝐭𝐬 (${name}): 𝐖𝐢𝐧𝐬 ${Number(s.wins) || 0} | 𝐋𝐨𝐬𝐬𝐞𝐬 ${Number(s.losses) || 0}\n💰 | 𝐓𝐨𝐭𝐚𝐥 𝐖𝐨𝐧: $${formatNumber(Number(s.totalWon) || 0)} | 𝐓𝐨𝐭𝐚𝐥 𝐋𝐨𝐬𝐭: $${formatNumber(Number(s.totalLost) || 0)}`;
}

function statsMessage(name, stats, quota) {
  const s = stats || {};
  const d = readDaily(s);
  const wins = Number(s.wins) || 0;
  const losses = Number(s.losses) || 0;
  const total = wins + losses;
  const profit = d.won - d.lost;
  const rate = d.plays > 0 ? ((d.wins / d.plays) * 100).toFixed(1) : "0.0";
  const used = quota ? Math.min(Number(quota.count) || 0, Number(quota.limit) || 40) : d.plays;
  const limit = quota ? (Number(quota.limit) || 40) : 40;

  return `# 𝐒𝐋𝐎𝐓 𝐑𝐀𝐍𝐊 𝐈𝐍𝐅𝐎
• 𝐑𝐚𝐧𝐤: ${toBold(rankOf(s))}
• 𝐖𝐢𝐧𝐬: ${toBold(wins)}
• 𝐋𝐨𝐬𝐭: ${toBold(losses)}
• 𝐓𝐨𝐭𝐚𝐥 𝐏𝐥𝐚𝐲: ${toBold(total)}

# 𝐉𝐀𝐂𝐊𝐏𝐎𝐓 𝐈𝐍𝐅𝐎
• 𝐌𝐢𝐧𝐢: ${toBold(Number(s.mini) || 0)}
• 𝐌𝐞𝐝𝐢𝐮𝐦: ${toBold(Number(s.medium) || 0)}
• 𝐑𝐚𝐫𝐞: ${toBold(Number(s.rare) || 0)}

# 𝐒𝐋𝐎𝐓 𝐃𝐀𝐈𝐋𝐘 𝐈𝐍𝐅𝐎
• 𝐃𝐚𝐢𝐥𝐲 𝐖𝐢𝐧: ${toBold(d.wins)}
• 𝐃𝐚𝐢𝐥𝐲 𝐥𝐨𝐬𝐭: ${toBold(d.losses)}
• 𝐃𝐚𝐢𝐥𝐲 𝐏𝐫𝐨𝐟𝐢𝐭: ${profit >= 0 ? "+" : "-"}$${toBold(formatNumber(Math.abs(profit)))}
• 𝐃𝐚𝐢𝐥𝐲 𝐖𝐢𝐧 𝐑𝐚𝐭𝐞: ${toBold(rate)}% (${toBold(d.wins)}/${toBold(d.plays)})
• 𝐃𝐚𝐢𝐥𝐲 𝐥𝐢𝐦𝐢𝐭: ${toBold(used)}/${toBold(limit)}

• ${name}`;
}

function parseSmartAmount(str) {
  if (typeof str !== "string") return parseFloat(str);
  const units = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
  const match = str.toLowerCase().replace(/,/g, "").match(/^(\d+(?:\.\d+)?)([kmbt]?)$/);
  if (!match) return parseFloat(str);
  return parseFloat(match[1]) * (units[match[2]] || 1);
}

function formatNumber(num) {
  num = Number(num) || 0;
  if (num >= 1e12) return (num / 1e12).toFixed(2) + "T";
  if (num >= 1e9) return (num / 1e9).toFixed(2) + "B";
  if (num >= 1e6) return (num / 1e6).toFixed(2) + "M";
  if (num >= 1e3) return (num / 1e3).toFixed(2) + "K";
  return num.toLocaleString();
}

// Convert digits/letters to math-bold glyphs so amounts and stats match the
// card-style text (e.g. 40 -> 𝟒𝟎, 2M -> 𝟐𝐌) without touching emoji.
function toBold(value) {
  return Array.from(String(value == null ? "" : value)).map(ch => {
    const code = ch.codePointAt(0);
    if (code >= 48 && code <= 57) return String.fromCodePoint(0x1D7CE + code - 48);
    if (code >= 65 && code <= 90) return String.fromCodePoint(0x1D400 + code - 65);
    if (code >= 97 && code <= 122) return String.fromCodePoint(0x1D41A + code - 97);
    return ch;
  }).join("");
}
