/**
 * SiteView IN THE WINDOW: a real site the person signs in to here, or reads here (the server's shared/types/sdui.ts "SiteView").
 * Loaded after sdui/, whose state, actions and painting it uses; siteViewMain.js is the main process's half (the partition, the
 * session's cookies, the navigation rules). Mirrors liveView.js: the node draws an empty slot, the webview is a layer in #main laid
 * over it (wireSite), kept by its source across paints, dropped when a paint has no slot for it.
 *
 * THE SESSION NEVER PASSES THROUGH THIS WINDOW. `tailzuApp.siteOpen` has the main process fetch the account's session and put its
 * cookies in the site's own partition BEFORE this file creates the webview; `siteStorage` has it write the localStorage rows once
 * the first page of their origin has loaded; `siteSave` has it collect cookies and storage and send them to the server. What comes
 * back here is a yes or a count. This file holds no cookie and no storage row, ever.
 *
 * mode "signin": drawn full size under a plain bar that always names the host the person is on. After each load or navigation (and
 * every 1.5 s, for pages that change without one) it asks `scripts.shape`. If the first page is not a sign-in and has a login link it
 * runs `scripts.findLogin` once; if there was nothing to press and `home` is given it loads `home` once and tries again. A sign-in
 * that has been on screen and then gives way to a page with neither a sign-in nor a login link means the person is through:
 * the session is saved, THEN on.onComplete runs with { site, url }.
 *
 * mode "read": never seen (a layer off the screen, loaded for real). When it finishes loading it evaluates `scripts.read`; an
 * answer of { wait: true } is asked again every 2 s. A page object runs on.onResult once, then the refreshed session is saved.
 * on.onError: a load failure, or nothing within 25 s (40 s in all if it was waiting).
 *
 * The scripts are the server's expressions, run in the site's page (never in this window), and what they return is untrusted: only
 * the fields named here are taken, as strings and booleans, cut to a size.
 */
/* eslint-env browser */

const SITE_READ_MS = 25000;
const SITE_READ_WAIT_MS = 40000;
const SITE_ASK_MS = 2000;
const SITE_POLL_MS = 1500;
const SITE_BAR_H = 30;
const SITE_SCRIPT_MAX = 100000;
const SITE_TEXT_MAX = 400000;

// ------------------------------------------------------------------------- the rules (pure; siteView.test.js)

const SITE_HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function siteValidHost(h) {
  if (typeof h !== "string") return null;
  const s = h.trim().toLowerCase();
  return SITE_HOST_RE.test(s) ? s : null;
}

/** Is `host` one of `hosts`, or under one? (The same rule as siteViewMain.js hostAllowed, which the main process enforces.) */
function siteHostAllowed(host, hosts) {
  const h = siteValidHost(host);
  if (!h || !Array.isArray(hosts)) return false;
  return hosts.some((x) => { const v = siteValidHost(x); return !!v && (h === v || h.endsWith("." + v)); });
}

/** The host of an https address (no credentials, no port), or null. */
function siteHttpsHost(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  return siteValidHost(u.hostname);
}

