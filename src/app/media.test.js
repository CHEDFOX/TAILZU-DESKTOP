// The app window's media actions (media.js): sending a picked file with its
// progress, playing one sound at a time, and both stopping with their screen.
// media.js is a page script loaded after sdui/; here it runs in one context
// with stand-ins for what it uses of sdui/ (state, painting, run, the
// session) and of the page (the chooser, XMLHttpRequest, fetch, Web Audio).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "media.js"), "utf8");

function page(o = {}) {
  const state = {};
  const ran = [];
  const toasts = [];
  let paints = 0;
  const xhrs = [];
  const get = (p) => p.split(".").reduce((a, k) => (a == null ? undefined : a[k]), state);
  const put = (p, v) => {
    const ks = p.split(".");
    let cur = state;
    for (let i = 0; i < ks.length - 1; i++) { if (typeof cur[ks[i]] !== "object" || cur[ks[i]] == null) cur[ks[i]] = {}; cur = cur[ks[i]]; }
    cur[ks[ks.length - 1]] = v;
  };
  class FakeXHR {
    constructor() { this.upload = {}; this.headers = {}; xhrs.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(form) {
      this.form = form;
      const answer = o.answer || { status: 201, body: JSON.stringify({ file: { id: "f1", bytes: 2048 }, attachment: { id: "f1", kind: "pdf" }, cached: false }) };
      (o.slow ? (fn) => setTimeout(fn, 200) : setImmediate)(() => {
        if (this.aborted) return;
        this.upload.onprogress && this.upload.onprogress({ lengthComputable: true, loaded: 1024, total: 2048 });
        this.upload.onprogress && this.upload.onprogress({ lengthComputable: true, loaded: 2048, total: 2048 });
        this.status = answer.status;
        this.responseText = answer.body;
        this.onload && this.onload();
      });
    }
    abort() { this.aborted = true; this.onabort && this.onabort(); }
  }
  class FakeFormData { constructor() { this.parts = []; } append(k, v, n) { this.parts.push([k, v, n]); } }
  class FakeFile { constructor(bits, name, opts) { this.bits = bits; this.name = name; this.type = opts && opts.type; this.size = 10; } }
  const chosen = o.file === undefined ? { name: "Price list.pdf", size: 2048 } : o.file;
  const document = {
    activeElement: null,
    body: { appendChild: () => {} },
    querySelectorAll: () => [],
    createElement: () => {
      const listeners = {};
      return {
        style: {},
        addEventListener: (ev, fn) => { listeners[ev] = fn; },
        remove: () => {},
        click() {
          setImmediate(() => {
            if (chosen) { this.files = [chosen]; listeners.change && listeners.change(); } else { listeners.cancel && listeners.cancel(); }
          });
        },
      };
    },
  };
  class FakeAC {
    constructor() { this.currentTime = 0; this.state = "running"; this.destination = {}; }
    decodeAudioData() { return Promise.resolve({ duration: 5 }); }
    createBufferSource() { const n = { connect() {}, disconnect() {}, start() { n.started = true; }, stop() { n.stopped = true; } }; sounds.push(n); return n; }
    resume() { return Promise.resolve(); }
  }
  const sounds = [];
  const fetched = [];
  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, Promise, JSON, Object, Array, String, Number, Math, Date, RegExp, Error, Map,
    encodeURIComponent,
    window: { addEventListener: () => {}, tailzuApp: o.bridge || {} },
    document,
    XMLHttpRequest: FakeXHR, FormData: FakeFormData, File: FakeFile, AudioContext: FakeAC, URL: o.URL,
    fetch: async (url, init) => { fetched.push({ url, init }); return o.sound || { ok: true, arrayBuffer: async () => new ArrayBuffer(8), text: async () => "" }; },
    K: { txt: (_k, f) => f, num: (_k, f) => f },
    ENV: { baseUrl: "https://api.x0bot.com" },
    STACK: [{ screenId: "bots.ask" }],
    COMPONENTS: ["Screen"], ACTIONS: ["navigate"],
    stateAt: get, setStatePath: put,
    repaint: () => { paints += 1; },
    run: async (ref, ev) => { if (ref) ran.push(arguments.length > 1 ? [ref, ev] : [ref]); },
    bearer: async () => "tok",
    toast: (m) => toasts.push(m),
  };
  ctx.run = async function (ref, ev) { if (ref) ran.push(arguments.length > 1 ? [ref, ev] : [ref]); };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const m = vm.runInContext("({ mediaRun, mediaLeave, mediaSize, mediaClock, mediaRefusal, mediaSource, mediaName, mediaPlayState })", ctx);
  return { m, ctx, state, ran, toasts, xhrs, sounds, fetched, paints: () => paints };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

test("it says it can, to the server", () => {
  const p = page();
  assert.ok(p.ctx.COMPONENTS.includes("FileUpload") && p.ctx.COMPONENTS.includes("AudioPlay"));
  assert.ok(["uploadFile", "playAudio", "stopAudio"].every((a) => p.ctx.ACTIONS.includes(a)));
});

test("sizes, times and refusals, written for a person", () => {
  const { m } = page();
  assert.equal(m.mediaSize(412 * 1024), "412 KB");
  assert.equal(m.mediaSize(3.4 * 1024 * 1024), "3.4 MB");
  assert.equal(m.mediaClock(65), "1:05");
  assert.deepEqual({ ...m.mediaPlayState("sage", 2, 5) }, { id: "sage", pct: 40, at: "0:02", of: "0:05", time: "0:02 / 0:05" });
  assert.equal(m.mediaRefusal(413, JSON.stringify({ code: "too_big", message: "That video is over 50 MB, which is the most I read of its kind." })),
    "That video is over 50 MB, which is the most I read of its kind.");
  assert.equal(m.mediaRefusal(401, JSON.stringify({ message: "Missing or invalid token" })), "Your session has expired. Sign in again to continue.");
  assert.equal(m.mediaRefusal(400, JSON.stringify({ message: "Send the file as a multipart form with one `file` part." })), "Couldn't send that file. Try again.");
  assert.equal(m.mediaRefusal(404, JSON.stringify({ code: "media_off" })), "Sending files isn't switched on yet.");
  assert.deepEqual({ ...m.mediaSource("/v1/keybot/voices/sage/sample") }, { path: "/v1/keybot/voices/sage/sample" });
  assert.equal(m.mediaSource("//evil.com/x"), null);
  assert.equal(m.mediaSource("http://evil.com/x"), null);
  assert.equal(m.mediaName("../../a/b?.pdf", "file"), "b.pdf");
});

test("a chosen file goes up with its progress, and the answer lands in state", async () => {
  const p = page();
  const a = { kind: "uploadFile", pick: "file", path: "/v1/files", assignTo: "sent", progressTo: "up", onSuccess: { kind: "toast", message: "ok" }, onError: { kind: "toast", message: "$event" } };
  const seen = [];
  p.ctx.setStatePath = ((put) => (k, v) => { if (k === "up" && v) seen.push(v.percent); put(k, v); })(p.ctx.setStatePath);
  await p.m.mediaRun(a);
  const x = p.xhrs[0];
  assert.equal(x.method, "POST");
  assert.equal(x.url, "https://api.x0bot.com/v1/files");
  assert.equal(x.headers.Authorization, "Bearer tok");
  assert.equal(x.form.parts[0][0], "file");
  assert.equal(x.form.parts[0][2], "Price list.pdf");
  assert.equal(p.state.up, undefined);
  assert.equal(p.state.sent.name, "Price list.pdf");
  assert.equal(p.state.sent.size, "2 KB");
  assert.deepEqual({ ...p.state.sent.attachment }, { id: "f1", kind: "pdf" });
  assert.deepEqual(p.ran.map((r) => r[0].message), ["ok"]);
  assert.ok(p.paints() >= 2);
});

test("a refusal is said, in the server's words when they are for a person", async () => {
  const p = page({ answer: { status: 422, body: JSON.stringify({ code: "password", message: "That PDF is password-protected." }) } });
  await p.m.mediaRun({ kind: "uploadFile", pick: "file", assignTo: "sent", progressTo: "up", onError: { kind: "toast", message: "$event" } });
  assert.equal(p.state.up, undefined);
  assert.equal(p.state.sent, undefined);
  assert.equal(p.ran[0][1], "That PDF is password-protected.");
});

test("nothing chosen is nothing sent; too big is said before sending", async () => {
  const none = page({ file: null });
  await none.m.mediaRun({ kind: "uploadFile", pick: "photo", assignTo: "sent", onCancel: { kind: "toast", message: "none" } });
  assert.equal(none.xhrs.length, 0);
  assert.equal(none.ran[0][0].message, "none");
  const big = page({ file: { name: "movie.mov", size: 60 * 1024 * 1024 } });
  await big.m.mediaRun({ kind: "uploadFile", pick: "video", assignTo: "sent", onError: { kind: "toast", message: "$event" } });
  assert.equal(big.xhrs.length, 0);
  assert.equal(big.ran[0][1], "That file is over 50 MB, the most X0 Bot takes.");
});

test("a screenshot is the Mac's own picker; refused Screen Recording offers a picture", async () => {
  const mac = page({ bridge: { captureScreen: async () => ({ name: "Screenshot 2026-10-28 at 20.15.png", bytes: new Uint8Array(100) }) } });
  await mac.m.mediaRun({ kind: "uploadFile", pick: "screenshot", assignTo: "sent", progressTo: "up" });
  assert.equal(mac.xhrs[0].form.parts[0][2], "Screenshot 2026-10-28 at 20.15.png");
  const off = page({ bridge: { captureScreen: async () => ({ unavailable: true, why: "screen" }) } });
  await off.m.mediaRun({ kind: "uploadFile", pick: "screenshot", assignTo: "sent" });
  assert.equal(off.toasts[0], "Screen Recording is off for X0 Bot, so pick a picture instead.");
  assert.equal(off.xhrs[0].form.parts[0][2], "Price list.pdf");
  const esc = page({ bridge: { captureScreen: async () => ({ cancelled: true }) } });
  await esc.m.mediaRun({ kind: "uploadFile", pick: "screenshot", assignTo: "sent" });
  assert.equal(esc.xhrs.length, 0);
});

test("one sound at a time, from the app's own path with the session; it stops with its screen", async () => {
  const p = page();
  p.state.read = { speed: "1.25" };
  await p.m.mediaRun({ kind: "playAudio", url: "/v1/keybot/voices/sage/sample?speed=$state.read.speed", id: "sage", statePath: "playing" });
  assert.equal(p.fetched[0].url, "https://api.x0bot.com/v1/keybot/voices/sage/sample?speed=1.25");
  assert.equal(p.fetched[0].init.headers.Authorization, "Bearer tok");
  assert.equal(p.state.playing.id, "sage");
  assert.ok(p.sounds[0].started);

  // Another: the first stops.
  await p.m.mediaRun({ kind: "playAudio", url: "/v1/keybot/voices/nova/sample", id: "nova", statePath: "playing" });
  assert.ok(p.sounds[0].stopped);
  assert.equal(p.state.playing.id, "nova");

  // Stop.
  await p.m.mediaRun({ kind: "stopAudio" });
  assert.equal(p.state.playing, undefined);
  assert.ok(p.sounds[1].stopped);

  // Painting the same screen again keeps it; another screen stops it.
  await p.m.mediaRun({ kind: "playAudio", url: "/v1/keybot/voices/nova/sample", id: "nova", statePath: "playing" });
  assert.equal(p.fetched.length, 2); // decoded once, kept
  p.m.mediaLeave(p.ctx.STACK[0]);
  assert.equal(p.state.playing.id, "nova");
  p.m.mediaLeave({ screenId: "bots.home" });
  assert.equal(p.state.playing, undefined);
  assert.ok(p.sounds[2].stopped);
});

test("a sound that cannot be had is said plainly", async () => {
  const p = page({ sound: { ok: false, status: 503, text: async () => JSON.stringify({ message: "Couldn't play that voice right now. Try again." }) } });
  await p.m.mediaRun({ kind: "playAudio", url: "/v1/keybot/voices/sage/sample", id: "sage", statePath: "playing", onError: { kind: "toast", message: "$event" } });
  assert.equal(p.state.playing, undefined);
  assert.equal(p.ran[0][1], "Couldn't play that voice right now. Try again.");
  const bad = page();
  await bad.m.mediaRun({ kind: "playAudio", url: "http://evil.com/a.mp3", statePath: "playing", onError: { kind: "toast", message: "$event" } });
  assert.equal(bad.fetched.length, 0);
  assert.equal(bad.ran[0][1], "Couldn't play that. Try again.");
});

test("an upload from a screen that went is dropped", async () => {
  const p = page({ slow: true });
  const going = p.m.mediaRun({ kind: "uploadFile", pick: "file", assignTo: "sent", progressTo: "up", onSuccess: { kind: "toast", message: "ok" } });
  while (!(p.xhrs[0] && p.xhrs[0].form)) await flush();
  p.m.mediaLeave({ screenId: "bots.home" });
  await going;
  assert.ok(p.xhrs[0].aborted);
  assert.equal(p.ran.length, 0);
});

// ---------------------------------------------------------------------------
// A picture pasted into a box (PasteFiles; backend docs/copy-paste.md)
// ---------------------------------------------------------------------------

/** A page whose run() sends an uploadFile for real, as sdui/actions.js hands it to mediaRun. */
function pastePage(o) {
  const p = page(o);
  p.ctx.run = async function (ref, ev) {
    if (!ref) return undefined;
    p.ran.push(arguments.length > 1 ? [ref, ev] : [ref]);
    return ref.kind === "uploadFile" ? p.m.mediaRun(ref) : undefined;
  };
  p.pasted = vm.runInContext("mediaPasted", p.ctx);
  return p;
}
/** A paste event carrying these files and words. */
function pasteOf(files, words = "") {
  const e = { stopped: false, preventDefault() { e.stopped = true; }, clipboardData: { files, items: [], getData: (t) => (t === "text/plain" ? words : "") } };
  return e;
}
const PASTE_ADD = { kind: "uploadFile", pick: "clipboard", path: "/v1/files", assignTo: "sent", progressTo: "up", onSuccess: { kind: "toast", message: "added" }, onCancel: { kind: "toast", message: "nothing" } };

test("it says its boxes take a pasted picture and its words are selectable, and not that it copies a picture by a long press", () => {
  const p = page();
  assert.ok(p.ctx.COMPONENTS.includes("PasteFiles"));
  assert.ok(p.ctx.COMPONENTS.includes("TextSelect"));
  assert.ok(!p.ctx.COMPONENTS.includes("CopyImage"), "the right-click menu copies a picture; the window has no long press");
});

test("a picture pasted into a box goes up as the box's upload, and the box's own paste is stopped", async () => {
  const p = pastePage();
  const shot = { name: "image.png", size: 4096, type: "image/png" };
  const e = pasteOf([shot]);
  assert.equal(await p.pasted(e, PASTE_ADD), true);
  assert.ok(e.stopped);
  assert.equal(p.xhrs.length, 1);
  assert.equal(p.xhrs[0].form.parts[0][1], shot, "the pasted file itself, not a chooser's");
  assert.equal(p.xhrs[0].form.parts[0][2], "image.png");
  assert.deepEqual(p.ran.map((r) => r[0].message || r[0].kind), ["uploadFile", "added"]);
  // Taken once: a later Paste key with nothing handed over does not send it again.
  p.ctx.window.tailzuApp = { readClipboardImage: async () => null };
  await p.m.mediaRun(PASTE_ADD);
  assert.equal(p.xhrs.length, 1);
  assert.equal(p.ran[p.ran.length - 1][0].message, "nothing");
});

test("words stay words: a sheet's cell comes with a picture of itself, and pastes as its words", async () => {
  const p = pastePage();
  const e = pasteOf([{ name: "image.png", size: 900, type: "image/png" }], "Revenue\t42,000");
  assert.equal(await p.pasted(e, PASTE_ADD), false);
  assert.equal(e.stopped, false);
  assert.equal(p.xhrs.length, 0);
  const plain = pasteOf([], "just words");
  assert.equal(await p.pasted(plain, PASTE_ADD), false);
  assert.equal(plain.stopped, false);
});

test("files copied in Finder (their names as the words) go up one by one, in order", async () => {
  const p = pastePage();
  const a = { name: "Brief.pdf", size: 2048 }, b = { name: "Logo.png", size: 2048 };
  const e = pasteOf([a, b], "Brief.pdf\rLogo.png");
  assert.equal(await p.pasted(e, PASTE_ADD), true);
  assert.ok(e.stopped);
  assert.deepEqual(p.xhrs.map((x) => x.form.parts[0][2]), ["Brief.pdf", "Logo.png"]);
  assert.equal(p.ran.filter((r) => r[0].message === "added").length, 2);
});

test("the insert card's Paste with no paste in hand reads the picture on the clipboard through the main process", async () => {
  const p = pastePage({ bridge: { readClipboardImage: async () => ({ bytes: new Uint8Array([137, 80, 78, 71]), name: "Pasted picture.png" }) } });
  await p.m.mediaRun(PASTE_ADD);
  assert.equal(p.xhrs.length, 1);
  assert.equal(p.xhrs[0].form.parts[0][2], "Pasted picture.png");
  assert.equal(p.xhrs[0].form.parts[0][1].type, "image/png");
  const none = pastePage({ bridge: {} });
  await none.m.mediaRun(PASTE_ADD);
  assert.equal(none.xhrs.length, 0);
  assert.deepEqual(none.ran.map((r) => r[0].message), ["nothing"], "nothing there: onCancel (the words instead)");
});

// ------------------------------------------------------------------ what the box's row reads (BoxFiles)

/** A stand-in for the page's blob: addresses: each one made, and each one let go. */
function blobs() {
  const made = [], gone = [];
  return { made, gone, URL: { createObjectURL: () => { const u = "blob:https://desk.local/" + (made.length + 1); made.push(u); return u; }, revokeObjectURL: (u) => gone.push(u) } };
}

test("a picture sent keeps this window's own copy of it as `pic`, as the phone keeps its own, and says what it was picked as", async () => {
  const b = blobs();
  const p = page({ URL: b.URL, file: { name: "Hills.png", size: 2048, type: "image/png" } });
  await p.m.mediaRun({ kind: "uploadFile", pick: "photo", path: "/v1/files", assignTo: "sent", progressTo: "up" });
  assert.deepEqual({ ...p.state.sent.pic }, { url: "blob:https://desk.local/1" });
  assert.equal(p.state.sent.picked, "photo");
  assert.equal(p.state.sent.name, "Hills.png");
  assert.equal(p.state.sent.size, "2 KB");
});

test("a file that is not a picture has no copy of its own: the server's link if it sent one, else nothing", async () => {
  const b = blobs();
  const p = page({ URL: b.URL });
  await p.m.mediaRun({ kind: "uploadFile", pick: "file", path: "/v1/files", assignTo: "sent", progressTo: "up" });
  assert.equal(p.state.sent.pic, undefined);
  assert.equal(b.made.length, 0);
  const linked = page({ URL: b.URL, answer: { status: 201, body: JSON.stringify({ file: { id: "f1", bytes: 10 }, attachment: { id: "f1", kind: "pdf" }, pic: { url: "https://api.x0bot.com/v1/files/u/f1/picture?sig=s" } }) } });
  await linked.m.mediaRun({ kind: "uploadFile", pick: "file", path: "/v1/files", assignTo: "sent", progressTo: "up" });
  assert.equal(linked.state.sent.pic.url, "https://api.x0bot.com/v1/files/u/f1/picture?sig=s");
});

test("pasted or dropped, a picture is on its way as a picture and anything else as a file", async () => {
  for (const [f, kind] of [[{ name: "image.png", size: 4096, type: "image/png" }, "clipboard"], [{ name: "Brief.pdf", size: 4096, type: "application/pdf" }, "file"]]) {
    const p = pastePage({ URL: blobs().URL });
    const kinds = [];
    p.ctx.setStatePath = ((put) => (k, v) => { if (k === "up" && v) kinds.push(v.kind); put(k, v); })(p.ctx.setStatePath);
    await p.pasted(pasteOf([f]), PASTE_ADD);
    assert.ok(kinds.length && kinds.every((k) => k === kind), f.name + ": " + kinds.join(","));
    assert.equal(p.state.sent.picked, kind);
  }
});

test("files dropped on a box go up one by one through the box's own paste action, the empty ones left out", async () => {
  const p = pastePage({ URL: blobs().URL });
  const drop = vm.runInContext("mediaDropped", p.ctx);
  await drop([{ name: "a.png", size: 10, type: "image/png" }, { name: "empty", size: 0 }, { name: "b.pdf", size: 10, type: "application/pdf" }], PASTE_ADD);
  assert.deepEqual(p.xhrs.map((x) => x.form.parts[0][2]), ["a.png", "b.pdf"]);
  assert.equal(p.ran.filter((r) => r[0].message === "added").length, 2);
});

test("only the newest pictures' copies are kept; older ones are let go", async () => {
  const b = blobs();
  const p = page({ URL: b.URL });
  const pic = vm.runInContext("mediaLocalPic", p.ctx);
  for (let i = 0; i < 34; i++) pic({ name: i + ".png", type: "image/png" });
  assert.equal(b.made.length, 34);
  assert.deepEqual(b.gone, ["blob:https://desk.local/1", "blob:https://desk.local/2"]);
  assert.equal(pic({ name: "x.pdf", type: "application/pdf" }), null);
});
