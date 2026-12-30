// Surfaces (surfaces.js): new things on the screen, from the server's UI bundle, run as the server names them, each in a
// window its page drives within what the bridge allows.
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const { createSurfaces, NAME_RE, API_RE } = require("./surfaces.js");

const WORK = { x: 0, y: 0, width: 1440, height: 860 };

function harness(o = {}) {
  const flags = Object.assign({ "desktop.surfaces": ["hint"] }, o.flags);
  const knobs = {
    num: (k, f) => (k in flags ? flags[k] : f), bool: (k, f) => (k in flags ? flags[k] : f), str: (k, f) => (k in flags ? flags[k] : f),
    list: (k, f) => (Array.isArray(flags[k]) ? flags[k] : f), obj: (k, f) => (flags[k] && typeof flags[k] === "object" ? flags[k] : f),
  };
  const windows = [];
  class FakeWindow {
    constructor(opts) {
      this.opts = opts; this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.destroyed = false; this.visible = false; this.shape = null; this.ignore = []; this.events = new EventEmitter();
      this.webContents = Object.assign(new EventEmitter(), { sent: [], send: (ch, m) => this.webContents.sent.push([ch, m]) });
      windows.push(this);
    }
    setVisibleOnAllWorkspaces() {} setAlwaysOnTop() {}
    setIgnoreMouseEvents(v) { this.ignore.push(v); }
    setShape(r) { this.shape = r; }
    on(ev, f) { this.events.on(ev, f); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.events.emit("closed"); }
    isVisible() { return this.visible; }
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    getBounds() { return Object.assign({}, this.bounds); } setBounds(b) { this.bounds = Object.assign({}, b); }
  }
  const ipc = new EventEmitter();
  const handlers = {};
  const ipcMain = { on: (ch, f) => ipc.on(ch, f), handle: (ch, f) => { handlers[ch] = f; } };
  const loads = [];
  const carried = new Set(o.carried || ["hint", "clock"]);
  const uiBundle = () => ({
    hasSurface: (n) => carried.has(n),
    load: (w, page) => { loads.push(page); return carried.has(page.slice(8)) ? "bundle" : "none"; },
  });
  const display = { id: 1, workArea: WORK, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1 };
  const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
  const acts = [], notes = [], requests = [];
  const s = createSurfaces({
    BrowserWindow: FakeWindow, ipcMain, screen, knobs, uiBundle, platform: o.platform || "win32",
    appVersion: "1.2.3", computer: () => "Office PC", can: ["askText"],
    webPrefs: (x) => x, hardenWindow: () => {}, setBoundsExactly: (w, b) => w.setBounds(b),
    act: (name, arg, from) => acts.push({ name, arg, from }),
    note: (from, to, data) => notes.push({ from, to, data }),
    request: async (p, body, from) => { requests.push({ p, body, from }); return { ok: true, status: 200, data: { hello: from } }; },
  });
  const live = () => windows.filter((w) => !w.destroyed);
  const ready = (w) => w.webContents.emit("did-finish-load");
  const msgs = (w) => w.webContents.sent.filter(([ch]) => ch === "surface").map(([, m]) => m);
  return { s, flags, windows, live, ready, msgs, ipc, handlers, loads, acts, notes, requests, carried };
}

test("the surfaces the server names, that the bundle carries, run; the others do not, and they go when unnamed", () => {
  const h = harness({ flags: { "desktop.surfaces": ["hint", "missing", "Bad Name!", "hint"] } });
  h.s.sync();
  assert.deepStrictEqual(h.s.names(), ["hint"]);
  assert.deepStrictEqual(h.loads, ["surface:hint"]);
  const w = h.live()[0];
  assert.ok(w.opts.transparent && w.opts.focusable === false && w.opts.alwaysOnTop && w.opts.show === false, "an overlay that never takes the keyboard");
  assert.deepStrictEqual(w.shape, [{ x: 0, y: 0, width: 1, height: 1 }], "and takes no click until its page says what it drew");
  h.flags["desktop.surfaces"] = ["clock"];
  h.s.sync();
  assert.deepStrictEqual(h.s.names(), ["clock"]);
  assert.ok(w.destroyed);
  h.flags["desktop.surfaces.enabled"] = false;
  h.s.sync();
  assert.deepStrictEqual(h.s.names(), [], "the server turns them all off");
  assert.ok(NAME_RE.test("hint-2") && !NAME_RE.test("../x") && !NAME_RE.test("Hint"));
});