/** Does the page's `at` name a path the app may call (the main process checks it again)? */
function siteSessionAt(p) {
  const at = p && p.session && typeof p.session === "object" ? p.session.at : undefined;
  const ok = typeof at === "string" && /^\/v1\/[^\s#\\]*$/.test(at) && at.indexOf("//") === -1 && at.length <= 300;
  return ok && !at.split("?")[0].split("/").some((seg) => seg === ".." || seg === ".") ? at : "";
}

/** What the node asks for, checked: { mode, url, home, site, hosts, scripts, at } or null when nothing may be shown. */
function siteSourceOf(p) {
  p = p || {};
  if (p.mode !== "signin" && p.mode !== "read") return null;
  const site = siteValidHost(p.site);
  const hosts = Array.isArray(p.hosts) ? p.hosts.map(siteValidHost).filter(Boolean).slice(0, 40) : [];
  if (!site || !hosts.length) return null;
  const sc = p.scripts;
  if (!sc || typeof sc !== "object") return null;
  for (const k of ["shape", "findLogin", "read"]) if (typeof sc[k] !== "string" || sc[k].length > SITE_SCRIPT_MAX) return null;
  const url = typeof p.url === "string" ? p.url.trim() : "";
  const h = siteHttpsHost(url);
  if (!h || !siteHostAllowed(h, hosts)) return null;
  let home = "";
  if (typeof p.home === "string" && p.home) {
    const hh = siteHttpsHost(p.home.trim());
    if (hh && siteHostAllowed(hh, hosts)) home = p.home.trim();
  }
  if (p.session !== undefined && p.session !== null && !siteSessionAt(p)) return null;
  return { mode: p.mode, url, home, site, hosts, scripts: { shape: sc.shape, findLogin: sc.findLogin, read: sc.read }, at: siteSessionAt(p) };
}

/** A short key for a source, so the same site keeps its webview across paints. */
function siteKey(src) {
  const s = src.mode + "|" + src.url + "|" + src.home + "|" + src.site + "|" + src.hosts.join(",") + "|" + src.at;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return "s" + h.toString(36) + "-" + s.length.toString(36);
}

/** The server's expression, as a script that answers its value, or null when it throws. */
function siteExpr(code) {
  return "(function(){try{return (\n" + String(code) + "\n)}catch(e){return null}})()";
}

const siteStr = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");

/** What `shape` answered: { url, title, signIn, loginLink }, or null. */
function siteShapeOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return { url: siteStr(raw.url, 2000), title: siteStr(raw.title, 300), signIn: raw.signIn === true, loginLink: raw.loginLink === true };
}

/** What `read` answered: { wait: true }, a page { url, title, text, elements }, or null (nothing usable yet). */
function siteReadOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.wait === true) return { wait: true };
  if (typeof raw.text !== "string" && !Array.isArray(raw.elements)) return null;
  return { url: siteStr(raw.url, 2000), title: siteStr(raw.title, 300), text: siteStr(raw.text, SITE_TEXT_MAX), elements: Array.isArray(raw.elements) ? raw.elements.slice(0, 2000) : [] };
}

/**
 * The sign-in's next step, from what `shape` said (pure). `st` = { seenSignIn, triedLogin, triedHome }; returns the move and the state.
 *   "complete"   through: a sign-in was on screen and this page has neither a sign-in nor a login link
 *   "findLogin"  press the site's own Sign in (once)
 *   "home"       nothing to press, and `home` has not been tried: load it
 *   "wait"       nothing to do now
 */
function siteNext(shape, st, hasHome) {
  const s = { seenSignIn: !!st.seenSignIn, triedLogin: !!st.triedLogin, triedHome: !!st.triedHome };
  if (!shape) return { move: "wait", st: s };
  if (shape.signIn) { s.seenSignIn = true; return { move: "wait", st: s }; }
  if (s.seenSignIn) return { move: shape.loginLink ? "wait" : "complete", st: s };
  if (shape.loginLink && !s.triedLogin) { s.triedLogin = true; return { move: "findLogin", st: s }; }
  if (!s.triedHome && hasHome) { s.triedHome = true; s.triedLogin = false; return { move: "home", st: s }; }
  return { move: "wait", st: s };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { siteSourceOf, siteKey, siteExpr, siteShapeOf, siteReadOf, siteNext, siteHostAllowed, siteHttpsHost, siteValidHost, siteSessionAt };
}

// ------------------------------------------------------------------------- the window

/** Can this window show a site: it can make a webview, and the main process has the site calls? */
function siteViewOn() {
  return typeof liveViewOn === "function" && liveViewOn() && !!window.tailzuApp && typeof window.tailzuApp.siteOpen === "function";
}

const SITES = new Map();     // key -> { key, layer, bar, wv, src, node, props, phase, ... }
let SITE_SLOTS = [];         // what this paint drew: [{ key, node, props, src }]

