module.exports.config = {
    role: 0,
    countDown: 5,
    category: "Box Chat",
    shortDescription: "List of group administrators",
    longDescription: "List of group administrators",
    guide: "{pn} dsqtv",
    author: "Saan And Mahuya Adhikari",
  
    name: "listadmin",
    version: '1.0.0',
    hasPermssion: 0,
    credits: "Saan and Mahuya Adhikari",
    description: "List of group administrators",
    commandCategory: "Box Chat",
    usages: "dsqtv",
    cooldowns: 5,
    dependencies: []
};

module.exports.onStart = async function({ api, event, args, Users }) {
    /*try {
        var threadInfo = await api.getThreadInfo(args[0]);
    } catch (e) {
        var threadInfo = await api.getThreadInfo(event.threadID);
    }*/
    var threadInfo = await api.getThreadInfo(event.threadID);
    let qtv = threadInfo.adminIDs.length;
    var listad = '';
    var qtv2 = threadInfo.adminIDs;
    var fs = global.nodemodule["fs-extra"];
    dem = 1;
    for (let i = 0; i < qtv2.length; i++) {
        const info = (await api.getUserInfo(qtv2[i].id));
        const name = info[qtv2[i].id].name;
        listad += '' + `${dem++}` + '. ' + name + '\n';
    }

    api.sendMessage(
        { body: `The list of ${qtv} administrators includes:\n${listad}` },
        event.threadID,
        event.messageID
    );
};
