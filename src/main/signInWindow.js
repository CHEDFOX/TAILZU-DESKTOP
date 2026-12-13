/**
 * CONNECTING AN APP WITHOUT LEAVING X0 BOT (Zapier, GitHub, …). The server's sign-in page for another app used to go to the
 * system browser (shell.openExternal), and the person had to find their way back. Now it opens here, in a window of the app's
 * own, and closes by itself once the app has handed back to our server.
 *
 * WHAT THE PERSON SEES. A narrow strip at the top with a padlock and the page's real host ("github.com"), so they can see whom
 * they are signing in to (an embedded page has no address bar, and a sign-in is exactly where the address matters), and
 * "Open in browser" for a sign-in this window cannot do (a passkey, a company's single sign-on, or a provider that refuses
 * embedded pages: Google does). Below it, the page.
 *
 * WHAT IT IS ALLOWED. The page runs in a partition of its own, made for this one sign-in and wiped when the window closes: a
 * window that kept cookies would quietly reuse whoever signed in last. https only (http to this computer only for a local
 * server); no permission is granted; downloads are cancelled; a page that asks for a new window gets it loaded here instead.
 * No preload, no Node, sandboxed: the page can do nothing a browser tab could not.
 *
 * WHEN IT IS DONE. The sign-in ends on one of OUR pages: the server's done page for a connected app or for GitHub (DONE_PATHS on
 * `baseUrl`). Once it has loaded, the person gets a moment to read it, then the window closes and `open` answers
 * { done: true }. Closed by the person first: { done: false }. "Open in browser": the address goes to the system browser and
 * the window closes with { done: false, browser: true }.
 *
 * Pure enough to test (signInWindow.test.js): Electron is handed in.
 */
"use strict";

/** The server's pages a sign-in ends on (TAILZU-BACKEND routes/connectors/connectors.ts and routes/code/code.ts). */
const DONE_PATHS = ["/v1/connectors/callback", "/v1/code/github/callback", "/v1/code/github/signin/callback"];
/** The strip's height, in CSS pixels. */
const BAR = 44;
/** How long the done page stays up before the window closes itself. */
const CLOSE_AFTER_MS = 1400;
/** The strip's one link. Never loaded: caught on its way out (will-navigate). */
const BROWSER_LINK = "x0-signin://browser";

/** A page this window may show: https, or http to this computer; never a user name or password in the address. */
function mayShow(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
}

/** Whether `url` is one of the server's done pages (same origin as `baseUrl`, one of DONE_PATHS). */
function isDonePage(url, baseUrl) {
  let u, b;
  try { u = new URL(String(url)); b = new URL(String(baseUrl)); } catch { return false; }
  return u.origin === b.origin && DONE_PATHS.includes(u.pathname.replace(/\/+$/, ""));
}