/** The slot a paint draws (sdui/nodes.js node()): an empty box (signin: full size; read: nothing). The site is a layer over it. */
function siteViewNode(n, p, s) {
  const src = siteSourceOf(p);
  if (!src || !siteViewOn()) {
    const words = esc(K.txt("siteView.error", "Couldn't open this site."));
    return '<div style="' + (s ? s + ";" : "") + 'display:flex;align-items:center;justify-content:center;"><span style="font-size:14px;color:#3d3d3d">' + words + "</span></div>";
  }
  const key = siteKey(src);
  SITE_SLOTS.push({ key, node: n, props: p, src });
  if (src.mode === "read") return '<div data-site="' + key + '" style="display:none"></div>';
  return '<div data-site="' + key + '" style="' + (s ? s + ";" : "") + 'position:relative;height:' + (typeof p.height === "number" ? p.height + "px" : "calc(100vh - 150px)") + ';min-height:420px"></div>';
}

/** After a paint: a layer over each signin slot, the same webview for the same site, and none for a site no longer drawn. */
function wireSite(view) {
  const slots = SITE_SLOTS;
  SITE_SLOTS = [];
  const here = new Set();
  for (const slot of slots) {
    const el = view.querySelector('[data-site="' + slot.key + '"]');
    if (!el) continue;
    here.add(slot.key);
    let site = SITES.get(slot.key);
    if (!site) { site = siteMake(slot); SITES.set(slot.key, site); }
    site.node = slot.node;
    site.props = slot.props;
    site.slot = el;
  }
  for (const [key, site] of SITES) if (!here.has(key)) siteDrop(site);
  sitePlace();
  siteFollow();
}

let SITE_RAF = 0;
function siteFollow() {
  if (SITE_RAF || !SITES.size || typeof requestAnimationFrame !== "function") return;
  const tick = () => {
    if (!SITES.size) { SITE_RAF = 0; return; }
    sitePlace();
    SITE_RAF = requestAnimationFrame(tick);
  };
  SITE_RAF = requestAnimationFrame(tick);
}

function siteDrop(site) {
  site.gone = true;
  clearTimeout(site.deadline); clearTimeout(site.retry); clearInterval(site.poll);
  try { site.layer.remove(); } catch { /* gone */ }
  SITES.delete(site.key);
}

const SITE_INK = "#0a0a0a", SITE_META = "#5c5c5c";

function siteMake(slot) {
  const read = slot.src.mode === "read";
  const layer = document.createElement("div");
  layer.className = "tz-site";
  // A read is never seen but is loaded for real: a full-size page off the screen. A sign-in sits over its slot.
  layer.setAttribute("style", read
    ? "position:fixed;left:-10000px;top:0;width:1280px;height:900px;overflow:hidden;pointer-events:none"
    : "position:absolute;z-index:2;overflow:hidden;visibility:hidden;background:#ffffff;display:flex;flex-direction:column");
  const bar = document.createElement("div");
  bar.setAttribute("style", "flex:none;height:" + SITE_BAR_H + "px;box-sizing:border-box;padding:0 12px;display:" + (read ? "none" : "flex") + ";align-items:center;gap:8px;font-size:13px;line-height:18px;color:" + SITE_INK + ";background:#f3f3f3;border-bottom:1px solid #d4d4d4;font-family:var(--f-ui)");
  const area = document.createElement("div");
  area.setAttribute("style", read ? "position:absolute;inset:0" : "position:relative;flex:1;min-height:0");
  const cover = document.createElement("div");
  cover.setAttribute("style", "position:absolute;inset:0;z-index:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:18px;text-align:center;background:#ffffff");
  area.appendChild(cover);
  layer.appendChild(bar);
  layer.appendChild(area);
  ($("main") || document.body).appendChild(layer);
  const site = { key: slot.key, layer, bar, area, cover, wv: null, src: slot.src, node: slot.node, props: slot.props, phase: "loading", gone: false, slot: null, attempt: 0 };
  siteStart(site);
  return site;
}

function siteHostBar(site) {
  let host = "";
  try { host = site.wv ? siteHttpsHost(site.wv.getURL()) || "" : ""; } catch { host = ""; }
  if (!host && site.src.mode === "signin") host = siteHttpsHost(site.src.url) || site.src.site;
  if (host && site.bar.textContent !== host) site.bar.textContent = host;
}

