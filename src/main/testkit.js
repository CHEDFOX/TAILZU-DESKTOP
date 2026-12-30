// For tests only (not shipped): main.js run whole with Electron faked.
//
// The peek and the setup card are wired into main.js, which cannot run outside
// Electron. Here it does: its own source, every Electron module it uses
// played by a fake, the helper and the app in front scripted. What plain
// dictation RECORDS, SENDS and PASTES is all in three places, and each is
// written down in order: every message to the recorder's window (what to
// record, the app, the field, the screen around it, stop, cancel), every
// clipboard write, and every paste keystroke.
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const MAIN_JS = path.join(__dirname, "main.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The display, the app in front and the helper's caret answer the fakes give.
const WORK = { x: 100, y: 40, width: 1400, height: 860 };
const CARET = [600, 300, 2, 18];
const FIELD = [400, 290, 500, 40];
const NOTES = { label: "Notes", title: "Shopping list", private: false, sensitive: false, pictureKey: "Notes" };
const answer = (o = {}) => Object.assign({ ok: true, caret: CARET.slice(), field: FIELD.slice(), app: { name: "Notes", pid: 42 }, scale: "points" }, o);

function mainProcess(o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tailzu-main-"));
  // Signed in, and far from needing a new token.
  fs.writeFileSync(path.join(dir, "session.json"), JSON.stringify({ access_token: "tok", refresh_token: "ref", expires_at: 4102444800 }));
  // Always a bootstrap of its own: knobs.js keeps the last one it was given.
  fs.writeFileSync(path.join(dir, "bootstrap.json"), JSON.stringify({ labels: {}, flags: Object.assign({ "desktop.paste.delayMs": 1 }, o.flags) }));
  // What an earlier launch kept on this computer, when a test starts from it.
  if (o.state) fs.writeFileSync(path.join(dir, "desktop-state.json"), JSON.stringify(o.state));
  // This computer's own settings (config.json), when a test needs one: the one key it binds, say.
  if (o.config) fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(o.config));
  // Other files an earlier launch left in userData (a kept UI bundle): { "relative/path": content }.
  for (const [rel, content] of Object.entries(o.files || {})) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  const dictation = [];   // what plain dictation records, sends and pastes
  const guide = [];       // what the guide's window was sent
  const pills = [];       // what the pill's window was sent
  const carets = [];      // what the helper was asked
  const timers = new Set();
  const ipc = new EventEmitter();
  const handles = new Map();
  const shortcuts = [];
  const windows = [];
  const protocols = {};      // the schemes main registered and served, by name
  const trayMenus = [];   // the tray's menus, as built (Menu.buildFromTemplate's template)
  const notifications = [];   // every native notification made, with what it was made with
  const sockets = [];         // every WebSocket main opened (ws.js connectWs, faked): its address and what was sent on it
  const fetches = [];         // every request main sent: [url, init]
  const opened = [];          // every address handed to the system to open (shell.openExternal)
  // The window in front (BrowserWindow.getFocusedWindow), set by the test: null, as when another app is.
  let focused = null;
  // o.hook: a key hook the test presses keys on (uiohook-napi's shape), so the one key and Esc can be driven.
  const hook = o.hook ? Object.assign(new EventEmitter(), { start() {}, stop() {} }) : null;
  const UiohookKey = { Escape: 1, Ctrl: 29, Alt: 56, CtrlRight: 3613, AltRight: 3640, MetaRight: 3676, A: 30 };
  const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  class BW extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts || {}; this.visible = false; this.destroyed = false; this.file = null;
      this.bounds = { x: this.opts.x || 0, y: this.opts.y || 0, width: this.opts.width || 100, height: this.opts.height || 100 };
      const self = this;
      this.webContents = Object.assign(new EventEmitter(), {
        send: (ch, m) => {
          if (self.file === "src/dictation/recorder/recorder.html") dictation.push(["recorder", ch, copy(m)]);
          else if (self.file === "src/agent/guide/guide.html") guide.push(copy(m));
          else if (self.file === "src/app/app.html") (self.appSent = self.appSent || []).push([ch, copy(m)]);
          else if (self.file === "src/dictation/pill/pill.html") pills.push([ch, copy(m)]);
        },
        isLoading: () => false, isDestroyed: () => self.destroyed, getURL: () => self.url || "file://" + self.file,
        setWindowOpenHandler() {},
      });
      windows.push(this);
    }
    static getFocusedWindow() { return focused && !focused.destroyed ? focused : null; }
    loadFile(f) { this.file = f; this.url = null; this.load(); }
    // A page from the UI bundle (x0ui://<v>/<page>): known by its page's path, as a built-in one is, and by its url.
    loadURL(u) { this.url = u; this.file = String(u).replace(/^x0ui:\/\/[^/]+\//, ""); this.load(); return Promise.resolve(); }
    // The page is there a turn later, as a real one is some time after it was asked for (ready() waits for them all).
    load() { this.loading = true; setImmediate(() => { this.loading = false; this.webContents.emit("did-finish-load"); }); }
    setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents() {} setContentProtection() {} setAlwaysOnTop() {} moveTop() {}
    isVisible() { return this.visible; } isDestroyed() { return this.destroyed; }
    show() { this.visible = true; } showInactive() { this.visible = true; } hide() { this.visible = false; } focus() {}
    destroy() { this.destroyed = true; } close() {}
    getBounds() { return Object.assign({}, this.bounds); } setBounds(b) { this.bounds = Object.assign({}, b); }
  }
  const img = { resize: () => img, setTemplateImage() {}, isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }) };
  // Changes of the screens, for main to hear: p.screen.emit("display-metrics-changed").
  const screenEvents = new EventEmitter();
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, isReady: () => true, getPath: () => dir, setPath() {}, getVersion: () => "0.4.0",
    requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
    quit() {}, exit() {}, relaunch() {}, dock: { hide() {} }, setAppUserModelId() {}, commandLine: { appendSwitch() {}, hasSwitch: () => false },
    getLoginItemSettings: () => ({ wasOpenedAtLogin: false }), setLoginItemSettings() {},
  }, o.app);
  const electron = {
    app, BrowserWindow: BW, ipcMain: { on: (ch, f) => ipc.on(ch, f), handle: (ch, f) => handles.set(ch, f) },
    Tray: class { setImage() {} setToolTip() {} setContextMenu(m) { trayMenus.push(m); } setTitle() {} },
    Menu: { buildFromTemplate: (t) => ({ t }), setApplicationMenu() {} },
    globalShortcut: { register: (k, f) => { shortcuts.push(f); return true; }, unregisterAll() {} },
    screen: {
      getCursorScreenPoint: () => ({ x: 500, y: 400 }), getDisplayNearestPoint: () => ({ workArea: WORK, bounds: WORK }),
      getDisplayMatching: () => ({ workArea: WORK, bounds: WORK }), on: (ev, f) => screenEvents.on(ev, f), screenToDipRect: (_w, r) => r,
      getPrimaryDisplay: () => ({ id: 1, workArea: WORK, bounds: WORK, scaleFactor: 1 }),
      getAllDisplays: () => [{ id: 1, workArea: WORK, bounds: WORK, scaleFactor: 1 }],
    },
    clipboard: o.clipboard ? o.clipboard((t) => dictation.push(["clipboard", t])) : { writeText: (t) => dictation.push(["clipboard", t]) },
    Notification: class extends EventEmitter {
      constructor(opts) { super(); this.opts = opts; notifications.push(this); }
      show() { this.shown = true; } close() { this.closed = true; }
      static isSupported() { return o.notifications !== false; }
    },
    nativeImage: { createFromPath: () => img, createEmpty: () => img, createFromBuffer: () => img },
    session: { defaultSession: { setPermissionRequestHandler() {} } },
    // The UI bundle's scheme: what was registered, and the handler main serves it with.
    protocol: { registerSchemesAsPrivileged: (s) => { protocols.privileged = s; }, handle: (scheme, f) => { protocols[scheme] = f; } },
    shell: { openExternal: async (u) => { opened.push(u); }, openPath: async () => {} },
    nativeTheme: { shouldUseDarkColors: false }, powerMonitor: { on() {} },
    desktopCapturer: { getSources: async () => [] },
    systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => "granted" },
  };
  const childProcess = {
    // (o.execFile answers a program main asks something of: true when it did. Windows' registry is not there otherwise.)
    execFile: (cmd, args, opts, cb) => {
      if (o.execFile && o.execFile(cmd, args, cb)) return;
      if (/reg\.exe$/i.test(cmd)) { setImmediate(() => cb(new Error("no registry in tests"), "")); return; }
      dictation.push(["keystroke", cmd, args]); setImmediate(() => cb && cb(null, "", ""));
    },
    spawn: () => { throw new Error("nothing is spawned here"); },
  };
  const realFront = require("../context/frontApp.js");
  const infos = (o.infos || [NOTES]).slice();
  const frontApp = {
    frontInfo: async () => (infos.length > 1 ? infos.shift() : infos[0]),
    focusedField: async () => ({ kind: "message", label: "Message", before: "Dear Sam," }),
    warmUp() {}, shutDown() {}, label: realFront.label, looksSensitive: realFront.looksSensitive, alsoSensitive() {},
    isPrivate: realFront.isPrivate, privateWindowsOk: realFront.privateWindowsOk, offLimits: realFront.offLimits,
  };
  const driver = {
    available: () => true, start() {}, stop() {},
    snapshot: async () => ({ ok: false, error: "unsupported" }),
    // Which dictation it was asked during (how many had started by then).
    caret: (opt) => {
      carets.push(Object.assign({ during: dictation.filter(([w, ch]) => w === "recorder" && ch === "start-recording").length }, opt));
      return o.caret ? o.caret() : Promise.resolve(answer());
    },
  };
  // Windows' named pipes are sockets in a folder here: this app's own, or one that two copies in a test share (o.pipes).
  const pipe = (at) => path.join(o.pipes || dir, String(at).replace(/^.*\\/, ""));
  const pipes = {
    createServer: (f) => { const s = net.createServer(f), listen = s.listen.bind(s); s.listen = (at, cb) => listen(pipe(at), cb); return s; },
    connect: (at) => net.connect(pipe(at)),
  };
  const fakes = {
    electron, net: pipes, child_process: childProcess, "../context/frontApp.js": frontApp, "../agent/driver/driver.js": driver,
    "../context/screenRead.js": { readScreen: async () => "Sam: are we still on for Friday?" },
    "./updater.js": { canSelfUpdate: () => false, update: async () => ({ ok: false }) },
    // No socket leaves the tests: each one main opens is a fake the test speaks the server's half on.
    "../runner/ws.js": {
      connectWs: async (url) => {
        const c = Object.assign(new EventEmitter(), { url, sent: [], open: true });
        c.send = (text) => { if (!c.open) return false; c.sent.push(JSON.parse(text)); return true; };
        c.close = () => { c.open = false; };
        sockets.push(c);
        return c;
      },
    },
  };
  const req = (id) => {
    if (Object.prototype.hasOwnProperty.call(fakes, id)) return fakes[id];
    if (id === "uiohook-napi") { if (hook) return { uIOhook: hook, UiohookKey }; throw new Error("no key hook in tests"); }
    if (!id.startsWith(".")) return require(id);
    // main.js's own files beside it (src/main/) run as it does, fakes and all.
    const file = require.resolve(path.join(path.dirname(MAIN_JS), id));
    return path.dirname(file) === path.dirname(MAIN_JS) ? load(file) : require(file);
  };
  // The process as main sees it: this one, with what a test says of it (o.process: its platform, its arguments).
  const proc = new Proxy(process, { get: (t, k) => (o.process && k in o.process ? o.process[k] : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  // Its timers never keep the tests alive, and all of them go with it.
  const T = (set) => (f, ms, ...a) => { const t = set(f, ms, ...a); if (t && t.unref) t.unref(); timers.add(t); return t; };
  // Each file once per main process, with the fakes above, these timers and a fetch that never answers.
  const loaded = new Map();
  function load(file, source) {
    if (loaded.has(file)) return loaded.get(file).exports;
    const mod = { exports: {} };
    loaded.set(file, mod);
    const src = source || fs.readFileSync(file, "utf8");
    const wrapped = vm.runInThisContext("(function (exports, require, module, __filename, __dirname, setTimeout, setInterval, fetch, process) {" + src + "\n})", { filename: file });
    wrapped(mod.exports, req, mod, file, path.dirname(file), T(setTimeout), T(setInterval), async (url, init) => { fetches.push([String(url), init]); return new Response("{}", { status: 503 }); }, proc);
    return mod.exports;
  }
  const quiet = { log: console.log, warn: console.warn };
  console.warn = () => {}; console.log = () => {};
  try {
    load(MAIN_JS, o.source);
  } finally { Object.assign(console, quiet); }
  const win = (file) => windows.find((w) => w.file === file && !w.destroyed);
  const from = (file) => ({ sender: win(file).webContents });
  return {
    dictation, guide, pills, carets, ipc, handles, windows, win, dir, app, notifications, sockets, fetches, opened, protocols, screen: screenEvents,
    /** The tray's menu as it is now: its template's items. */
    tray: () => (trayMenus.length ? trayMenus[trayMenus.length - 1].t : []),
    // Main is up: 20 ms, and every window's page loaded. The 20 ms alone were not enough on a slow or a cold machine, where the
    // start itself takes longer: a page's load then came after what the test had said to main (app:talkTo) and cleared it.
    ready: async () => {
      await sleep(20);
      for (let i = 0; windows.some((w) => w.loading) && i < 200; i++) await sleep(5);
    },
    // The hotkey (the first accelerator main registers is dictation's).
    hotkey: () => shortcuts[0](),
    fromRecorder: (ch, p) => ipc.emit(ch, from("src/dictation/recorder/recorder.html"), p),
    fromPill: (ch, p) => ipc.emit(ch, from("src/dictation/pill/pill.html"), p),
    fromApp: (ch, ...a) => ipc.emit(ch, from("src/app/app.html"), ...a),
    /** The window of this page in front (null: another app is). */
    focus: (file) => { focused = file ? win(file) : null; },
    /** A key on the fake hook (o.hook): its UiohookKey name, "down" or "up". */
    key: (name, dir) => { if (hook) hook.emit(dir === "up" ? "keyup" : "keydown", { keycode: UiohookKey[name] }); },
    /** What the app window was sent on a channel, in order. */
    appSent: (ch) => ((win("src/app/app.html") || {}).appSent || []).filter(([c]) => c === ch).map(([, m]) => m),
    invoke: (ch, sender, ...a) => handles.get(ch)({ sender }, ...a),
    sessions: () => dictation.filter(([w, ch]) => w === "recorder" && ch === "start-recording").map(([, , p]) => p.session),
    close: () => {
      for (const t of timers) clearTimeout(t);
      app.emit("will-quit");
      fs.rmSync(dir, { recursive: true, force: true });
      require("../../knobs.js").setKnobs({ labels: {}, flags: {} });
    },
  };
}

module.exports = { mainProcess, NOTES };
