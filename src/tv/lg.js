/**
 * AN LG TV (webOS), by the door LG opened for second screens (its Connect SDK): a WebSocket on the TV, requests in JSON by address
 * ("ssap://audio/setVolume"), and a second one for the remote's buttons. The first time the TV asks the person; the key it then gives is
 * the way back in. X0 says what it asks for, as LG's own SDK does; the signed pass many programs copy, made out to LG's own test app, is
 * not used (and webOS 26 turns it away). (docs/third-party/tv.md)
 */
"use strict";
const { connectWs } = require("../runner/ws.js");
const { inList } = require("./apps.js");

const KEYS = {
  up: "UP", down: "DOWN", left: "LEFT", right: "RIGHT", ok: "ENTER", back: "BACK", home: "HOME", menu: "MENU", play: "PLAY", pause: "PAUSE", stop: "STOP", rewind: "REWIND", forward: "FASTFORWARD",
  volumeup: "VOLUMEUP", volumedown: "VOLUMEDOWN", mute: "MUTE", channelup: "CHANNELUP", channeldown: "CHANNELDOWN", settings: "MENU", input: "INPUT_HUB",
  0: "0", 1: "1", 2: "2", 3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 8: "8", 9: "9",
};
const MANIFEST = {
  manifestVersion: 1, appVersion: "1.0",
  permissions: ["LAUNCH", "CONTROL_AUDIO", "CONTROL_POWER", "CONTROL_INPUT_TEXT", "CONTROL_MOUSE_AND_KEYBOARD", "CONTROL_INPUT_JOYSTICK", "CONTROL_INPUT_MEDIA_PLAYBACK", "CONTROL_INPUT_TV",
    "READ_INSTALLED_APPS", "READ_RUNNING_APPS", "READ_POWER_STATE", "READ_NETWORK_STATE"],
};
const str = (v) => (typeof v === "string" ? v : "");