/** A new site view: first paint, and "Try again". Asks the main process for the session first, THEN makes the webview. */
async function siteStart(site) {
  const attempt = ++site.attempt;
  if (site.wv) { try { site.wv.remove(); } catch { /* gone */ } site.wv = null; }
  clearTimeout(site.deadline); clearTimeout(site.retry); clearInterval(site.poll);
  Object.assign(site, { loads: 0, seenSignIn: false, triedLogin: false, triedHome: false, done: false, busy: false, extended: false, reloaded: false, t0: Date.now() });
  siteShow(site, "loading");
  const src = site.src;
  if (src.mode === "read") site.deadline = setTimeout(() => siteFail(site, "timeout"), SITE_READ_MS);
  let prep = null;
  try { prep = await window.tailzuApp.siteOpen({ site: src.site, hosts: src.hosts, at: src.at || undefined }); } catch { prep = null; }
  if (site.gone || attempt !== site.attempt) return;
  if (!prep || prep.ok !== true || typeof prep.partition !== "string") { siteFail(site, "open"); return; }
  const wv = document.createElement("webview");
  wv.setAttribute("partition", prep.partition);
  wv.setAttribute("style", "position:absolute;inset:0;width:100%;height:100%");
  wv.setAttribute("src", src.url);
  const guest = () => { try { return wv.getWebContentsId(); } catch { return -1; } };
  wv.addEventListener("did-stop-loading", async () => {
    if (site.gone || attempt !== site.attempt) return;
    site.loads++;
    siteHostBar(site);
    // The account's localStorage goes in with the first page of its origin, then the page loads again, once.
    if (site.loads <= 5 && !site.reloaded) {
      let n = 0;
      try { n = Number(await window.tailzuApp.siteStorage(guest())) || 0; } catch { n = 0; }
      if (site.gone || attempt !== site.attempt) return;
      if (n > 0) { site.reloaded = true; try { wv.reload(); } catch { /* gone */ } return; }
    }
    if (site.phase === "loading" && src.mode === "signin") siteShow(site, "ready");
    if (src.mode === "read") { clearTimeout(site.retry); void siteReadAsk(site); } else void siteLook(site);
  });
  for (const ev of ["did-navigate", "did-navigate-in-page", "did-redirect-navigation"]) wv.addEventListener(ev, () => { siteHostBar(site); });
  wv.addEventListener("did-fail-load", (e) => { if (e.isMainFrame && e.errorCode !== -3) siteFail(site, "load"); });
  wv.addEventListener("render-process-gone", () => siteFail(site, "gone"));
  site.wv = wv;
  site.area.insertBefore(wv, site.cover);
  if (src.mode === "signin") site.poll = setInterval(() => { if (site.loads) void siteLook(site); }, SITE_POLL_MS);
}

function siteShow(site, phase) {
  site.phase = phase;
  site.cover.style.display = phase === "ready" || site.src.mode === "read" ? "none" : "flex";
  if (phase === "loading") {
    site.cover.innerHTML = '<span class="tz-work" style="width:8px;height:8px;border-radius:4px;background:' + SITE_META + '"></span>';
  } else if (phase === "failed") {
    site.cover.innerHTML = '<span style="font-size:14px;line-height:19px;color:' + SITE_INK + '">' + esc(K.txt("siteView.error", "Couldn't open this site.")) + "</span>" +
      '<button type="button" style="font-size:13px;line-height:17px;color:' + SITE_INK + ';background:#ffffff;border:1px solid #d4d4d4;border-radius:16px;padding:7px 14px;cursor:pointer">' +
      esc(K.txt("liveView.retry", "Try again")) + "</button>";
    const b = site.cover.querySelector("button");
    if (b) b.addEventListener("click", () => siteStart(site));
  }
}

function siteFail(site, message) {
  if (site.phase === "failed" || site.done || site.gone) return;
  clearTimeout(site.deadline); clearTimeout(site.retry); clearInterval(site.poll);
  siteShow(site, "failed");
  const on = site.node && site.node.on && site.node.on.onError;
  if (on) void run(on, message || "");
}

/** Run one of the server's expressions in the site's page: its answer, or null. */
async function siteExec(site, code) {
  if (!site.wv || site.gone) return null;
  try { return await site.wv.executeJavaScript(siteExpr(code)); } catch { return null; }
}

