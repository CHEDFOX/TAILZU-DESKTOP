// A site signed in or read on this computer (siteView.js, siteViewMain.js; the server's shared/types/sdui.ts "SiteView").
// What runs here: the pure rules, the main process's half against a stand-in Electron session, and the window's capability
// declaration. NOT run here: a real <webview> loading a real site (see docs/site-view.md).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const vm = require("node:vm");

const R = require("./siteView.js");
const M = require("./siteViewMain.js");
const { setupLiveViews, lockPrefs, LIVE_PARTITION } = require("./liveViewMain.js");
const { pageFiles } = require("./testkit.js");

const SCRIPTS = { shape: "({signIn:false})", findLogin: "({clicked:false})", read: "({wait:true})" };
const PROPS = { mode: "signin", url: "https://www.amazon.in/ap/signin", home: "https://www.amazon.in/", site: "www.amazon.in", hosts: ["amazon.in", "accounts.google.com"], scripts: SCRIPTS, session: { at: "/v1/sites/amazon/session" } };

test("a host is allowed when it is a listed host or a subdomain of one; the renderer and the main process agree", () => {
  const hosts = ["amazon.in", "Accounts.Google.com"];
  const table = [["amazon.in", true], ["www.amazon.in", true], ["a.b.amazon.in", true], ["evilamazon.in", false], ["amazon.in.evil.com", false],
    ["accounts.google.com", true], ["google.com", false], ["", false], [null, false], ["1.2.3.4", false]];
  for (const [h, ok] of table) {
    assert.strictEqual(M.hostAllowed(h, hosts), ok, String(h));
    assert.strictEqual(R.siteHostAllowed(h, hosts), ok, String(h));
  }
  assert.strictEqual(M.navAllowed("https://www.amazon.in/x", hosts), true);
  for (const u of ["http://www.amazon.in/", "https://evil.com/", "https://u:p@amazon.in/", "https://amazon.in:8443/", "javascript:1", "file:///etc/passwd", "data:text/html,x", "about:blank", "not a url"]) {
    assert.strictEqual(M.navAllowed(u, hosts), false, u);
    assert.strictEqual(R.siteHttpsHost(u) !== null && R.siteHostAllowed(R.siteHttpsHost(u), hosts), false, u);
  }
});

test("a partition is persist:x0-site-<valid host>, and nothing else is read back as one", () => {
  assert.strictEqual(M.sitePartition("www.Amazon.in"), "persist:x0-site-www.amazon.in");
  assert.strictEqual(M.siteHostOfPartition("persist:x0-site-www.amazon.in"), "www.amazon.in");
  for (const bad of ["tz-live", "persist:app", "persist:x0-site-", "persist:x0-site-localhost", "persist:x0-site-a b.com", "persist:x0-site-1.2.3.4", "persist:x0-site-evil.com/../x",
    "persist:x0-site-Amazon.in", "x0-site-amazon.in", "persist:x0-site-amazon.in:80", "persist:x0-site-.amazon.in", null, 5]) assert.strictEqual(M.siteHostOfPartition(bad), null, String(bad));
  for (const bad of ["", "localhost", "a_b.com", "x.com/path", "x.com:8080", "1.2.3.4", null]) assert.strictEqual(M.sitePartition(bad), null, String(bad));
  assert.notStrictEqual(M.sitePartition("amazon.in"), M.sitePartition("swiggy.com"));
});

