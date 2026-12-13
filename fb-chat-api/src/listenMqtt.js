"use strict";
// Fixed by @NethWs3Dev
// Chopchop wood from other fca
var utils = require("../utils");
var mqtt = require('mqtt');
var websocket = require('websocket-stream');
var HttpsProxyAgent = require('https-proxy-agent');
const dns = require('dns');
const EventEmitter = require('events');
// Some hosts (Render included) have no usable IPv6 route. Facebook's DNS
// returns AAAA first there, so the socket dies with ENETUNREACH before it ever
// tries IPv4. Force IPv4 in the lookup below instead of changing edge hosts.
function ipv4OnlyLookup(hostname, opts, callback) {
  if (typeof opts === 'function') {
    callback = opts;
    opts = {};
  }
  dns.lookup(hostname, Object.assign({}, opts, { family: 4, all: false }), callback);
}
var identity = () => {};
var form = {};
var getSeqID = () => {};
var topics = [
	"/legacy_web",
	"/webrtc",
	"/rtc_multi",
	"/onevc",
	"/br_sr", //Notification
	//Need to publish /br_sr right after this
	"/sr_res",
	"/t_ms",
	"/thread_typing",
	"/orca_typing_notifications",
	"/notify_disconnect",
	//Need to publish /messenger_sync_create_queue right after this
	"/orca_presence",
	//Will receive /sr_res right here.
	"/inbox",
	"/mercury",
	"/messaging_events",
	"/orca_message_notifications",
	"/pp",
	"/webrtc_response",
];