/** Sign-in: ask `shape` and take the next step (one at a time). */
async function siteLook(site) {
  if (site.busy || site.done || site.gone || site.src.mode !== "signin" || !site.loads) return;
  site.busy = true;
  const attempt = site.attempt;
  try {
    const shape = siteShapeOf(await siteExec(site, site.src.scripts.shape));
    if (site.gone || site.done || attempt !== site.attempt) return;
    const r = siteNext(shape, site, !!site.src.home);
    site.seenSignIn = r.st.seenSignIn; site.triedLogin = r.st.triedLogin; site.triedHome = r.st.triedHome;
    if (r.move === "findLogin") {
      const got = await siteExec(site, site.src.scripts.findLogin);
      // Nothing was pressed: the next look may fall through to the home page.
      if (!(got && typeof got === "object" && got.clicked === true)) site.triedLogin = true;
    } else if (r.move === "home") {
      try { site.wv.loadURL(site.src.home).catch(() => {}); } catch { /* gone */ }
    } else if (r.move === "complete") {
      site.done = true;
      clearInterval(site.poll);
      const url = (shape && shape.url) || (site.wv ? site.wv.getURL() : "");
      let id = -1;
      try { id = site.wv.getWebContentsId(); } catch { id = -1; }
      // The session is saved first; a failed save is silent. Then the server hears that the person is through.
      try { await window.tailzuApp.siteSave(id); } catch { /* silent */ }
      const on = site.node && site.node.on && site.node.on.onComplete;
      if (on) void run(on, { site: site.src.site, url: String(url).slice(0, 2000) });
    }
  } finally { site.busy = false; }
}

/** Read: ask `read`; { wait: true } is asked again in 2 s (and the time allowed grows to 40 s in all); a page ends it. */
async function siteReadAsk(site) {
  if (site.busy || site.done || site.gone || site.src.mode !== "read") return;
  site.busy = true;
  const attempt = site.attempt;
  let ans = null;
  try { ans = siteReadOf(await siteExec(site, site.src.scripts.read)); } finally { site.busy = false; }
  if (site.gone || site.done || attempt !== site.attempt) return;
  if (ans && !ans.wait) {
    site.done = true;
    clearTimeout(site.deadline); clearTimeout(site.retry);
    const on = site.node && site.node.on && site.node.on.onResult;
    if (on) void run(on, ans);
    let id = -1;
    try { id = site.wv.getWebContentsId(); } catch { id = -1; }
    try { await window.tailzuApp.siteSave(id); } catch { /* silent */ }
    return;
  }
  if (ans && ans.wait && !site.extended) {
    site.extended = true;
    clearTimeout(site.deadline);
    site.deadline = setTimeout(() => siteFail(site, "timeout"), Math.max(1000, SITE_READ_WAIT_MS - (Date.now() - site.t0)));
  }
  site.retry = setTimeout(() => { void siteReadAsk(site); }, SITE_ASK_MS);
}

/** Lay each sign-in layer over its slot, clipped to what the view shows. A read has no place: it is off the screen. */
function sitePlace() {
  const view = $("view");
  if (!view || !SITES.size) return;
  const v = view.getBoundingClientRect();
  for (const site of SITES.values()) {
    if (site.src.mode === "read") continue;
    const host = site.layer.offsetParent || document.body;
    const a = site.slot && site.slot.isConnected ? site.slot.getBoundingClientRect() : null;
    if (!a || !a.width || !a.height) { site.layer.style.visibility = "hidden"; continue; }
    const b = host.getBoundingClientRect();
    const st = site.layer.style;
    st.left = (a.left - b.left) + "px"; st.top = (a.top - b.top) + "px"; st.width = a.width + "px"; st.height = a.height + "px";
    const top = Math.max(0, v.top - a.top), left = Math.max(0, v.left - a.left);
    const bottom = Math.max(0, a.bottom - v.bottom), right = Math.max(0, a.right - v.right);
    const gone = top >= a.height || bottom >= a.height || left >= a.width || right >= a.width;
    st.clipPath = "inset(" + top + "px " + right + "px " + bottom + "px " + left + "px)";
    st.visibility = gone ? "hidden" : "visible";
  }
}