test("a cookie of the server's becomes Electron's: url from the domain without its dot and the path, sameSite mapped, expiry in seconds", () => {
  const hosts = ["amazon.in"];
  const c = M.toElectronCookie({ name: "session-id", value: "v1", domain: ".amazon.in", path: "/gp", expires: 2000000000, secure: true, httpOnly: true, sameSite: "none" }, hosts, 1700000000);
  assert.deepStrictEqual(c, { url: "https://amazon.in/gp", name: "session-id", value: "v1", path: "/gp", domain: ".amazon.in", secure: true, httpOnly: true, sameSite: "no_restriction", expirationDate: 2000000000 });
  assert.strictEqual(M.toElectronCookie({ name: "a", value: "", domain: ".amazon.in", path: "/", sameSite: "lax" }, hosts).sameSite, "lax");
  assert.strictEqual(M.toElectronCookie({ name: "a", value: "", domain: ".amazon.in", path: "/", sameSite: "strict" }, hosts).sameSite, "strict");
  assert.ok(!("sameSite" in M.toElectronCookie({ name: "a", value: "", domain: ".amazon.in", path: "/" }, hosts)));
  // a host-only cookie (no leading dot) stays host-only: no `domain`; a session cookie has no expiry
  const h = M.toElectronCookie({ name: "a", value: "b", domain: "www.amazon.in", path: "/" }, hosts);
  assert.deepStrictEqual(h, { url: "https://www.amazon.in/", name: "a", value: "b", path: "/", secure: false });
  // __Host- and __Secure- are secure whatever the server said
  assert.strictEqual(M.toElectronCookie({ name: "__Host-x", value: "b", domain: "www.amazon.in", path: "/" }, hosts).secure, true);
  // refused: spent, another site's, malformed
  assert.strictEqual(M.toElectronCookie({ name: "a", value: "b", domain: ".amazon.in", path: "/", expires: 1600000000 }, hosts, 1700000000), null);
  assert.strictEqual(M.toElectronCookie({ name: "a", value: "b", domain: ".evil.com", path: "/" }, hosts), null);
  for (const bad of [null, {}, { name: "", value: "x", domain: ".amazon.in" }, { name: "a", value: 1, domain: ".amazon.in" }]) assert.strictEqual(M.toElectronCookie(bad, hosts), null);
  // and back
  assert.deepStrictEqual(M.fromElectronCookie({ name: "a", value: "b", domain: ".amazon.in", path: "/", expirationDate: 5, secure: true, httpOnly: true, sameSite: "no_restriction" }),
    { name: "a", value: "b", domain: ".amazon.in", path: "/", expires: 5, secure: true, httpOnly: true, sameSite: "none" });
  assert.deepStrictEqual(M.fromElectronCookie({ name: "a", value: "b", domain: "x.amazon.in", path: "/", sameSite: "unspecified" }), { name: "a", value: "b", domain: "x.amazon.in", path: "/" });
});

test("localStorage rows are kept only for an allowed https origin, within the limits", () => {
  const by = M.storageByOrigin([["https://www.amazon.in", "k", "v"], ["https://evil.com", "k", "v"], ["http://www.amazon.in", "k", "v"], ["https://www.amazon.in", "big", "x".repeat(8193)], ["https://www.amazon.in", "", "v"], ["https://www.amazon.in", 1, "v"], ["bad"]], ["amazon.in"]);
  assert.deepStrictEqual([...by], [["https://www.amazon.in", [["k", "v"]]]]);
  assert.strictEqual([...M.storageByOrigin(Array.from({ length: 300 }, (_, i) => ["https://amazon.in", "k" + i, "v"]), ["amazon.in"])][0][1].length, 200);
  const js = M.writeStorageScript([["a'\"</script>", String.fromCharCode(0x2028)]]);
  assert.ok(js.indexOf(String.fromCharCode(0x2028)) === -1);
  assert.strictEqual(vm.runInNewContext(js, { localStorage: { setItem() {} } }), 1);
  assert.ok(M.sessionPathOk("/v1/sites/amazon/session") && !M.sessionPathOk("//evil.com/x") && !M.sessionPathOk("https://evil.com/v1/x") && !M.sessionPathOk("/v1/../admin") && !M.sessionPathOk("/other"));
});

