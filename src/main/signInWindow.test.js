// Connecting an app inside the app (signInWindow.js): what the window may show, when it closes itself, and what it answers.
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { makeSignInWindows, mayShow, isDonePage, shownHost, barHtml, BROWSER_LINK, BAR } = require("./signInWindow.js");

const BASE = "https://api.x0bot.com";

test("shows https pages and this computer's own http; never a scheme of its own, a file, or an address with a password", () => {
  assert.equal(mayShow("https://github.com/login/oauth/authorize?client_id=x"), true);
  assert.equal(mayShow("http://localhost:8787/v1/connectors/callback"), true);
  assert.equal(mayShow("http://github.com/login"), false);
  assert.equal(mayShow("file:///etc/passwd"), false);
  assert.equal(mayShow("tulmi://screen/assistant_apps"), false);
  assert.equal(mayShow("javascript:alert(1)"), false);
  assert.equal(mayShow("https://me:pw@github.com/"), false);
  assert.equal(mayShow("not a url"), false);
});

test("knows the server's done pages, on the server's own origin only", () => {
  assert.equal(isDonePage(`${BASE}/v1/connectors/callback?code=1&state=2`, BASE), true);
  assert.equal(isDonePage(`${BASE}/v1/code/github/callback?installation_id=3`, BASE), true);
  assert.equal(isDonePage(`${BASE}/v1/code/github/signin/callback?code=4`, BASE), true);
  assert.equal(isDonePage("https://evil.example/v1/connectors/callback", BASE), false);
  assert.equal(isDonePage(`${BASE}/v1/connectors`, BASE), false);
  assert.equal(isDonePage("https://github.com/login", BASE), false);
});

test("the strip shows the host and whether it is secure, and its words are text", () => {
  assert.deepEqual(shownHost("https://zapier.com/app/login?next=x"), { host: "zapier.com", secure: true });
  assert.deepEqual(shownHost("nope"), { host: "", secure: false });
  const html = barHtml("<b>Open</b>");
  assert.ok(html.includes("&lt;b&gt;Open&lt;/b&gt;"));
  assert.ok(html.includes(BROWSER_LINK));
});

/** Electron, played: a window, a view, a session; every load recorded. */
function rig(o = {}) {
  const made = { windows: [], views: [], sessions: [], external: [] };
  const contents = (loads) => {
    const wc = Object.assign(new EventEmitter(), {
      url: "", destroyed: false, scripts: [], openHandler: null,
      loadURL(u) { this.url = u; loads.push(u); return Promise.resolve(); },
      getURL() { return this.url; }, isDestroyed() { return this.destroyed; }, close() { this.destroyed = true; },
      setWindowOpenHandler(f) { this.openHandler = f; },
      executeJavaScript(s) { this.scripts.push(s); return Promise.resolve(); },
    });
    return wc;
  };
  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super(); this.opts = opts; this.destroyed = false; this.visible = false; this.loads = [];
      this.webContents = contents(this.loads);
      this.children = [];
      this.contentView = { addChildView: (v) => this.children.push(v) };
      made.windows.push(this);
    }
    getContentSize() { return [500, 700]; }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit("closed"); }
  }
  class WebContentsView {
    constructor(opts) { this.opts = opts; this.loads = []; this.webContents = contents(this.loads); this.bounds = null; made.views.push(this); }
    setBounds(b) { this.bounds = b; }
  }
  const session = {
    fromPartition(name, opts) {
      const s = Object.assign(new EventEmitter(), { name, opts, cleared: 0, perm: null,
        setPermissionRequestHandler(f) { this.perm = f; }, setPermissionCheckHandler() {}, clearStorageData() { this.cleared += 1; } });
      made.sessions.push(s);
      return s;
    },
  };
  const w = makeSignInWindows({
    BrowserWindow, WebContentsView, session, openExternal: (u) => made.external.push(u),
    parent: () => null, baseUrl: () => BASE, size: { width: 500, height: 700 }, text: (_k, f) => f, closeAfterMs: 5, ...o,
  });
  return { w, made };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("opens the page below the strip, in a partition of its own that refuses every permission", async () => {
  const { w, made } = rig();
  void w.open("https://github.com/login/oauth/authorize?client_id=x");
  await tick();
  const [win] = made.windows, [view] = made.views, [ses] = made.sessions;
  assert.deepEqual(view.loads, ["https://github.com/login/oauth/authorize?client_id=x"]);
  assert.deepEqual(view.bounds, { x: 0, y: BAR, width: 500, height: 700 - BAR });
  assert.ok(view.opts.webPreferences.partition.startsWith("x0-signin-"));
  assert.equal(view.opts.webPreferences.partition, ses.name);
  assert.equal(view.opts.webPreferences.sandbox, true);
  assert.equal(view.opts.webPreferences.nodeIntegration, false);
  let granted = null; ses.perm(null, "media", (v) => { granted = v; });
  assert.equal(granted, false);
  assert.ok(win.loads[0].startsWith("data:text/html"));
  assert.ok(win.webContents.scripts.some((s) => s.includes('"github.com"')));
});

