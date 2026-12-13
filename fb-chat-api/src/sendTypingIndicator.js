"use strict";

var utils = require("../utils");
// @NethWs3Dev

module.exports = function (defaultFuncs, api, ctx) {
	return async function sendTypingIndicatorV2(sendTyping, threadID, callback) {
		// Legacy callers pass (threadID, callback). Accept that shape too so
		// a wrong-order call can never publish a garbage typing packet.
		if (typeof threadID === "function" && typeof callback !== "function") {
			callback = threadID;
			threadID = sendTyping;
			sendTyping = true;
		}
		if (threadID == null || String(threadID) === "") {
			const err = new Error("sendTypingIndicator needs a threadID");
			if (typeof callback === "function") { try { callback(err); } catch (e) { /* ignore */ } }
			return;
		}
		if (!ctx.mqttClient || typeof ctx.mqttClient.publish !== "function") {
			// Typing must never break a command just because the socket is
			// (re)connecting. Report through the callback when one was given,
			// otherwise stay silent like the typing controller expects.
			const err = new Error("sendTypingIndicator: MQTT client is not connected");
			if (typeof callback === "function") { try { callback(err); } catch (e) { /* ignore */ } }
			return;
		}
		const wsContent = {
			app_id: 2220391788200892,
			payload: JSON.stringify({
				label: 3,
				payload: JSON.stringify({
					thread_key: threadID.toString(),
					is_group_thread: +(threadID.toString().length >= 16),
					is_typing: +!!sendTyping,
					attribution: 0
				}),
				version: 5849951561777440
			}),
			request_id: 1,
			type: 4
		};
		try {
			await new Promise((resolve, reject) => ctx.mqttClient.publish('/ls_req', JSON.stringify(wsContent), {}, (err, _packet) => err ? reject(err) : resolve()));
		} catch (err) {
			if (typeof callback === "function") { try { callback(err); } catch (e) { /* ignore */ } return; }
			throw err;
		}
		if (typeof callback === "function") { try { callback(null); } catch (e) { /* ignore */ } }
	};
};