test("the node's props are checked: https only, the start on an allowed host, scripts present, a session path under /v1/", () => {
  const ok = R.siteSourceOf(PROPS);
  assert.strictEqual(ok.mode, "signin");
  assert.strictEqual(ok.at, "/v1/sites/amazon/session");
  assert.strictEqual(ok.home, "https://www.amazon.in/");
  assert.strictEqual(R.siteSourceOf({ ...PROPS, session: undefined }).at, "");
  for (const bad of [{ url: "http://www.amazon.in/" }, { url: "https://evil.com/" }, { mode: "other" }, { site: "Amazon" }, { hosts: [] }, { scripts: { shape: "x" } }, { session: { at: "https://evil.com/x" } }, { session: { at: "/v1/../x" } }, { url: "javascript:1" }]) {
    assert.strictEqual(R.siteSourceOf({ ...PROPS, ...bad }), null, JSON.stringify(bad));
  }
  assert.strictEqual(R.siteSourceOf({ ...PROPS, home: "https://evil.com/" }).home, "");
  assert.notStrictEqual(R.siteKey(R.siteSourceOf(PROPS)), R.siteKey(R.siteSourceOf({ ...PROPS, mode: "read" })));
});

test("what a script answers is trusted for its named fields only", () => {
  assert.deepStrictEqual(R.siteShapeOf({ url: "u", title: "t", signIn: "yes", loginLink: true, extra: 1 }), { url: "u", title: "t", signIn: false, loginLink: true });
  assert.strictEqual(R.siteShapeOf("x"), null);
  assert.deepStrictEqual(R.siteReadOf({ wait: true }), { wait: true });
  assert.deepStrictEqual(R.siteReadOf({ url: "u", title: "t", text: "hi", elements: [1], more: 2 }), { url: "u", title: "t", text: "hi", elements: [1] });
  assert.strictEqual(R.siteReadOf({ nothing: 1 }), null);
  assert.strictEqual(vm.runInNewContext(R.siteExpr("({a:1}) // comment")).a, 1);
  assert.strictEqual(vm.runInNewContext(R.siteExpr("nope.nope")), null);
});

test("the sign-in walk: press Sign in once, then home once, and complete only after a sign-in has been on screen", () => {
  const step = (shape, st, home = true) => R.siteNext(shape, st, home);
  let r = step({ signIn: false, loginLink: true }, {});
  assert.strictEqual(r.move, "findLogin");
  r = step({ signIn: false, loginLink: true }, r.st);                     // pressed, nothing happened yet: home
  assert.strictEqual(r.move, "home");
  r = step({ signIn: false, loginLink: true }, r.st);                     // at home: press again
  assert.strictEqual(r.move, "findLogin");
  r = step({ signIn: false, loginLink: true }, r.st);                     // home was tried once: wait
  assert.strictEqual(r.move, "wait");
  r = step({ signIn: true, loginLink: false }, r.st);
  assert.strictEqual(r.st.seenSignIn, true);
  assert.strictEqual(step({ signIn: false, loginLink: true }, r.st).move, "wait");   // an interstitial with a login link: not through
  assert.strictEqual(step({ signIn: false, loginLink: false }, r.st).move, "complete");
  // never a sign-in on screen: already signed in is not "through"
  assert.strictEqual(step({ signIn: false, loginLink: false }, {}, false).move, "wait");
  assert.strictEqual(step({ signIn: false, loginLink: false }, {}, true).move, "home");
  assert.strictEqual(step(null, {}).move, "wait");
});

// ------------------------------------------------------------------ the main process

function fakeSession() {
  const jar = [];
  const handlers = {};
  return {
    jar, handlers,
    cookies: {
      get: async () => jar.map((c) => ({ ...c })),
      set: async (d) => { jar.push({ name: d.name, value: d.value, domain: d.domain || new URL(d.url).hostname, path: d.path, secure: d.secure, httpOnly: !!d.httpOnly, sameSite: d.sameSite || "unspecified", expirationDate: d.expirationDate, url: d.url }); },
      remove: async (url, name) => { const u = new URL(url); const i = jar.findIndex((c) => c.name === name && c.domain.replace(/^\./, "") === u.hostname); if (i >= 0) jar.splice(i, 1); },
      flushStore: async () => {},
    },
    setPermissionRequestHandler: (f) => { handlers.req = f; }, setPermissionCheckHandler: (f) => { handlers.check = f; }, on: (ev, f) => { handlers[ev] = f; },
  };
}