test("closes itself once the server's done page has loaded, answers done, and wipes the partition", async () => {
  const { w, made } = rig();
  const answer = w.open("https://zapier.com/app/login");
  await tick();
  const wc = made.views[0].webContents;
  wc.url = `${BASE}/v1/connectors/callback?code=1&state=2`;
  wc.emit("did-finish-load");
  assert.deepEqual(await answer, { done: true });
  assert.equal(made.windows[0].destroyed, true);
  assert.equal(made.sessions[0].cleared, 1);
  assert.equal(w.isOpen, false);
});

test("a page that only looks like ours does not close it", async () => {
  const { w, made } = rig();
  void w.open("https://zapier.com/app/login");
  await tick();
  const wc = made.views[0].webContents;
  wc.url = "https://evil.example/v1/connectors/callback";
  wc.emit("did-finish-load");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(made.windows[0].destroyed, false);
  w.close();
});

test("closed by the person: not done", async () => {
  const { w, made } = rig();
  const answer = w.open("https://github.com/login");
  await tick();
  made.windows[0].destroy();
  assert.deepEqual(await answer, { done: false });
});

test("Open in browser hands the page it is on to the system browser and closes", async () => {
  const { w, made } = rig();
  const answer = w.open("https://github.com/login");
  await tick();
  made.views[0].webContents.url = "https://github.com/sessions/two-factor";
  let stopped = false;
  made.windows[0].webContents.emit("will-navigate", { preventDefault: () => { stopped = true; } }, BROWSER_LINK);
  assert.equal(stopped, true);
  assert.deepEqual(await answer, { done: false, browser: true });
  assert.deepEqual(made.external, ["https://github.com/sessions/two-factor"]);
});

test("the page may not leave https, a new window loads in place, and the done page's app link just closes it", async () => {
  const { w, made } = rig();
  const answer = w.open("https://github.com/login");
  await tick();
  const wc = made.views[0].webContents;
  let stopped = 0;
  const ev = () => ({ preventDefault: () => { stopped += 1; } });
  wc.emit("will-navigate", ev(), "file:///etc/hosts");
  wc.emit("will-redirect", ev(), "http://github.com/");
  wc.emit("will-navigate", ev(), "https://github.com/session");
  assert.equal(stopped, 2);
  assert.deepEqual(wc.openHandler({ url: "https://accounts.example/popup" }), { action: "deny" });
  assert.equal(made.views[0].loads.at(-1), "https://accounts.example/popup");
  wc.openHandler({ url: "file:///x" });
  assert.equal(made.views[0].loads.at(-1), "https://accounts.example/popup");
  wc.url = `${BASE}/v1/code/github/callback?installation_id=1`;
  wc.emit("will-navigate", ev(), "tulmi://screen/assistant_apps?entry=link");
  assert.deepEqual(await answer, { done: true });
});

test("refuses an address it may not show, and a second sign-in ends the first", async () => {
  const { w, made } = rig();
  assert.deepEqual(await w.open("file:///x"), { done: false, refused: true });
  assert.equal(made.windows.length, 0);
  const first = w.open("https://github.com/login");
  await tick();
  void w.open("https://zapier.com/app/login");
  assert.deepEqual(await first, { done: false });
  assert.equal(made.windows.length, 2);
  w.close();
});