/** What the strip shows for an address: its host, and whether it is a secure page. */
function shownHost(url) {
  try { const u = new URL(String(url)); return { host: u.hostname, secure: u.protocol === "https:" }; } catch { return { host: "", secure: false }; }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** The strip, as a page of its own (no script from anywhere: the host is set by the main process with `setHost`). */
function barHtml(label) {
  return "<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">" +
    "<style>html,body{margin:0;height:100%;overflow:hidden}body{display:flex;align-items:center;gap:8px;padding:0 12px;box-sizing:border-box;" +
    "font:13px/1 -apple-system,system-ui,'Segoe UI',sans-serif;background:#f4f2ef;color:#1b1b1f;border-bottom:1px solid #e3e0db;-webkit-user-select:none;user-select:none}" +
    "@media(prefers-color-scheme:dark){body{background:#1e1e22;color:#f2f0ed;border-color:#2e2e33}a{color:#f2f0ed}}" +
    "#h{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}#l{width:14px;text-align:center;opacity:.7}" +
    "a{color:#1b1b1f;text-decoration:underline;white-space:nowrap;cursor:pointer}</style>" +
    "<span id=l></span><span id=h></span><a href=\"" + BROWSER_LINK + "\">" + esc(label) + "</a>" +
    "<script>function setHost(h,s){document.getElementById('h').textContent=h;document.getElementById('l').textContent=s?'\\u{1F512}':'!'}</script>";
}

/**
 * The sign-in window, one at a time. `deps`:
 *   BrowserWindow, WebContentsView, session   Electron's
 *   openExternal(url)                         the system browser (shell.openExternal)
 *   parent()                                  the app window, or null
 *   baseUrl()                                 the server this app talks to
 *   size                                      { width, height }, or a function answering it (asked at each open)
 *   text(key, fallback)                       the app's words
 *   closeAfterMs                              for tests
 */
function makeSignInWindows(deps) {
  let current = null;

  function open(url) {
    if (!mayShow(url)) return Promise.resolve({ done: false, refused: true });
    if (current) current.finish({ done: false });
    return new Promise((resolve) => {
      const part = "x0-signin-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      const ses = deps.session.fromPartition(part, { cache: false });
      // Every permission is refused (Electron grants each one to a session with no handler), and nothing is downloaded.
      ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
      if (typeof ses.setPermissionCheckHandler === "function") ses.setPermissionCheckHandler(() => false);
      ses.on("will-download", (e) => e.preventDefault());

      const parent = deps.parent();
      const size = typeof deps.size === "function" ? deps.size() : deps.size;
      const win = new deps.BrowserWindow({
        width: size.width, height: size.height, minWidth: 380, minHeight: 480,
        title: deps.text("desktop.signin.title", "Sign in"), autoHideMenuBar: true, show: false,
        ...(parent ? { parent } : {}), modal: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: true },
      });
      const page = new deps.WebContentsView({ webPreferences: { partition: part, contextIsolation: true, nodeIntegration: false, sandbox: true } });
      win.contentView.addChildView(page);
      const lay = () => {
        if (win.isDestroyed()) return;
        const [w, h] = win.getContentSize();
        page.setBounds({ x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) });
      };
      lay();
      win.on("resize", lay);

      let settled = false, closing = null;
      const finish = (answer) => {
        if (settled) return;
        settled = true;
        if (closing) clearTimeout(closing);
        if (current && current.win === win) current = null;
        try { ses.clearStorageData(); } catch { /* best effort */ }
        try { if (!page.webContents.isDestroyed()) page.webContents.close(); } catch { /* gone already */ }
        if (!win.isDestroyed()) win.destroy();
        resolve(answer);
      };
      current = { win, finish };
      win.on("closed", () => finish({ done: false }));

      // THE STRIP: its link is the only thing that leaves it, and it never loads.
      const bar = win.webContents;
      bar.setWindowOpenHandler(() => ({ action: "deny" }));
      bar.on("will-navigate", (e, to) => {
        e.preventDefault();
        if (to !== BROWSER_LINK) return;
        const now = page.webContents.getURL() || url;
        if (mayShow(now)) deps.openExternal(now);
        finish({ done: false, browser: true });
      });
      const setHost = (to) => {
        const { host, secure } = shownHost(to);
        if (!bar.isDestroyed()) bar.executeJavaScript("setHost(" + JSON.stringify(host) + "," + (secure ? "true" : "false") + ")").catch(() => {});
      };
      bar.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(barHtml(deps.text("desktop.signin.browser", "Open in browser"))))
        .then(() => setHost(url)).catch(() => {});

      // THE PAGE: https only, a new window loads here, and our done page closes it all.
      const wc = page.webContents;
      wc.setWindowOpenHandler(({ url: to }) => { if (mayShow(to)) wc.loadURL(to).catch(() => {}); return { action: "deny" }; });
      const guard = (e, to) => {
        if (mayShow(to)) return;
        e.preventDefault();
        // The done page's own "Open X0 Bot" (the app's link): we are the app, so it simply closes this window.
        if (/^tulmi:/i.test(String(to)) && isDonePage(wc.getURL(), deps.baseUrl())) finish({ done: true });
      };
      wc.on("will-navigate", guard);
      wc.on("will-redirect", guard);
      wc.on("did-navigate", (_e, to) => setHost(to));
      wc.on("did-navigate-in-page", (_e, to) => setHost(to));
      wc.on("did-finish-load", () => {
        if (closing || !isDonePage(wc.getURL(), deps.baseUrl())) return;
        closing = setTimeout(() => finish({ done: true }), deps.closeAfterMs ?? CLOSE_AFTER_MS);
      });
      win.once("ready-to-show", () => { if (!win.isDestroyed()) win.show(); });
      // A strip that never says it is ready (a data: page refused) must not leave an invisible window behind.
      setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show(); }, 1500);
      wc.loadURL(url).catch(() => {});
    });
  }

  return { open, close: () => { if (current) current.finish({ done: false }); }, get isOpen() { return !!current; } };
}

module.exports = { makeSignInWindows, mayShow, isDonePage, shownHost, barHtml, DONE_PATHS, BAR, BROWSER_LINK };
