/**
 * A SAMSUNG TV (2016 and later, Tizen), as Samsung's own remote app speaks to it: a WebSocket on the TV, words in JSON. The first time the
 * TV asks the person to allow it; the token it then gives is the way back in without asking. Samsung does not document this door, so a new
 * TV may word something differently. The words are known from TheFab21/ha-samsungtv-smart (Apache-2.0) and what its users found, read, not
 * copied. (docs/third-party/tv.md)
 */
"use strict";
const http = require("http");
const { connectWs } = require("../runner/ws.js");
const { inList } = require("./apps.js");

const KEYS = {
  up: "UP", down: "DOWN", left: "LEFT", right: "RIGHT", ok: "ENTER", back: "RETURN", home: "HOME", menu: "MENU", play: "PLAY", pause: "PAUSE", stop: "STOP",
  rewind: "REWIND", forward: "FF", volumeup: "VOLUP", volumedown: "VOLDOWN", mute: "MUTE", channelup: "CHUP", channeldown: "CHDOWN", input: "SOURCE", settings: "MENU", enter: "ENTER",
  0: "0", 1: "1", 2: "2", 3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9",
};
const str = (v) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** One plain HTTP request to the TV: its text, or null. */
function ask(host, port, path, { method = "GET", headers = {}, body = "", ms = 2500 } = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host, port, path, method, timeout: ms, agent: false, headers: { ...headers, ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}) } }, (res) => {
      let out = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { if (out.length < 200000) out += d; });
      res.on("end", () => resolve(res.statusCode >= 200 && res.statusCode < 300 ? out : null));
      res.on("close", () => resolve(null));
    });
    r.on("timeout", () => r.destroy());
    r.on("error", () => resolve(null));
    r.end(body || undefined);
  });
}
/** What is at this address, when it is a Samsung TV: { name, model, mac, token: whether it gives one, on }. */
async function probe(host, o = {}) {
  let j;
  try { j = JSON.parse(await ask(host, o.restPort || 8001, "/api/v2/", { ms: o.ms || 1500 })); } catch { return null; }
  const d = j && j.device;
  if (!d || !/samsung/i.test(str(d.type) + str(d.name) + str(d.modelName))) return null;
  return { name: str(d.name) || str(j.name), model: str(d.modelName), mac: str(d.wifiMac).toUpperCase(), token: str(d.TokenAuthSupport) === "true", on: d.PowerState === undefined ? null : d.PowerState === "on" };
}

/**
 * o: { host, name, token?, port?, plainPort?, restPort?, soapPort?, timeoutMs?, askMs? }
 * on: { asking(): the TV is asking the person; ready({ token }), state({ typing? }), end(why) "refused" | "away" | "" }
 * → the same as google.js connect.
 */
function connect(o, on) {
  let over = false, conn = null, ready = false, apps = null, limit = null, playing = false;
  const token = str(o.token);
  const end = (why) => { if (over) return; over = true; clearTimeout(limit); if (conn) conn.terminate(); on.end(why); };
  const send = (v) => !over && ready && conn.send(JSON.stringify(v));
  const key = (k, cmd = "Click") => send({ method: "ms.remote.control", params: { Cmd: cmd, DataOfCmd: "KEY_" + k, Option: "false", TypeOfRemote: "SendRemoteKey" } });
  const emit = (event, data) => send({ method: "ms.channel.emit", params: { event, to: "host", ...(data ? { data } : {}) } });

  function heard(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || over) return;
    if (m.event === "ms.channel.connect") {
      clearTimeout(limit);
      const first = !ready;
      ready = true;
      if (first) { on.ready({ token: str(m.data && m.data.token) || token }); emit("ed.installedApp.get"); }
    } else if (m.event === "ms.channel.unauthorized" || m.event === "ms.channel.timeOut") end("refused");
    else if (m.event === "ed.installedApp.get") {
      const list = m.data && m.data.data;
      if (Array.isArray(list)) apps = list.filter((a) => a && str(a.appId) && str(a.name)).map((a) => ({ id: str(a.appId), name: str(a.name), how: a.app_type === 2 ? "DEEP_LINK" : "NATIVE_LAUNCH" }));
    } else if (m.event === "ms.remote.imeStart") on.state({ typing: true });
    else if (m.event === "ms.remote.imeEnd") on.state({ typing: false });
  }
  async function start() {
    const path = "/api/v2/channels/samsung.remote.control?name=" + encodeURIComponent(Buffer.from(String(o.name || "X0 Bot").slice(0, 40)).toString("base64"));
    // The plain door is for TVs from before there were tokens. One that gave us a token is not tried there: it would ask the person again.
    const ways = token ? [`wss://${o.host}:${o.port || 8002}${path}&token=${encodeURIComponent(token)}`]
      : [`wss://${o.host}:${o.port || 8002}${path}`, `ws://${o.host}:${o.plainPort || 8001}${path}`];
    for (const url of ways) {
      try { conn = await connectWs(url, { home: true, timeoutMs: o.timeoutMs || 5000 }); break; } catch { conn = null; }
      if (over) return;
    }
    if (!conn) return end("away");
    if (over) return conn.terminate();
    conn.on("message", heard);
    conn.on("error", () => {});
    conn.on("close", () => end(ready ? "away" : "refused"));
    // With the token it lets us in at once. Asking a person takes as long as it takes them to find the remote.
    if (!token) on.asking();
    limit = setTimeout(() => end("refused"), o.askMs || (token ? 15000 : 60000));
  }
  void start();

  const soap = (action, args) => ask(o.host, o.soapPort || 9197, "/upnp/control/RenderingControl1", {
    method: "POST", headers: { SOAPAction: `"urn:schemas-upnp-org:service:RenderingControl:1#${action}"`, "Content-Type": "text/xml" },
    body: `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:RenderingControl:1"><InstanceID>0</InstanceID><Channel>Master</Channel>${args}</u:${action}></s:Body></s:Envelope>`,
  });
  return {
    press(name, long) {
      // No key turns play over, and it does not say which it is at.
      if (name === "playpause") { playing = !playing; return key(playing ? "PAUSE" : "PLAY"); }
      const k = Object.hasOwn(KEYS, name) ? KEYS[name] : "";
      if (!k) return false;
      if (long === true) { const sent = key(k, "Press"); if (sent) setTimeout(() => key(k, "Release"), 700); return sent; }
      return key(k);
    },
    type(text) { return !!text && send({ method: "ms.remote.control", params: { Cmd: Buffer.from(text, "utf8").toString("base64"), DataOfCmd: "base64", TypeOfRemote: "SendInputString" } }); },
    open(app) {
      const has = apps && inList(app, apps), id = has ? has.id : app.samsung && app.samsung[0];
      return !!id && emit("ed.apps.launch", { action_type: has ? has.how : "DEEP_LINK", appId: id, metaTag: "" });
    },
    /** Its remote has only louder and quieter; its media-player side takes a level. */
    setVolume: async (percent) => (await soap("SetVolume", `<DesiredVolume>${Math.round(percent)}</DesiredVolume>`)) !== null,
    /** One key turns it over, so where it is now is asked first. Off is off: waking it is tv.js's (Wake on LAN). */
    async power(want) { const now = await probe(o.host, { restPort: o.restPort }); if (now && now.on !== null && now.on === want) return true; return key("POWER"); },
    close() { end(""); },
  };
}

module.exports = { connect, probe, ask, KEYS };