function listenMqtt(defaultFuncs, api, ctx, globalCallback) {
  //Don't really know what this does but I think it's for the active state?
  //TODO: Move to ctx when implemented
  var chatOn = ctx.globalOptions.online;
  var foreground = false;
  // Only ONE MQTT client may exist per session. Since mqtt.js auto-reconnects
  // (Sakura parity), an abandoned client would keep reconnecting forever in
  // the background, so Facebook would see two live sockets for the same
  // session and close one after a few minutes ("socket closed without an
  // error" 4-5 min after every login on 2026-12-07). Mark it abandoned (its
  // handlers check the flag on the client object itself) and end it before
  // creating the replacement.
  if (ctx.mqttClient) {
    const previous = ctx.mqttClient;
    ctx.mqttClient = null;
    try { previous.__aliyaAbandoned = true; } catch (_e) { /* frozen object */ }
    try { previous.end(true); } catch (_e) { /* already closed */ }
  }
  // Sakura parity: a fresh sid/GUID for every new socket (the previous client
  // was already ended above, so the two never overlap). SakuraBot_V2 runs for
  // days with exactly this identity rotation; reusing one sid across
  // recreations was never proven and diverged from that reference.
  const sessionID = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER) + 1;
  const GUID = utils.getGUID();
  const username = {
    u: ctx.userID,
    s: sessionID,
    chat_on: chatOn,
    fg: foreground,
    d: GUID,
    ct: 'websocket',
    aid: '219994525426954',
    aids: null,
    mqtt_sid: '',
    cp: 3,
    ecp: 10,
    st: [],
    pm: [],
    dc: '',
    no_auto_fg: true,
    gas: null,
    pack: [],
    a: ctx.globalOptions.userAgent,
    p: null,
    aids: null,
    php_override: ""
  };
  const cookies = ctx.jar.getCookies('https://www.facebook.com').join('; ');
  // Use the endpoint exactly as Facebook issued it at login (same host and
  // region). Rotating hosts per recreation made every reconnect look like a
  // brand-new device and encouraged FB resets. The IPv4-only lookup below
  // already handles the Render AAAA issue without changing the edge host.
  // The URL sid must match the session id in the MQTT username (`s`):
  // Sakura always appends sid=<sessionID> for exactly this reason. Keeping
  // an embedded sid from the login page while the username carried another
  // id made Facebook accept the connect, emit READY, then close the sync
  // socket almost immediately ("Connection closed unexpectedly" right after
  // login, then CONNACK "Server unavailable" on the retry).
  let host;
  if (ctx.mqttEndpoint) {
    const endpoint = new URL(ctx.mqttEndpoint);
    endpoint.searchParams.set('sid', String(sessionID));
    host = endpoint.toString();
  } else if (ctx.region) {
    host = `wss://edge-chat.facebook.com/chat?region=${ctx.region.toLowerCase()}&sid=${sessionID}`;
  } else {
    host = `wss://edge-chat.facebook.com/chat?sid=${sessionID}`;
  }
  const options = {
    clientId: 'mqttwsclient',
    protocolId: 'MQIsdp',
    protocolVersion: 3,
    username: JSON.stringify(username),
    clean: true,
    wsOptions: {
      headers: {
        Cookie: cookies,
        Origin: 'https://www.facebook.com',
        Referer: 'https://www.facebook.com/',
        "User-Agent": username.a,
        Host: new URL(host).hostname,
      },
      origin: 'https://www.facebook.com',
      protocolVersion: 13,
      binaryType: 'arraybuffer',
      // Render's IPv6 route to Facebook is unreachable. Force IPv4 at DNS
      // level as well as via family, so Node never tries the AAAA record.
      family: 4,
      lookup: ipv4OnlyLookup,
    },
    keepalive: 10,
    reschedulePings: true,
    connectTimeout: 10 * 1000,
    // Sakura-proven resume: mqtt.js reconnects the SAME client (same
    // clientId, sync token kept) after a clean server-side close, which
    // Facebook closes idle sync sockets with every few minutes. Resuming
    // needs no GraphQL lookup, so it cannot hit a 1357001 block. A real
    // CONNACK refusal still goes through the 'error' handler below, which
    // ends this client at once — so the 1s period never becomes a
    // hammering loop; the bot's own backoff owns refused reconnects.
    reconnectPeriod: 1000,
  };
  if (typeof ctx.globalOptions.proxy != "undefined") {
    var agent = new HttpsProxyAgent(ctx.globalOptions.proxy);
    options.wsOptions.agent = agent;
  }
  ctx.mqttClient = new mqtt.Client(_ => websocket(host, options.wsOptions), options);
  var mqttClient = ctx.mqttClient;

  // Some accounts never receive a /t_ms delta until somebody messages the bot.
  // Emit READY on the MQTT connection itself, otherwise the login watchdog
  // kills a perfectly healthy bot after MQTT_FIRST_TIMEOUT_MS (3 minutes).
  let readyEmitted = false;
  let rTimeout = null;
  // Set only right before our own scheduled mqttClient.end(). The error that
  // end() emits belongs to the old socket and must not be reported as a
  // listener failure (that used to arm the login watchdog for 5 minutes).
  let reconnecting = false;
  function emitReady() {
    if (readyEmitted) return;
    readyEmitted = true;
    if (!ctx.globalOptions.emitReady) return;
    try {
      globalCallback(null, { type: "ready", error: null });
    }
    catch (err) {
      utils.error("listenMqtt ready", err);
    }
  }

  function stopListening(force = false, done) {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (typeof done === "function") {
        try { done(); }
        catch (e) { utils.error("listenMqtt stopListening callback", e); }
      }
    };
    if (rTimeout) {
      clearTimeout(rTimeout);
      rTimeout = null;
    }
    if (transportTimer) {
      clearTimeout(transportTimer);
      transportTimer = null;
    }
    if (tmsTimer) {
      clearTimeout(tmsTimer);
      tmsTimer = null;
    }
    // Already stopping/stopped: never call end() twice on the same socket,
    // but still tell the caller that it is safe to continue.
    if (reconnecting) return finish();
    // Mark this as a controlled close so end() cannot re-enter the error path.
    reconnecting = true;
    const client = mqttClient;
    if (!client) return finish();
    // A half-dead WebSocket can take a long time to acknowledge end(). The
    // caller (listener retry) must not start a second socket next to it,
    // because Facebook resets the replacement when two sessions overlap.
    const guard = setTimeout(finish, 5000);
    if (typeof guard.unref === "function") guard.unref();
    try {
      client.unsubscribe("/webrtc");
      client.unsubscribe("/rtc_multi");
      client.unsubscribe("/onevc");
      client.publish("/browser_close", "{}");
      client.end(force, function(...data) {
        // A new listener may have replaced this client already. Only clear
        // the shared handle when it still belongs to the socket we stopped.
        if (ctx.mqttClient === client) ctx.mqttClient = null;
        if (mqttClient === client) mqttClient = null;
        clearTimeout(guard);
        finish();
      });
    }
    catch (e) {
      clearTimeout(guard);
      finish();
    }
  }
  // Expose a real stop function so the bot replaces a listener instead of
  // stacking a second one on top of the old socket.
  ctx.stopListenMqtt = stopListening;
  // A socket can die in two ways: with an 'error' event, or with a clean
  // 'close' that never reports an error. With reconnectPeriod = 0 both leave
  // the bot with no listener, and a close-only death used to leave the process
  // looking online forever (it received nothing and never retried).
  let failureReported = false;
  // Transport-level grace reconnect: a transient network drop (ECONNRESET,
  // timeout, clean server close) is retried on this same socket with a
  // short escalating delay first. Only when those attempts are exhausted
  // (or Facebook actively refuses the session) does the failure go to the
  // bot, whose own persisted backoff then owns the reconnect. This keeps
  // brief blips from becoming full listener recreations + sync lookups.
  let transportTimer = null;
  let tmsTimer = null;
  let tmsSeen = false;
  // Clean-close resume (Sakura parity): mqtt.js reconnects this same client
  // after reconnectPeriod. Give it a grace window to resume its queue with
  // the kept sync token — no GraphQL lookup, so no 1357001 knock. Only when
  // the socket does not come back within 30s do we report the failure and
  // let the bot recreate the listener with a fresh sequence id. 30s covers
  // roughly three connect attempts (connectTimeout is 10s), so a transient
  // ETIMEDOUT/ENETUNREACH blip on Render does not force a recreation. A
  // CONNACK refusal during the resume arrives as an 'error' event instead,
  // which ends the client immediately (see the error handler), so this
  // grace window can never become a 1-second hammer loop.
  let connectCount = 0;
  function scheduleCloseGrace(message) {
    if (mqttClient && mqttClient.__aliyaAbandoned) return;
    if (transportTimer) clearTimeout(transportTimer);
    transportTimer = setTimeout(() => {
      transportTimer = null;
      if (reconnecting || failureReported) return;
      if (mqttClient && mqttClient.__aliyaAbandoned) return;
      utils.warn("MQTT socket did not resume within 30s; requesting a fresh listener.");
      reportFailure(message);
      try { stopListening(true); }
      catch (e) { utils.error("listenMqtt stopListening", e); }
    }, 30000);
    if (typeof transportTimer.unref === "function") transportTimer.unref();
  }
  function reportFailure(message) {
    if (failureReported || reconnecting) return;
    failureReported = true;
    ctx.__aliyaMqttFailures = Number(ctx.__aliyaMqttFailures || 0) + 1;
    try {
      if (typeof globalCallback === "function")
        globalCallback({ type: "stop_listen", error: message }, null);
    }
    catch (e) { utils.error("listenMqtt callback", e); }
  }

  mqttClient.on('error', function(err) {
    // A replaced client must never report anything to the bot.
    if (mqttClient && mqttClient.__aliyaAbandoned) return;
    // Controlled reconnect: this socket is already being replaced.
    if (reconnecting) return;
    utils.warn("MQTT socket error: " + (err && (err.message || err.code) || err));
    failureReported = true;
    ctx.__aliyaMqttFailures = Number(ctx.__aliyaMqttFailures || 0) + 1;
    const afterStop = () => {
      if (ctx.globalOptions.autoReconnect) {
        try { getSeqID(); }
        catch (e) { utils.error("listenMqtt getSeqID", e); }
      } else {
        try { globalCallback({ type: "stop_listen", error: String((err && (err.message || err.code)) || "Connection refused: Server unavailable") }, null); }
        catch (e) { utils.error("listenMqtt callback", e); }
      }
    };
    // Wait for end() to finish before opening the replacement. Starting the
    // new socket while the old one is still closing makes Facebook reset the
    // replacement and answer the next CONNACK with "Server unavailable".
    try { stopListening(true, afterStop); }
    catch (e) {
      utils.error("listenMqtt stopListening", e);
      afterStop();
    }
    // Never call ws3.relogin() here. A Facebook socket drop is not a failed
    // login; a full relogin reuses the same cookies, gets rejected and can
    // destroy the session. The bot's own backoff handles the reconnect.
    return;
  });

  mqttClient.on('connect', () => {
    connectCount++;
    if (transportTimer) {
      clearTimeout(transportTimer);
      transportTimer = null;
    }
    topics.forEach(topicsub => mqttClient.subscribe(topicsub));
    var topic;
    var queue = {
      sync_api_version: 10,
      max_deltas_able_to_process: 1000,
      delta_batch_size: 500,
      encoding: "JSON",
      entity_fbid: ctx.userID,
    };

    if (ctx.syncToken) {
      topic = "/messenger_sync_get_diffs";
      queue.last_seq_id = ctx.lastSeqId;
      queue.sync_token = ctx.syncToken;
    } else {
      topic = "/messenger_sync_create_queue";
      queue.initial_titan_sequence_id = ctx.lastSeqId;
      queue.device_params = null;
    }
    mqttClient.publish(topic, JSON.stringify(queue), { qos: 1, retain: false });
    mqttClient.publish("/foreground_state", JSON.stringify({ foreground: chatOn }), { qos: 1 });
    mqttClient.publish("/set_client_settings", JSON.stringify({ make_user_available_when_in_foreground: true }), { qos: 1 });
    // Sakura semantics: READY fires only once Facebook answers the queue
    // publish with /t_ms (ctx.tmsWait below), not on the bare TCP connect.
    // A connect without a queue answer is a half-open zombie, and the 12s
    // first-connect timeout under it reports the failure to the bot.
    // A connect is not a working sync queue. If Facebook accepts the socket
    // but never answers the create_queue publish with /t_ms, the listener is
    // a silent half-open zombie (Sakura recreates it after 3s for the same
    // reason). Ask the bot for a fresh listener with a fresh sequence id.
    // Only the FIRST connect of this listener gets the timeout: a resumed
    // socket reuses the kept sync token and Facebook may not answer with a
    // fresh /t_ms when nothing changed, so killing resumed sockets at 12s
    // (Sakura has no such timer) would recreate healthy listeners forever.
    tmsSeen = false;
    if (tmsTimer) clearTimeout(tmsTimer);
    if (connectCount === 1) {
      tmsTimer = setTimeout(() => {
        tmsTimer = null;
        if (tmsSeen || reconnecting || failureReported) return;
        utils.warn("MQTT sync timeout: no /t_ms queue answer within 12s; requesting a fresh listener.");
        reportFailure("MQTT sync timeout");
        try { stopListening(true); }
        catch (e) { utils.error("listenMqtt stopListening", e); }
      }, 12000);
      if (typeof tmsTimer.unref === "function") tmsTimer.unref();
    }
    // Old code closed this socket and opened a brand-new MQTT connection every
    // 3 seconds. Facebook treats that as session abuse (CONNACK "Server
    // unavailable", then "blocked login"). One long-lived socket is enough;
    // drops are handled by the bot's backoff in bot/login/login.js.
    rTimeout = null;
    ctx.tmsWait = () => {
      if (rTimeout) {
        clearTimeout(rTimeout);
        rTimeout = null;
      }
      emitReady();
      delete ctx.tmsWait;
    };
  });

  mqttClient.on('message', (topic, message, _packet) => {
    try {
      var jsonMessage = JSON.parse(message);
    } catch (ex) {
      return utils.error("listenMqtt", ex);
    }
    if (topic === "/t_ms") {
      // A /t_ms answer means the queue was created, so the sequence id we
      // started from is valid. Reset the stale-id counter.
      tmsSeen = true;
      if (tmsTimer) {
        clearTimeout(tmsTimer);
        tmsTimer = null;
      }
      ctx.__aliyaMqttFailures = 0;
      if (ctx.tmsWait && typeof ctx.tmsWait == "function") ctx.tmsWait();
      if (jsonMessage.firstDeltaSeqId && jsonMessage.syncToken) {
        ctx.lastSeqId = jsonMessage.firstDeltaSeqId;
        ctx.syncToken = jsonMessage.syncToken;
      }
      if (jsonMessage.lastIssuedSeqId) ctx.lastSeqId = parseInt(jsonMessage.lastIssuedSeqId);
      //If it contains more than 1 delta. One malformed delta must not abort
      // the rest of the batch or escape the mqtt handler as an uncaught
      // exception: log it, drop that delta, keep processing the others.
      for (var i in jsonMessage.deltas) {
        var delta = jsonMessage.deltas[i];
        try {
          parseDelta(defaultFuncs, api, ctx, globalCallback, { "delta": delta });
        } catch (e) {
          utils.error("listenMqtt parseDelta", e);
        }
      }
    } else if (topic === "/thread_typing" || topic === "/orca_typing_notifications") {
      var typ = {
        type: "typ",
        isTyping: !!jsonMessage.state,
        from: jsonMessage.sender_fbid != null ? jsonMessage.sender_fbid.toString() : "",
        threadID: utils.formatID(String(jsonMessage.thread != null ? jsonMessage.thread : (jsonMessage.sender_fbid != null ? jsonMessage.sender_fbid : "")))
      };
      (function() { globalCallback(null, typ); })();
    } else if (topic === "/orca_presence") {
      if (!ctx.globalOptions.updatePresence) {
        for (var i in jsonMessage.list) {
          var data = jsonMessage.list[i];
          var userID = data["u"];
          var presence = {
            type: "presence",
            userID: userID != null ? userID.toString() : "",
            //Convert to ms
            timestamp: data["l"] * 1000,
            statuses: data["p"]
          };
          (function() { globalCallback(null, presence); })();
        }
      }
    }
  });
  mqttClient.on('close', () => {
    // Controlled stop (stopListening/end), already reported by 'error', or a
    // client replaced by a newer listener.
    if (reconnecting || failureReported) return;
    if (mqttClient && mqttClient.__aliyaAbandoned) return;
    // Clean server-side close (Facebook closes idle sync sockets every few
    // minutes): mqtt.js reconnects this same client after reconnectPeriod
    // and resumes the queue with the kept sync token — no GraphQL lookup,
    // so no 1357001 knock. Give it 20s (scheduleCloseGrace); only a socket
    // that never comes back is reported to the bot for a fresh listener.
    utils.warn("MQTT socket closed without an error; resuming the same session.");
    scheduleCloseGrace("Connection closed unexpectedly");
  });
  mqttClient.on('disconnect', () => {
    // Broker-sent DISCONNECT is also a silent stop: same resume grace.
    if (reconnecting || failureReported) return;
    if (mqttClient && mqttClient.__aliyaAbandoned) return;
    utils.warn("MQTT broker sent DISCONNECT; resuming the same session.");
    scheduleCloseGrace("Connection closed unexpectedly");
  });
}