function guestFake(ses, url, o = {}) {
  const g = { id: 9, session: ses, getURL: () => url, executed: [], on: (ev, f) => { g[ev] = f; }, setWindowOpenHandler: (f) => { g.open = f; }, loadURL: async (u) => { g.loaded = u; },
    executeJavaScript: async (code) => { g.executed.push(code); return o.run ? o.run(code) : 1; } };
  return g;
}

test("open: the account's session is put in the site's own partition first (its old cookies for the site removed); 404 signs out; a failure keeps what is there", async () => {
  const ses = fakeSession();
  const seen = [];
  const partitions = [];
  let answer = { status: 200, json: { cookies: [{ name: "at", value: "NEW", domain: ".amazon.in", path: "/", sameSite: "lax", expires: 4102444800 }, { name: "x", value: "y", domain: ".evil.com", path: "/" }], storage: [["https://www.amazon.in", "tok", "1"]] } };
  const sites = M.createSites({ session: { fromPartition: (p) => { partitions.push(p); return ses; } }, api: async (m, p, b) => { seen.push([m, p, b]); if (answer instanceof Error) throw answer; return answer; }, guestOf: () => null, now: () => 1700000000000 });
  ses.jar.push({ name: "at", value: "OLD", domain: ".amazon.in", path: "/" }, { name: "other", value: "keep", domain: "unrelated.com", path: "/" });
  assert.deepStrictEqual(await sites.open({ site: "www.amazon.in", hosts: ["amazon.in"], at: "/v1/sites/amazon/session" }), { ok: true, partition: "persist:x0-site-www.amazon.in" });
  assert.deepStrictEqual(partitions, ["persist:x0-site-www.amazon.in"]);
  assert.deepStrictEqual(seen, [["GET", "/v1/sites/amazon/session", undefined]]);
  assert.deepStrictEqual(ses.jar.map((c) => [c.name, c.value, c.sameSite]), [["other", "keep", undefined], ["at", "NEW", "lax"]]);
  assert.strictEqual(sites.has("persist:x0-site-www.amazon.in"), true);
  // permissions refused, downloads cancelled
  let got = null; ses.handlers.req({}, "media", (g) => { got = g; });
  assert.strictEqual(got, false); assert.strictEqual(ses.handlers.check(), false);
  let stopped = false; ses.handlers["will-download"]({ preventDefault: () => { stopped = true; } }); assert.ok(stopped);
  // 404: signed out everywhere
  answer = { status: 404, json: null };
  await sites.open({ site: "www.amazon.in", hosts: ["amazon.in"], at: "/v1/sites/amazon/session" });
  assert.deepStrictEqual(ses.jar.map((c) => c.name), ["other"]);
  // any other failure: what the partition has stays
  ses.jar.push({ name: "mine", value: "1", domain: ".amazon.in", path: "/" });
  for (answer of [{ status: 500, json: null }, new Error("offline")]) await sites.open({ site: "www.amazon.in", hosts: ["amazon.in"], at: "/v1/sites/amazon/session" });
  assert.deepStrictEqual(ses.jar.map((c) => c.name), ["other", "mine"]);
  // a bad site, no hosts, or a path off /v1/ opens nothing
  for (const bad of [{ site: "localhost", hosts: ["amazon.in"] }, { site: "a.com", hosts: [] }, { site: "a.com", hosts: ["a.com"], at: "https://evil.com/v1/x" }, null]) assert.deepStrictEqual(await sites.open(bad), { ok: false });
});

