/**
 * THE MAIN PROCESS'S HALF OF A SITE (siteView.js draws them in the app window; the server's shared/types/sdui.ts "SiteView").
 *
 * A SiteView is a REAL site (Amazon, Swiggy...) the person signs in to on this computer, from this computer's own internet address.
 * Like a live page it is a <webview> the main process locks down (liveViewMain.js calls in here for the one thing that differs: its
 * partition). Unlike a live page it KEEPS what the site sets, and the sign-in belongs to the ACCOUNT, not to this computer:
 *
 *   - a persistent partition PER SITE, "persist:x0-site-<host>": never the app's own session, never shared between two sites. It is
 *     only ever given to a webview after `open` below has registered it, and only if the name is a valid host name.
 *   - BEFORE the page loads, `open` fetches the account's session from the server (GET `session.at`) and puts its cookies in that
 *     partition (the partition's own cookies for the site are removed first); its localStorage rows are held HERE until the first
 *     page of their origin has loaded (`storage` writes them). 404 means signed out everywhere: the site's cookies are cleared.
 *   - when the person is through (or a read is done), `save` collects every cookie the partition holds for the site (httpOnly too:
 *     the main process can read them) and the page's localStorage, and PUTs them to the same path.
 *
 * COOKIES ARE SECRETS. They are read, written, sent and fetched in THIS process, through the app's own authorised API client
 * (`api`, main.js). The window never sees one: it gets back a yes/no or a count, nothing else. Nothing here logs a cookie or a
 * storage row.
 *
 * The page may go only to `hosts` (a host or its subdomain), https only: any other top-level navigation, redirect or new window is
 * refused (a new window to an allowed host loads in the same view). Every permission is refused and every download cancelled.
 */
"use strict";

const SITE_PREFIX = "persist:x0-site-";
const STORAGE_MAX_ROWS = 200;
const STORAGE_MAX_VALUE = 8192;
const COOKIES_MAX = 600;
const KEY_MAX = 1024;

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A plain lower-case DNS host name (two labels or more, a letter-led last label so no IP address), or null. */
function validHost(h) {
  if (typeof h !== "string") return null;
  const s = h.trim().toLowerCase();
  return HOST_RE.test(s) ? s : null;
}

/** The partition a site's webview runs in: "persist:x0-site-<host>", or null when `host` is not a valid host name. */
function sitePartition(host) {
  const h = validHost(host);
  return h ? SITE_PREFIX + h : null;
}

/** The host a partition name stands for, or null when it is not exactly a site partition with a valid host (the gate in liveViewMain). */
function siteHostOfPartition(partition) {
  if (typeof partition !== "string" || partition.indexOf(SITE_PREFIX) !== 0) return null;
  const rest = partition.slice(SITE_PREFIX.length);
  const h = validHost(rest);
  return h && h === rest ? h : null;
}

/** Host names only, deduplicated, at most 40; a list with nothing valid is []. */
function cleanHosts(hosts) {
  if (!Array.isArray(hosts)) return [];
  const out = [];
  for (const h of hosts.slice(0, 40)) { const v = validHost(h); if (v && out.indexOf(v) === -1) out.push(v); }
  return out;
}

/** Is `host` one of `hosts`, or a subdomain of one? */
function hostAllowed(host, hosts) {
  const h = validHost(host);
  if (!h || !Array.isArray(hosts)) return false;
  for (const x of hosts) {
    const v = validHost(x);
    if (v && (h === v || h.endsWith("." + v))) return true;
  }
  return false;
}

/** The host of an https address with no credentials and no odd port, or null. */
function httpsHostOf(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  return validHost(u.hostname);
}

/** May a TOP page go to `url`? https, and an allowed host. */
function navAllowed(url, hosts) {
  const h = httpsHostOf(url);
  return !!h && hostAllowed(h, hosts);
}

/** The origin ("https://host") of an https address, or null. */
function httpsOriginOf(url) {
  const h = httpsHostOf(url);
  return h ? "https://" + h : null;
}