/** o: { host, key?, port?, plainPort?, timeoutMs?, askMs? }; `on` and what is given back as google.js connect, with ready({ key, mac? }) and asking(). */
function connect(o, on) {
  let over = false, conn = null, ready = false, asked = false, limit = null, apps = null, buttons = null, nth = 0, playing = false, muted = false;
  const waiting = new Map();
  const end = (why) => {
    if (over) return;
    over = true; clearTimeout(limit);
    for (const w of waiting.values()) if (!w.stays) w.no(new Error("gone"));
    waiting.clear();
    if (conn) conn.terminate();
    if (buttons) buttons.then((b) => b && b.terminate());
    on.end(why);
  };
  /** One request, one answer (or, for `each`, every answer from then on). */
  function request(uri, payload, each) {
    return new Promise((yes, no) => {
      if (over || !conn) return no(new Error("gone"));
      const id = "x0_" + (nth += 1);
      const late = each ? null : setTimeout(() => { waiting.delete(id); no(new Error("no answer")); }, 5000);
      waiting.set(id, { yes: (v) => { clearTimeout(late); if (each) each(v); yes(v); }, no: (e) => { clearTimeout(late); no(e); }, stays: !!each });
      conn.send(JSON.stringify({ id, type: each ? "subscribe" : "request", uri: "ssap://" + uri, payload: payload || {} }));
    });
  }
  const went = (p) => p.then(() => true, () => false);

  function heard(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || over) return;
    if (m.id === "register") {
      const key = m.payload && str(m.payload["client-key"]);
      if (m.type === "registered" && key) return into(key);
      if (m.type === "error") return end("refused");
      if (!asked) { asked = true; on.asking(); }
      return;
    }
    const w = waiting.get(m.id);
    if (!w) return;
    if (!w.stays) waiting.delete(m.id);
    const p = m.payload || {};
    if (m.type === "error" || p.returnValue === false) w.no(new Error(str(m.error) || str(p.errorText) || "refused"));
    else w.yes(p);
  }
  function into(key) {
    if (ready) return;
    ready = true; clearTimeout(limit);
    on.ready({ key });
    const none = () => {};
    request("audio/getVolume", {}, (p) => { const v = p.volumeStatus || p; muted = (v.muteStatus !== undefined ? v.muteStatus : v.muted) === true; on.state({ ...(v.volume >= 0 ? { volume: v.volume } : {}), muted }); }).catch(none);
    request("com.webos.applicationManager/getForegroundAppInfo", {}, (p) => on.state({ app: str(p.appId) })).catch(none);
    request("com.webos.applicationManager/listLaunchPoints").then((p) => { if (Array.isArray(p.launchPoints)) apps = p.launchPoints.filter((a) => a && str(a.id) && str(a.title)).map((a) => ({ id: a.id, name: a.title })); }).catch(none);
    request("com.webos.service.connectionmanager/getinfo").then((p) => { const mac = str((p.wifiInfo || {}).macAddress) || str((p.wiredInfo || {}).macAddress); if (mac) on.state({ mac: mac.toUpperCase() }); }).catch(none);
  }
  async function start() {
    // 2023's firmware and later answer only at the first; TVs from before 2018 only at the second.
    for (const url of [`wss://${o.host}:${o.port || 3001}`, `ws://${o.host}:${o.plainPort || 3000}`]) {
      try { conn = await connectWs(url, { home: true, timeoutMs: o.timeoutMs || 5000 }); break; } catch { conn = null; }
      if (over) return;
    }
    if (!conn) return end("away");
    if (over) return conn.terminate();
    conn.on("message", heard);
    conn.on("error", () => {});
    conn.on("close", () => end(ready ? "away" : "refused"));
    conn.send(JSON.stringify({ type: "register", id: "register", payload: { forcePairing: false, pairingType: "PROMPT", manifest: MANIFEST, ...(o.key ? { "client-key": o.key } : {}) } }));
    limit = setTimeout(() => end("refused"), o.askMs || 120000);
  }
  void start();

  /** The buttons' own line, opened with the first press and kept. Only ever to this same TV, whatever address it names. */
  function line() {
    if (!buttons) buttons = request("com.webos.service.networkinput/getPointerInputSocket").then(async (p) => {
      const u = new URL(str(p.socketPath));
      if (u.hostname !== o.host) throw new Error("somewhere else");
      const b = await connectWs(u.href, { home: true, timeoutMs: 5000 });
      if (over) { b.terminate(); return null; }
      b.on("error", () => {});
      b.on("close", () => { buttons = null; });
      return b;
    }).catch(() => { buttons = null; return null; });
    return buttons;
  }
  const button = async (name) => { const b = await line(); return !!b && b.send(`type:button\nname:${name}\n\n`); };
  return {
    async press(name) {
      if (!ready || over) return false;
      if (name === "enter") return went(request("com.webos.service.ime/sendEnterKey"));
      if (name === "erase") return went(request("com.webos.service.ime/deleteCharacters", { count: 1 }));
      // No key turns play over, and it does not say which it is at.
      if (name === "playpause") { playing = !playing; return button(playing ? "PAUSE" : "PLAY"); }
      if (name === "mute") return went(request("audio/setMute", { mute: !muted }));
      return Object.hasOwn(KEYS, name) ? button(KEYS[name]) : false;
    },
    type: (text) => (text && ready ? went(request("com.webos.service.ime/insertText", { text, replace: 0 })) : false),
    open(app) {
      const has = apps && inList(app, apps), id = has ? has.id : app.lg && app.lg[0];
      return id && ready ? went(request("system.launcher/launch", { id })) : false;
    },
    setVolume: (percent) => (ready ? went(request("audio/setVolume", { volume: Math.round(percent) })) : false),
    /** Off only: with it off there is nobody to tell (Wake on LAN, tv.js). */
    power: (want) => (ready && !want ? went(request("system/turnOff")) : ready),
    close() { end(""); },
  };
}

module.exports = { connect, KEYS, MANIFEST };