function parseDelta(defaultFuncs, api, ctx, globalCallback, v) {
  if (v.delta.class == "NewMessage") {
    //Not tested for pages
    if (ctx.globalOptions.pageID && ctx.globalOptions.pageID != v.queue) return;
    (function resolveAttachmentUrl(i) {
      if (v.delta.attachments && (i == v.delta.attachments.length)) {
        var fmtMsg;
        try {
          fmtMsg = utils.formatDeltaMessage(v);
        } catch (err) {
          return globalCallback({
            error: "Problem parsing message object. Please open an issue at https://github.com/Schmavery/facebook-chat-api/issues.",
            detail: err,
            res: v,
            type: "parse_error"
          });
        }
        if (!fmtMsg) return;
        if (ctx.globalOptions.autoMarkDelivery) markDelivery(ctx, api, fmtMsg.threadID, fmtMsg.messageID);

        return !ctx.globalOptions.selfListen && fmtMsg.senderID === ctx.userID ? undefined : (function() { globalCallback(null, fmtMsg); })();
      } else {
        if (v.delta.attachments && v.delta.attachments[i] && v.delta.attachments[i].mercury && (v.delta.attachments[i].mercury.attach_type == "photo")) {
          api.resolvePhotoUrl(v.delta.attachments[i].fbid, (err, url) => {
            if (!err) v.delta.attachments[i].mercury.metadata.url = url;
            return resolveAttachmentUrl(i + 1);
          });
        } else return resolveAttachmentUrl(i + 1);
      }
    })(0);
  }

  if (v.delta.class == "ClientPayload") {
    var clientPayload;
    try {
      clientPayload = utils.decodeClientPayload(v.delta.payload);
    } catch (e) {
      // A malformed payload must drop this delta only, not the listener.
      return utils.error("listenMqtt ClientPayload", e);
    }
    if (clientPayload && clientPayload.deltas) {
      for (var i in clientPayload.deltas) {
        var delta = clientPayload.deltas[i];
        if (delta.deltaMessageReaction && !!ctx.globalOptions.listenEvents) {
          (function() {
            globalCallback(null, {
              type: "message_reaction",
              threadID: (delta.deltaMessageReaction.threadKey.threadFbId ? delta.deltaMessageReaction.threadKey.threadFbId : delta.deltaMessageReaction.threadKey.otherUserFbId).toString(),
              messageID: delta.deltaMessageReaction.messageId,
              reaction: delta.deltaMessageReaction.reaction,
              senderID: delta.deltaMessageReaction.senderId.toString(),
              userID: delta.deltaMessageReaction.userId.toString()
            });
          })();
        } else if (delta.deltaRecallMessageData && !!ctx.globalOptions.listenEvents) {
          (function() {
            globalCallback(null, {
              type: "message_unsend",
              threadID: (delta.deltaRecallMessageData.threadKey.threadFbId ? delta.deltaRecallMessageData.threadKey.threadFbId : delta.deltaRecallMessageData.threadKey.otherUserFbId).toString(),
              messageID: delta.deltaRecallMessageData.messageID,
              senderID: delta.deltaRecallMessageData.senderID.toString(),
              deletionTimestamp: delta.deltaRecallMessageData.deletionTimestamp,
              timestamp: delta.deltaRecallMessageData.timestamp
            });
          })();
        } else if (delta.deltaMessageReply) {
          //Mention block - #1
          var mdata =
            delta.deltaMessageReply.message === undefined ? [] :
            delta.deltaMessageReply.message.data === undefined ? [] :
            delta.deltaMessageReply.message.data.prng === undefined ? [] :
            JSON.parse(delta.deltaMessageReply.message.data.prng);
          var m_id = mdata.map(u => u.i);
          var m_offset = mdata.map(u => u.o);
          var m_length = mdata.map(u => u.l);
          var mentions = {};
          for (var i = 0; i < m_id.length; i++) mentions[m_id[i]] = (delta.deltaMessageReply.message.body || "").substring(m_offset[i], m_offset[i] + m_length[i]);
          //Mention block - 1#
          var callbackToReturn = {
            type: "message_reply",
            threadID: (delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId ? delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId : delta.deltaMessageReply.message.messageMetadata.threadKey.otherUserFbId).toString(),
            messageID: delta.deltaMessageReply.message.messageMetadata.messageId,
            senderID: delta.deltaMessageReply.message.messageMetadata.actorFbId.toString(),
            attachments: (delta.deltaMessageReply.message.attachments || []).map(function(att) {
              var mercury = {};
              try { mercury = att.mercuryJSON ? JSON.parse(att.mercuryJSON) : {}; } catch (e) { mercury = {}; }
              Object.assign(att, mercury);
              return att;
            }).map(att => {
              var x;
              try {
                x = utils._formatAttachment(att);
              } catch (ex) {
                x = att;
                x.error = ex;
                x.type = "unknown";
              }
              return x;
            }),
            args: (delta.deltaMessageReply.message.body || "").trim().split(/\s+/),
            body: (delta.deltaMessageReply.message.body || ""),
            isGroup: !!delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId,
            mentions,
            timestamp: delta.deltaMessageReply.message.messageMetadata.timestamp,
            participantIDs: (delta.deltaMessageReply.message.participants || []).map(e => e.toString())
          };

          if (delta.deltaMessageReply.repliedToMessage) {
            //Mention block - #2
            mdata =
              delta.deltaMessageReply.repliedToMessage === undefined ? [] :
              delta.deltaMessageReply.repliedToMessage.data === undefined ? [] :
              delta.deltaMessageReply.repliedToMessage.data.prng === undefined ? [] :
              JSON.parse(delta.deltaMessageReply.repliedToMessage.data.prng);
            m_id = mdata.map(u => u.i);
            m_offset = mdata.map(u => u.o);
            m_length = mdata.map(u => u.l);

            var rmentions = {};

            for (var i = 0; i < m_id.length; i++) rmentions[m_id[i]] = (delta.deltaMessageReply.repliedToMessage.body || "").substring(m_offset[i], m_offset[i] + m_length[i]);
            //Mention block - 2#
            callbackToReturn.messageReply = {
              threadID: (delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId ? delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId : delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.otherUserFbId).toString(),
              messageID: delta.deltaMessageReply.repliedToMessage.messageMetadata.messageId,
              senderID: delta.deltaMessageReply.repliedToMessage.messageMetadata.actorFbId.toString(),
              attachments: (delta.deltaMessageReply.repliedToMessage.attachments || []).map(function(att) {
                var mercury = {};
                try { mercury = att.mercuryJSON ? JSON.parse(att.mercuryJSON) : {}; } catch (e) { mercury = {}; }
                Object.assign(att, mercury);
                return att;
              }).map(att => {
                var x;
                try {
                  x = utils._formatAttachment(att);
                } catch (ex) {
                  x = att;
                  x.error = ex;
                  x.type = "unknown";
                }
                return x;
              }),
              args: (delta.deltaMessageReply.repliedToMessage.body || "").trim().split(/\s+/),
              body: delta.deltaMessageReply.repliedToMessage.body || "",
              isGroup: !!delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId,
              mentions: rmentions,
              timestamp: delta.deltaMessageReply.repliedToMessage.messageMetadata.timestamp,
              participantIDs: (delta.deltaMessageReply.repliedToMessage.participants || []).map(e => e.toString())
            };
          } else if (delta.deltaMessageReply.replyToMessageId) {
            return defaultFuncs
              .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, {
                "av": ctx.globalOptions.pageID,
                "queries": JSON.stringify({
                  "o0": {
                    //Using the same doc_id as forcedFetch
                    "doc_id": "2848441488556444",
                    "query_params": {
                      "thread_and_message_id": {
                        "thread_id": callbackToReturn.threadID,
                        "message_id": delta.deltaMessageReply.replyToMessageId.id,
                      }
                    }
                  }
                })
              })
              .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
              .then((resData) => {
                if (resData[resData.length - 1].error_results > 0) {
                  const errorL = resData[0].o0.errors;
                  throw errorL;
                }
                if (resData[resData.length - 1].successful_results === 0) throw { error: "forcedFetch: there was no successful_results", res: resData };
                var fetchData = resData[0].o0.data.message;
                var mobj = {};
                for (var n in fetchData.message.ranges) mobj[fetchData.message.ranges[n].entity.id] = (fetchData.message.text || "").substr(fetchData.message.ranges[n].offset, fetchData.message.ranges[n].length);

                callbackToReturn.messageReply = {
                  threadID: callbackToReturn.threadID,
                  messageID: fetchData.message_id,
                  senderID: fetchData.message_sender.id.toString(),
                  attachments: fetchData.message.blob_attachment.map(att => {
                    var x;
                    try {
                      x = utils._formatAttachment({ blob_attachment: att });
                    } catch (ex) {
                      x = att;
                      x.error = ex;
                      x.type = "unknown";
                    }
                    return x;
                  }),
                  args: (fetchData.message.text || "").trim().split(/\s+/) || [],
                  body: fetchData.message.text || "",
                  isGroup: callbackToReturn.isGroup,
                  mentions: mobj,
                  timestamp: parseInt(fetchData.timestamp_precise),
                };
              })
              .catch(err => utils.error("forcedFetch", err))
              .finally(() => {
                if (ctx.globalOptions.autoMarkDelivery) markDelivery(ctx, api, callbackToReturn.threadID, callbackToReturn.messageID);
                !ctx.globalOptions.selfListen && callbackToReturn.senderID === ctx.userID ? undefined : (function() { globalCallback(null, callbackToReturn); })();
              });
          } else callbackToReturn.delta = delta;
          if (ctx.globalOptions.autoMarkDelivery) markDelivery(ctx, api, callbackToReturn.threadID, callbackToReturn.messageID);
          return !ctx.globalOptions.selfListen && callbackToReturn.senderID === ctx.userID ? undefined : (function() { globalCallback(null, callbackToReturn); })();
        }
      }
      return;
    }
  }

  if (v.delta.class !== "NewMessage" && !ctx.globalOptions.listenEvents) return;
  switch (v.delta.class) {
    case "ReadReceipt":
      var fmtMsg;
      try {
        fmtMsg = utils.formatDeltaReadReceipt(v.delta);
      } catch (err) {
        return globalCallback({
          error: "Problem parsing message object. Please open an issue at https://github.com/Schmavery/facebook-chat-api/issues.",
          detail: err,
          res: v.delta,
          type: "parse_error"
        });
      }
      return (function() { globalCallback(null, fmtMsg); })();
    case "AdminTextMessage":
      switch (v.delta.type) {
        case "change_thread_theme":
        case "change_thread_nickname":
        case "change_thread_admins":
        case "change_thread_approval_mode":
        case "joinable_group_link_mode_change":
        case "rtc_call_log":
        case "group_poll":
        case "update_vote":
        case "magic_words":
        case "messenger_call_log":
        case "participant_joined_group_call":
          var fmtMsg;
          try {
            fmtMsg = utils.formatDeltaEvent(v.delta);
          } catch (err) {
            return globalCallback({
              error: "Problem parsing message object. Please open an issue at https://github.com/Schmavery/facebook-chat-api/issues.",
              detail: err,
              res: v.delta,
              type: "parse_error"
            });
          }
          return (function() { globalCallback(null, fmtMsg); })();
        default:
          return;
      }
      break;
      //For group images
    case "ForcedFetch":
      if (!v.delta.threadKey) return;
      var mid = v.delta.messageId;
      var tid = v.delta.threadKey.threadFbId;
      if (mid && tid) {
        const form = {
          "av": ctx.globalOptions.pageID,
          "queries": JSON.stringify({
            "o0": {
              //This doc_id is valid as of March 25, 2020
              "doc_id": "2848441488556444",
              "query_params": {
                "thread_and_message_id": {
                  "thread_id": tid.toString(),
                  "message_id": mid,
                }
              }
            }
          })
        };

        defaultFuncs
          .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, form)
          .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
          .then((resData) => {
            if (resData[resData.length - 1].error_results > 0) {
              const errorL = resData[0].o0.errors;
              throw errorL;
            }

            if (resData[resData.length - 1].successful_results === 0) throw { error: "forcedFetch: there was no successful_results", res: resData };

            var fetchData = resData[0].o0.data.message;

            if (utils.getType(fetchData) == "Object") {
              utils.log("forcedFetch", fetchData);
              switch (fetchData.__typename) {
                case "ThreadImageMessage":
                  (!ctx.globalOptions.selfListen &&
                    fetchData.message_sender.id.toString() === ctx.userID) ||
                  !ctx.loggedIn ?
                    undefined :
                    (function() {
                      globalCallback(null, {
                        type: "change_thread_image",
                        threadID: utils.formatID(tid.toString()),
                        snippet: fetchData.snippet,
                        timestamp: fetchData.timestamp_precise,
                        author: fetchData.message_sender.id,
                        image: {
                          attachmentID: fetchData.image_with_metadata && fetchData.image_with_metadata.legacy_attachment_id,
                          width: fetchData.image_with_metadata && fetchData.image_with_metadata.original_dimensions.x,
                          height: fetchData.image_with_metadata && fetchData.image_with_metadata.original_dimensions.y,
                          url: fetchData.image_with_metadata && fetchData.image_with_metadata.preview.uri
                        }
                      });
                    })();
                  break;
                case "UserMessage":
                  utils.log("ff-Return", {
                    type: "message",
                    senderID: utils.formatID(fetchData.message_sender.id),
                    body: fetchData.message.text || "",
                    threadID: utils.formatID(tid.toString()),
                    messageID: fetchData.message_id,
                    attachments: [{
                      type: "share",
                      ID: fetchData.extensible_attachment.legacy_attachment_id,
                      url: fetchData.extensible_attachment.story_attachment.url,

                      title: fetchData.extensible_attachment.story_attachment.title_with_entities.text,
                      description: fetchData.extensible_attachment.story_attachment.description.text,
                      source: fetchData.extensible_attachment.story_attachment.source,

                      image: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).uri,
                      width: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).width,
                      height: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).height,
                      playable: (fetchData.extensible_attachment.story_attachment.media || {}).is_playable || false,
                      duration: (fetchData.extensible_attachment.story_attachment.media || {}).playable_duration_in_ms || 0,

                      subattachments: fetchData.extensible_attachment.subattachments,
                      properties: fetchData.extensible_attachment.story_attachment.properties,
										}],
                    mentions: {},
                    timestamp: parseInt(fetchData.timestamp_precise),
                    isGroup: (fetchData.message_sender.id != tid.toString())
                  });
                  globalCallback(null, {
                    type: "message",
                    senderID: utils.formatID(fetchData.message_sender.id),
                    body: fetchData.message.text || "",
                    threadID: utils.formatID(tid.toString()),
                    messageID: fetchData.message_id,
                    attachments: [{
                      type: "share",
                      ID: fetchData.extensible_attachment.legacy_attachment_id,
                      url: fetchData.extensible_attachment.story_attachment.url,

                      title: fetchData.extensible_attachment.story_attachment.title_with_entities.text,
                      description: fetchData.extensible_attachment.story_attachment.description.text,
                      source: fetchData.extensible_attachment.story_attachment.source,

                      image: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).uri,
                      width: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).width,
                      height: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).height,
                      playable: (fetchData.extensible_attachment.story_attachment.media || {}).is_playable || false,
                      duration: (fetchData.extensible_attachment.story_attachment.media || {}).playable_duration_in_ms || 0,

                      subattachments: fetchData.extensible_attachment.subattachments,
                      properties: fetchData.extensible_attachment.story_attachment.properties,
										}],
                    mentions: {},
                    timestamp: parseInt(fetchData.timestamp_precise),
                    isGroup: (fetchData.message_sender.id != tid.toString())
                  });
              }
            } else utils.error("forcedFetch", fetchData);
          })
          .catch((err) => utils.error("forcedFetch", err));
      }
      break;
    case "ThreadName":
    case "ParticipantsAddedToGroupThread":
    case "ParticipantLeftGroupThread":
      var formattedEvent;
      try {
        formattedEvent = utils.formatDeltaEvent(v.delta);
      } catch (err) {
        return globalCallback({
          error: "Problem parsing message object. Please open an issue at https://github.com/Schmavery/facebook-chat-api/issues.",
          detail: err,
          res: v.delta,
          type: "parse_error"
        });
      }
      return (!ctx.globalOptions.selfListen && formattedEvent.author.toString() === ctx.userID) || !ctx.loggedIn ? undefined : (function() { globalCallback(null, formattedEvent); })();
  }
}