test("storage rows are written once, when the first page of their origin has loaded; save sends every cookie of the site (httpOnly too) and the page's storage, and never an empty jar", async () => {
  const ses = fakeSession();
  const puts = [];
  let guest;
  const reads = JSON.stringify({ origin: "https://www.amazon.in", rows: [["k", "v"]] });
  const sites = M.createSites({
    session: { fromPartition: () => ses },
    api: async (m, p, b) => { if (m === "PUT") { puts.push([p, b]); return { status: 204, json: null }; } return { status: 200, json: { cookies: [{ name: "at", value: "A", domain: ".amazon.in", path: "/", httpOnly: true }], storage: [["https://www.amazon.in", "tok", "1"]] } }; },
    guestOf: () => guest, now: () => 1700000000000,
  });
  await sites.open({ site: "www.amazon.in", hosts: ["amazon.in"], at: "/v1/s" });
  guest = guestFake(ses, "https://accounts.example/", { run: (c) => (c.includes("setItem") ? 1 : reads) });
  assert.strictEqual(await sites.storage(9), 0);                       // another origin: nothing yet
  guest = guestFake(ses, "https://www.amazon.in/home", { run: (c) => (c.includes("setItem") ? 1 : reads) });
  assert.strictEqual(await sites.storage(9), 1);
  assert.match(guest.executed[0], /setItem/);
  assert.strictEqual(await sites.storage(9), 0);                       // once
  ses.jar.push({ name: "stray", value: "z", domain: ".unrelated.com", path: "/" });
  assert.strictEqual(await sites.save(9), true);
  assert.strictEqual(puts.length, 1);
  assert.strictEqual(puts[0][0], "/v1/s");
  assert.deepStrictEqual(puts[0][1].cookies, [{ name: "at", value: "A", domain: ".amazon.in", path: "/", httpOnly: true }]);
  assert.deepStrictEqual(puts[0][1].storage, [["https://www.amazon.in", "k", "v"]]);
  // a webContents that is not this site's partition is nothing
  guest = guestFake(fakeSession(), "https://www.amazon.in/");
  assert.strictEqual(await sites.save(9), false);
  assert.strictEqual(await sites.storage(9), 0);
  // an empty jar must not wipe the account's session
  ses.jar.length = 0; guest = guestFake(ses, "https://www.amazon.in/");
  assert.strictEqual(await sites.save(9), false);
  assert.strictEqual(puts.length, 1);
});

