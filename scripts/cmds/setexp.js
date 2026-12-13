module.exports.config = {
    role: 2,
    countDown: 5,
    category: "system",
    shortDescription: "change the expien of yourself or the person being tagged",
    longDescription: "change the expien of yourself or the person being tagged",
    guide: "{pn} setexp [Tag]",
    author: "Saan And Mahuya Adhikari",
  
	name: "setexp",
	version: "0.0.1",
	hasPermssion: 2,
	credits: "Saan and Mahuya Adhikari",
	description: "change the expien of yourself or the person being tagged",
	commandCategory: "system",
	usages: "setexp [Tag]",
	cooldowns: 5,
	info: [
		{
			key: 'Tag',
			prompt: 'Leave blank or tag someone, you can tag more than one person',
			type: 'Document',
			example: '@Priyansh'
		}
	]
};

module.exports.onStart = async function({ api, event, args, Currencies, utils, Users}) {
var mention = ((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : []))[0];
    var prefix = ";"
    var {body} = event;
    var kong = 0;
    			var content = body.slice(prefix.length + 9, body.length);
			var sender = content.slice(0, content.lastIndexOf(" "));
			var expSet = content.substring(content.lastIndexOf(" ") + 1);
    			if (args[0]=='me'){
    			 return api.sendMessage({ body: `Curved bar changes your exp ${expSet} ️🥇` }, event.threadID, async() => {await Currencies.setData(event.senderID, {exp: parseInt(expSet)})}, event.messageID);
			}
			else if(args[0]=="del"){
if (args[1] == 'me'){
			var s = event.senderID;
			const expme =(await Currencies.getData(event.senderID)).exp;
			api.sendMessage({ body: `✅Removed all your exp\nThe number of exp to remove is ${expme}.` }, event.threadID, async() => {await Currencies.setData(event.senderID, {exp: parseInt(kong)})});
		}	
		else if (((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : [])).length == 1) {
var mention = ((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : []));
		const expdel = (await Currencies.getData(mention)).exp;
		api.sendMessage({ body: `✅Removed all exp of ${event.mentions[mention].replace("@", "")}\nThe number of exp to remove is ${expdel}.` }, event.threadID, async() => {await Currencies.setData(mention, {exp: parseInt(kong)})});
		}
		
		else return	api.sendMessage({ body: "wrong syntax" }, event.threadID, event.messageID);
		}
			else if (((Object.keys(event.mentions).length) ? Object.keys(event.mentions) : (event.messageReply && event.messageReply.senderID ? [event.messageReply.senderID] : [])).length == 1) {
			return api.sendMessage({
				body: (`Changed 's exp ${event.mentions[mention].replace("@", "")} to ${expSet}`),
				mentions: [{
					tag: event.mentions[mention].replace("@", ""),
					id: parseInt(mention)
				}]
			}, event.threadID, async () => {await Currencies.setData(mention, {exp: parseInt(expSet)})});
		}
		else if(args[0]=="UID"){
		var id = args[1];
		var cut = args[2];
		let nameeee = (await Users.getData(id)).name
		   return api.sendMessage({ body: `Changed 's exp ${nameeee} to ${cut}` }, event.threadID, async() => {await Currencies.setData(id, {exp: parseInt(cut)})}, event.messageID);

		}
else {
	api.sendMessage({ body: "wrong syntax" }, event.threadID, event.messageID)
	}
}