test("a surface's page is told its name, the displays and its own settings, then the app's events and notes", () => {
  const h = harness({ flags: { "desktop.surface.hint": { corner: "right" } } });
  h.s.sync();
  const w = h.live()[0];
  h.s.event("pill", { state: "listening" });
  assert.deepStrictEqual(h.msgs(w), [], "held until its page is up");
  h.ready(w);
  const m = h.msgs(w);
  assert.strictEqual(m[0].type, "hello");
  assert.strictEqual(m[0].name, "hint");
  assert.deepStrictEqual(m[0].config, { corner: "right" });
  assert.deepStrictEqual(m[0].app, { version: "1.2.3", computer: "Office PC", can: ["askText"] });
  assert.strictEqual(m[0].displays[0].work.width, 1440);
  assert.deepStrictEqual(m[1], { type: "event", name: "pill", data: { state: "listening" } });
  h.s.deliver("hint", "guide", { wave: 1 });
  h.s.deliver("nobody", "guide", { wave: 1 });
  assert.deepStrictEqual(h.msgs(w).at(-1), { type: "note", from: "guide", data: { wave: 1 } });
});

test("what a surface's page may do: show, move, shape, notes, the app's actions, our API under /v1/surface/; only its own", async () => {
  const h = harness();
  h.s.sync();
  const w = h.live()[0], me = { sender: w.webContents }, other = { sender: {} };
  h.ipc.emit("surface:show", other, true);
  assert.strictEqual(w.visible, false, "nobody else's window");
  h.ipc.emit("surface:show", me, true);
  assert.strictEqual(w.visible, true);
  h.ipc.emit("surface:bounds", me, { x: -500, y: 700, width: 300, height: 400 }, 0);
  assert.deepStrictEqual(w.getBounds(), { x: 0, y: 460, width: 300, height: 400 }, "kept on the work area");
  h.ipc.emit("surface:shape", me, [{ x: 10, y: 10, w: 50, h: 40 }]);
  assert.deepStrictEqual(w.shape, [{ x: 10, y: 10, width: 50, height: 40 }]);
  assert.strictEqual(w.ignore.at(-1), false, "its shape takes its clicks");
  h.ipc.emit("surface:note", me, "pill", { hi: 1 });
  h.ipc.emit("surface:note", me, "pill", { big: "x".repeat(5000) });
  assert.deepStrictEqual(h.notes, [{ from: "surface:hint", to: "pill", data: { hi: 1 } }]);
  h.ipc.emit("surface:act", me, "ask", null);
  h.ipc.emit("surface:act", me, "openUrl", "http://example.com");
  h.ipc.emit("surface:act", me, "openUrl", "https://example.com/x");
  h.ipc.emit("surface:act", me, "eraseDisk", null);
  h.ipc.emit("surface:act", other, "ask", null);
  assert.deepStrictEqual(h.acts.map((a) => [a.name, a.arg]), [["ask", null], ["openUrl", "https://example.com/x"]]);
  const req = h.handlers["surface:request"];
  assert.deepStrictEqual(await req(me, "/v1/surface/hint/today", { n: 1 }), { ok: true, status: 200, data: { hello: "hint" } });
  assert.strictEqual((await req(me, "/v1/account/delete", {})).ok, false, "nothing outside /v1/surface/");
  assert.strictEqual((await req(me, "/v1/surface/../account", {})).ok, false);
  assert.strictEqual((await req(other, "/v1/surface/hint/today", {})).ok, false);
  assert.deepStrictEqual(h.requests.map((r) => r.p), ["/v1/surface/hint/today"]);
  assert.ok(API_RE.test("/v1/surface/a/b-c_d.e") && !API_RE.test("/v1/surfaces/x"));
});

test("on a Mac, with no shapes, a surface says when the pointer is on something of its own", () => {
  const h = harness({ platform: "darwin" });
  h.s.sync();
  const w = h.live()[0];
  assert.strictEqual(w.shape, null);
  h.ipc.emit("surface:mouse", { sender: w.webContents }, true);
  assert.strictEqual(w.ignore.at(-1), false);
  h.ipc.emit("surface:mouse", { sender: w.webContents }, false);
  assert.strictEqual(w.ignore.at(-1), true);
});

test("a surface whose page crashes is closed, and made again only after a while", () => {
  const h = harness({ flags: { "desktop.surfaces.retryMs": 60000 } });
  h.s.sync();
  const w = h.live()[0];
  w.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.deepStrictEqual(h.s.names(), []);
  h.s.sync();
  assert.deepStrictEqual(h.s.names(), [], "not at once");
  h.s.reload();
  assert.deepStrictEqual(h.s.names(), [], "nor on a new bundle within the wait");
});
