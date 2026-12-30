/**
 * ONE ANDROID PHONE, SHOWN AND WORKED FROM THIS COMPUTER.
 *
 * Starts scrcpy's server on the phone through adb (a file in the phone's temporary folder, run as the shell user, gone when the window
 * closes), opens the picture's socket and the hands' socket to it through a forwarded port on 127.0.0.1, and passes both on (wire.js).
 * Everything stays between the phone and this computer.
 *
 *   const s = createSession({ adb, serial, server, on, quality, log });
 *   on: name(text), size({width,height}), config({codec,data}), frame({data,key,at}), clipboard(text),
 *       front(packages|""), refused(), end(why)     why: "" when closed from here, else a word for what went wrong
 *   s.send(bytes)      to the hands
 *   s.look()           ask which app is in front on the phone (front answers)
 *   s.close()
 */
"use strict";
const crypto = require("crypto");
const net = require("net");
const wire = require("./wire.js");
const { SERIAL } = require("./adb.js");

/** Its file on the phone, one for each session: scrcpy's server deletes its own when it ends, a moment after, and with one name for all
 *  a phone opened again at once had the new one deleted as it started. */
const onPhone = (name) => "/data/local/tmp/x0-mirror-" + name + ".jar";
/** Which app has the phone's screen, answered once for each line written to it: no program started, on either side, for each look. */
const LOOK = "while read x; do dumpsys window 2>/dev/null | grep -E 'mCurrentFocus=|mFocusedApp='; echo .; done";

/** What is in front, from those lines: the app with the screen, and whose window is over it (a dialog), as package names. "" for none. */
function frontOf(text) {
  const names = new Set();
  for (const m of String(text).matchAll(/m(?:CurrentFocus|FocusedApp)=\S*\{.*?\bu\d+ ([A-Za-z][\w.]*)[\/ }]/g)) if (m[1].includes(".")) names.add(m[1]);
  return [...names].join(" ");
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function createSession(o) {
  const { adb, serial, on } = o;
  const log = (line) => { try { if (o.log) o.log("phone: " + line); } catch { /* the line only */ } };
  const q = Object.assign({ maxSize: 1600, bitRate: 8000000, fps: 60, startMs: 20000 }, o.quality);
  const at = (args) => ["-s", serial, ...args];
  let over = false, live = false, asked = false, sent = "", port = 0, server = null, picture = null, hands = null, eyes = null, looked = "", said = "";

  /** The file, when nothing on the phone started to delete it itself. */
  function tidy() { if (sent && !live) void adb.run(at(["shell", "rm", "-f", sent]), { ms: 5000 }); }
  /** Everything ends together, once. */
  function end(why) {
    if (over) return;
    over = true;
    for (const s of [picture, hands]) if (s) s.destroy();
    for (const c of [server, eyes]) if (c) try { c.kill(); } catch { /* gone */ }
    if (port) void adb.run(at(["forward", "--remove", "tcp:" + port]), { ms: 5000 });
    tidy();
    if (why) log(why + (said ? ": " + said.trim().split("\n").slice(-3).join(" | ").slice(0, 400) : ""));
    on.end(why);
  }

  function socket(first) {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: "127.0.0.1", port });
      s.setNoDelay(true);
      const no = () => { s.destroy(); reject(new Error("not listening")); };
      s.once("error", no); s.once("close", no);
      const yes = () => { s.off("error", no); s.off("close", no); resolve(s); };
      // The forwarded port opens whether or not the server listens behind it: the first socket's first byte says it does
      // ("readable" comes at a socket's end too, with nothing to read).
      if (first) s.once("readable", () => (s.readableLength ? yes() : no())); else s.once("connect", yes);
    });
  }

  async function start() {
    if (!SERIAL.test(serial)) return end("serial");
    const name = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, "0");
    sent = onPhone(name);
    const pushed = await adb.run(at(["push", o.server, sent]), { ms: 30000 });
    if (over) { tidy(); return undefined; }
    if (!pushed.ok) { said = pushed.err; return end("push"); }
    const f = await adb.run(at(["forward", "tcp:0", "localabstract:scrcpy_" + name]));
    port = f.ok ? parseInt(f.out, 10) || 0 : 0;
    if (over) { if (port) void adb.run(at(["forward", "--remove", "tcp:" + port])); return undefined; }
    if (!port) { said = f.err; return end("forward"); }

    // adb hands the phone's shell these joined by spaces: every value is a number or a word of ours.
    server = adb.spawn(at(["shell", "CLASSPATH=" + sent, "app_process", "/", "com.genymobile.scrcpy.Server", wire.SERVER_VERSION,
      "scid=" + name, "log_level=info", "tunnel_forward=true", "audio=false", "clipboard_autosync=false", "stay_awake=true",
      "max_size=" + Math.round(q.maxSize), "video_bit_rate=" + Math.round(q.bitRate), "max_fps=" + Math.round(q.fps)]));
    const heard = (b) => {
      said = (said + b).slice(-4000);
      // Some makers (Xiaomi first) let debugging show the screen and not touch it, until one more switch is on.
      if (/INJECT_EVENTS/.test(said)) { said = said.replace(/INJECT_EVENTS/g, ""); on.refused(); }
    };
    server.stdout.on("data", heard); server.stderr.on("data", heard);
    server.on("error", () => end("start"));
    server.on("exit", () => end(live ? "gone" : "start"));

    const until = Date.now() + q.startMs;
    while (!over && !picture) {
      try { picture = await socket(true); } catch { if (Date.now() > until) return end("silent"); await wait(100); }
    }
    if (over) { if (picture) picture.destroy(); return undefined; }
    // Bytes read off it before the second socket is there are kept by the reader.
    try { hands = await socket(false); } catch { return end("hands"); }
    if (over) { hands.destroy(); return undefined; }
    const reader = wire.createReader({
      name: on.name, frame: on.frame, config: on.config,
      size: (v) => { live = true; on.size(v); }, bad: (why) => { said += "\n" + why; end("picture"); },
    });
    const replies = wire.createReplies({ clipboard: on.clipboard, bad: (why) => { said += "\n" + why; end("hands"); } });
    picture.on("data", (b) => { if (!over) reader.push(b); });
    hands.on("data", (b) => { if (!over) replies.push(b); });
    for (const s of [picture, hands]) { s.on("error", () => end("gone")); s.on("close", () => end("gone")); }
    return undefined;
  }

  /** One question at a time: a slow phone asked again before it has answered only gets slower. */
  function look() {
    if (over || !live || asked) return;
    if (!eyes) {
      try { eyes = adb.spawn(at(["shell", LOOK]), ["pipe", "pipe", "ignore"]); } catch { on.front(""); return; }
      const child = eyes;
      const gone = () => { if (eyes === child) { eyes = null; looked = ""; asked = false; if (!over) on.front(""); } };
      child.on("error", gone); child.on("exit", gone); child.stdin.on("error", () => {});
      child.stdout.on("data", (b) => {
        looked += b;
        const m = /^((?:.*\n)*?)\.\r?\n/.exec(looked);
        if (!m) return;
        looked = ""; asked = false;
        if (!over) on.front(frontOf(m[1]));
      });
    }
    asked = true;
    try { eyes.stdin.write("\n"); } catch { /* its exit says so */ }
  }

  void start().catch((e) => { said += "\n" + ((e && e.message) || e); end("start"); });
  return {
    send(bytes) { if (!over && hands && bytes && bytes.length) hands.write(bytes); },
    look, close: () => end(""),
  };
}

module.exports = { createSession, frontOf };