test("the gate: a registered site partition keeps its own, locked, with no preload; anything else is the in-memory tz-live", async () => {
  const ses = fakeSession();
  const sites = M.createSites({ session: { fromPartition: () => ses }, api: async () => ({ status: 404, json: null }), guestOf: () => null });
  const on = {};
  const live = fakeSession();
  setupLiveViews({ app: { on: (ev, f) => { on[ev] = f; } }, session: { fromPartition: () => live }, path: { join: (...a) => a.join("/") }, isAppWindow: (c) => c === appContents, sites, siteHostOfPartition: M.siteHostOfPartition });
  const appContents = { on: (ev, f) => { appContents[ev] = f; }, send() {}, isDestroyed: () => false };
  on["web-contents-created"]({}, appContents);
  const attach = (params) => { let refused = false; const wp = { nodeIntegration: true, preload: "/evil.js", partition: "persist:app" }; appContents["will-attach-webview"]({ preventDefault: () => { refused = true; } }, wp, params); return { refused, wp, params }; };
  const P = "persist:x0-site-www.amazon.in";
  // not registered yet: refused
  assert.strictEqual(attach({ src: "https://www.amazon.in/", partition: P }).refused, true);
  await sites.open({ site: "www.amazon.in", hosts: ["amazon.in"] });
  const a = attach({ src: "https://www.amazon.in/", partition: P, preload: "/evil.js" });
  assert.strictEqual(a.refused, false);
  assert.strictEqual(a.params.partition, P);
  assert.ok(!("preload" in a.params));
  assert.deepStrictEqual({ n: a.wp.nodeIntegration, i: a.wp.contextIsolation, s: a.wp.sandbox, w: a.wp.webSecurity, p: a.wp.partition, pre: a.wp.preload }, { n: false, i: true, s: true, w: true, p: P, pre: undefined });
  assert.strictEqual(attach({ src: "http://www.amazon.in/", partition: P }).refused, true);                       // https only
  // the site-looking names that are not valid, the app's own, a different site's: forced to tz-live (or refused when it looks like a site's)
  for (const part of ["persist:app", "persist:x0-site-", "persist:x0-site-localhost", "", undefined]) {
    const b = attach({ src: "https://x.example/", partition: part });
    assert.strictEqual(b.refused, false, String(part));
    assert.strictEqual(b.params.partition, LIVE_PARTITION, String(part));
    assert.strictEqual(b.wp.partition, LIVE_PARTITION);
  }
  assert.strictEqual(attach({ src: "https://x.example/", partition: "persist:x0-site-swiggy.com" }).refused, true);
  assert.strictEqual(lockPrefs({}, "/g.js").preload, "/g.js");
  // the site's guest: only its hosts; a popup to an allowed host loads in the same view
  const g = guestFake(ses, "https://www.amazon.in/");
  appContents["did-attach-webview"]({}, g);
  assert.deepStrictEqual(g.open({ url: "https://www.amazon.in/pay" }), { action: "deny" });
  assert.strictEqual(g.loaded, "https://www.amazon.in/pay");
  g.loaded = null;
  assert.deepStrictEqual(g.open({ url: "https://evil.com/" }), { action: "deny" });
  assert.strictEqual(g.loaded, null);
  const blocked = (ev, url, extra) => { let b = false; g[ev]({ preventDefault: () => { b = true; }, url, ...extra }, url); return b; };
  assert.strictEqual(blocked("will-navigate", "https://evil.com/"), true);
  assert.strictEqual(blocked("will-navigate", "https://smile.amazon.in/"), false);
  assert.strictEqual(blocked("will-redirect", "http://www.amazon.in/"), true);
  assert.strictEqual(blocked("will-redirect", "https://evil.com/"), true);
  assert.strictEqual(blocked("will-frame-navigate", "https://evil.com/", { isMainFrame: true }), true);
  assert.strictEqual(blocked("will-frame-navigate", "https://captcha.example/", { isMainFrame: false }), false);
  assert.strictEqual(blocked("will-frame-navigate", "javascript:1", { isMainFrame: false }), true);
});

// ------------------------------------------------------------------ the window

test("a window that can make a webview and has the site calls declares SiteView, SiteViewWait and SiteViewSession; otherwise none", () => {
  const caps = (o) => {
    const noop = () => {};
    const g = {
      console: { warn: noop, log: noop, error: noop }, setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Object, Array, String, Number, Math, Date, RegExp, Error, Proxy, Set, Map, URL, TextEncoder, btoa, atob,
      navigator: { language: "en-IN", onLine: true }, innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2, addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }),
      localStorage: { getItem: () => null, setItem: noop },
      document: { addEventListener: noop, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: null, createElement: (tag) => (tag === "webview" ? { loadURL() {} } : { setAttribute: noop, style: {} }) },
      tailzuApp: Object.assign({ env: () => new Promise(() => {}), onKnobs: noop, onNavigate: noop, onDictated: noop, onNotes: noop, askSetup: async () => null, onAskSetup: noop, openExternal: noop }, o),
    };
    g.window = g;
    const ctx = vm.createContext(g);
    for (const f of pageFiles(["knobs.js", "sdui.js", "liveView.js", "siteView.js"])) vm.runInContext(fs.readFileSync(f, "utf8"), ctx, { filename: f });
    vm.runInContext("ENV = { baseUrl: 'https://api.test' }", ctx);
    return vm.runInContext("capabilities().components", ctx);
  };
  const withSite = caps({ siteOpen: async () => ({ ok: false }) });
  for (const c of ["LiveView", "SiteView", "SiteViewWait", "SiteViewSession"]) assert.ok(withSite.includes(c), c);
  const without = caps({});
  assert.ok(without.includes("LiveView") && !without.includes("SiteView") && !without.includes("SiteViewWait") && !without.includes("SiteViewSession"));
});