/** A server path the session may live at: "/v1/...", no scheme, no "//", no dot segments, no backslash or fragment. */
function sessionPathOk(p) {
  if (typeof p !== "string" || p.length > 300) return false;
  if (!/^\/v1\/[A-Za-z0-9._~\-\/%:@!$&'()*+,;=?]*$/.test(p)) return false;
  if (p.indexOf("//") !== -1 || p.indexOf("\\") !== -1) return false;
  return !p.split("?")[0].split("/").some((seg) => seg === ".." || seg === ".");
}

// ------------------------------------------------------------------------- cookies (pure; siteView.test.js)

/** Does a cookie's domain (".amazon.in", "www.amazon.in") belong to the site: the same host, or one under it, or a parent that covers it? */
function cookieInHosts(domain, hosts) {
  const d = String(domain || "").replace(/^\./, "").toLowerCase();
  if (!validHost(d) || !Array.isArray(hosts)) return false;
  return hosts.some((x) => { const h = validHost(x); return !!h && (d === h || d.endsWith("." + h) || h.endsWith("." + d)); });
}

const SAME_SITE_IN = { lax: "lax", strict: "strict", none: "no_restriction" };
const SAME_SITE_OUT = { lax: "lax", strict: "strict", no_restriction: "none" };

/**
 * The server's cookie as Electron's cookies.set wants it, or null when it must not be set.
 *   url          "https://<domain without its dot><path>"
 *   domain       only for a domain cookie (the server's domain began with a dot); a host-only cookie has none
 *   sameSite     lax -> "lax", strict -> "strict", none -> "no_restriction"
 *   expirationDate  `expires` (seconds); a spent one is not set. No `expires` is a session cookie.
 */
function toElectronCookie(c, hosts, nowSec) {
  if (!c || typeof c !== "object") return null;
  const name = c.name, value = c.value;
  if (typeof name !== "string" || !name || name.length > KEY_MAX || typeof value !== "string" || value.length > 16384) return null;
  if (typeof c.domain !== "string" || !cookieInHosts(c.domain, hosts)) return null;
  const bare = c.domain.replace(/^\./, "").toLowerCase();
  const path = typeof c.path === "string" && c.path.charAt(0) === "/" && c.path.length <= 1024 ? c.path : "/";
  const out = { url: "https://" + bare + path, name, value, path };
  if (c.domain.charAt(0) === ".") out.domain = c.domain.toLowerCase();
  // __Secure- and __Host- cookies are refused by the browser unless secure.
  out.secure = c.secure === true || /^__(Secure|Host)-/.test(name);
  if (c.httpOnly === true) out.httpOnly = true;
  if (typeof c.sameSite === "string" && SAME_SITE_IN[c.sameSite]) out.sameSite = SAME_SITE_IN[c.sameSite];
  if (c.expires !== undefined && c.expires !== null) {
    const e = Number(c.expires);
    if (!isFinite(e)) return null;
    if (e <= (typeof nowSec === "number" ? nowSec : Date.now() / 1000)) return null;
    out.expirationDate = e;
  }
  return out;
}

/** Electron's cookie as the server's contract has it (an unspecified sameSite is left out). */
function fromElectronCookie(c) {
  if (!c || typeof c.name !== "string" || typeof c.domain !== "string") return null;
  const out = { name: c.name, value: String(c.value == null ? "" : c.value), domain: c.domain, path: typeof c.path === "string" && c.path ? c.path : "/" };
  if (typeof c.expirationDate === "number" && isFinite(c.expirationDate) && c.expirationDate > 0) out.expires = c.expirationDate;
  if (c.secure) out.secure = true;
  if (c.httpOnly) out.httpOnly = true;
  if (SAME_SITE_OUT[c.sameSite]) out.sameSite = SAME_SITE_OUT[c.sameSite];
  return out;
}

/** The address a cookie is removed by. */
function cookieRemoveUrl(c) {
  return "https://" + String(c.domain || "").replace(/^\./, "") + (typeof c.path === "string" && c.path ? c.path : "/");
}

// ------------------------------------------------------------------------- localStorage (pure)

/** Rows the server sent, kept only if each is [https origin of an allowed host, key, value] within the limits; grouped by origin. */
function storageByOrigin(rows, hosts) {
  const by = new Map();
  if (!Array.isArray(rows)) return by;
  let n = 0;
  for (const r of rows) {
    if (n >= STORAGE_MAX_ROWS) break;
    if (!Array.isArray(r) || r.length !== 3) continue;
    const [origin, key, value] = r;
    if (typeof origin !== "string" || typeof key !== "string" || typeof value !== "string") continue;
    if (!key || key.length > KEY_MAX || value.length > STORAGE_MAX_VALUE) continue;
    const o = httpsOriginOf(origin);
    if (!o || o !== origin.toLowerCase().replace(/\/$/, "") || !hostAllowed(o.slice(8), hosts)) continue;
    if (!by.has(o)) by.set(o, []);
    by.get(o).push([key, value]);
    n++;
  }
  return by;
}

/** The script that writes rows into the page's own localStorage (the page's origin is the one they were taken for). */
function writeStorageScript(rows) {
  const json = JSON.stringify(rows).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return "(function(){try{var r=" + json + ";for(var i=0;i<r.length;i++)localStorage.setItem(r[i][0],r[i][1]);return r.length}catch(e){return 0}})()";
}

/** The script that reads the page's localStorage as { origin, rows } (JSON text), at most 200 rows, values within the limit. */
const READ_STORAGE_SCRIPT = "(function(){try{var o=location.origin,s=window.localStorage,r=[];for(var i=0;i<s.length&&r.length<" + STORAGE_MAX_ROWS +
  ";i++){var k=s.key(i),v=s.getItem(k);if(typeof v==='string'&&v.length<=" + STORAGE_MAX_VALUE + "&&k.length<=" + KEY_MAX +
  ")r.push([k,v])}return JSON.stringify({origin:o,rows:r})}catch(e){return JSON.stringify({origin:'',rows:[]})}})()";

// ------------------------------------------------------------------------- the registry of sites

/**
 * `session` is Electron's session module, `api(method, path, body)` the app's authorised client (main.js: resolves
 * { status, json }, rejects when the server cannot be reached), `guestOf(id)` is webContents.fromId.
 */
function createSites({ session, api, guestOf, now }) {
  const clock = now || (() => Date.now());
  const sites = new Map();   // partition -> { partition, host, hosts, at, ses, pending: Map(origin -> rows), locked }

  function lock(entry) {
    if (entry.locked) return;
    entry.locked = true;
    const ses = entry.ses;
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());
    if (typeof ses.setDisplayMediaRequestHandler === "function") ses.setDisplayMediaRequestHandler((_req, cb) => cb({}));
  }

  async function allCookies(ses) {
    try { return await ses.cookies.get({}); } catch { return []; }
  }

  async function clearSite(entry) {
    const have = await allCookies(entry.ses);
    for (const c of have) {
      if (!cookieInHosts(c.domain, entry.hosts)) continue;
      try { await entry.ses.cookies.remove(cookieRemoveUrl(c), c.name); } catch { /* gone already */ }
    }
  }

  /** Register the site, then put the account's session in its partition. Resolves { ok, partition } (never throws, never carries a secret). */
  async function open(arg) {
    const a = arg && typeof arg === "object" ? arg : {};
    const partition = sitePartition(a.site);
    const hosts = cleanHosts(a.hosts);
    if (!partition || !hosts.length) return { ok: false };
    const at = a.at === undefined || a.at === null || a.at === "" ? "" : sessionPathOk(a.at) ? a.at : null;
    if (at === null) return { ok: false };
    let entry = sites.get(partition);
    if (!entry) { entry = { partition, host: siteHostOfPartition(partition), hosts, at, ses: session.fromPartition(partition), pending: new Map(), locked: false }; sites.set(partition, entry); }
    entry.hosts = hosts; entry.at = at; entry.pending = new Map();
    lock(entry);
    if (!at) return { ok: true, partition };
    let res = null;
    try { res = await api("GET", at); } catch { res = null; }   // unreachable: carry on with what the partition has
    if (res && res.status === 404) {
      await clearSite(entry);
    } else if (res && res.status >= 200 && res.status < 300 && res.json && typeof res.json === "object") {
      const j = res.json;
      const cookies = Array.isArray(j.cookies) ? j.cookies.slice(0, COOKIES_MAX) : [];
      const t = clock() / 1000;
      await clearSite(entry);
      for (const c of cookies) {
        const d = toElectronCookie(c, hosts, t);
        if (!d) continue;
        try { await entry.ses.cookies.set(d); } catch { /* this one the browser refused */ }
      }
      try { await entry.ses.cookies.flushStore(); } catch { /* not worth failing for */ }
      entry.pending = storageByOrigin(j.storage, hosts);
    }
    return { ok: true, partition };
  }

  /** The site a webContents belongs to (its session is the site's partition), else null. */
  function forGuest(wc) {
    if (!wc) return null;
    for (const e of sites.values()) if (wc.session === e.ses) return e;
    return null;
  }

  const guestFor = (id) => { try { return typeof id === "number" ? guestOf(id) : null; } catch { return null; } };

  /** The first page of an origin that has rows has loaded: write them (once). Resolves how many were written. */
  async function storage(guestId) {
    const wc = guestFor(guestId);
    const entry = forGuest(wc);
    if (!entry || !entry.pending.size) return 0;
    const origin = httpsOriginOf(wc.getURL());
    const rows = origin && entry.pending.get(origin);
    if (!rows) return 0;
    entry.pending.delete(origin);
    try {
      const n = await wc.executeJavaScript(writeStorageScript(rows));
      return typeof n === "number" ? n : 0;
    } catch { return 0; }
  }

  /** The person is through, or the read is done: send the partition's session to the server. Resolves true when it went (silent if not). */
  async function save(guestId) {
    const wc = guestFor(guestId);
    const entry = forGuest(wc);
    if (!entry || !entry.at) return false;
    try {
      const cookies = [];
      for (const c of await allCookies(entry.ses)) {
        if (cookies.length >= COOKIES_MAX) break;
        if (!cookieInHosts(c.domain, entry.hosts)) continue;
        const m = fromElectronCookie(c);
        if (m) cookies.push(m);
      }
      // A partition with nothing in it must not wipe what the account holds.
      if (!cookies.length) return false;
      const storage = [];
      const here = httpsOriginOf(wc.getURL());
      if (here && hostAllowed(here.slice(8), entry.hosts)) {
        try {
          const got = JSON.parse(await wc.executeJavaScript(READ_STORAGE_SCRIPT));
          if (got && got.origin === here && Array.isArray(got.rows)) {
            for (const r of got.rows.slice(0, STORAGE_MAX_ROWS)) {
              if (Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "string" && r[1].length <= STORAGE_MAX_VALUE) storage.push([here, r[0], r[1]]);
            }
          }
        } catch { /* no storage this time */ }
      }
      const res = await api("PUT", entry.at, { cookies, storage });
      return !!res && res.status >= 200 && res.status < 300;
    } catch { return false; }
  }

  /** Wire a site's guest: only its hosts, https only, new windows into the same view. */
  function wire(guest, entry) {
    const hosts = () => entry.hosts;
    guest.setWindowOpenHandler(({ url }) => {
      if (navAllowed(url, hosts())) { try { guest.loadURL(url).catch(() => {}); } catch { /* gone */ } }
      return { action: "deny" };
    });
    guest.on("will-navigate", (ev, url) => { if (!navAllowed(url, hosts())) ev.preventDefault(); });
    guest.on("will-redirect", (ev, url) => { if (!navAllowed(url, hosts())) ev.preventDefault(); });
    // Frames: the top one by the hosts; a frame inside the page (a captcha, a payment box) only has to be https.
    guest.on("will-frame-navigate", (ev) => {
      const url = ev && ev.url;
      const ok = ev && ev.isMainFrame === false ? /^(https:|about:blank$)/i.test(String(url || "")) : navAllowed(url, hosts());
      if (!ok) ev.preventDefault();
    });
    guest.on("will-attach-webview", (ev) => ev.preventDefault());
  }

  return {
    open, storage, save, forGuest, wire,
    /** liveViewMain's gate: a site partition that `open` registered. */
    has: (partition) => sites.has(partition),
    lock: (partition) => { const e = sites.get(partition); if (e) lock(e); },
  };
}

module.exports = {
  SITE_PREFIX, sitePartition, siteHostOfPartition, validHost, cleanHosts, hostAllowed, navAllowed, httpsHostOf, httpsOriginOf, sessionPathOk,
  cookieInHosts, toElectronCookie, fromElectronCookie, cookieRemoveUrl, storageByOrigin, writeStorageScript, READ_STORAGE_SCRIPT, createSites,
};