function markDelivery(ctx, api, threadID, messageID) {
  if (threadID && messageID) {
    api.markAsDelivered(threadID, messageID, (err) => {
      if (err) utils.error("markAsDelivered", err);
      else {
        if (ctx.globalOptions.autoMarkRead) {
          api.markAsRead(threadID, (err) => {
            if (err) utils.error("markAsDelivered", err);
          });
        }
      }
    });
  }
}

module.exports = function(defaultFuncs, api, ctx) {
  var globalCallback = identity;
  getSeqID = function getSeqID() {
    ctx.t_mqttCalled = false;
    defaultFuncs
      .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, form)
      .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
      .then((resData) => {
        if (utils.getType(resData) != "Array")
          throw { error: "Not logged in", res: resData };
        if (resData[resData.length - 1].error_results > 0) {
          const errorL = resData[0].o0.errors;
          throw errorL;
        }
        if (resData[resData.length - 1].successful_results === 0) throw { error: "getSeqId: there was no successful_results", res: resData };
        if (resData[0].o0.data.viewer.message_threads.sync_sequence_id) {
          ctx.lastSeqId = resData[0].o0.data.viewer.message_threads.sync_sequence_id;
          listenMqtt(defaultFuncs, api, ctx, globalCallback);
        } else throw { error: "getSeqId: no sync_sequence_id found.", res: resData };
      })
      .catch((err) => {
        // 1357001 is "blocked from SENDING", not a dead session. The sync
        // sequence lookup posts to /api/graphqlbatch/, so a send-restricted
        // account fails it. Park the listener for the shared block pause
        // below instead of connecting with a stale sequence id.
        const sendBlocked = err && (err.code === 1357001 || err.isSendBlock);
        if (sendBlocked) {
          // Park the listener instead of connecting with the last known
          // sequence id. Logs on 2026-12-07 (16:19, 17:09 and 17:15) show
          // the stale connect always died with CONNACK "Connection
          // refused" while the GraphQL lookup was blocked, and each such
          // knock risks extending Facebook's block. The bot's
          // facebook-blocked handler waits out the shared pause and
          // retries later with a fresh sequence id. (An already-open
          // socket is unaffected: this path only runs when a listener is
          // being (re)created.) The error text must say "temporarily
          // blocked" (not 1357001) so the bot schedules that retry
          // instead of keeping a dead listener "online".
          utils.warn("getSeqID: Facebook blocked the sync lookup (1357001); parking the listener until the block lifts (no stale connect).");
          return globalCallback({ type: "facebook-blocked", error: "Facebook temporarily blocked" });
        }
        if (utils.getType(err) == "Object" && err.error === "Not logged in") {
          ctx.loggedIn = false;
        }
        // A 1357001 "blocked login" only affects the GraphQL lookup. Park
        // the listener for the shared pause (same reasoning as the
        // sendBlocked branch above) instead of connecting with a stale
        // sequence id that Facebook refuses while blocked.
        const text = String(err && (err.message || err.error) || err);
        if (ctx.lastSeqId && /1357001|blocked login|temporarily blocked/i.test(text)) {
          utils.warn("getSeqID: GraphQL blocked; parking the listener until the block lifts.");
          return globalCallback({ type: "facebook-blocked", error: "Facebook temporarily blocked" });
        }
        return globalCallback(err);
      });
  };

  return async (callback) => {
    var msgEmitter = new EventEmitter();
    globalCallback = (callback || function(error, message) {
      if (error) return msgEmitter.emit("error", error);
      msgEmitter.emit("message", message);
    });
    //Reset some stuff
    // Keep the last sequence id across reconnects. Clearing it forced a
    // GraphQL getSeqID call on every listener refresh, and Facebook answers
    // that call with 1357001 while a send block is active. The result was an
    // endless reconnect loop even though the session was still valid. A
    // reconnect now resumes from the last known sequence.
    // The sync token is per-socket, though: keeping it would send a stale
    // get_diffs request. Clearing it makes the new socket create a fresh
    // queue from lastSeqId without the GraphQL lookup.
    ctx.syncToken = undefined;
    ctx.t_mqttCalled = false;
    //Same request as getThreadList
    form = {
      "av": ctx.globalOptions.pageID,
      "queries": JSON.stringify({
        "o0": {
          "doc_id": "3336396659757871",
          "query_params": {
            "limit": 1,
            "before": null,
            "tags": ["INBOX"],
            "includeDeliveryReceipts": false,
            "includeSeqID": true
          }
        }
      })
    };
    // Recreations reuse the last known sequence id (creating a fresh queue
    // from it needs no GraphQL lookup). Fetching a fresh id via getSeqID on
    // every recreation turned each idle socket close (~25 min) into a
    // GraphQL knock that re-triggered the 1357001 send block and parked the
    // listener for 15-30 minutes at a time (observed 2026-12-08: close ->
    // refused resume -> getSeqID blocked -> park -> repeat). getSeqID is
    // only needed when no sequence id was ever received (first connect
    // without an irisSeqId from the login page).
    if (!ctx.lastSeqId) getSeqID();
    else listenMqtt(defaultFuncs, api, ctx, globalCallback);
    ctx.firstListen = false;
    return msgEmitter;
  };
};