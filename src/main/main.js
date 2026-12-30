// Tailzu desktop — Electron main process.
//
// The whole point of going desktop: none of the iOS keyboard walls exist here.
// We record the mic directly, send it to the SAME Tailzu backend the mobile app
// uses, get cleaned text back, and paste it into whatever app is focused.
//
// Modes:
//   toggle (default)  press hotkey → record… → press again → paste
//   double-tap        tap Ctrl twice, or Alt twice → talk → tap twice → paste
//                     (the default; one finger, no chord, nothing to hold)
//   hold              hold cfg.holdKey (e.g. F9) → talk → release → paste
//                     (needs uiohook-napi; degrades to toggle if unavailable)
//   live: true        streams audio to /v1/transcribe-stream and shows live
//                     captions in a small overlay; final text still pastes once
//                     at the end (partials are never typed into the target app)

const {
  app, Tray, Menu, globalShortcut, BrowserWindow, screen,
  ipcMain, clipboard, Notification, nativeImage, session, shell, nativeTheme, powerMonitor,
  desktopCapturer, systemPreferences, safeStorage, net, protocol, webContents, ClipboardItem,
} = require("electron");
const { execFile, spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const os = require("os");
const { createTapDetector } = require("../dictation/tapDetector.js");
const { createAskPair } = require("../dictation/askPair.js");
// The one key (hold to talk, tap for hands-free) and where its words go (oneKey.js, router.js, routing.js).
const oneKey = require("../dictation/oneKey.js");
const keyChoice = require("../shared/keyChoice.js");
const { createRouting, undoCommand } = require("../dictation/routing.js");
// Talk mode: two taps of the one key, a conversation with Blip (talk.js).
const { createTalk } = require("../dictation/talk.js");
const { createWindowVoice } = require("../dictation/windowVoice.js");
const restSpot = require("../dictation/restSpot.js");
const { joinStretch } = require("../dictation/pasteJoin.js");
const updater = require("./updater.js");
// The clipboard, spoken to the same way on every Electron the app is built with (clip.js).
const { createClip } = require("./clip.js");
const clip = createClip({ clipboard, ClipboardItem, nativeImage });
// The new build fetched in the background and put in at a quiet moment (silentUpdate.js).
const { createSilentUpdate } = require("./silentUpdate.js");
const { compareVersions } = require("./updateRules.js");
const { createStoreUpdate, scriptFor: storeUpdateScript, readAnswer: readStoreAnswer } = require("./storeUpdate.js");
const { createLoginStart, LOGIN_NAME } = require("./loginStart.js");
const { createOneCopy } = require("./oneCopy.js");
const frontApp = require("../context/frontApp.js");
const screenRead = require("../context/screenRead.js");
const driver = require("../agent/driver/driver.js");
const pageRead = require("../context/pageRead.js");
const { createAsk, voiceOf } = require("../agent/ask.js");
const { pillAskMove, capsuleRect } = require("../agent/pillAsk.js");
const { createPeekWatch } = require("../agent/peek.js");
const { createAskSetup } = require("../agent/askSetup.js");
const { createClipper } = require("../agent/watch/clipper.js");
const { createLocalFiles } = require("../agent/localfiles.js");
const { createSystem } = require("../agent/system.js");
// Tailzu Code on this computer: the person's own computer as a runner for Xode (runner/).
const { createRunner } = require("../runner/index.js");
// The phone on this computer: an Android phone shown and worked here, an iPhone through Apple's own (phone/).
const { createPhone } = require("../phone/phone.js");
// The TVs at home, worked from here and by asking (tv/).
const { createTv } = require("../tv/tv.js");
// Which copy this is (the website's, the Microsoft Store's, the Mac App Store's) and what the Mac App Store's may not do.
const { edition, MAC_STORE_UPDATES_LINK } = require("./edition.js");
const { createProblems, watchApp } = require("./problems.js");
const EDITION = edition();
const { createSessionFile } = require("./sessionFile.js");
const { createRefresher } = require("./sessionRefresh.js");
const { createKeepKey } = require("./keepKey.js");
const { createBlipSync } = require("./blipSync.js");
// The overlay windows' pages (the pill, Ask's card, Blip at rest), from the server's UI bundle when it has one (uiBundle.js).
const { createUiBundle, SCHEME: UI_SCHEME, SCHEME_PRIVILEGES: UI_SCHEME_PRIVILEGES } = require("./uiBundle.js");
const { createSurfaces, MAX_REPLY: SURFACE_MAX_REPLY } = require("./surfaces.js");
// The server's notifications on this computer: Nudj's reminders and day notes, on a live socket of its own (notices.js).
const { createNotices, actKey } = require("./notices.js");
const { connectWs } = require("../runner/ws.js");
// "Add this": what is on the screen goes to Nudj with the words (addThis.js).
const { createAddThis } = require("../dictation/addThis.js");
// Live pages (the Bots app's LiveView): webviews in a session of their own, locked down here (liveViewMain.js).
const { setupLiveViews } = require("../app/liveViewMain.js");
// A site signed in on this computer (the Bots app's SiteView): the account's session in a partition per site (siteViewMain.js).
const { createSites, siteHostOfPartition } = require("../app/siteViewMain.js");
// The server's values for everything below that used to be a literal. Each
// call names its key and keeps the old literal as the fallback — see knobs.js.
const { setKnobs, txt, num, bool, str, color, list, obj } = require("../../knobs.js");
// Parts of the main process with no state of their own, each in its own file.
const { SHELL_DEFAULTS, mergeShell, shellOf } = require("./shell.js");
const { menuFor } = require("./contextMenu.js");
const { SUPABASE_URL, SUPABASE_ANON_KEY, redirectUrl, loopbackUrl, awaitLoopbackCode, b64url, authorizeUrl, exchangeCode } = require("./oauth.js");
const { webPrefs, fitToDisplay, hardenWindow, overlayBounds, pillBounds, setBoundsExactly } = require("./windows.js");
const { screenFromLink } = require("./links.js");

// ---- The Microsoft Store copy keeps its own folder ----------------------------
// A Store (MSIX) app's NEW files under %APPDATA% go to a private per-app place
// that Windows deletes on uninstall — but a folder that already exists is
// written in place, shared and kept. The site's installer made
// %APPDATA%\tailzu-desktop, so the Store copy, which used the same name, read
// that sign-in on its first launch and left its own behind on uninstall:
// install it, or install it again, and it was already signed in to whoever
// used this PC before. A name only the Store copy uses is always new, so its
// data is its own and goes with it. Set before anything below reads the path.
//
// AN UPDATE NEVER SIGNS ANYONE OUT, this one included. The first launch in the
// new folder brings over what this app kept in the old one — the sign-in, the
// settings, the launch count — so a Store copy updating from 0.3.4 opens as it
// was. Once: after that the folder exists, and nothing is copied again. (A
// reinstall finds the old folder only where the site's version still keeps
// it, signed in on this same PC.)
//
// BUT NEVER A SIGN-IN THE SITE'S COPY IS STILL USING. Supabase gives a new refresh token at every renewal and stops the
// old one, and a stopped one presented again is read as stolen: the whole sign-in is ended, on every copy holding it.
// With the site's copy still installed beside this one (the site's own button installs this copy), bringing its
// session.json over left two apps renewing one sign-in, and the first renewal after the second signed both out. So with
// the site's copy installed, everything comes over but the sign-in, and this copy is signed in on its own.
let storeMoveNote = "";
if (process.windowsStore) {
  const shared = app.getPath("userData");
  const own = path.join(app.getPath("appData"), "Tailzu Store");
  try {
    if (!fs.existsSync(own)) {
      fs.mkdirSync(own, { recursive: true });
      const local = process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local");
      const siteInstalled = ["X0 Bot", "Tailzu", "tailzu-desktop"].some((d) => {
        try { return fs.readdirSync(path.join(local, "Programs", d)).some((f) => /\.exe$/i.test(f) && !/^uninstall/i.test(f)); } catch { return false; }
      });
      const files = ["Local State", "config.json", "desktop-state.json", "bootstrap.json", "shell.json", ...(siteInstalled ? [] : ["session.json"])];
      // "Local State" holds the key safeStorage sealed session.json with: without it the copy could not be opened.
      for (const f of files) {
        try { fs.copyFileSync(path.join(shared, f), path.join(own, f)); } catch { /* not there: nothing to bring */ }
      }
      storeMoveNote = siteInstalled ? "first launch: the site's copy is installed, so its sign-in was left with it" : "first launch: brought over what the old folder kept";
    }
    app.setPath("userData", own);
  } catch { /* the default still works */ }
}

// ONE COPY HOLDS THE SIGN-IN. The lock is taken here, before the sign-in is read (it is kept in userData, which the Store copy has
// just chosen). A second launch (the shortcut clicked while the app sits in the tray, an "Open X0 Bot" tulmi:// link on Windows)
// used to read session.json, and could renew it before it quit: the copy still running then held a spent token, and Supabase ends
// the whole sign-in when a spent token is presented again. Now a second copy never reads, renews or writes the sign-in; it hands its
// click to the first (second-instance, below) and quits.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();


// ---- Config -----------------------------------------------------------------
// Dev: desktop/config.json (next to this file). Packaged: the asar is read-only,
// so config lives in the per-user data dir (%APPDATA%/tailzu-desktop on Windows,
// ~/Library/Application Support/tailzu-desktop on macOS) — editable + writable,
// and the token is never baked into a distributable installer.
const configPath = app.isPackaged
  ? path.join(app.getPath("userData"), "config.json")
  : path.join(__dirname, "..", "..", "config.json");

// ---- Session ----------------------------------------------------------------
// The signed-in user's Supabase tokens, beside config.json in the same
// per-user directory. A SEPARATE file on purpose: config.json is something the
// user opens and edits by hand, and a refresh token rewritten under them every
// hour does not belong in a file they are reading.
const sessionPath = app.isPackaged
  ? path.join(app.getPath("userData"), "session.json")
  : path.join(__dirname, "..", "..", "session.json");

// Sealed with the system's key store (safeStorage) where there is one, the
// plain 0600 file where there is not (sessionFile.js). A sealed file opens only
// after `ready`: read again then, and an older build's plain file sealed.
const sessionFile = createSessionFile({ fs, file: sessionPath, safeStorage, isReady: () => app.isReady(), platform: process.platform });

/**
 * WHY IT SIGNED OUT, written down: auth.log in the app's data folder, the last 300 lines. Every renewal Supabase refused
 * (with its own error words), every sign-out and where it came from, a saved sign-in that could not be opened, a sign-in
 * from the window. Never a token or an email: statuses, Supabase's error codes, and what this app did.
 */
const authLogPath = path.join(app.getPath("userData"), "auth.log");
function authLog(line) {
  const row = `${new Date().toISOString()} ${app.getVersion()}${process.windowsStore ? " store" : ""} ${String(line).replace(/[\r\n]+/g, " ").slice(0, 400)}`;
  try {
    let old = [];
    try { old = fs.readFileSync(authLogPath, "utf8").split("\n").filter(Boolean); } catch { old = []; }
    fs.writeFileSync(authLogPath, old.slice(-299).concat(row).join("\n") + "\n");
  } catch { /* the log is no reason to stop */ }
}
if (storeMoveNote) authLog(storeMoveNote);
function loadSession() { return primaryInstance ? sessionFile.load() : null; }
// The refresh token the file was last known to hold (read at launch, or written whole by this copy). A file holding another one was
// written by another copy of the app since (newerOnDisk); a save that did not land leaves the file behind ours (unsaved).
let savedRefresh = null;
let unsaved = false;
function saveSession(v) {
  if (!primaryInstance) return;
  const ok = sessionFile.save(v);
  if (ok) { savedRefresh = (v && v.refresh_token) || null; if (unsaved) authLog("the sign-in is saved again"); unsaved = false; return; }
  // The file still holds the token before this one, which Supabase has spent: said, and saved again at the next chance (keepSaved).
  if (!unsaved) authLog(`the sign-in could not be saved (${sessionFile.lastError() || "unknown"}); trying again`);
  unsaved = !!v;
}
/** A save that did not land, tried again (before a renewal, and on the keep-fresh timer). */
function keepSaved() { if (unsaved && authSession) saveSession(authSession); }
/**
 * THE FILE MOVED ON: a session on disk with a refresh token neither this copy's nor the one it last saved there. Another copy of the
 * app renewed and saved it (an update's old and new copies overlapping, say), so its token is the live one and ours is spent: taken
 * before renewing (sessionRefresh.js LOOK FIRST). A file BEHIND ours (our save did not land) is not taken: ours is saved again.
 */
function newerOnDisk() {
  if (!primaryInstance || !authSession || !authSession.refresh_token) return null;
  keepSaved();
  if (unsaved) return null;
  const disk = sessionFile.load();
  if (!disk || !disk.refresh_token || disk.refresh_token === authSession.refresh_token || disk.refresh_token === savedRefresh) return null;
  return disk;
}

/**
 * THIS COMPUTER'S KEY (keepKey.js): made once while signed in, traded at the server for a fresh sign-in when Supabase ends the
 * session, forgotten when the person signs out here. Supabase ending a session is no longer the person signed out.
 */
const keeper = createKeepKey({
  fs, file: path.join(path.dirname(sessionPath), "keep.json"), safeStorage, isReady: () => app.isReady(), platform: process.platform,
  fetch: (url, init) => fetch(url, init),
  baseUrl: () => cfg.baseUrl,
  supabaseUrl: SUPABASE_URL,
  anonKey: SUPABASE_ANON_KEY,
  log: authLog,
});

// ---- The bootstrap, in this process too ---------------------------------------
// THE MAIN PROCESS ASKS THE SERVER ITSELF.
//
// It used to learn what the backend said only when the window relayed it — and
// this is a tray app, so for most launches (every login-item start among them)
// there is no window. Everything this process decides — the hotkey it falls
// back to, how a tap is timed, what a notification says, whether dictation is
// out of words — is a knob now, and a knob only the window could fetch would
// be a knob that holds only after someone opens the window.
//
// So it POSTs /v1/app/bootstrap at launch and on a timer, caches the answer
// beside config.json, and reads that cache before anything else in this file
// runs: the second launch starts with the server's values, offline or not.
const bootPath = path.join(app.getPath("userData"), "bootstrap.json");
// What this install remembers about itself: how many times it has launched
// (the server's onboarding and prompts count launches, as on the phones) and
// which update it has already announced.
const localStatePath = path.join(app.getPath("userData"), "desktop-state.json");

// AN ERROR NOBODY CAUGHT DOES NOT END THE APP. Electron would show its own dialog for it, with the stack, and leave a process
// whose dictation half works. It is written down and the app goes on. What a job was running is stopped first, by the runner's
// own hook (installProcessHooks).
// From the moment the app is ready: one before that means it cannot start, which Electron says.
// What it was is told to the server, without a word of the person's (problems.js).
app.whenReady().then(() => {
  process.on("uncaughtException", (err) => { console.error("[uncaught]", (err && err.stack) || err); problems().note("error", err); });
  process.on("unhandledRejection", (err) => { console.error("[unhandled rejection]", (err && err.stack) || err); problems().note("promise", err); });
  watchApp(app, { note: (...a) => problems().note(...a) }, () => quitting);
  void problems().flush(); // what the last run could not send
}).catch(() => {});
let problemer = null;
function problems() {
  return problemer || (problemer = createProblems({
    fs, file: path.join(app.getPath("userData"), "problems.json"), baseUrl: () => cfg.baseUrl, fetch: (url, init) => fetch(url, init),
    // A copy run from the source tells nobody.
    perDay: () => (app.isPackaged ? num("desktop.problems.perDay", 5) : 0),
    about: { version: app.getVersion(), platform: process.platform, arch: process.arch, os: os.release(), electron: process.versions.electron || "", edition: EDITION.name || (process.windowsStore ? "store" : "") },
  }));
}

/** Written beside and renamed over, so a crash or a power cut half way leaves the old file and never half of a new one. */
function writeWhole(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const part = p + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(part, text);
    fs.renameSync(part, p);
  } catch (err) {
    try { fs.rmSync(part, { force: true }); } catch { /* never written */ }
    throw err;
  }
}
/** A settings file is an object; anything else in it (null, a list, a number) reads as empty. */
const asObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}
function writeJson(p, v) {
  try {
    writeWhole(p, JSON.stringify(v, null, 2));
  } catch { /* a cache that will not persist still works for this run */ }
}

let BOOT = readJson(bootPath);
setKnobs(BOOT);

// CHROMIUM'S OWN STARTUP OPTIONS, FROM THE SERVER. They can only be given before the app is ready, so they are read from the
// server's last answer kept on disk (bootstrap.json, just read) and take effect from the next launch after the server
// changes them: what used to need a release, a knob and a restart now does.
//   desktop.startup.disableFeatures / enableFeatures   Chromium feature names, comma-separated
//   desktop.startup.noGpu                              draw without the graphics card (a driver that shows nothing)
//   desktop.win.noOcclusion (on)                       WINDOWS MUST NOT DECIDE A WINDOW OF OURS IS OUT OF SIGHT. Chromium asks
//     Windows which of its windows are covered and stops drawing those (CalculateNativeWinOcclusion). Ask's own window is
//     transparent and, between questions, a single pixel of shape: Windows took it for covered, its page drew no frames,
//     Blip never came out of the pill to grow, and the pill's small Blip went on wandering and resting at the edge as if
//     nothing was asked (on real desktops; CI's never did it). Every window of ours is an overlay we put up on purpose.
(function startupOptions() {
  const names = (v) => String(v || "").split(/[,\s]+/).filter((f) => /^[A-Za-z][A-Za-z0-9]{2,63}$/.test(f)).slice(0, 20);
  const off = new Set(names(str("desktop.startup.disableFeatures", "")));
  if (process.platform === "win32" && bool("desktop.win.noOcclusion", true)) off.add("CalculateNativeWinOcclusion");
  const on = names(str("desktop.startup.enableFeatures", "")).filter((f) => !off.has(f));
  if (off.size) app.commandLine.appendSwitch("disable-features", [...off].join(","));
  if (on.length) app.commandLine.appendSwitch("enable-features", on.join(","));
  if (bool("desktop.startup.noGpu", false)) { try { app.disableHardwareAcceleration(); } catch { /* already started */ } }
})();
const localState = asObject(readJson(localStatePath));
function saveLocalState() { writeJson(localStatePath, localState); }
// What older copies kept and nothing reads any more, dropped on the first launch so nothing stale stays on disk: the folders Ask
// could use, picked in a Settings row that is gone (Ask works in the usual folders: Downloads, Desktop and Documents), and whether
// Xode's explanation had been shown before turning it on (there is no such dialog now).
{
  let stale = false;
  if ("askFolders" in localState) { delete localState.askFolders; stale = true; }
  if (localState.runner && typeof localState.runner === "object" && "explained" in localState.runner) { delete localState.runner.explained; stale = true; }
  if (stale) saveLocalState();
}

/** The knobs as the windows need them: the last bootstrap's labels and flags. */
function knobsPayload() {
  const blip = blipSync().catalog();
  return Object.assign({ labels: (BOOT && BOOT.labels) || {}, flags: (BOOT && BOOT.flags) || {} }, blip ? { blip } : {});
}

// Blip's moves and poses, as the server's catalog says (blipSync.js): fetched when the bootstrap names a newer one, kept
// for the next launch, and handed to every window with the knobs, which plays them at once (shared/blip.js useCatalog).
let blipSyncer = null;
function blipSync() {
  return blipSyncer || (blipSyncer = createBlipSync({
    userData: app.getPath("userData"), baseUrl: () => cfg.baseUrl, fetch: (url) => fetch(url),
    onChange: () => broadcastKnobs(), log: (line) => console.warn("[X0 Bot] " + line),
  }));
}

// The pill's, Ask's card's and the resting Blip's pages, as the server's UI bundle has them (uiBundle.js): fetched when
// the bootstrap names another (desktop.ui), checked whole and file by file, kept in userData/ui/, and loaded by those
// three windows in place of the pages built in — same window, same preload, same powers. Its scheme is registered
// here, before the app is ready (Electron allows it only then), and served once it is (serveUi).
try { protocol.registerSchemesAsPrivileged([{ scheme: UI_SCHEME, privileges: UI_SCHEME_PRIVILEGES }]); } catch { /* the built-in pages, then */ }
let uiBundler = null;
function uiBundle() {
  return uiBundler || (uiBundler = createUiBundle({
    userData: app.getPath("userData"), appVersion: app.getVersion(), baseUrl: () => cfg.baseUrl,
    fetch: (url, init) => fetch(url, init), log: (line) => console.warn("[X0 Bot] " + line),
    // Taken by the next window made; one already open keeps the pages it has. The surfaces are made again from it.
    onChange: (v) => { console.log("[X0 Bot] ui: bundle " + v + " is kept; the next window made loads it"); if (surfaces) surfaces.reload(); },
    // Never in the Mac App Store's copy (edition.js): its pages are the ones Apple reviewed.
    off: () => !EDITION.fetchedPages,
  }));
}

// NEW THINGS ON THE SCREEN, FROM THE SERVER (surfaces.js): the bundle's src/surfaces/<name>/ pages, run when
// desktop.surfaces names them, each in a window of its own that its page drives. Made once the bundle's scheme is served.
let surfaces = null;
function setupSurfaces() {
  if (surfaces) return;
  surfaces = createSurfaces({
    BrowserWindow, ipcMain, screen, knobs: { num, bool, str, list, obj }, uiBundle, webPrefs, hardenWindow, setBoundsExactly,
    appVersion: app.getVersion(), can: ["askText", "machine", "act"],
    log: (line) => console.warn("[X0 Bot] " + line),
    note: (from, to, data) => routeNote(from, to, data),
    // The app's own actions, as a surface may ask for them: what Alt twice, the dictation key, the tray's "Open" and a
    // link would do.
    act: (name, arg, from) => {
      // "ask" with words: Ask does them, as if typed to it (a task asked on the phone: TAILZU-BACKEND src/computer, the tasks
      // surface). Its own refusals hold (a locked screen, a private window, signed out), and every surface hears whether it
      // started ({ type: "event", name: "act" }). Without words, Ask listens, as Alt twice.
      if (name === "ask" && arg && String(arg).trim()) {
        const tell = (ok, why) => appEvent("act", { name, ok, from: String(from || ""), ...(why ? { why } : {}) });
        if (!ask || !askOn()) { tell(false, "ask_off"); return false; }
        if (recording) { tell(false, "dictating"); return false; }
        if (machineLocked()) { tell(false, "locked"); return false; }
        Promise.resolve(ask.askHeard(String(arg).trim().slice(0, 1000), { trusted: true, why: "the " + String(from || "surface").slice(0, 40) + " surface" }))
          .then((ok) => tell(ok === true, ok === true ? "" : "refused"), () => tell(false, "refused"));
        return true;
      }
      if (name === "ask") { if (ask) void ask.tap({ why: "the " + String(from || "surface").slice(0, 40) + " surface" }); }
      else if (name === "dictate") toggleDictation();
      else if (name === "openApp") openAppWindow();
      else if (name === "openUrl" && /^https:\/\/[^\s]+$/i.test(String(arg || ""))) shell.openExternal(String(arg)).catch(() => {});
      return true;
    },
    // Our API, as the signed-in user, under /v1/surface/ (surfaces.js checks the path): the answer as plain data.
    request: async (p, body) => {
      const res = await authorizedFetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body == null ? {} : body) });
      const text = await res.text();
      if (text.length > SURFACE_MAX_REPLY) return { ok: false, status: res.status, error: "the answer is too big" };
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      return { ok: res.ok, status: res.status, data };
    },
  });
  surfaces.sync();
}
/** The app at work, told to every surface ({ type: "event", name, data }). */
function appEvent(name, data) { try { if (surfaces) surfaces.event(name, data); } catch { /* a surface's trouble only */ } }
/**
 * A NOTE FROM ONE OF OUR PAGES TO ANOTHER: "pill", "guide" (Ask's), "surface:<name>". Plain data, small (each sender's
 * side checks); nothing here reads it. The pages agree between them what their notes mean, so a new thing they do
 * together needs nothing of the app.
 */
function routeNote(from, to, data) {
  if (to === "pill") pillSend({ note: { from, data } });
  else if (to === "guide") { if (ask && typeof ask.note === "function") ask.note(from, data); }
  else if (typeof to === "string" && to.startsWith("surface:")) { if (surfaces) surfaces.deliver(to.slice(8), from, data); }
}

// ---- Server-drawn chrome -----------------------------------------------------
// THE WINDOW'S SCREENS WERE SERVER-DRAWN. EVERYTHING AROUND THEM WAS NOT.
//
// The tray menu and the notifications were literals in this file, so changing a
// word of them meant cutting an installer — and on desktop a release is a
// download the user has to notice, accept past SmartScreen, and run. Copy in the
// binary is copy that can never be fixed.
//
// So the backend sends it (`flags["desktop.shell"]`) and this renders it. Three
// things make that safe in a process that starts before any network:
//
//   1. DEFAULTS below. The tray is built during `ready`, long before a bootstrap
//      can have answered, and a first run offline still needs words in it.
//   2. A CACHE on disk, so the second launch opens with the last answer rather
//      than the built-in one.
//   3. A DEEP MERGE, so a server that sends half the keys — an older deploy, or
//      a new key this build has never heard of — leaves the rest intact instead
//      of blanking the menu.
const shellPath = app.isPackaged
  ? path.join(app.getPath("userData"), "shell.json")
  : path.join(__dirname, "..", "..", "shell.json");

// The cached bootstrap first; shell.json is the cache an older build wrote,
// read only so the first launch after an upgrade is not a launch with none.
let SHELL = mergeShell(SHELL_DEFAULTS, shellOf(BOOT) || readJson(shellPath));

/** One string, by "section.key". Unknown keys return "" rather than throwing —
 *  a menu built from a typo should be missing a word, not missing a menu. */
function t(pathStr) {
  const [section, key] = String(pathStr).split(".");
  return (SHELL[section] && SHELL[section][key]) || "";
}

/** The same string with {placeholders} filled in. A variable the server did
 *  not leave a slot for is simply not shown — better a sentence missing a
 *  detail than a sentence with "{bound}" in it. */
function fmt(pathStr, vars) {
  return t(pathStr).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** The bound hotkey as a person reads it. The accelerator is Electron's
 *  spelling, and "CommandOrControl+Shift+F12" is not a key anyone looks for
 *  — and the key in use is often not the one in the config, because the
 *  first choice was taken and a fallback took its place. Wherever the app
 *  says "press the hotkey", it names this. */
function prettyKey(accel) {
  return String(accel || "").replace("CommandOrControl", process.platform === "darwin" ? "⌘" : "Ctrl")
    .replace("Command", "⌘").replace("Control", "Ctrl");
}

/** Every native notification goes through here, so the title is server-drawn
 *  once rather than at nine call sites. `onClick`, when given, is what a click
 *  on it does (an update notice opens the download). */
const clickable = new Set();   // held so a click handler is not collected before it fires
function notify(body, onClick, opts) {
  if (!body) return;
  const n = new Notification(Object.assign({ title: t("notify.title") || txt("desktop.notify.title", "X0 Bot"), body }, opts));
  if (onClick) {
    clickable.add(n);
    n.on("click", () => { clickable.delete(n); onClick(); });
    n.on("close", () => clickable.delete(n));
  }
  n.show();
}

/**
 * A new bootstrap — fetched here, or handed over by the window. Cached for the
 * next launch, pointed at by the knobs, and everything that reads them is
 * brought up to date without a restart: the chrome, the config defaults, the
 * tray, the other windows, and whether this build is still one the server
 * wants running.
 */
function adoptBoot(boot) {
  if (!boot || typeof boot !== "object") return;
  BOOT = boot;
  setKnobs(boot);
  SHELL = mergeShell(SHELL_DEFAULTS, shellOf(boot));
  writeJson(bootPath, boot);
  reloadConfigFromKnobs();
  refreshTray();
  broadcastKnobs();
  // Whether he rests at the edge is the server's (bots.app, desktop.rest.*), and its answer usually lands after the
  // pill is up: looked at again, or a launch whose first word came from the server never rests.
  updateRest();
  void blipSync().check(boot.flags && boot.flags["desktop.blip"]);
  void uiBundle().check(boot.flags && boot.flags["desktop.ui"]);
  // The server may have turned its notices on or off for this computer (desktop.notices.enabled).
  if (notices) { try { notices.sync(); } catch { /* their own */ } }
  try { checkForUpdate(); } catch { /* a notice the OS refuses is not a failed adopt */ }
}

/** The knobs, to every window of ours that is up. A window still loading asks
 *  for them itself once it has (app:knobs), so none is skipped for long. */
function broadcastKnobs() {
  const k = knobsPayload();
  // The pill too: it was left out, so its sizes and colours from the server
  // held only from the next launch.
  // And the runner's window, whose words are labels too.
  for (const w of [appWin, recorderWin, overlayWin, pillWin, notesWin, runnerWin]) {
    if (w && !w.isDestroyed() && !w.webContents.isLoading()) w.webContents.send("knobs", k);
  }
  // And Ask's card (its window is ask.js's own), and the surfaces (which also start or stop as the server names them).
  try { if (ask) ask.knobs(k); } catch { /* no card window yet */ }
  try { if (surfaces) surfaces.knobsChanged(k); } catch { /* a surface's trouble only */ }
  try { if (phone) phone.knobsChanged(k); } catch { /* the phone's window only */ }
  try { if (tv) tv.knobsChanged(k); } catch { /* the TV's window only */ }
}

/**
 * The Mac's own version ("14.5"), "" on the others. The server names each Mac a build it can open: Electron 45 needs macOS 13,
 * and an older Mac is given the same app on the Electron before it (the build workflow's legacy installer).
 */
const systemVersion = () => (process.platform === "darwin" && typeof process.getSystemVersion === "function" ? process.getSystemVersion() : "");

/** POST /v1/app/bootstrap as this desktop, with the account's token when
 *  there is one. One request at a time; a failure keeps the cache. */
let bootInFlight = null;
function refreshBoot() {
  if (bootInFlight) return bootInFlight;
  bootInFlight = (async () => {
    try {
      adoptBoot(await apiJson("/v1/app/bootstrap", {
        method: "POST",
        body: JSON.stringify({
          capabilities: {
            platform: "web",
            appVersion: app.getVersion(),
            device: { formFactor: "desktop", os: process.platform, osVersion: systemVersion() },
            // The same answer the window gets (sdui/ declares these too):
            // this copy's flags are the ones broadcast to every window and
            // the ones that decide where "out of words" opens.
            // BotsKit: the pill, the captions strip and the Ask card draw the
            // Bots app's look when the switch is on for this account (flag
            // bots.app; pill/, overlay.js, guide/), so this copy's flags,
            // the ones they are sent, must say so as the window's do.
            // DeskNotices: this process shows the server's notices from its own
            // live socket (notices.js), so the server may send Nudj's here
            // and the phone's copy without a sound; DeskAddThis: "add this"
            // carries what is on the screen to Nudj's box (addThis.js).
            // The window says the same (sdui/backend.js), from app:env.
            components: ["DeskShell", "Keys", "BotsKit"].concat(noticesCan() ? ["DeskNotices"] : [], ["DeskAddThis"]),
          },
          launchCount: Number(localState.launchCount) || 1,
        }),
      }));
    } catch { /* offline, or the server hiccupped: the cached answer stands */ }
    finally { bootInFlight = null; }
  })();
  return bootInFlight;
}

/** Ask again on the server's own schedule. Re-read every time, so a changed
 *  interval takes effect on the next round; zero or less switches it off. */
let bootTimer = null;
function scheduleBootRefresh() {
  clearTimeout(bootTimer);
  const every = num("desktop.bootstrap.refreshMs", 600000);
  if (!(every > 0)) return;
  bootTimer = setTimeout(() => { void refreshBoot().then(scheduleBootRefresh); }, every);
}

/**
 * A BUILD PUBLISHED A MOMENT AGO IS HEARD OF AT ONCE. The bootstrap says which build is current, but it is the whole of
 * the server's word on everything and is asked for only every ten minutes. So, between those, one small question every
 * minute (desktop.update.checkMs; zero or less is off): which build is current for this OS? A version newer than this
 * copy's, and not the one already asked about, fetches the bootstrap now, and the update goes on from there exactly as
 * it always has (checkForUpdate, the silent updater, their checks). The answer itself is trusted for nothing else.
 */
let latestTimer = null;
let latestAsked = "";
async function checkLatestBuild() {
  try {
    const res = await fetch(cfg.baseUrl + "/v1/app/desktop/latest?os=" + encodeURIComponent(process.platform) + "&osv=" + encodeURIComponent(systemVersion()), { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return;
    const j = await res.json().catch(() => null);
    const latest = j && typeof j.latest === "string" ? j.latest : "";
    if (!/^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(latest) || latest === latestAsked) return;
    if (compareVersions(app.getVersion(), latest) >= 0) return;
    latestAsked = latest;
    await refreshBoot();
  } catch { /* offline, or a server from before this question: the bootstrap's own round still comes */ }
}
function scheduleLatestCheck() {
  clearTimeout(latestTimer);
  const every = num("desktop.update.checkMs", 60000);
  if (!(every > 0)) { latestTimer = setTimeout(scheduleLatestCheck, 600000); return; }
  latestTimer = setTimeout(() => { void checkLatestBuild().then(scheduleLatestCheck); }, Math.max(15000, every));
}

// ---- Updates ---------------------------------------------------------------
// The server says which build is current and which is the oldest it still
// supports, and this says so to the user. A copy that can install its own
// update (updater.js) sends them to the window's card, where one click does
// it; one that cannot sends them to the download.

let requiredAnnounced = "";   // once per launch: a required update keeps asking
function checkForUpdate() {
  const u = obj("desktop.update", { latest: "", min: "", url: "", notes: "" });
  const current = app.getVersion();
  const latest = String(u.latest || ""), min = String(u.min || "");
  const url = typeof u.url === "string" && /^https?:\/\//i.test(u.url) ? u.url : "";
  const inApp = typeof u.sha512 === "string" && /^[a-f0-9]{128}$/i.test(u.sha512) && updater.canSelfUpdate();
  const open = inApp ? () => openAppWindow() : url ? () => { shell.openExternal(url).catch(() => {}); } : null;
  const vars = { current, latest: latest || min, min, notes: String(u.notes || "") };
  // Silent first: a build this copy can fetch and put in itself, at a quiet
  // moment, needs no notice at all. It hands back here (fallback) when it
  // gives up, and then the notices below speak as they always did.
  // THE MAC APP STORE'S COPY is kept up to date by the App Store, and the site's build is never offered over it (a second
  // copy, and one Apple did not review). Only a build the server requires is said, and it opens the App Store's updates.
  if (EDITION.macStore) {
    if (min && compareVersions(current, min) < 0 && requiredAnnounced !== min) {
      requiredAnnounced = min;
      notify(txt("desktop.notify.macStoreUpdateRequired", "This version of X0 Bot ({current}) is no longer supported. Click to update it in the App Store.", vars),
        () => { shell.openExternal(MAC_STORE_UPDATES_LINK).catch(() => {}); });
    }
    return;
  }
  let quiet = false;
  try { quiet = silentUpdate().offer(u); } catch { quiet = false; }
  if (quiet) return;
  // THE STORE'S COPY puts its own updates in (storeUpdate.js). Never the site's installer: over a Store install it
  // would leave two copies. Only a build the server requires is said, and it opens the Store's own Library.
  if (process.windowsStore) {
    let taken = false;
    try { taken = storeUpdate().offer(u); } catch { taken = false; }
    if (min && compareVersions(current, min) < 0 && requiredAnnounced !== min) {
      requiredAnnounced = min;
      notify(txt("desktop.notify.storeUpdateRequired", "This version of X0 Bot ({current}) is no longer supported. Click to update it in the Microsoft Store.", vars),
        () => { shell.openExternal(STORE_UPDATES_LINK).catch(() => {}); });
    }
    if (taken || !min) return;
  }
  if (min && compareVersions(current, min) < 0) {
    if (requiredAnnounced === min) return;
    requiredAnnounced = min;
    notify(txt("desktop.notify.updateRequired",
      "This version of X0 Bot ({current}) is no longer supported. Click to download the update.", vars), open);
    return;
  }
  // Gentler, and once per version: someone who has seen that 0.2.0 is out
  // does not need telling again every ten minutes.
  if (latest && compareVersions(current, latest) < 0 && localState.updateAnnounced !== latest) {
    localState.updateAnnounced = latest;
    saveLocalState();
    notify(inApp
      ? txt("desktop.notify.updateReady", "X0 Bot {latest} is ready. Click to update.", vars)
      : txt("desktop.notify.updateAvailable", "X0 Bot {latest} is available. Click to download it.", vars), open);
  }
}

// ---- Silent updates (silentUpdate.js) ---------------------------------------
// Everything it needs from this process, handed in: the knobs, the idle time,
// what is running, the install (updater.js) and the quit.
let silentUpdater = null;
let systemEnding = false;     // the OS is shutting down or logging out: no install on this quit
let relaunchAsked = false;    // app.relaunch() is under way: no install on this quit
let quitInstall = null;       // the install a quit is waiting on, then "done"
function silentUpdate() {
  return silentUpdater || (silentUpdater = createSilentUpdate({
    dir: path.join(app.getPath("userData"), "updates"),
    platform: process.platform,
    version: () => app.getVersion(),
    canSelfUpdate: () => updater.canSelfUpdate(),
    isStore: () => EDITION.store,
    get: (url, o) => updater.netGet(url, o),
    prepare: (file, version) => updater.prepare(file, undefined, version),
    // The sign-in first: a renewal under way finishes and is saved, and none starts, before the installer can close this app
    // (sessionRefresh.js). If the installer does not start after all, renewing goes on.
    commit: async (h, o) => {
      await refresher.settle();
      try { return await updater.commit(h, o); } catch (err) { refresher.release(); throw err; }
    },
    discard: (h) => updater.discard(h),
    claim: () => (updater.claim ? updater.claim() : true),
    release: () => { if (updater.release) updater.release(); },
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    busy: updateBusy,
    constrained: () => {
      try { if (net && typeof net.isOnline === "function" && !net.isOnline()) return "offline"; } catch { /* unknown: try */ }
      try { if (bool("desktop.update.waitForPower", true) && powerMonitor.isOnBatteryPower()) return "battery"; } catch { /* unknown: try */ }
      return "";
    },
    windowShown: () => !!appWin && !appWin.isDestroyed() && appWin.isVisible(),
    settings: () => ({
      silent: bool("desktop.update.silent", true),
      // 0: a build goes in the moment nothing of ours is running (updateBusy), whatever the keyboard is doing elsewhere.
      idleMinutes: num("desktop.update.idleMinutes", 0),
      requiredIdleMinutes: num("desktop.update.requiredIdleMinutes", 1),
      maxRetries: num("desktop.update.maxRetries", 6),
      retryMs: num("desktop.update.retryMs", 60000),
      retryMaxMs: num("desktop.update.retryMaxMs", 3600000),
      pollMs: num("desktop.update.pollMs", 60000),
      requiredNagMinutes: num("desktop.update.requiredNagMinutes", 60),
    }),
    quit: () => { quitInstall = "done"; quitting = true; app.quit(); },
    fallback: () => { try { checkForUpdate(); } catch { /* a notice the OS refuses */ } },
    nag: (version) => notify(txt("desktop.notify.updateRestart",
      "X0 Bot {latest} is required. It installs when you are not using it, or click to restart now.", { latest: version }),
    () => { void silentUpdate().installNow().then((r) => { if (r.ok) { quitInstall = "done"; quitting = true; app.quit(); } }); }),
    log: (line) => console.warn("[update] " + line),
  }));
}

// ---- The Microsoft Store copy's own updates (storeUpdate.js) ---------------------------------------------------
// The Store's Library (Downloads and updates), for a notice that sends the person there.
const STORE_UPDATES_LINK = "ms-windows-store://downloadsandupdates";
/** X0 Bot's own page in the Store app, at its Update button: where the card sends someone the Store cannot be asked for. */
function storeProductLink() {
  const v = str("desktop.storeUpdate.productUrl", "ms-windows-store://pdp/?ProductId=9N3GX0XHQ7MX");
  return /^ms-windows-store:\/\/[\w/?=&.-]+$/i.test(v) ? v : "ms-windows-store://pdp/?ProductId=9N3GX0XHQ7MX";
}
const storeLogPath = path.join(app.getPath("userData"), "store-update.log");
/** One line to store-update.log, the last 300 kept: what a Store copy that does not update says about why. */
function storeLog(line) {
  const row = new Date().toISOString() + " " + String(line).replace(/[\r\n]+/g, " ").slice(0, 600);
  console.warn("[store-update] " + line);
  try {
    let old = [];
    try { old = fs.readFileSync(storeLogPath, "utf8").split("\n").filter(Boolean); } catch { old = []; }
    fs.writeFileSync(storeLogPath, old.slice(-299).concat(row).join("\n") + "\n");
  } catch { /* the log is no reason to stop */ }
}
const askLogPath = path.join(app.getPath("userData"), "ask.log");
/** One line to ask.log, the last 400 kept: what started a question (Alt twice, the voice, the phone...) and whether Blip
 *  came out of the pill for it. Never what was said or seen. */
function askLog(line) {
  const row = new Date().toISOString() + " " + String(line).replace(/[\r\n]+/g, " ").slice(0, 400);
  try {
    let old = [];
    try { old = fs.readFileSync(askLogPath, "utf8").split("\n").filter(Boolean); } catch { old = []; }
    fs.writeFileSync(askLogPath, old.slice(-399).concat(row).join("\n") + "\n");
  } catch { /* the log is no reason to stop */ }
}
/** A window of ours, as the number Windows knows it by: the owner the Store asks for (IInitializeWithWindow). */
function ownWindowHandle() {
  for (const w of [pillWin, appWin, overlayWin]) {
    try {
      if (!w || w.isDestroyed()) continue;
      const b = w.getNativeWindowHandle();
      return b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0));
    } catch { /* the next one */ }
  }
  return "0";
}
/** One step of the Store's update in Windows PowerShell, which runs inside the package: its one JSON line, or null. */
function runStoreStep(action, o = {}) {
  const timeoutMs = action === "check" ? 120_000 : 30 * 60_000;
  const script = storeUpdateScript(action, {
    hwnd: ownWindowHandle(), appPid: process.pid, appId: "Tailzu", exeName: path.basename(process.execPath, ".exe"),
    relaunch: !!o.relaunch, timeoutMs: timeoutMs - 30_000,
  });
  // FROM INSIDE THE PACKAGE (native/TzStore.cs): Windows gives the package's identity only to a child whose program is in the
  // package, and the Store answers nothing else. Windows' own PowerShell (System32) had none: every check was refused
  // ("The process has no package identity"), and no Store copy ever updated itself. The PowerShell only where the helper
  // is missing (a build from before it).
  const helper = process.resourcesPath ? path.join(process.resourcesPath, "TzStore.exe") : "";
  const useHelper = !!helper && fs.existsSync(helper);
  const program = useHelper ? helper : "powershell.exe";
  const argv = useHelper
    ? [action, String(ownWindowHandle() || 0), String(timeoutMs - 30_000), String(process.pid), "Tailzu", path.basename(process.execPath, ".exe"), o.relaunch ? "1" : "0"]
    : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
  if (!useHelper && !runStoreStep.saidNoHelper) { runStoreStep.saidNoHelper = true; storeLog("no TzStore.exe beside the app: asking through PowerShell, which the Store may refuse"); }
  return new Promise((resolve) => {
    execFile(program, argv,
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const answer = readStoreAnswer(stdout);
      if (!answer) storeLog(`${action}: no answer${err ? ` (${(err && err.message) || err})` : ""}${stderr ? `: ${String(stderr).slice(0, 300)}` : ""}`);
      else if (answer.window) storeLog(`${action}: the owner window was not set: ${answer.window}`);
      resolve(answer);
    });
  });
}
let storeUpdater = null;
function storeUpdate() {
  return storeUpdater || (storeUpdater = createStoreUpdate({
    isStore: () => !!process.windowsStore,
    version: () => app.getVersion(),
    // Installing closes this app by force, as the site's installer does: a renewal under way is finished and saved, and none
    // starts, before the Store is asked to put the update in (sessionRefresh.js). Still here after it: renewing goes on.
    run: async (action, opts) => {
      const installs = action === "install" || action === "request";
      if (installs) { await refresher.settle(); authLog(`the Store's update is going in (${action}); renewals held`); }
      try { return await runStoreStep(action, opts); } finally { if (installs) refresher.release(); }
    },
    settings: () => ({
      enabled: bool("desktop.storeUpdate.enabled", true),
      retryMinutes: num("desktop.storeUpdate.retryMinutes", 45),
      periodicHours: num("desktop.storeUpdate.periodicHours", 6),
      maxChecksPerDay: num("desktop.storeUpdate.maxChecksPerDay", 8),
      // The site's build's quiet moment, the same knob: an update never lands on top of anything of ours.
      idleMinutes: num("desktop.update.idleMinutes", 0),
      pollMs: num("desktop.update.pollMs", 60000),
    }),
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    busy: updateBusy,
    loadState: () => localState.storeUpdate,
    saveState: (st) => { localState.storeUpdate = st; saveLocalState(); },
    restart: ({ relaunch }) => {
      if (relaunch) { relaunchAsked = true; app.relaunch(); }
      quitting = true;
      app.quit();
    },
    // "Update apps automatically" off in the Store, or a metered network: said once per version, and the click opens
    // the window, where the update card is (its button asks the Store: app:installUpdate).
    notAllowed: (version) => notify(txt("desktop.notify.storeUpdateReady", "X0 Bot {latest} is ready. Click to update.", { latest: version || "" }),
      () => openAppWindow()),
    // The card comes and goes with it: the window, when it is open, draws its page again with the version in.
    onReady: (version) => {
      try { if (appWin && !appWin.isDestroyed()) appWin.webContents.send("app:storeUpdate", version || ""); } catch { /* window gone */ }
    },
    log: storeLog,
  }));
}

/** What of ours is running ("" when nothing): an update never lands on top of it. */
async function updateBusy() {
  if (recording || holdActive || tapActive) return "dictation";
  if (["listening", "writing", "ask", "talk", "routed"].includes(pillState)) return "pill";
  if (ask && (ask.active() || ask.shown())) return "ask";
  if (talk && typeof talk.active === "function" && talk.active()) return "talk";
  if (winVoice && typeof winVoice.active === "function" && winVoice.active()) return "voice";
  if (notes && notes.state) return "notes";
  if (clipper && clipper.recording()) return "clip";
  if (CAPTURING) return "capture";
  if (runner && typeof runner.status === "function" && runner.status().working) return "xode";
  return appWindowWork();
}

// The app window: a call up, its bot listening, or words typed into a field
// and not sent. Asked of the page itself; an answer that does not come counts
// as busy (the quit still installs).
const WINDOW_WORK = `(() => {
  try { if (typeof V2_CALL !== "undefined" && V2_CALL) return "call"; } catch (e) {}
  try { if (typeof MIC !== "undefined" && MIC) return "mic"; } catch (e) {}
  try { if (typeof VOICE !== "undefined" && VOICE) return "voice"; } catch (e) {}
  for (const el of document.querySelectorAll("textarea, input, [contenteditable]")) {
    if (el.isContentEditable) { if ((el.textContent || "").trim()) return "typing"; continue; }
    if (el.disabled || el.readOnly || !/^(text|search|email|url|tel|number|)$/i.test(el.tagName === "TEXTAREA" ? "" : el.type || "")) continue;
    if (String(el.value || "").trim() && el.value !== el.defaultValue) return "typing";
  }
  return "";
})()`;
async function appWindowWork() {
  if (!appWin || appWin.isDestroyed()) return "";
  try {
    const r = await Promise.race([appWin.webContents.executeJavaScript(WINDOW_WORK, false), new Promise((res) => setTimeout(() => res("window"), 2000))]);
    return typeof r === "string" ? r : "window";
  } catch { return "window"; }
}

// QUITTING WITH A BUILD STAGED puts it in, and the app stays closed. The quit
// is held (and not for ever) while the slow half runs, with nothing on screen.
app.on("before-quit", (e) => {
  if (quitInstall === "done") return;
  if (quitInstall) { e.preventDefault(); return; }
  if (systemEnding || relaunchAsked || !silentUpdater) return;
  let job = null;
  try { job = silentUpdater.atQuit(); } catch { job = null; }
  if (!job) return;
  e.preventDefault();
  try { if (tray) { tray.destroy(); tray = null; } } catch { /* going anyway */ }
  for (const w of [appWin, pillWin, restWin, overlayWin, notesWin, runnerWin]) { try { if (w && !w.isDestroyed()) w.hide(); } catch { /* going */ } }
  const cap = new Promise((res) => setTimeout(res, num("desktop.update.quitWaitMs", 90000)));
  quitInstall = Promise.race([job, cap]).catch(() => {}).finally(() => { quitInstall = "done"; app.quit(); });
});
// And the Store's copy, the same way: a staged update goes in at a quit (installing closes the app anyway).
app.on("before-quit", (e) => {
  if (!process.windowsStore || !storeUpdater || quitInstall || systemEnding || relaunchAsked) return;
  let job = null;
  try { job = storeUpdater.atQuit(); } catch { job = null; }
  if (!job) return;
  e.preventDefault();
  try { if (tray) { tray.destroy(); tray = null; } } catch { /* going anyway */ }
  for (const w of [appWin, pillWin, restWin, overlayWin, notesWin, runnerWin]) { try { if (w && !w.isDestroyed()) w.hide(); } catch { /* going */ } }
  const cap = new Promise((res) => setTimeout(res, num("desktop.update.quitWaitMs", 90000)));
  quitInstall = Promise.race([job, cap]).catch(() => {}).finally(() => { quitInstall = "done"; app.quit(); });
});
app.on("session-end", () => { systemEnding = true; });   // Windows: logging off or shutting down

/** Once at launch: the build just put in (`updated`), whether its install started this run, and whether the window stays hidden. */
function afterUpdateLaunch() {
  let r = null;
  try { r = silentUpdate().afterLaunch(); } catch { r = null; }
  // The Store's copy, back on the version it just put in (storeUpdate.js): the same quiet notice, the window as it was.
  if ((!r || !r.updated) && process.windowsStore) {
    try { r = storeUpdate().afterLaunch(); } catch { r = null; }
    // Put in from the card: the window it was asked from comes back with it.
    if (r && r.updated) r.reopenWindow = !!r.fromCard;
  }
  if (!r || !r.updated) return { hidden: false };
  return { updated: r.updated, relaunched: r.relaunched, hidden: r.relaunched && !r.reopenWindow, open: r.relaunched && r.reopenWindow };
}

let configError = null; // surfaced as a notification once the app is ready
/**
 * The one key for someone who never picked one, decided at the first launch of a copy that has it and kept (oneKey.js
 * firstDefault): a Mac that had launched before keeps Fn, the default it had; a new one gets Right ⌘. launchCount is still
 * the launches BEFORE this one here (it is counted when the app is ready).
 */
function oneKeyFirstDefault() {
  if (!localState.oneKeyDefault) {
    const first = oneKey.firstDefault(process.platform, Number(localState.launchCount) || 0);
    if (!first) return null;
    localState.oneKeyDefault = first;
    saveLocalState();
  }
  return localState.oneKeyDefault;
}

function loadConfig() {
  let file = {};
  try {
    file = asObject(JSON.parse(fs.readFileSync(configPath, "utf8")));
  } catch (err) {
    // Distinguish "no config yet" (fine — env/defaults) from "config EXISTS but
    // is broken JSON" — silently falling back to defaults on a typo made a
    // client-side problem undiagnosable. Surface it loudly instead.
    if (fs.existsSync(configPath)) {
      configError = txt("desktop.notify.configInvalid", "config.json is invalid JSON: {error}", { error: err.message });
    }
  }
  // A key the user wrote in config.json wins; a key they did not is the
  // server's default (a knob), which is the old literal until it says otherwise.
  const flag = (v, key) => (typeof v === "boolean" ? v : key);
  // THE ACCOUNT'S TOKEN RIDES ON EVERY REQUEST TO THIS ADDRESS, so it is https
  // — or plain http to this machine, for a backend run locally. Anything else
  // would send the token in clear; it is refused and said so, like broken JSON.
  // config.json is seeded with the address in use (openConfig), so the old
  // default, api.tailzu.space, is read as today's: such an install moves to
  // x0bot.com with everyone else. Any other address written there stays.
  const fromFile = /^https:\/\/api\.tailzu\.space\/?$/i.test(String(file.baseUrl || "").trim()) ? "" : file.baseUrl;
  const wanted = String(process.env.TAILZU_BASE_URL || fromFile || "https://api.x0bot.com").trim();
  let baseUrl = null;
  try {
    const u = new URL(wanted);
    if (u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) {
      baseUrl = u.href.replace(/\/+$/, "");
    }
  } catch { /* not a URL at all */ }
  if (!baseUrl) {
    configError = txt("desktop.notify.baseUrlRefused",
      "baseUrl must be https (or http to localhost): {url} was ignored.", { url: wanted });
  }
  return {
    baseUrl: baseUrl || "https://api.x0bot.com",
    language: process.env.TAILZU_LANGUAGE || file.language || str("desktop.language.default", "auto"),
    // Electron accelerator string. CommandOrControl = ⌘ on macOS, Ctrl on Win/Linux.
    hotkey: process.env.TAILZU_HOTKEY || file.hotkey || str("desktop.hotkey.default", "CommandOrControl+Shift+Space"),
    // Notes: start and stop the note-taker. Its own chord, so it can never be
    // pressed by a dictation habit.
    notesHotkey: process.env.TAILZU_NOTES_HOTKEY || file.notesHotkey || str("desktop.notes.hotkey", "CommandOrControl+Alt+N"),
    // The keys the person chose for themselves in Settings (shared/keyChoice.js, bindChosenKeys). `notesKey` and `askKey` are
    // absent until they choose: notes then keeps the chord above where there is no one key, and Ask has no key. Chosen, each
    // is that chord, bound with or without the one key; "" is "no key", which they also may choose.
    notesKey: typeof file.notesKey === "string" ? file.notesKey : undefined,
    askKey: typeof file.askKey === "string" ? file.askKey : undefined,
    // The tone the tray shows while signed out. Dictation is not sent a tone:
    // it writes in the account's (see startRecording). Same ids as the app.
    tone: String(file.tone || str("desktop.tone.default", "none")).toLowerCase(),
    // Live captions: stream audio and show partials in an overlay while talking.
    live: flag(file.live, bool("desktop.live.default", false)),
    // Flush on a pause instead of ending on one. A thinking pause and a
    // finished sentence look identical to a level meter, so nothing here
    // tries to tell them apart: a pause writes out what was said and the
    // mic stays open. Pausing costs nothing, which is what makes it safe.
    pauseFlush: flag(file.pauseFlush, bool("desktop.pauseFlush.default", true)),
    // Hold-to-talk: hold `holdKey`, release to finish. Uses a low-level key hook.
    hold: flag(file.hold, bool("desktop.hold.default", false)),
    holdKey: file.holdKey || str("desktop.hold.key", "F9"),
    // DOUBLE-TAP TO DICTATE, and the default way in.
    //
    // The chord was CommandOrControl+Shift+Space: three keys, both pinkies,
    // and on macOS one key away from Spotlight. Dictation is the thing this
    // app does, so reaching for it should cost one finger.
    //
    // A double-tap cannot collide with anything, which is why it is safe to
    // put on a key every shortcut already uses: no application binds "Ctrl
    // twice, quickly, with nothing in between", and the guards below make
    // sure Ctrl+C never looks like one.
    tap: flag(file.tap, bool("desktop.tap.default", true)),
    // MORE THAN ONE, AND EACH ON ITS OWN. Whichever hand is free should be
    // able to start dictation, so both are live and neither is a chord —
    // Ctrl twice, or Alt twice. Ctrl then Alt is not a gesture: a pair has to
    // be the SAME key, or two unrelated modifier presses would start
    // recording.
    //
    // A single string still works, so an existing config.json keeps meaning
    // what it meant.
    tapKeys: (Array.isArray(file.tapKeys) ? file.tapKeys
      : file.tapKey ? [file.tapKey]
      : list("desktop.tap.keys", ["Ctrl", "Alt"])).map(String),
    // Started with the computer (the installed app, loginStart.js): the person's yes or no, or nothing said. What the switch
    // shows is what the computer's own list says (loginStart().shown).
    autoStart: typeof file.autoStart === "boolean" ? file.autoStart : undefined,
    // The pill at the foot of the screen: dictation's state, where you are
    // looking, instead of a tray icon you cannot see.
    pill: flag(file.pill, bool("desktop.pill.default", true)),
    // "Wake on your voice" (dictation/wake): the person's own yes, and nothing else's. Left out here, the switch was saved
    // and never read back, so no microphone was ever opened for a call.
    wake: file.wake === true,
    // "Write without internet" (dictation/offline): the person's yes or no, or nothing said, which is the server's
    // default (desktop.offline.default, off: it is a download).
    offline: typeof file.offline === "boolean" ? file.offline : undefined,
    // Tailzu Code on this computer (README): the Docker image for "Run in a container", and the name this computer is listed under.
    runnerImage: typeof file.runnerImage === "string" ? file.runnerImage.trim() : "",
    runnerName: typeof file.runnerName === "string" ? file.runnerName.trim().slice(0, 80) : "",
    // THE ONE KEY (oneKey.js): hold to talk, tap for hands-free, and the words
    // go where they are meant (routing.js). Right ⌘ on a new Mac (Fn on one
    // that already had it: oneKeyFirstDefault), Right Ctrl on Windows and
    // Linux, or the one picked in Settings; null with "off" here, or the
    // server's switch off: the old keys, as they were.
    // A Linux Wayland session keeps its old keys: a key hook there hears only X11 windows (oneKey.linuxSession).
    oneKey: bool("desktop.oneKey.enabled", true) && oneKey.linuxSession(process.platform, process.env) !== "wayland"
      ? oneKey.pickKey(process.platform, typeof file.oneKey === "string" ? file.oneKey
        : process.platform === "darwin" ? str("desktop.oneKey.default.mac", oneKeyFirstDefault() || "rightCommand")
        : process.platform === "linux" ? str("desktop.oneKey.default.linux", "rightCtrl")
        : str("desktop.oneKey.default.windows", "rightCtrl"))
      : null,
  };
}
let cfg = loadConfig();

/** The config again, after the server's defaults moved. What was WIRED at
 *  startup — the registered hotkey and the key hook's keys — stays as it was
 *  bound, or the tray would name keys that do not do anything until restart. */
function reloadConfigFromKnobs() {
  const wired = { hotkey: cfg.hotkey, notesHotkey: cfg.notesHotkey, hold: cfg.hold, holdKey: cfg.holdKey, tapKeys: cfg.tapKeys, oneKey: cfg.oneKey };
  cfg = Object.assign(loadConfig(), wired);
}

/** Merge a patch into config.json and reload cfg (tray writes settings here). */
function saveConfig(patch) {
  let file = {};
  try { file = asObject(JSON.parse(fs.readFileSync(configPath, "utf8"))); } catch { /* start fresh */ }
  Object.assign(file, patch);
  try {
    writeWhole(configPath, JSON.stringify(file, null, 2));
  } catch { /* read-only disk — keep in-memory value */ }
  configError = null;
  cfg = loadConfig();
  refreshTray();
}

/** The tones the tray offers, as { id, label } — the id is what is stored and
 *  sent, the label is what the menu shows. A bare string from the server is
 *  its own label. */
function tones() {
  return list("desktop.tones", [
    { id: "none", label: "none" },
    { id: "formal", label: "formal" },
    { id: "casual", label: "casual" },
    { id: "very-casual", label: "very-casual" },
    { id: "excited", label: "excited" },
  ]).map((x) => (typeof x === "string" ? { id: x, label: x } : x))
    .filter((x) => x && typeof x.id === "string" && x.id)
    .map((x) => ({ id: x.id, label: typeof x.label === "string" && x.label ? x.label : x.id }));
}
function toneLabel(id) {
  const hit = tones().find((x) => x.id === id);
  return hit ? hit.label : id;
}

// ---- Tone, once ------------------------------------------------------------
// The account's `personality.activeTone` is the tone. The phone keyboard reads
// it, the app writes it, and the tray now does both — because the alternative,
// which is what shipped, is two tones: one in config.json that the hotkey used
// and one on the account that the window showed, disagreeing silently and
// neither of them wrong from where it was standing.
//
// cfg.tone survives as the signed-out fallback. Dictation works without an
// account; it just cannot read a preference that lives on one.
//
// And the tray must do all of this with the window shut — that is the shape of
// this app, a hotkey and a menu bar. So the main process holds the session
// itself and refreshes it; it does not wait to be handed a token by a window
// the user may never open. The window still pushes its token when it has one,
// which only ever makes this fresher.
let runner = null;                 // Tailzu Code on this computer (setupRunner, below)
let notices = null;                // the server's notifications on this computer (setupNotices, below)
let authSession = loadSession();   // { access_token, refresh_token, expires_at }; null until ready when the file is sealed
savedRefresh = (authSession && authSession.refresh_token) || null;
// Registered before every other `ready` handler, so the runner, the notices and the windows find the session already open.
app.whenReady().then(() => {
  if (!primaryInstance) return;
  if (!authSession && sessionFile.locked()) { authSession = loadSession(); savedRefresh = (authSession && authSession.refresh_token) || null; }
  else if (authSession && sessionFile.plain() && sessionFile.canSeal()) saveSession(authSession);
  // A saved sign-in that is there and cannot be opened (the system's key for it changed or was lost): signed out, and said why.
  if (!authSession && sessionFile.unreadable()) authLog("signed out: the saved sign-in is there but could not be opened (its key changed)");
});
let accountTone = null;            // last value read from the account
let accountPreset = null;          // the voice it belongs to (personality.activePresetId), when one was read
let accountNickname = "";          // their own name for the assistant ("Jarvis"), "" when none

/** True when the stored access token is spent (or about to be). An expiry we
 *  do not have counts as spent: guessing it is still good is how a tray ends
 *  up sending a dead token for an hour. */
function tokenStale() {
  if (!authSession || !authSession.access_token) return false;
  const exp = Number(authSession.expires_at || 0);
  return exp <= 0 || exp - num("desktop.auth.refreshSkewSec", 60) <= Math.floor(Date.now() / 1000);
}

/** Signed in, as far as this process can tell. */
function signedIn() { return !!(authSession && authSession.access_token); }

/**
 * The token to send right now, without awaiting anything.
 *
 * Dictation calls this on the hotkey path, where a network round-trip would
 * cost the user the first word of their sentence. Freshness is kept by
 * refreshSession() running ahead of time, not by blocking here.
 *
 * Null when nobody is signed in. There is no static fallback any more: a
 * request without an account goes out with no Authorization header at all,
 * rather than as a synthetic user whose history nobody can read.
 */
function tokenNow() {
  return (authSession && authSession.access_token) || null;
}

/** Swap in a new session (from a refresh, or from the window signing in).
 *  Only strings are taken: whatever lands here is sent as a header. */
function adoptSession(raw) {
  const s = (v) => (typeof v === "string" && v ? v : null);
  authSession = raw && s(raw.access_token)
    ? {
        access_token: raw.access_token,
        refresh_token: s(raw.refresh_token) || (authSession && authSession.refresh_token) || null,
        expires_at: Number(raw.expires_at) ||
          Math.floor(Date.now() / 1000) + (Number(raw.expires_in) || num("desktop.auth.tokenLifetimeSec", 3600)),
      }
    : null;
  saveSession(authSession);
  // Signed in: this computer's key for the account (made once; again only for another account).
  if (authSession && primaryInstance) void keeper.ensure(authSession);
  // Signed in, or out: the runner goes online for Xode, or stands down, forgets which projects the last person refused, and is back
  // to its default (on) for whoever signs in next.
  if (runner) { try { runner.sessionChanged(); } catch { /* the runner's own */ } }
  // The server's notifications follow the account: up for whoever signs in, gone (and nothing of theirs left) at sign-out.
  if (notices) { try { notices.sync(); } catch { /* their own */ } }
}

/** The session as the window holds it. The refresh token stays in this
 *  process: the window never renews anything itself (see app:session). */
const forWindow = (s) => (s ? { access_token: s.access_token, expires_at: s.expires_at } : null);

/**
 * Renew the access token against Supabase when it has gone stale. One POST,
 * no SDK.
 *
 * THIS PROCESS IS THE ONLY ONE THAT RENEWS. Supabase rotates the refresh token
 * on every use and refuses a spent one, and the window used to renew with its
 * own copy — so whichever of the two went second (usually the window, after
 * this timer had already renewed) presented a spent token and signed the
 * account out everywhere. The window asks here instead (app:session).
 *
 * Only a refusal signs out. A refresh that could not be sent — offline, a
 * laptop waking before its Wi-Fi, a 5xx — leaves the session as it was, to be
 * tried again; it used to sign the account out as well.
 */
// One renewal at a time, none while the app quits or an update goes in, a spent token checked against the file before giving up, and
// signed out only when Supabase itself says so (sessionRefresh.js: how an update used to sign people out).
const refresher = createRefresher({
  fetch: (url, init) => fetch(url, init),
  url: SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token",
  anonKey: SUPABASE_ANON_KEY,
  get: () => authSession,
  adopt: (raw) => adoptSession(raw),
  reload: () => loadSession(),
  newer: () => newerOnDisk(),
  stale: () => tokenStale(),
  // Supabase ended the session: this computer's key, traded for a fresh one, before anyone is signed out (keepKey.js).
  resume: () => (primaryInstance ? keeper.resume({ force: true }) : null),
  // Signed out for real: fall back to the device tone rather than keep showing an account this process can no longer reach.
  signedOut: () => { signedOut(); refreshTray(); },
  log: authLog,
});
async function refreshSession() {
  if (!primaryInstance || !authSession || !authSession.refresh_token) return;
  return refresher.refresh();
}

/**
 * Signed out, and this computer still holds its key (the trade could not be made when Supabase ended the session: offline, the
 * server busy; or the session file was lost): signed in again with it, and the window, showing the sign-in, opened as it was.
 * At launch, on the keep-fresh timer and on waking; keepKey.js paces the tries.
 */
// THE WINDOW WAITS FOR IT AT LAUNCH. Opened while this runs, the window used to draw the sign-in (the onboarding's "Hi, I'm XO")
// for the second or two it took, and then was reloaded: blank, the old frame, and only then the app, on every launch where the
// saved session had ended. Now it is told a sign-in is on its way (app:env `resuming`), waits on it (app:resumed) and draws
// the app once; a window that waited is not reloaded.
let resuming = null;        // the try in progress, for a window that waits on it
let windowWaited = false;   // the window is waiting on it (app:resumed): it has the session from that, and is not reloaded
function resumeIfSignedOut() {
  if (resuming) return resuming;
  resuming = (async () => {
    if (!primaryInstance || authSession || !keeper.has()) return;
    const r = await keeper.resume();
    if (!r || !r.session || authSession) return;
    authLog("signed in again with this computer's key");
    adoptSession(r.session);
    refreshTray();
    void refreshAccountTone();
    if (appWin && !appWin.isDestroyed() && !windowWaited) appWin.webContents.reload();
  })().finally(() => { resuming = null; windowWaited = false; });
  return resuming;
}

/**
 * The server said 401 with a token this copy thinks is good (a clock running behind, a session renewed elsewhere): one renewal is
 * forced. Not more than once every desktop.auth.forceRenewMs (30 s): a server refusing for another reason does not get a renewal on
 * every request, and every renewal is one more token to keep in step.
 */
let forcedAt = 0;
async function forceRenewal() {
  if (!authSession || !authSession.refresh_token) return;
  const now = Date.now();
  if (now - forcedAt < num("desktop.auth.forceRenewMs", 30000)) return;
  forcedAt = now;
  authSession.expires_at = 0;   // tokenStale() reads this as spent
  await refreshSession();
}
// Really quitting (no handler held the quit back): nothing renews on the way out, so nothing is renewed and then lost.
app.on("will-quit", () => { refresher.hold(); });

async function apiJson(path, init) {
  await refreshSession();
  const send = () => {
    const headers = { "Content-Type": "application/json" };
    const tok = tokenNow();
    if (tok) headers.Authorization = "Bearer " + tok;
    return fetch(cfg.baseUrl + path, Object.assign({ headers }, init || {}));
  };
  let res = await send();
  // A 401 means the token is spent whatever its stated expiry said — a clock
  // that drifted, a session revoked elsewhere. Force one renewal and retry,
  // rather than leaving the tray permanently unable to read its own account.
  if (res.status === 401 && authSession && authSession.refresh_token) {
    const before = tokenNow();
    await forceRenewal();
    if (signedIn() && tokenNow() !== before) res = await send();
  }
  if (!res.ok) throw new Error(path + " → " + res.status);
  return res.json();
}

/**
 * One call to the server as the signed-in account, answered with its status instead of an error for a refusal: { status, json }.
 * (A site's saved session answers 404 for "none", which is an answer.) Rejects only when the server cannot be reached. Same renewal
 * and one retry on 401 as apiJson. Used by SiteView's session (siteViewMain.js), whose bodies are secrets: nothing here logs them.
 */
async function apiRaw(method, path, body) {
  await refreshSession();
  const send = () => {
    const headers = { "Content-Type": "application/json" };
    const tok = tokenNow();
    if (tok) headers.Authorization = "Bearer " + tok;
    return fetch(cfg.baseUrl + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  let res = await send();
  if (res.status === 401 && authSession && authSession.refresh_token) {
    authSession.expires_at = 0;
    await refreshSession();
    if (signedIn()) res = await send();
  }
  let json = null;
  if (res.ok) { try { json = await res.json(); } catch { json = null; } }
  return { status: res.status, json };
}

/** Read the account's tone, and redraw the tray if it moved. Silent on
 *  failure: a tray that cannot reach the backend still dictates. */
async function refreshAccountTone() {
  if (!signedIn()) return;
  try {
    const p = await apiJson("/v1/personality", { method: "GET" });
    const t = (p && (p.personality ? p.personality.activeTone : p.activeTone)) || null;
    const pid = (p && (p.personality ? p.personality.activePresetId : p.activePresetId)) || null;
    if (pid !== accountPreset) { accountPreset = typeof pid === "string" ? pid : null; if (t === accountTone) refreshTray(); }
    if (t && t !== accountTone) { accountTone = t; refreshTray(); }
    else if (t) accountTone = t;
    // Their own name for it, from the same read. Ask takes it off the front
    // of a question as the server does (setupAsk's names): "Jarvis, where's
    // export?" was matched here with "jarvis" in it, and found nothing.
    const me = p && (p.personality || p);
    const nick = me && typeof me.assistantName === "string" ? me.assistantName.replace(/\s+/g, " ").trim().slice(0, 24) : "";
    // X0 (or X0 Bot, or the old Tailzu) is already its name: not a second one.
    accountNickname = ["x0", "x0 bot", "tailzu"].includes(nick.toLowerCase()) ? "" : nick;
  } catch { /* leave the last known value */ }
}

/** What this process knew of the account that has gone. Ask's pictures go
 *  back to the default for whoever signs in next: "look at the screen when
 *  it's needed, for every app" on (the key is deleted, and absent is on), and
 *  the per-app "Always for <app>" list emptied. A person who turned pictures
 *  off had turned them off for themselves. */
function signedOut() {
  if (ask) ask.forget();
  accountTone = null;
  accountPreset = null;
  accountNickname = "";
  if (picturesAllowed().length || "askPicturesAlwaysAll" in localState) {
    localState.askPicturesAlways = [];
    delete localState.askPicturesAlwaysAll;
    saveLocalState();
    refreshTray();
    askSetup.push();
  }
  // The kinds of change to their files they said yes to were theirs too.
  if (deviceKinds().length) { localState.askDeviceOk = []; saveLocalState(); }
}

/** One of their own voices, from the tray (desktop.voices): the voice and its tone, as the keyboard picks one. */
async function setAccountVoice(v) {
  if (!signedIn()) return;
  accountTone = v.tone;
  accountPreset = v.id;
  refreshTray();
  try {
    await apiJson("/v1/personality", { method: "PUT", body: JSON.stringify({ activePresetId: v.id, activeTone: v.tone }) });
  } catch { void refreshAccountTone(); }
}

/** Their own voices, for the tray's tone menu: sent with their bootstrap (per person, not a knob). */
function voices() {
  return list("desktop.voices", [])
    .filter((x) => x && typeof x.id === "string" && x.id && typeof x.tone === "string" && x.tone)
    .map((x) => ({ id: x.id, tone: x.tone, label: typeof x.label === "string" && x.label.trim() ? x.label.trim().slice(0, 40) : x.id }))
    .slice(0, 6);
}

async function setAccountTone(tone) {
  accountTone = tone;
  refreshTray();
  if (!signedIn()) { saveConfig({ tone }); return; }   // signed out: local only
  try {
    await apiJson("/v1/personality", { method: "PUT", body: JSON.stringify({ activeTone: tone }) });
  } catch {
    // The write failed, so the value we are showing is not the account's.
    // Re-read rather than leaving the menu asserting something untrue.
    void refreshAccountTone();
  }
}

/** What dictation should actually use. */
function currentTone() { return accountTone || cfg.tone; }

// ---- Apple / Google ---------------------------------------------------------
// The web sign-in: the person's own browser with a loopback first, our own
// window when the loopback port is taken. Why it works this way, and the parts
// that need no window, are in oauth.js.

/** Run one provider sign-in. Resolves with a Supabase session, or throws. */
async function oauthSignIn(provider) {
  if (provider !== "apple" && provider !== "google") {
    throw new Error(txt("desktop.oauth.unsupported", "unsupported provider"));
  }
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());

  // The real browser first, for both providers. It is the one Google accepts,
  // and it is the one where the person is already signed in.
  try {
    const code = await awaitLoopbackCode(authorizeUrl(provider, challenge, loopbackUrl()));
    return await exchangeCode(code, verifier);
  } catch (err) {
    // A port we cannot bind is the only failure worth retrying differently —
    // anything else (cancelled, denied, timed out) is an answer, and asking
    // again in a window Google refuses would only replace it with a worse one.
    const portBusy = err && (err.code === "EADDRINUSE" || err.code === "EACCES");
    if (!portBusy) throw err;
  }
  return oauthEmbedded(provider, verifier, challenge);
}

/** The old path: our own window. Kept for the case where the loopback port is
 *  taken, where it is better than nothing — and it still works for Apple. */
function oauthEmbedded(provider, verifier, challenge) {
  const redirect = redirectUrl();
  const url = authorizeUrl(provider, challenge, redirect);
  return new Promise((resolve, reject) => {
    // Its own partition, wiped on close: a sign-in window that keeps cookies
    // is a sign-in window that silently reuses whoever signed in last, with no
    // way to pick a different account.
    const part = "oauth-" + Date.now();
    const ses = session.fromPartition(part, { cache: false });
    // A provider's page is the web: it gets no permission this app could
    // grant (Electron grants every one to a session with no handler).
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    const win = new BrowserWindow({
      ...fitToDisplay(num("desktop.oauth.width", 480), num("desktop.oauth.height", 680)),
      title: txt("desktop.oauth.title", "Sign in"),
      backgroundColor: color("desktop.window.background", "#000000"),
      autoHideMenuBar: true, parent: appWin && !appWin.isDestroyed() ? appWin : undefined,
      modal: false,
      webPreferences: { partition: part, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      try { ses.clearStorageData(); } catch { /* best effort */ }
      if (!win.isDestroyed()) win.destroy();
      err ? reject(err) : resolve(value);
    };

    // Read the code the instant the browser reaches for the redirect, and stop
    // the request there.
    ses.webRequest.onBeforeRequest({ urls: [redirect + "*"] }, (details, cb) => {
      cb({ cancel: true });
      let u;
      try { u = new URL(details.url); } catch { return finish(new Error(txt("desktop.oauth.badRedirect", "bad redirect"))); }
      const err = u.searchParams.get("error_description") || u.searchParams.get("error");
      if (err) return finish(new Error(err));
      const code = u.searchParams.get("code");
      if (!code) return finish(new Error(txt("desktop.oauth.noCode", "no authorization code")));
      exchangeCode(code, verifier).then((r) => finish(null, r), (e) => finish(e));
    });

    win.on("closed", () => finish(new Error("cancelled")));
    win.loadURL(url).catch((e) => finish(e));
  });
}

let tray = null;
let trayLive = false;   // which of the tray's two dots it is showing (see trayIcon)
let recorderWin = null;
let overlayWin = null;
let recording = false;
let holdActive = false;
let tapActive = false;
// Ask's own pair while the one key is on (makeAskPair, askPair.js); nothing until the hook is up.
const NO_ASK_PAIR = Object.freeze({ active: false, keyDown() {}, keyUp() {}, other() {} });
let askPair = NO_ASK_PAIR;
let uiohookRef = null;
// The one key as it is bound and working ("Fn", "Right Ctrl"), or "" while it
// is not (the old keys, or the fallback chord after it could not be bound).
let oneKeyBound = "";
// Monotonic dictation-session id. Every start mints a new id; the renderer
// echoes it in result/error/partial. State (recording flag, overlay) only
// reacts to the CURRENT session's messages — a slow upload from a PREVIOUS
// session finishing mid-recording used to flip `recording` false, which made
// hold-to-talk's keyup guard skip the stop and left the mic hot forever.
// Text is still pasted whichever session it came from (late words are still
// the user's words); only STATE changes are gated.
let sessionSeq = 0;
let activeSession = 0;

// ---- Hidden recorder window --------------------------------------------------
// getUserMedia + MediaRecorder/WebAudio live in a renderer (Chromium), so we
// host them in an invisible window. It never takes focus, so the paste still
// lands in the user's real target app.
function createRecorderWindow() {
  recorderWin = new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    // A hidden window's timers are slowed to once a second by Chromium. The
    // meter that flushes on a pause and feeds the pill runs on one, so an
    // unthrottled recorder is the difference between bars that move with a
    // voice and bars that twitch.
    webPreferences: webPrefs({ backgroundThrottling: false }),
  });
  hardenWindow(recorderWin);
  // A recorder whose page crashed is still a window, so every later press
  // went to it and nothing recorded again until a restart. It is thrown away
  // instead, and the next press builds a new one.
  const win = recorderWin;
  win.webContents.on("render-process-gone", () => {
    if (recorderWin !== win) return;
    recorderWin = null;
    try { win.destroy(); } catch { /* already gone */ }
    // Listening or already writing: either way nothing will answer for the
    // session now. (Only a listening one was settled, so a crash during
    // the upload left the pill on "writing" until the next press.)
    if (activeSession) { if (peekWatch) peekWatch.end(activeSession); settleSession(activeSession); pill("error", { label: pillError("") }); }
    // A question it was recording will not come back either.
    if (ask) ask.recorderGone();
    talk.recorderGone();
    winVoice.recorderGone();
  });
  recorderWin.loadFile("src/dictation/recorder/recorder.html");
}

// ---- The app window ---------------------------------------------------------
// Everything that is not dictation: Train, Stats, You, history, settings, the
// paywall. All of it is the same server-drawn JSON the phones render, so this
// window is a renderer, not a second app — a screen added to the catalog
// appears here without a desktop release.
//
// Created on demand and HIDDEN on close rather than destroyed: this is a tray
// app, closing the window means "put it away", and rebuilding it on every open
// would throw away the boot it already has.
let appWin = null;
// A screen the window should show as soon as it can — set when the main
// process asks for one (the paywall, when dictation is out of words) before
// the page is there to be told. Handed over by app:env or on load.
let pendingScreen = null;
// Quitting, as opposed to closing the window: the close handler below hides
// the window instead of closing it, and a hide in the middle of app.quit()
// cancels the quit — which left "Quit Tailzu" doing nothing once the window
// had been opened.
let quitting = false;
app.on("before-quit", () => { quitting = true; });

/** Show the window; with a screen id, on that screen. Menu items call this
 *  with a MenuItem, so only a string counts as a screen. */
function openAppWindow(screenId) {
  // A screen id, or { screenId, params } (a link's: screenFromLink).
  const target = typeof screenId === "string" && screenId ? screenId
    : screenId && typeof screenId === "object" && typeof screenId.screenId === "string" && screenId.screenId ? { screenId: screenId.screenId, params: screenId.params || {} } : null;
  // (When it was last opened: of two Windows copies on a computer, the one they use is the one that stays, oneCopy.js.)
  localState.openedAt = Date.now();
  saveLocalState();
  if (appWin && !appWin.isDestroyed()) {
    appWin.show(); appWin.focus();
    if (target) {
      if (appWin.webContents.isLoading()) pendingScreen = target;
      else appWin.webContents.send("app:navigate", target);
    }
    return;
  }
  if (target) pendingScreen = target;
  // Wide enough for the sign-in art and the form to stand side by side. At
  // 980 the art's own rule and a 300px form were fighting over the same
  // eighty pixels; the layout still re-centres below `wideAt` for anyone who
  // drags it narrower. And never taller than the screen it opens on: see
  // fitToDisplay.
  const size = fitToDisplay(num("desktop.window.width", 1120), num("desktop.window.height", 780));
  appWin = new BrowserWindow({
    ...size,
    minWidth: Math.min(num("desktop.window.minWidth", 380), size.width),
    minHeight: Math.min(num("desktop.window.minHeight", 520), size.height),
    title: txt("desktop.window.title", "X0 Bot"),
    // THE FIRST FRAME IS THE DESK'S, NOT A BLACK ONE. The window used to open
    // at once on black, then paint the old rail while the page asked the
    // server which look to use — a glimpse of the previous version on every
    // open. It now opens on the desk's own sheet, light or dark as the system
    // is, and stays hidden until the page has drawn.
    backgroundColor: bool("desktop.desk", false)
      ? (nativeTheme.shouldUseDarkColors ? "#151210" : "#FFFFFF")
      : color("desktop.window.background", "#000000"),
    show: false,
    autoHideMenuBar: true,
    // The app window alone may make a <webview>: a live page (liveView.js), each forced into the locked-down
    // preferences and session of liveViewMain.js, whatever it asks for.
    webPreferences: webPrefs({ webviewTag: true }),
  });
  appWin.once("ready-to-show", () => { if (appWin && !appWin.isDestroyed()) { appWin.show(); appWin.focus(); } });
  hardenWindow(appWin);
  // A right-click copies what is under it — words, a picture, a link — and edits a box being typed in (contextMenu.js).
  const win = appWin;
  win.webContents.on("context-menu", (_e, params) => {
    if (win.isDestroyed()) return;
    const items = menuFor(params, txt, {
      copyImage: (x, y) => { if (!win.isDestroyed()) win.webContents.copyImageAt(x, y); },
      copyLink: (url) => { void clip.writeText(url); },
      replace: (word) => { if (!win.isDestroyed()) win.webContents.replaceMisspelling(word); },
    });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  // Ask's setup card re-reads what is allowed whenever the window comes
  // back to the front: the person is coming back from System Settings, and
  // a row they just turned on turns to "On" without a restart.
  // (The start with the computer the same: its switch shows what the computer's own list says.)
  appWin.on("focus", () => { if (askOn()) askSetup.push(); retryOneKey(); void loginStart().refresh(); });
  // X0 left the front, or was put away: the bot on its screen stops listening (a voice chat never goes on behind
  // another app). A hold ends at the key's release anyway.
  appWin.on("blur", () => winVoice.end("blur"));
  appWin.on("hide", () => winVoice.end("blur"));
  // "hide" puts it away and keeps its boot (a tray app's close means that);
  // "close" really closes it, and the tray builds a fresh one next time.
  appWin.on("close", (e) => {
    if (quitting || str("desktop.window.closeAction", "hide") === "close") return;
    e.preventDefault();
    appWin.hide();
  });
  // A screen asked for while the page was loading, and not yet collected by
  // app:env, goes over as soon as the page can hear it.
  appWin.webContents.on("did-finish-load", () => {
    // A page loaded afresh has no screen yet that takes the one key, and nothing listening on it.
    appTalkTo = null;
    winVoice.end("error");
    if (!pendingScreen || !appWin || appWin.isDestroyed()) return;
    const id = pendingScreen;
    pendingScreen = null;
    appWin.webContents.send("app:navigate", id);
  });
  appWin.loadFile("src/app/app.html");
}

// Every webview is the app window's, and every one is locked down (liveViewMain.js).
const siteViews = createSites({ session, api: apiRaw, guestOf: (id) => {
  // Only a webview guest of the app window (a site's page), never another window.
  const wc = webContents.fromId(id);
  return wc && !wc.isDestroyed() && appWin && !appWin.isDestroyed() && wc.hostWebContents === appWin.webContents ? wc : null;
} });
setupLiveViews({ app, session, path, isAppWindow: (c) => !!appWin && !appWin.isDestroyed() && c === appWin.webContents, sites: siteViews, siteHostOfPartition });

/** Send an IPC message to the recorder, deferring until the page has loaded.
 *  webContents.send on a still-loading window is silently dropped — that turned
 *  a first-ever hotkey press (window just created) into a dead cycle: tray said
 *  "listening", nothing recorded, and the next press no-op'd. */
function sendToRecorder(channel, payload) {
  if (!recorderWin || recorderWin.isDestroyed()) return;
  const wc = recorderWin.webContents;
  if (wc.isLoading()) {
    wc.once("did-finish-load", () => wc.send(channel, payload));
  } else {
    wc.send(channel, payload);
  }
}
function showOverlay() {
  if (!overlayWin || overlayWin.isDestroyed()) {
    overlayWin = new BrowserWindow(Object.assign(overlayBounds(), {
      frame: false, transparent: true, alwaysOnTop: true,
      skipTaskbar: true, focusable: false, resizable: false, hasShadow: false,
      // NEVER SHOWN BY THE CONSTRUCTOR. A window shown that way is shown
      // with show(), which on macOS activates the app first — the app they
      // were writing in lost the keyboard, and the paste went to Tailzu.
      // showInactive below, and a panel on macOS, as the pill is.
      show: false,
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: webPrefs(),
    }));
    try { overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* one space */ }
    overlayWin.setIgnoreMouseEvents(true);
    hardenWindow(overlayWin);
    overlayWin.loadFile("src/dictation/overlay/overlay.html");
  } else {
    setBoundsExactly(overlayWin, overlayBounds());
  }
  // Same rule as the pill: over the app they are in, however it got there.
  overlayWin.showInactive();
  raisePill(overlayWin);
}
function hideOverlay() { if (overlayWin && !overlayWin.isDestroyed()) overlayWin.hide(); }

// ---- The pill ----------------------------------------------------------------
// Dictation's state at the foot of the screen (pill.html): three squares at
// rest, bars that move with the voice while it listens, a wave while it
// writes, the word count when it is done. Click-through except where the pill
// is, and never focusable, so the paste still lands where the cursor was.
let pillWin = null;
let pillState = "rest";
let pillData = {};                 // what came with the state (a count, a reason)
let pillWords = 0;                 // written in the running session, pauses included
let listeningSince = 0;             // when the running session opened the mic
// What each session pasted last. A pause-flush pastes each stretch of
// speech on its own, and pasted bare they ran together: "stuck up?Then",
// "andजिंदगी में.I'm". Every paste after a session's first is joined to the
// one before it: as the server says (`joinWithSpace`, read against the
// context the recorder sent, which is exactly what was pasted before), or
// by the same rule here (pasteJoin.js) when an older server says nothing —
// one space, or none where the script or the punctuation wants none.
const pastedIn = new Map();
// What was already in the field before the cursor when a session began
// (frontApp.focusedField). Its first paste joins THAT, as every later one
// joins the paste before it: "Hello" and "how are you" is one line with a
// space, not "Hellohow are you".
const fieldText = new Map();
/** Remember a session id in a set, keeping only the latest few. */
function remember(set, session) {
  set.add(session);
  if (set.size > 32) set.delete(set.values().next().value);
}
function spaced(session, t, join) {
  const prev = pastedIn.get(session) || fieldText.get(session) || "";
  const joined = prev && typeof join === "boolean" ? (join ? " " : "") + t : joinStretch(prev, t);
  pastedIn.set(session, t);
  if (pastedIn.size > 32) pastedIn.delete(pastedIn.keys().next().value);
  return joined;
}
// Sessions thrown away: nothing from them is pasted. A cancelled recorder
// often reports nothing at all, so nothing else would ever clear its id.
const cancelled = new Set();

function pillOn() { return cfg.pill !== false && bool("desktop.pill.enabled", true); }

/** The keys whose pair dictates. Ask's key is not one of them while Ask is
 *  on: its pair asks about the screen instead. */
function dictationTapKeys() {
  return cfg.tapKeys.filter((k) => !(askOn() && k === askKey()));
}

/** The way in, in words, for the keys this computer actually bound. */
function pillHint() {
  if (oneKeyBound) return txt("desktop.pill.hintOneKey", "Hold {key} to talk", { key: oneKeyBound });
  const keys = dictationTapKeys();
  if (cfg.tap && tapActive && keys.length) {
    return txt("desktop.pill.hintTap", "Tap {key} twice to talk", { key: keys[0] });
  }
  return txt("desktop.pill.hintKey", "Press {key} to talk", { key: prettyKey(cfg.hotkey) });
}

let pillRebuiltAt = 0;
function createPillWindow() {
  if (pillWin && !pillWin.isDestroyed()) return pillWin;
  const win = pillWin = new BrowserWindow(Object.assign(pillBounds(), {
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false,
    maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false,
    hasShadow: false, alwaysOnTop: true, show: false,
    // A panel on macOS: it floats over full-screen apps and a click on it
    // does not take focus from the app being written in.
    ...(process.platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: webPrefs({ backgroundThrottling: false }),
  }));
  // On every space and over full-screen apps FIRST: on macOS this call resets
  // the window's level, so the level is set after it, not before.
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* one space */ }
  raisePill(win);
  win.setIgnoreMouseEvents(true, { forward: true });
  hardenWindow(win);
  win.webContents.on("did-finish-load", () => {
    // Straight to the page, not through pillSend: isLoading() is still true
    // while this event runs, and its check dropped the message. The pill
    // started with no hint (hovering it opened nothing until a first
    // dictation), and one rebuilt mid-dictation came back looking idle.
    // (Made again while he rests at the edge, or is out at a question or a text box: this one stays without him, or there
    // would be two.)
    win.webContents.send("pill", Object.assign({ state: pillState }, pillData, { hint: pillHint(), rest: bool("desktop.pill.rest", true) }, restShown ? { restAway: true } : {},
      blipOut ? { blipAway: true, blipHeld: askHoldsBlip } : {}));
    if (pillOn()) showPill(win);
  });
  // A pill whose page crashed stayed on screen as an empty window, drawing
  // nothing for the rest of the run. It is rebuilt, in the state dictation
  // is in; a page that keeps crashing is rebuilt at the next state instead
  // of in a loop.
  win.webContents.on("render-process-gone", () => {
    if (pillWin !== win) return;
    pillWin = null;
    try { win.destroy(); } catch { /* already gone */ }
    if (pillOn() && Date.now() - pillRebuiltAt > 5000) { pillRebuiltAt = Date.now(); createPillWindow(); }
  });
  // The server's bundle when there is one to use, the page built in otherwise (uiBundle.js).
  uiBundle().load(win, "pill");
  return win;
}

/**
 * ABOVE WHATEVER THEY ARE WRITING IN, EVERY TIME.
 *
 * The pill sat at the "floating" level, set once. A full-screen app, a video
 * call's always-on-top window, or Windows handing the topmost band to the app
 * just clicked all covered it, and it stayed covered: someone talking to it
 * could not see it listen. It now sits at the screen-saver level, the highest
 * a window can ask for, and claims it again every time it changes state, and
 * every second or so while a dictation is running.
 *
 * moveTop only for a window already showing: on Windows it is SetWindowPos
 * with SWP_SHOWWINDOW and on macOS an order-front, so it SHOWS a hidden one
 * (the pill the tray switched off, a pill still loading).
 */
function raisePill(w) {
  if (!w || w.isDestroyed()) return;
  try { w.setAlwaysOnTop(true, str("desktop.pill.level", "screen-saver"), 1); } catch { /* default level */ }
  if (w.isVisible()) { try { w.moveTop(); } catch { /* not supported here */ } }
}
let pillGuard = null;
function guardPill(on) {
  if (on && !pillGuard) {
    pillGuard = setInterval(() => {
      if (pillWin && !pillWin.isDestroyed() && pillWin.isVisible()) raisePill(pillWin);
    }, num("desktop.pill.raiseEveryMs", 1200));
  } else if (!on && pillGuard) { clearInterval(pillGuard); pillGuard = null; }
}

/** Where the pill's Blip stands on the screen (his feet): the middle of the pill's window, just above its foot.
 *  Null while the pill is hidden, and then Blip comes up at the text box without the hop from it. */
// Where Blip stands along the pill's window, from its middle (pill:spot): he walks the bottom of the screen.
let pillSpotX = 0;
function pillBlipAt() {
  // Resting at the screen's edge (his own window there): that is where he is, and Ask's Blip drops down from it.
  if (restShown && restWin && !restWin.isDestroyed() && restWin.isVisible()) {
    const r = restWin.getBounds();
    return { x: r.x + r.width / 2, y: r.y + r.height, edge: true };
  }
  if (!pillWin || pillWin.isDestroyed() || !pillWin.isVisible()) return null;
  const b = pillWin.getBounds();
  return { x: b.x + b.width / 2 + pillSpotX, y: b.y + b.height - num("desktop.pill.bottomPad", 14) - 2 };
}

// ---- Blip at rest (dictation/restSpot.js, dictation/rest/) ------------------------------------------------
// Between dictations Blip rests against the right edge of the screen in a window of his own, and the pill leaves him
// out (restAway). Only in the Bots look with Blip in the pill; desktop.rest.edge turns it off.
let restWin = null, restWatch = null, restShown = false, restDuck = false;
// Not at once: he goes to the edge only after desktop.rest.afterMs with no command (the pill at rest all that time),
// walking off the bottom of the screen first (desktop.rest.walkMs). Until then he strolls the bottom (pill/roam.js).
let restSince = Date.now(), restLater = null, restWalk = null;
let askHoldsBlip = false;   // Ask's card window has Blip (ask.js blipAway held): no resting at the edge meanwhile
let blipOut = false;        // Blip is out of the pill, in the card's window or over a text box (ask.js blipAway)
let askUp = false;          // a question is up (ask.js "ask" event): no resting at the edge meanwhile either, held or not
const restOn = () => bool("bots.app", false) && bool("desktop.pill.blip", true) && bool("desktop.rest.edge", true);
function restSend(m) {
  if (restWin && !restWin.isDestroyed() && !restWin.webContents.isLoading()) restWin.webContents.send("rest", m);
}
function createRestWindow(bounds) {
  if (restWin && !restWin.isDestroyed()) return restWin;
  const win = restWin = new BrowserWindow(Object.assign({}, bounds, {
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false,
    maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false,
    hasShadow: false, alwaysOnTop: true, show: false,
    ...(process.platform === "darwin" ? { type: "panel" } : {}),
    webPreferences: webPrefs({ backgroundThrottling: false }),
  }));
  // Every space, but not over a full-screen app (video, a game, a presentation): there he is out of sight.
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true }); } catch { /* one space */ }
  // In no screen share or recording.
  try { win.setContentProtection(true); } catch { /* the system has none */ }
  win.setIgnoreMouseEvents(true);
  hardenWindow(win);
  win.webContents.on("did-finish-load", () => { if (restShown) restSend({ shown: true, duck: restDuck }); });
  // Its page crashed: what is left is an empty window where he stood, for the rest of the run. Gone, and keepBlipInSight
  // puts him back.
  win.webContents.on("render-process-gone", () => { try { win.destroy(); } catch { /* already gone */ } });
  win.on("closed", () => { if (restWin === win) restWin = null; });
  uiBundle().load(win, "rest");
  return win;
}
/** Shown while he rests, hidden otherwise; the pill told whether he is with it. */
function updateRest() {
  clearTimeout(restLater); restLater = null;
  const afterMs = Math.max(0, num("desktop.rest.afterMs", 45000));
  const s = { on: restOn(), pillOn: pillOn(), pillState: askHoldsBlip || (askUp && bool("desktop.rest.notWhileAsk", true)) ? "ask" : pillState, idleMs: Date.now() - restSince, afterMs };
  const rests = restSpot.restsNow(s);
  // At rest, not idle long enough yet: looked at again when it will be.
  if (!rests && restSpot.restsNow(Object.assign({}, s, { idleMs: Infinity }))) restLater = setTimeout(updateRest, afterMs - s.idleMs + 50);
  if (rests === restShown) return;
  restShown = rests;
  clearTimeout(restWalk); restWalk = null;
  const walkMs = rests ? Math.max(0, num("desktop.rest.walkMs", 2400)) : 0;
  pillSend({ restAway: rests, walkMs });
  if (!rests) {
    clearInterval(restWatch); restWatch = null;
    if (restWin && !restWin.isDestroyed() && restWin.isVisible()) restWin.hide();
    return;
  }
  // He walks off the strip first; the edge has him once he is gone from it.
  if (walkMs) restWalk = setTimeout(() => { restWalk = null; if (restShown) showRest(); }, walkMs);
  else showRest();
}
/** Blip at his resting spot again: on the pill's display, at the edge of its work area as it is now, shown and on top. */
function replaceRest() {
  if (quitting || !restShown || restWalk) return;   // (still walking off the strip, he is not due at the edge yet: showRest puts him there)
  if (!restWin || restWin.isDestroyed()) { showRest(); return; }
  const display = pillWin && !pillWin.isDestroyed() ? screen.getDisplayMatching(pillWin.getBounds()) : screen.getPrimaryDisplay();
  setBoundsExactly(restWin, restSpot.restBounds(display.workArea, { h: num("desktop.rest.windowHeight", restSpot.REST_H) }));
  if (!restWin.isVisible() && !restWin.webContents.isLoading()) restWin.showInactive();
  try { restWin.setAlwaysOnTop(true); restWin.moveTop(); } catch { /* the default level */ }
}
function showRest() {
  if (quitting) return;
  const display = pillWin && !pillWin.isDestroyed() ? screen.getDisplayMatching(pillWin.getBounds()) : screen.getPrimaryDisplay();
  const bounds = restSpot.restBounds(display.workArea, { h: num("desktop.rest.windowHeight", restSpot.REST_H) });
  const w = createRestWindow(bounds);
  setBoundsExactly(w, bounds);
  restDuck = false;
  restSend({ shown: true, duck: false });
  w.showInactive();
  // The pointer near him: he ducks out of its way, and comes back once it has gone.
  clearInterval(restWatch);
  restWatch = setInterval(() => {
    if (!restWin || restWin.isDestroyed()) return;
    const near = restSpot.pointerNear(screen.getCursorScreenPoint(), restWin.getBounds(), num("desktop.rest.nearPx", restSpot.NEAR_PX));
    if (near !== restDuck) { restDuck = near; restSend({ duck: near }); }
  }, Math.max(100, num("desktop.rest.watchMs", 200)));
}

function pillSend(m) {
  if (pillWin && !pillWin.isDestroyed() && !pillWin.webContents.isLoading()) pillWin.webContents.send("pill", m);
}

/** Show without taking the keyboard, on top. It may have been hidden under
 *  the pointer, which it would still believe is over it, taking clicks
 *  meant for the app below: it starts un-hovered. */
function showPill(w) {
  if (quitting) return;     // (a quit held while an update goes in: nothing of ours comes back on the screen)
  w.setIgnoreMouseEvents(true, { forward: true });
  w.webContents.send("pill", { unhover: true });
  w.showInactive();
  raisePill(w);
}
function hidePill() {
  guardPill(false);
  if (pillWin && !pillWin.isDestroyed() && pillWin.isVisible()) pillWin.hide();
}

/** Move the pill to a state. `caption` and `flash` are moments, not states. */
function pill(state, data) {
  const moment = state === "caption" || state === "flash";
  const was = pillState;
  if (!moment) {
    // Any state but rest is a command (or its answer): the clock to the edge starts again from its end.
    if (state !== "rest" || was !== "rest") restSince = Date.now();
    pillState = state; pillData = data || {};
    // Held on top for as long as it is listening or writing, and never
    // past it: every other state ends the guard, a switched-off pill too
    // (its interval used to run on for the rest of the launch). And while a
    // question has it: the guide's window is shown over the pill's, and the
    // guard puts the pill back over it (see raiseGuide).
    guardPill(pillOn() && (state === "listening" || state === "writing" || state === "ask" || state === "talk"));
  }
  if (!moment) updateRest();
  // The pill's state for the surfaces: listening, writing, rest, ask, talk… (what the dictation and the rest are doing).
  if (!moment) appEvent("pill", { state, was });
  // Switched off, by the tray or by the server: hidden, not left on screen
  // showing whatever it showed last.
  if (!pillOn()) { hidePill(); return; }
  const w = createPillWindow();
  if (state === "listening" || (state === "talk" && was !== "talk")) setBoundsExactly(w, pillBounds());
  pillSend(Object.assign({ state, hint: pillHint(), rest: bool("desktop.pill.rest", true) }, data || {}));
  if (!w.isVisible()) { if (!w.webContents.isLoading()) showPill(w); }
  // A change of state reclaims the top. Captions and flashes (several a
  // second while live captions run) leave that to the guard.
  else if (!moment) raisePill(w);
}

/**
 * ASK GROWS OUT OF THE PILL (ask.js, pill/ "ask"). A question's phase,
 * "listening", "thinking", "showing" or "closing", or null to give the pill
 * back. Answers with the pill's capsule in screen DIP ({ x, y, w, h }), for
 * the guide to tie its card to, or null when the question does not have the
 * pill.
 *
 * Dictation always wins it (ask.js pillAskMove): while one records or writes,
 * nothing here changes. On a question's first phase (`first`, its card's
 * show) the pill is put on the display under the cursor first, as dictation
 * puts it, so the card and the pill are on the one display: also when the
 * last question's card still has it, up or folding on another display.
 */
function pillAsk(phase, first, o) {
  if (!pillOn()) return null;
  // The pill is saying where the words went ("Asked Tailzu · Type it
  // instead"): the card grows from a seed of its own until that is put away.
  if (pillState === "routed" && routing.holdsPill()) return null;
  const move = pillAskMove(phase, { state: pillState, recording, first: !!first });
  if (!move) return null;
  if (move === "rest") { pill("rest"); return null; }
  const w = createPillWindow();
  if (move === "take") setBoundsExactly(w, pillBounds());
  pill("ask", { phase, bare: !!(o && o.bare) });
  try { return capsuleRect(w.getBounds(), { num, bool }, pillSpotX); } catch { return null; }
}

/**
 * THE GUIDE GOES UNDER THE PILL. The card's thread comes out of the gap
 * between the pill's halves, and it reads as coming out of it only when the
 * pill is drawn over the thread's first few pixels. raisePill on the guide
 * put the guide on top of everything at its level, the pill included, until
 * the guard's next tick a second later.
 *
 * So the guide sits one step below the pill: on a Mac a level below it
 * (relativeLevel 0 against the pill's 1, both in the screen-saver band), which
 * no ordering can undo; on Windows, which has no levels among topmost
 * windows, only an order, the pill is raised again right after the guide
 * every time the guide is raised, and the guard keeps it there. A click on
 * the card never reorders them there: neither window can be activated.
 */
function raiseGuide(w) {
  if (!w || w.isDestroyed()) return;
  try { w.setAlwaysOnTop(true, str("desktop.pill.level", "screen-saver"), 0); } catch { /* default level */ }
  if (w.isVisible()) { try { w.moveTop(); } catch { /* not supported here */ } }
  if (pillWin && pillWin !== w && !pillWin.isDestroyed() && pillWin.isVisible()) raisePill(pillWin);
}

/** The pill where the screens now are, and on top. A monitor unplugged, a
 *  resolution or a scale changed, the taskbar moved or set to hide: its
 *  place was worked out once, and it stayed where the old screen had been,
 *  off the edge or in the middle of the new one. And a machine waking from
 *  sleep can have dropped it from the topmost band. It stays on the display
 *  it was on, or the nearest one if that one is gone. */
let replaceTimer = null;
/** Blip should be on the screen and is not (the pill or his resting window gone, hidden or not where it belongs): put back. */
function keepBlipInSight() {
  if (quitting || !pillOn()) return;
  if (!pillWin || pillWin.isDestroyed()) { replaceFloating(); return; }
  if (pillWin.webContents.isLoading()) return;
  const want = pillBounds(screen.getDisplayMatching(pillWin.getBounds())), b = pillWin.getBounds();
  const misplaced = Math.abs(b.x - want.x) > 2 || Math.abs(b.y - want.y) > 2 || Math.abs(b.width - want.width) > 2 || Math.abs(b.height - want.height) > 2;
  const restLost = restShown && !restWalk && (!restWin || restWin.isDestroyed() || !restWin.isVisible());
  if (!pillWin.isVisible() || misplaced || restLost) replaceFloating();
}
function replaceFloating() {
  clearTimeout(replaceTimer);
  // The events come in bursts (a dock unplugged is several): once, after.
  replaceTimer = setTimeout(() => {
    // The pill gone (its page crashed twice running, as it can while a graphics driver is still starting): made again.
    if (pillOn() && !quitting) createPillWindow();
    if (pillWin && !pillWin.isDestroyed()) {
      setBoundsExactly(pillWin, pillBounds(screen.getDisplayMatching(pillWin.getBounds())));
      // Shown again if it should be and is not (made while Windows was still starting, it could be left hidden).
      if (pillOn() && !pillWin.isVisible() && !pillWin.webContents.isLoading()) showPill(pillWin);
      raisePill(pillWin);
    }
    // And Blip where he rests, at the edge of the work area as it is NOW: placed before the taskbar was there (a login start),
    // he stood under it, out of sight, until something placed him again.
    replaceRest();
    if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) {
      setBoundsExactly(overlayWin, overlayBounds());
      raisePill(overlayWin);
    }
  }, num("desktop.pill.replaceMs", 300));
}

/** Words, counted the way a reader counts them — Devanagari and Latin alike,
 *  where splitting on spaces would miscount a script with no spaces. */
function countWords(t) {
  try {
    let n = 0;
    for (const seg of new Intl.Segmenter(undefined, { granularity: "word" }).segment(String(t))) if (seg.isWordLike) n++;
    return n;
  } catch { return String(t).split(/\s+/).filter(Boolean).length; }
}

/** A failure, said in the few words the pill has room for. The notification
 *  still carries the whole sentence. */
function pillError(message, quota) {
  const m = String(message || ""), n = (SHELL && SHELL.notify) || {};
  if (m === n.noSpeech || /no audio/i.test(m)) return txt("desktop.pill.err.noSpeech", "Didn't catch that");
  if (m === n.micBlockedMac || m === n.micBlockedWindows) return txt("desktop.pill.err.micBlocked", "Microphone blocked");
  if (m === n.micMissing) return txt("desktop.pill.err.micMissing", "No microphone");
  if (m === n.micBusy) return txt("desktop.pill.err.micBusy", "Microphone in use");
  if (quota) return txt("desktop.pill.err.words", "Out of words this month");
  return txt("desktop.pill.err.other", "Couldn't write that");
}

/** Throw the running session away: the recorder drops what it has and
 *  nothing from it is pasted, however late it arrives. */
function cancelDictation() {
  if (!recording) return;
  const sid = activeSession;
  remember(cancelled, sid);
  routing.forget(sid);
  sendToRecorder("cancel-recording", { session: sid });
  if (peekWatch) peekWatch.end(sid);
  activeSession = 0;
  recording = false;
  hideOverlay();
  refreshTray();
  pill("rest", { cancelled: true });
}

// EVERY MESSAGE IS CHECKED FOR WHICH OF OUR WINDOWS SENT IT. All four load the
// same preload, so any of them can send anything; only the pill may drive
// the pill, only the recorder may report a dictation, and only the app window
// may touch the session, the settings, the browser or the updater.
const isFrom = (e, w) => !!w && !w.isDestroyed() && e.sender === w.webContents;
/** Sent by one of this app's own windows: a top-level page loaded from the app's own files (not a webview, not a site). */
const ownRoot = path.join(__dirname, "..");
function fromOwnPage(e) {
  try {
    if (!e || !e.sender || (typeof e.sender.getType === "function" && e.sender.getType() !== "window")) return false;
    const u = new URL((e.senderFrame && e.senderFrame.url) || e.sender.getURL());
    if (u.protocol !== "file:") return false;
    const file = path.normalize(require("url").fileURLToPath(u));
    return file === ownRoot || file.startsWith(ownRoot + path.sep);
  } catch { return false; }
}
const fromPill = (e) => isFrom(e, pillWin);
ipcMain.on("pill:spot", (e, m) => {
  if (!fromPill(e) || !m || !Number.isFinite(m.blip)) return;
  const b = pillWin && !pillWin.isDestroyed() ? pillWin.getBounds() : null;
  const half = b ? b.width / 2 : 4000;
  pillSpotX = Math.max(-half, Math.min(half, m.blip));
});

ipcMain.on("pill:hover", (e, on) => {
  if (!fromPill(e)) return;
  // Over the pill: it takes the click. Anywhere else: the click goes through
  // to whatever is under it, and the pointer is still reported so the pill
  // knows when it is over it again.
  // The card above it takes its own clicks first: its buttons sit over this window's top edge (ask.js takingClicks).
  if (on && ask && typeof ask.takingClicks === "function" && ask.takingClicks()) on = false;
  if (on) pillWin.setIgnoreMouseEvents(false);
  else pillWin.setIgnoreMouseEvents(true, { forward: true });
});
ipcMain.on("pill:action", (e, a) => {
  if (!fromPill(e)) return;
  if (a === "start" && !recording) toggleDictation();
  else if (a === "finish" && recording) toggleDictation();
  else if (a === "cancel" && recording) cancelDictation();
  // A press on the pill while a question has it: its card, when the card is closed (the card on demand); otherwise the
  // question put away.
  else if (a === "askCancel" && ask && pillState === "ask") ask.pillPress();
  // A route's label: its alternative ("Ask instead", "Type it instead").
  else if (a === "alt" && pillState === "routed" && !recording) void routing.alternative();
  // Talk mode: a press on the pill ends it.
  else if (a === "talkEnd") talk.end("pill");
});
// Talk mode's voice: the pill has said a sentence (pill/voice.js).
ipcMain.on("pill:spoken", (e, id) => { if (fromPill(e)) talkSpoken(id); });
// A note from the pill's page to another of ours (routeNote): small plain data, read by nobody here.
ipcMain.on("pill:note", (e, to, data) => {
  if (!fromPill(e) || typeof to !== "string") return;
  let d;
  try { const j = JSON.stringify(data === undefined ? null : data); d = j.length <= 4096 ? JSON.parse(j) : undefined; } catch { d = undefined; }
  if (d !== undefined) routeNote("pill", to, d);
});
// The token for one request from the recorder. It was handed one token at
// the start of a dictation and used it for every stretch, so a dictation
// that outlived it (an hour's token, a press in its last minutes) was
// refused halfway: the stretches after that were lost, and in live mode the
// refused refine pasted the raw words. Renewed here, by the one holder of the
// refresh token, when it is spent, and at once when the server refused it.
ipcMain.handle("recorder:token", async (e, renew) => {
  if (!isFrom(e, recorderWin)) return null;
  if (renew && authSession && authSession.refresh_token) authSession.expires_at = 0;
  await refreshSession();
  return tokenNow();
});
// The voice's level, band by band, from the recorder to the pill.
ipcMain.on("dictation-level", (e, p) => {
  // The window's own voice: the level goes to the bot on its screen (his bubbles), never to the pill.
  if (isFrom(e, recorderWin) && winVoice.level(p)) return;
  // A talk turn's voice moves Blip in the pill while they speak.
  if (isFrom(e, recorderWin) && talk.level(p)) {
    if (talk.phase() === "listening" && pillWin && !pillWin.isDestroyed()) pillWin.webContents.send("pill-level", { bands: p.bands });
    return;
  }
  // A question's voice moves the guide's dots, not the pill.
  if (isFrom(e, recorderWin) && ask && ask.level(p)) return;
  if (!isFrom(e, recorderWin) || !p || p.session !== activeSession || !recording) return;
  if (pillWin && !pillWin.isDestroyed()) pillWin.webContents.send("pill-level", { bands: p.bands });
  // And to Blip peeking over the text box, for its antenna.
  if (peekWatch) peekWatch.level(p.session, p.bands);
});
function overlayText(t) {
  if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send("overlay-text", t);
}

// ---- Tray icon ---------------------------------------------------------------
/**
 * The tray's dot. At rest it is neutral (assets/tray.png, grey): amber is only
 * for what is live, and an idle tray is not. While recording it is the amber
 * dot (assets/tray-live.png) — refreshTray swaps between them on every state
 * change. Both are generated by gen-icon.js.
 */
// ---- Notes: the note-taker ------------------------------------------------------
// A second hotkey (cfg.notesHotkey) starts and stops a note: the microphone and
// the computer's own sound, recorded as two tracks in a hidden window
// (notes.html), sent to the server a stretch at a time, organised there when
// it stops, and kept in the app's Notes tab. Nothing is ever typed or pasted.
// The tray says it is listening for as long as it is; a meeting being noted is
// not something to hide from the person doing it.
let notesWin = null;
let notes = null;          // { id, state: "starting" | "recording" | "saving", startedAt, system }
let notesClock = null;
let audiotap = null;
// The helper for this note was refused by macOS (exit 3). Kept apart from
// `notes`, which is replaced while a note starts and could lose it.
let tapRefused = false;

function createNotesWindow() {
  notesWin = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true,
    // Its stretches are cut on a timer, and a hidden window's timers run once a
    // second at best unless this is off.
    webPreferences: webPrefs({ backgroundThrottling: false }),
  });
  hardenWindow(notesWin);
  const win = notesWin;
  win.webContents.on("render-process-gone", () => {
    if (notesWin !== win) return;
    notesWin = null;
    try { win.destroy(); } catch { /* already gone */ }
    if (notes) notesEnded({ crashed: true });
  });
  notesWin.loadFile("src/notes/notes.html");
}

function sendToNotes(channel, payload) {
  if (!notesWin || notesWin.isDestroyed()) createNotesWindow();
  const wc = notesWin.webContents;
  if (wc.isLoading()) wc.once("did-finish-load", () => wc.send(channel, payload));
  else wc.send(channel, payload);
}

function audiotapPath() {
  return app.isPackaged ? path.join(process.resourcesPath, "audiotap") : path.join(__dirname, "..", "..", "build", "audiotap");
}

/** macOS: the helper that hears the computer (native/audiotap.swift), its PCM
 *  forwarded to the notes window. False when it is not there to start. */
function startAudiotap() {
  const bin = audiotapPath();
  if (!fs.existsSync(bin)) return false;
  tapRefused = false;
  let child;
  try { child = spawn(bin, [], { stdio: ["pipe", "pipe", "ignore"] }); } catch { return false; }
  audiotap = child;
  let odd = null;
  child.stdout.on("data", (d) => {
    // Samples are two bytes; a packet can split one.
    let buf = odd ? Buffer.concat([odd, d]) : d;
    odd = null;
    if (buf.length % 2) { odd = buf.subarray(buf.length - 1); buf = buf.subarray(0, buf.length - 1); }
    if (buf.length && notesWin && !notesWin.isDestroyed()) notesWin.webContents.send("notes:pcm", buf);
  });
  child.on("error", () => { if (audiotap === child) audiotap = null; });
  child.on("exit", (code) => {
    if (audiotap === child) audiotap = null;
    // 3: macOS said no. The note goes on from the microphone, quietly; the
    // note itself says so afterwards, with a button to allow it.
    if (code === 3) {
      tapRefused = true;
      if (notes && notes.id && notes.state === "recording") sendToNotes("notes:system", { systemAudio: "denied" });
    }
  });
  return true;
}

function stopAudiotap() {
  const child = audiotap;
  audiotap = null;
  if (!child) return;
  try { child.stdin.end(); } catch { /* closed */ }
  setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 1500);
}

/** How the computer's sound is heard on this OS, or "none". */
async function systemSource() {
  if (!bool("desktop.notes.systemAudio", true)) return { system: "none" };
  if (process.platform === "win32") {
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
    return sources[0] ? { system: "desktop", sourceId: sources[0].id } : { system: "none" };
  }
  if (process.platform === "darwin") return startAudiotap() ? { system: "pcm" } : { system: "none" };
  return { system: "monitor" };
}

function notesElapsed() {
  return notes && notes.startedAt ? Math.floor((Date.now() - notes.startedAt) / 1000) : 0;
}

function startNotesClock() {
  clearInterval(notesClock);
  notesClock = setInterval(() => {
    if (!tray || !notes) return;
    // The menu bar shows it running; Windows and Linux have the tooltip.
    if (process.platform === "darwin") tray.setTitle(" " + elapsedLabel(notesElapsed()));
    tray.setToolTip(fmt("tray.notesTooltip", { time: elapsedLabel(notesElapsed()) }));
  }, 1000);
}

function stopNotesClock() {
  clearInterval(notesClock);
  notesClock = null;
  if (tray && process.platform === "darwin") tray.setTitle("");
}

function elapsedLabel(sec) {
  const t2 = Math.max(0, Math.floor(sec));
  const h = Math.floor(t2 / 3600), m = Math.floor((t2 % 3600) / 60), s = t2 % 60;
  const two = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

function toggleNotes() {
  if (!notes) { void startNotes(); return; }
  if (notes.state === "recording") stopNotes();
  // Starting or saving: the press is answered by what is already happening.
}

async function startNotes() {
  if (!requireAccount() || !requireWords()) return;
  notes = { state: "starting", startedAt: Date.now() };
  refreshTray();
  let id = null;
  try {
    const r = await apiJson("/v1/notes", { method: "POST", body: "{}" });
    id = r && r.note && r.note.id;
  } catch (e) {
    if (String(e && e.message).endsWith("429")) { notes = null; refreshTray(); requireWords(); return; }
  }
  if (!id) {
    notes = null;
    refreshTray();
    notify(txt("desktop.notes.cantStart", "Couldn't start notes. Check the connection and try again."));
    return;
  }
  const src = await systemSource().catch(() => ({ system: "none" }));
  const systemAudio = src.system === "none" ? "unavailable" : tapRefused ? "denied" : "ok";
  notes = { id, state: "recording", startedAt: Date.now(), system: src.system };
  sendToNotes("notes:start", Object.assign({ id, baseUrl: cfg.baseUrl, language: cfg.language, knobs: knobsPayload(), systemAudio }, src));
  startNotesClock();
  refreshTray();
  // With the one key there is no notes chord: they stop it the way they started it.
  notify(chosenBound.notes ? fmt("notify.notesStarted", { key: keyChoice.pretty(chosenBound.notes, process.platform === "darwin") })
    : cfg.oneKey
    ? txt("desktop.notify.notesStartedOneKey", "Taking notes. Nothing is typed anywhere. To stop, say “stop notes” with {key}.", { key: oneKeyBound || prettyKey(cfg.hotkey) })
    : fmt("notify.notesStarted", { key: prettyKey(cfg.notesHotkey) }));
}

// Saving a note after Stop: said if it takes a while, and given up on (the window closed, what was sent kept) if it never ends.
let notesSlowTimer = null, notesSaveTimer = null;
function clearNotesTimers() {
  clearTimeout(notesSlowTimer); clearTimeout(notesSaveTimer);
  notesSlowTimer = null; notesSaveTimer = null;
}

function stopNotes() {
  if (!notes || notes.state !== "recording") return;
  notes.state = "saving";
  sendToNotes("notes:stop", {});
  // A moment for the last of the computer's sound to reach the window.
  setTimeout(stopAudiotap, 600);
  stopNotesClock();
  refreshTray();
  const id = notes.id;
  clearNotesTimers();
  notesSaveTimer = setTimeout(() => notesGaveUp(id), Math.max(60000, num("desktop.notes.saveMaxMs", 900000)));
}

/**
 * The window never said it finished: it is closed, which ends anything it still held, and the server is told to organise
 * what reached it. Nothing is left recording or "saving" for good.
 */
function notesGaveUp(id) {
  if (!notes || notes.id !== id || notes.state !== "saving") return;
  notesEnded({ crashed: true });
  if (notesWin && !notesWin.isDestroyed()) { try { notesWin.destroy(); } catch { /* already gone */ } }
}

/** The window has finished with a note (or died with one). */
function notesEnded(p) {
  const id = notes && notes.id;
  clearNotesTimers();
  stopAudiotap();
  stopNotesClock();
  notes = null;
  refreshTray();
  if (!id) return;
  if (p && p.crashed) {
    notify(txt("desktop.notes.crashed", "Notes stopped unexpectedly. What was heard is kept in Notes."));
    void apiJson("/v1/notes/" + id + "/finish", { method: "POST", body: "{}" }).catch(() => {});
    return;
  }
  notify(txt("desktop.notes.saving", "Notes saved. Organising them now."));
  void watchNote(id);
}

/** Wait for the server to organise a note, then say it is ready. */
async function watchNote(id) {
  const until = Date.now() + num("desktop.notes.watchMs", 600000);
  const every = num("desktop.notes.watchEveryMs", 5000);
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, every));
    let n = null;
    try { n = (await apiJson("/v1/notes/" + id)).note; } catch { continue; }
    if (!n || n.status === "organising" || n.status === "recording") continue;
    const open = () => openAppWindow("desk_notes");
    if (n.status === "ready" && n.organised) notify(fmt("notify.notesReady", { title: n.title || txt("desktop.notes.untitled", "Your notes") }), open);
    else if (n.status === "ready") notify(txt("desktop.notes.nothingHeard", "No one spoke in that note, so there is nothing to organise."));
    else notify(txt("desktop.notes.failed", "Couldn't organise those notes. What was said is kept in Notes."), open);
    if (appWin && !appWin.isDestroyed()) appWin.webContents.send("app:notes", id);
    return;
  }
}

const fromNotes = (e) => isFrom(e, notesWin);
ipcMain.handle("notes:token", async (e, renew) => {
  if (!fromNotes(e)) return null;
  if (renew && authSession && authSession.refresh_token) authSession.expires_at = 0;
  await refreshSession();
  return tokenNow();
});
ipcMain.on("notes:status", (e, p) => {
  if (!fromNotes(e) || !p) return;
  if (p.state === "failed") {
    notes = null;
    stopAudiotap();
    stopNotesClock();
    refreshTray();
    notify(txt("desktop.notes.noMic", "Couldn't open the microphone, so notes did not start."));
  } else if (p.state === "recording" && p.system === false && notes && notes.system !== "none" && process.platform !== "darwin") {
    notify(txt("desktop.notes.micOnly", "Noting your microphone only: the computer's sound isn't available here."));
  } else if (p.state === "stopped" && notes && notes.state === "saving") {
    // The microphone and the computer's sound are closed; what was said is still being sent. Said only if that takes a while.
    const id = notes.id;
    clearTimeout(notesSlowTimer);
    notesSlowTimer = setTimeout(() => {
      if (notes && notes.id === id && notes.state === "saving") notify(txt("desktop.notes.stoppedSaving", "Notes stopped. Still saving what was said; this can take a minute on a slow connection."));
    }, Math.max(1000, num("desktop.notes.slowSaveMs", 6000)));
  } else if (p.state === "fatal" && p.reason === "quota") {
    notify(txt("desktop.notify.wordsOut", "You're out of words this month."));
  } else if (p.state === "fatal" && p.reason === "auth") {
    notify(t("notify.signIn"));
  }
});
ipcMain.on("notes:done", (e, p) => { if (fromNotes(e)) notesEnded(p); });
ipcMain.on("app:notes", (e) => { if (fromApp(e)) toggleNotes(); });
ipcMain.on("app:notesStop", (e, id) => { if (fromApp(e)) void stopNoteById(id); });

/**
 * Stop, for a named note. The one recording here stops as always. Any other (left "recording" on the server when the app quit,
 * crashed or lost the connection, so nothing here holds it) is finished on the server, which writes it up; the page then reloads.
 * Never starts a note: that was what the old toggle did with a note it did not hold.
 */
async function stopNoteById(id) {
  if (!/^[0-9a-f-]{8,64}$/i.test(String(id || ""))) return;
  if (notes && notes.id === id) { if (notes.state === "recording") stopNotes(); return; }
  try {
    await apiJson("/v1/notes/" + id + "/finish", { method: "POST", body: "{}" });
    notify(txt("desktop.notes.stoppedLeft", "Stopped. Writing up what was heard."));
  } catch (e) {
    // 404: it had already stopped (another computer, or the server finished it); the reload shows it as it is.
    if (!String(e && e.message).endsWith("404")) notify(txt("desktop.notes.cantStop", "Couldn't stop those notes. Check the connection and try again."));
  }
  if (appWin && !appWin.isDestroyed()) appWin.webContents.send("app:notes", id);
}
// The note's Allow button: the Mac's own page for the permission, and nothing
// else. A fixed address, so the window cannot open anything with it.
const SYSTEM_AUDIO_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
ipcMain.on("app:allowSystemAudio", (e) => {
  if (fromApp(e) && process.platform === "darwin") shell.openExternal(SYSTEM_AUDIO_SETTINGS).catch(() => {});
});

// Quitting mid-note: the stretches already sent are kept, and organised.
app.on("before-quit", () => {
  if (!notes || !notes.id || notes.state !== "recording") return;
  const id = notes.id;
  notes = null;
  stopAudiotap();
  const tok = tokenNow();
  try {
    void fetch(cfg.baseUrl + "/v1/notes/" + id + "/finish", {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, tok ? { Authorization: "Bearer " + tok } : {}),
      body: "{}",
    }).catch(() => {});
  } catch { /* quitting anyway */ }
});

function trayIcon(live = false) {
  const p = path.join(__dirname, "..", "..", "assets", live ? "tray-live.png" : "tray.png");
  if (fs.existsSync(p)) {
    const img = nativeImage.createFromPath(p);
    if (process.platform !== "darwin") return img;
    // macOS menu-bar icons render best resized to ~18pt.
    const size = num("desktop.tray.iconSize", 18);
    const out = img.resize({ width: size, height: size });
    // At rest, a template image: the menu bar inks it itself, dark on a light
    // bar and light on a dark one. Live keeps its colour — that is the point.
    if (!live) out.setTemplateImage(true);
    return out;
  }
  return nativeImage.createEmpty();
}
function refreshTray() {
  if (!tray) return;
  const codeWork = runner ? runner.status() : null;
  // The bot on X0's screen listening is the microphone open too: the dot says so, as for a dictation.
  const live = recording || winVoice.active() || !!notes || !!(codeWork && codeWork.working);
  if (live !== trayLive) {
    trayLive = live;
    tray.setImage(trayIcon(trayLive));
  }
  tray.setToolTip(recording || winVoice.listening() ? t("tray.tooltipListening")
    : notes ? fmt("tray.notesTooltip", { time: elapsedLabel(notesElapsed()) })
    : codeWork && codeWork.working ? txt("desktop.tray.runnerWorking", "X0 Bot is working on {project}", { project: codeWork.project })
    : signedIn() ? t("tray.tooltipReady") : t("tray.tooltipSignIn"));
  tray.setContextMenu(buildMenu());
}

/** The double-tap switch, in words: which keys dictate, and which asks. */
function tapLabel() {
  const keys = dictationTapKeys().join(txt("desktop.tray.keyJoiner", " or "));
  if (!askOn()) return fmt("tray.tapToTalk", { key: keys });
  if (!keys) return txt("desktop.tray.tapToAsk", "Double-tap {key} to ask about the screen", { key: askKey() });
  return txt("desktop.tray.tapToTalkAsk", "Double-tap {key} to dictate, {ask} to ask", { key: keys, ask: askKey() });
}

function buildMenu() {
  return Menu.buildFromTemplate(trayOrder([
    // Says what the press will actually do. A plain "Dictate" on a signed-out
    // machine promises something the click cannot deliver.
    {
      label: recording ? fmt("tray.listening", { key: oneKeyBound || prettyKey(cfg.hotkey) })
        : signedIn() ? t("tray.dictate") : t("tray.signInToDictate"),
      click: toggleDictation, row: "dictate",
    },
    // One microphone: while a dictation records it is the dictation's, and
    // a question started now would throw its words away.
    ...(askOn() ? [{
      label: ((cfg.oneKey ? askPair.active : cfg.tap && tapActive) ? txt("desktop.tray.ask", "Ask (tap {key} twice)", { key: askKey() })
        : txt("desktop.tray.askNoTap", "Ask")) + (chosenBound.ask ? "  " + keyChoice.pretty(chosenBound.ask, process.platform === "darwin") : ""),
      enabled: signedIn() && !recording,
      click: () => { if (!recording) void ask.tap({ menu: true }); }, row: "ask",
    }] : []),
    // "Always for <app>" on the picture card, taken back: one click on it
    // sent pictures of that app for good, with nowhere to undo it. Listed
    // while there is one, each to be asked about again, or all of them. And
    // while pictures go for every app, which is the default (on unless it was
    // turned off: askPicturesAlwaysAll is anything but false): "Ask again for
    // all of them" turns that off too (forgetPictures), or it promised the
    // card again and every app still went without one. This is the one way to
    // turn pictures off; nothing asks before they are on.
    ...(picturesAllowed().length || picturesForAll() ? [{
      label: txt("desktop.tray.picturesAllowed", "Pictures sent without asking"),
      submenu: picturesAllowed().map((a) => ({
        label: txt("desktop.tray.picturesForget", "Ask again for {app}", { app: a }),
        click: () => forgetPictures(a),
      })).concat([
        { type: "separator" },
        { label: txt("desktop.tray.picturesForgetAll", "Ask again for all of them"), click: () => forgetPictures() },
      ]),
      row: "pictures",
    }] : []),
    {
      label: !notes ? txt("desktop.tray.notesStart", "Take notes") + (cfg.notesKey !== undefined
        ? (chosenBound.notes ? "  " + keyChoice.pretty(chosenBound.notes, process.platform === "darwin") : "")
        : cfg.oneKey ? "" : "  " + prettyKey(cfg.notesHotkey))
        : notes.state === "recording" ? fmt("tray.notesStop", { time: elapsedLabel(notesElapsed()) })
        : notes.state === "saving" ? txt("desktop.tray.notesSaving", "Saving notes…")
        : txt("desktop.tray.notesStarting", "Starting notes…"),
      enabled: !notes || notes.state === "recording",
      click: toggleNotes, row: "notes",
    },
    { label: t("tray.open"), click: () => openAppWindow(), row: "open" },
    ...(phone && phone.can() ? [{ label: txt("desktop.tray.phone", "Your phone on this computer"), click: () => phone.open(), row: "phone" }] : []),
    ...(tv && tv.enabled() ? [{ label: txt("desktop.tray.tv", "TV remote"), click: () => tv.open(), row: "tv" }] : []),
    ...runnerMenuItems().map((x) => Object.assign(x, { row: "runner" })),
    { type: "separator" },
    {
      label: `${t("tray.tone")}: ${(signedIn() && (voices().find((v) => v.id === accountPreset && v.tone === currentTone()) || {}).label) || toneLabel(currentTone())}${signedIn() ? "" : ` (${t("tray.toneThisDevice")})`}`,
      // The account's tone may be a voice the user created, which is not in
      // this list — include it so the menu can show it selected rather than
      // showing five unticked rows and implying none is active.
      submenu: (() => {
        const rows = tones();
        if (accountTone && !rows.some((x) => x.id === accountTone)) rows.push({ id: accountTone, label: accountTone });
        // Their own voices first (signed in only), then the tones, as one radio group (no separator between, so one
        // tick for the lot): the voice in use, else its tone.
        const own = signedIn() ? voices() : [];
        const onVoice = own.find((v) => v.id === accountPreset && v.tone === currentTone());
        return own.map((v) => ({
          label: v.label, type: "radio", checked: onVoice === v,
          click: () => { void setAccountVoice(v); },
        })).concat(rows.map((x) => ({
          label: x.label, type: "radio", checked: !onVoice && currentTone() === x.id,
          click: () => { void setAccountTone(x.id); },
        })));
      })(),
      row: "tone",
    },
    {
      label: t("tray.liveCaptions"),
      type: "checkbox", checked: cfg.live,
      click: (item) => setLocal("live", item.checked), row: "liveCaptions",
    },
    {
      label: txt("desktop.tray.showPill", "Show the pill"),
      type: "checkbox", checked: cfg.pill !== false,
      click: (item) => setLocal("pill", item.checked), row: "showPill",
    },
    {
      label: t("tray.startAtLogin"),
      type: "checkbox", checked: loginStart().shown(),
      click: (item) => setLocal("autoStart", item.checked), row: "startAtLogin",
    },
    ...(bool("desktop.wake.allowed", true) ? [{
      // Call Blip by voice (dictation/wake): its own switch, off until the person turns it on.
      label: txt("desktop.tray.wakeVoice", "Wake on your voice") + (cfg.wake === true && wakeSays() ? ` (${wakeSays()})` : ""),
      type: "checkbox", checked: cfg.wake === true,
      click: (item) => setLocal("wake", item.checked), row: "wakeVoice",
    }] : []),
    ...(bool("desktop.offline.allowed", true) ? [{
      // Dictation with no internet (dictation/offline): its models are a download, so it is the person's to turn on.
      label: txt("desktop.tray.offline", "Write without internet") + (offlineSwitch() && offlineSays() ? ` (${offlineSays()})` : ""),
      type: "checkbox", checked: offlineSwitch(),
      click: (item) => setLocal("offline", item.checked), row: "offline",
    }] : []),
    { type: "separator" },
    // The double-tap first, because it is the way in now and the chord is the
    // fallback. A row that says the gesture is unavailable matters more than
    // one naming a key that works.
    // A switch, not a notice: the gesture lives on the most-used key on the
    // board, and whoever it gets in the way of needs to turn it off from here,
    // not from a config file.
    // It switches Ask's pair too, and says so: Ask's key does not dictate.
    // THE ONE KEY, when it is bound: the one way in, and its tap switch.
    ...(oneKeyBound ? [
      { label: txt("desktop.tray.oneKey", "Hold {key} to talk", { key: oneKeyBound }), enabled: false },
      {
        label: txt("desktop.tray.oneKeyTap", "Tap {key} to keep listening", { key: oneKeyBound }),
        type: "checkbox", checked: cfg.tap !== false,
        click: (item) => setLocal("tap", item.checked),
      },
    ] : cfg.oneKey ? [
      // The key could not be bound: the chord stands in for it.
      { label: txt("desktop.tray.oneKeyFallback", "{key} isn't available. Talk with {bound}", { key: oneKey.keyLabel(cfg.oneKey, process.platform), bound: prettyKey(cfg.hotkey) }), enabled: false },
    ] : [
      {
        label: `${tapLabel()}${tapActive ? "" : ` (${t("tray.holdUnavailable")})`}`,
        type: "checkbox", checked: cfg.tap && tapActive, enabled: tapActive,
        click: (item) => setLocal("tap", item.checked),
      },
      { label: `${t("tray.hotkey")}: ${prettyKey(cfg.hotkey)}`, enabled: false },
      {
        label: cfg.hold
          ? `${t("tray.holdToTalk")} ${cfg.holdKey}${holdActive ? "" : ` (${t("tray.holdUnavailable")})`}`
          : t("tray.holdOff"),
        enabled: false,
      },
    ]).map((x) => Object.assign(x, { row: "keys" })),
    { label: `${t("tray.backend")}: ${cfg.baseUrl}`, enabled: false, row: "backend" },
    // Which credential is ACTUALLY in use — ends the "which token is it using"
    // guessing when auth fails. Signed in, that is the account; signed out
    // there is none, because there is no static token to fall back on.
    {
      label: signedIn() ? t("tray.signedIn") : txt("desktop.tray.signedOut", "Not signed in"),
      enabled: false, row: "account",
    },
    { label: t("tray.editConfig"), click: openConfig, row: "editConfig" },
    { type: "separator" },
    { label: t("tray.quit"), click: () => app.quit(), row: "quit" },
  ]));
}

/**
 * THE TRAY'S ORDER, the server's (desktop.tray.rows): the rows by name, top to
 * bottom, and "separator" for a line. A row the server leaves out is not shown;
 * one it names that is not there now (Ask while it is off) is skipped. Quit is
 * always there, last if it was not named: a tray must always be able to quit.
 * No list, or nothing usable in one: the menu as it is built above, unchanged.
 */
function trayOrder(items) {
  const strip = (x) => { const o = Object.assign({}, x); delete o.row; return o; };
  const order = list("desktop.tray.rows", []).filter((r) => typeof r === "string" && r);
  if (!order.some((r) => r !== "separator" && items.some((x) => x.row === r))) return items.map(strip);
  const out = [];
  for (const r of order) {
    if (r === "separator") { if (out.length && out[out.length - 1].type !== "separator") out.push({ type: "separator" }); continue; }
    for (const x of items) if (x.row === r && !(x.type === "separator" && (!out.length || out[out.length - 1].type === "separator"))) out.push(strip(x));
  }
  if (!order.includes("quit")) {
    if (out.length && out[out.length - 1].type !== "separator") out.push({ type: "separator" });
    out.push(strip(items.find((x) => x.row === "quit")));
  }
  while (out.length && out[out.length - 1].type === "separator") out.pop();
  return out;
}

function openConfig() {
  if (!fs.existsSync(configPath)) {
    // Seeded with what is in use, so first-time users have something to edit.
    // (config.example.json is not in the packaged app, so it cannot be copied.)
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify({ baseUrl: cfg.baseUrl, hotkey: cfg.hotkey }, null, 2));
    } catch { /* read-only disk: openPath below says so itself */ }
  }
  void shell.openPath(configPath);
}

// ---- Started with the computer (loginStart.js) ------------------------------------------------------------------
const startLogPath = path.join(app.getPath("userData"), "start.log");
/** One line to start.log, the last 200 kept: how each run was started, whether the app starts with the computer, and where
 *  Blip was a few seconds in. What a computer that comes up without Blip says about why. */
function startLog(line) {
  const row = `${new Date().toISOString()} ${app.getVersion()}${process.windowsStore ? " store" : ""} ${String(line).replace(/[\r\n]+/g, " ").slice(0, 400)}`;
  try {
    let old = [];
    try { old = fs.readFileSync(startLogPath, "utf8").split("\n").filter(Boolean); } catch { old = []; }
    fs.writeFileSync(startLogPath, old.slice(-199).concat(row).join("\n") + "\n");
  } catch { /* the log is no reason to stop */ }
}
let loginStarter = null;
function loginStart() {
  if (loginStarter) return loginStarter;
  const helper = process.windowsStore && process.resourcesPath ? path.join(process.resourcesPath, "TzStart.exe") : "";
  return (loginStarter = createLoginStart({
    platform: process.platform, packaged: app.isPackaged, store: !!process.windowsStore,
    // (An AppImage's own program is in a folder that is gone when it closes: the AppImage is what starts.)
    exe: (process.platform === "linux" && process.env.APPIMAGE) || process.execPath, argv: process.argv,
    autostart: path.join(app.getPath("appData"), "autostart"),
    version: app.getVersion(), systemRoot: process.env.SystemRoot, app, execFile, helper: helper && fs.existsSync(helper) ? helper : "",
    // As config.json has it now; null while it is there and cannot be read.
    choice: () => {
      try { const v = JSON.parse(fs.readFileSync(configPath, "utf8")).autoStart; return typeof v === "boolean" ? v : undefined; }
      catch { return fs.existsSync(configPath) ? null : undefined; }
    },
    byDefault: () => bool("desktop.autoStart.on", true),
    hidden: startedHidden,
    load: () => (localState.loginStart && typeof localState.loginStart === "object" ? localState.loginStart : null),
    save: (v) => { if (v) localState.loginStart = v; else delete localState.loginStart; saveLocalState(); },
    // What the switch shows has changed: the tray's and the window's.
    changed: () => {
      refreshTray();
      try { if (appWin && !appWin.isDestroyed() && !appWin.webContents.isLoading()) appWin.webContents.send("app:config", localSettings()); } catch { /* window gone */ }
    },
    // Turned off in Windows' own list (or a Mac's): only the person can turn it on again, there.
    refused: () => {
      notify(txt("desktop.notify.autoStartOff", "Your computer has X0 Bot switched off in its startup apps. Switch it on there."));
      void shell.openExternal(process.platform === "darwin" ? "x-apple.systempreferences:com.apple.LoginItems-Settings.extension" : "ms-settings:startupapps").catch(() => {});
    },
    log: startLog,
  }));
}
let twoCopies = null;
/** The site's copy and the Microsoft Store's, both on this Windows computer: one of them at a time (oneCopy.js). */
function otherCopy() {
  return twoCopies || (twoCopies = createOneCopy({
    kind: process.windowsStore ? "store" : "site",
    address: (kind) => `\\\\.\\pipe\\x0bot-${kind}-${crypto.createHash("sha256").update(os.homedir().toLowerCase()).digest("hex").slice(0, 16)}`,
    byHand: () => !startedHidden() || !!appWin,
    card: () => ({ signedIn: signedIn() || keeper.has(), openedAt: localState.openedAt }),
    inUse: () => (appWin && !appWin.isDestroyed() && appWin.isVisible() ? "window" : updateBusy()),
    leave: leaveNow,
    log: startLog,
  }));
}
/** This copy goes and the other one stays. A staged update waits for another quit: put in now, its installer would close every
 *  "X0 Bot.exe" there is, the other copy's too. */
function leaveNow() { quitInstall = "done"; quitting = true; app.quit(); }
/** Where Blip is, for start.log: his window (resting, or the pill's) as the system has it. */
function blipSeen() {
  if (!pillOn()) return "the pill is switched off";
  const w = restShown && restWin && !restWin.isDestroyed() ? restWin : pillWin;
  if (!w || w.isDestroyed()) return "no window";
  const b = w.getBounds();
  return `${w === restWin ? "resting, " : ""}${w.isVisible() ? "shown" : "hidden"}${w.webContents.isLoading() ? ", still loading" : ""} at ${b.x},${b.y} ${b.width}x${b.height}`;
}

/** Change one of this computer's settings, from the tray or the window. The start with the computer is the computer's to take:
 *  a promise, for the window to wait on, though not for longer than a few seconds (what comes later is told it: `changed`). */
function setLocal(key, value) {
  saveConfig({ [key]: value });
  if (key === "autoStart") return Promise.race([loginStart().set(value), new Promise((r) => setTimeout(r, 5000))]);
  if (key === "pill") {
    // Back in the state dictation is in. A "done" or an error from before it
    // was hidden is over; shown again, it read as news.
    if (value) pill(pillState === "listening" || pillState === "writing" ? pillState : "rest");
    else { hidePill(); updateRest(); }     // (and from the edge, when that is where he rests)
  }
  if (key === "tap") pillSend({ hint: pillHint() });
  if (key === "offline") offlineTick();
  // Another key picked in Settings: bound now, no restart.
  if (key === "oneKey") rebindOneKey();
}

// ---- Tailzu Code on this computer ---------------------------------------------
// The person's own computer as a runner for Xode (runner/index.js; the protocol is the backend's
// docs/desktop-runner-session.md). ON by default, with nothing asked first (it is said in the privacy policy, x0bot.com/privacy
// section 10); the person can turn it off here or in its window, and that sticks. When it is on, the tray says what it is doing
// ("Tailzu is working on <project>", with a Stop), its window lists the commands it ran, and every command goes into an audit log.
let runnerWin = null;

/** The runner's one-line state, for under its switch in the tray. */
function runnerStateLine(st) {
  switch (st.state) {
    case "online": return txt("desktop.tray.runnerOnline", "Online for Xode");
    case "paused": return st.pausedReason === "low_power_mode"
      ? txt("desktop.tray.runnerPausedLowPower", "Paused: Low Power Mode is on")
      : txt("desktop.tray.runnerPausedBattery", "Paused: battery is under 20%");
    case "signed_out": return txt("desktop.tray.runnerSignIn", "Sign in to use this computer");
    case "live_off": return txt("desktop.tray.runnerLiveOff", "Xode is not on for your account yet");
    case "replaced": return txt("desktop.tray.runnerReplaced", "Another copy of X0 Bot has this computer");
    case "connecting": case "backoff": return txt("desktop.tray.runnerConnecting", "Connecting…");
    default: return "";
  }
}

function runnerMenuItems() {
  if (!runner) return [];
  const st = runner.status();
  const items = [{ type: "separator" }];
  if (st.working) {
    items.push({ label: txt("desktop.tray.runnerWorking", "X0 Bot is working on {project}", { project: st.project }), enabled: false });
    // Ends what is running, and stands this computer down until the person turns it on again: a Stop that was offered the next job at
    // once would not be one.
    items.push({ label: txt("desktop.tray.runnerStop", "Stop"), click: () => runner.stopWork() });
  }
  items.push({
    label: txt("desktop.tray.runnerUse", "Use this computer for Xode"),
    type: "checkbox", checked: st.enabled, click: (item) => runnerSwitch(item.checked),
  });
  const line = runnerStateLine(st);
  if (st.enabled && line && !st.working) items.push({ label: "    " + line, enabled: false });
  items.push({ label: txt("desktop.tray.runnerActivity", "Xode activity…"), click: openRunnerWindow });
  return items;
}

/** The switch, from the tray: on or off at once. Nothing is asked first; the runner's window says what it does. */
function runnerSwitch(on) {
  if (!runner) return;
  runner.setEnabled(on);
}

function setupRunner() {
  if (runner) return;
  // Not in the Mac App Store's copy (edition.js): no runner is made, so nothing of it is online, in the tray or at work.
  if (!EDITION.runner) return;
  runner = createRunner({
    userData: app.getPath("userData"), version: app.getVersion(), platform: process.platform, hostname: os.hostname(),
    state: (localState.runner = localState.runner && typeof localState.runner === "object" ? localState.runner : {}),
    saveState: saveLocalState,
    // Everything the runner asks of the server is as the signed-in person, renewed once on a 401 (authorizedFetch).
    api: { fetch: authorizedFetch, signedIn },
    secrets: () => [authSession && authSession.access_token, authSession && authSession.refresh_token].filter(Boolean),
    notify: (body, onClick) => notify(body, onClick),
    // "Xode wants to run commands for <project>": a click opens the window where the person allows the project or not.
    openWindow: () => openRunnerWindow(),
    // The words it says to the person (desktop.runner.*): the knobs' reader.
    txt,
    // config.json: "runnerImage" (the Docker image) and "runnerName" (the name this computer is listed under); read when used.
    config: { get image() { return cfg.runnerImage; }, get name() { return cfg.runnerName; } },
    powerMonitor,
    onChange: () => { refreshTray(); pushRunnerWindow(); },
    log: (line) => { if (process.env.TAILZU_DEBUG_RUNNER) console.log("[runner] " + line); },
  });
  // Whatever it started is ended if this process exits, or an error nobody caught takes it down (and, through its watchdog, if it is killed).
  runner.installProcessHooks(process);
  for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(sig, () => { try { runner.killAllSync(); } catch { /* exiting */ } app.quit(); });
  for (const ev of ["on-ac", "on-battery", "resume", "unlock-screen", "speed-limit-change"]) {
    try { powerMonitor.on(ev, () => runner.powerEvent(ev)); } catch { /* an event this platform lacks */ }
  }
  runner.start();
}

// ---- The server's notifications on this computer (notices.js) ---------------------------
// Nudj's reminders and day notes reach the phone as pushes; here they are this computer's own notifications while the person
// is at it, with their buttons on a Mac. A live socket of its own, up while signed in and while the server sends them
// (desktop.notices.enabled). A locked screen or a sleep says "away", so the phone rings instead.

/** This computer can show a notification at all (Linux without a notification service cannot). */
function noticesCan() {
  try { return typeof Notification.isSupported === "function" && Notification.isSupported() === true; } catch { return false; }
}

/** No notification buttons until the server's push.categories arrive. */
const NO_BUTTONS = Object.freeze([]);

function setupNotices() {
  if (notices) return;
  notices = createNotices({
    signedIn,
    on: () => bool("desktop.notices.enabled", false) && noticesCan(),
    baseUrl: () => cfg.baseUrl,
    token: async () => { if (tokenStale()) await refreshSession(); return tokenNow(); },
    connect: (url) => connectWs(url, { timeoutMs: num("desktop.notices.connectMs", 15000), maxPayload: 65536 }),
    Notification,
    // Electron's notification buttons are a Mac's: elsewhere a click opens the page the question waits on.
    buttons: process.platform === "darwin",
    // The server's buttons or none. A notice comes only from a server that sent its categories in the same bootstrap, so a fallback
    // list here would never be used, and a copy of the phone's would only drift from it (the knobs manifest wants one fallback a key).
    categories: () => list("push.categories", NO_BUTTONS),
    post: async (p, body) => {
      const res = await authorizedFetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status };
    },
    open: (target) => openAppWindow(target || undefined),
    idleMs: () => powerMonitor.getSystemIdleTime() * 1000,
    locked: () => powerMonitor.getSystemIdleState(60) === "locked",
    // A press still on its way, kept across a restart (and dropped at sign-out).
    owed: {
      read: () => (Array.isArray(localState.noticesOwed) ? localState.noticesOwed : []),
      write: (l) => { localState.noticesOwed = l; saveLocalState(); },
    },
    knobs: { num, bool, txt, str },
    title: () => t("notify.title") || txt("desktop.notify.title", "X0 Bot"),
    log: (line) => { if (process.env.TAILZU_DEBUG_NOTICES) console.log("[notices] " + line); },
  });
  for (const ev of ["lock-screen", "suspend"]) { try { powerMonitor.on(ev, () => notices.away()); } catch { /* an event this platform lacks */ } }
  try { powerMonitor.on("unlock-screen", () => notices.back()); } catch { /* an event this platform lacks */ }
  // The machine locked or back, to every surface: a card that would start something waits for the person to be there.
  try { powerMonitor.on("lock-screen", () => appEvent("machine", { locked: true })); } catch { /* an event this platform lacks */ }
  try { powerMonitor.on("unlock-screen", () => appEvent("machine", { locked: false })); } catch { /* an event this platform lacks */ }
  try { powerMonitor.on("resume", () => notices.back({ woke: true })); } catch { /* an event this platform lacks */ }
  notices.sync();
  // A sign-in nothing announced, or a switch the server flipped in a bootstrap still on its way: looked at again now and then.
  const every = setInterval(() => { try { notices.sync(); } catch { /* their own */ } }, 30000);
  if (every.unref) every.unref();
  app.on("will-quit", () => { clearInterval(every); try { notices.stop(); } catch { /* quitting anyway */ } });
}

function openRunnerWindow() {
  if (runnerWin && !runnerWin.isDestroyed()) { runnerWin.show(); runnerWin.focus(); return; }
  const size = fitToDisplay(num("desktop.runner.width", 860), num("desktop.runner.height", 740));
  runnerWin = new BrowserWindow({
    ...size, minWidth: 560, minHeight: 460, title: txt("desktop.runner.title", "Xode on this computer"),
    backgroundColor: "#151210", show: false, autoHideMenuBar: true, webPreferences: webPrefs(),
  });
  runnerWin.once("ready-to-show", () => { if (runnerWin && !runnerWin.isDestroyed()) { runnerWin.show(); runnerWin.focus(); } });
  hardenWindow(runnerWin);
  runnerWin.on("closed", () => { runnerWin = null; });
  runnerWin.loadFile("src/runner/runner.html");
}

// Told on every change, at most four times a second: the runner's window.
let runnerPushTimer = null;
function pushRunnerWindow() {
  if (!runnerWin || runnerWin.isDestroyed() || runnerPushTimer) return;
  runnerPushTimer = setTimeout(async () => {
    runnerPushTimer = null;
    if (!runner) return;
    let snap;
    try { snap = await runner.snapshot({ fetchProjects: false }); } catch { return; }
    const w = runnerWin;
    if (!w || w.isDestroyed() || w.webContents.isLoading()) return;
    try { w.webContents.send("runner:update", snap); } catch { /* the window went */ }
  }, 250);
}

// ---- The phone on this computer --------------------------------------------------
// Its window, made when it is asked for (phone/phone.js). Ask and dictation read the window in front, so what is on the phone is told to
// frontApp.js: with a bank's app open there, this window is one that is never read.
let phone = null;
function setupPhone() {
  phone = createPhone({
    BrowserWindow, ipcMain, screen, webPrefs, hardenWindow, fitToDisplay, knobs: { num, bool, txt, list }, payload: knobsPayload,
    dir: path.join(app.getPath("userData"), "phone"), fetch: (url) => fetch(url), programs: EDITION.fetchedTools,
    clipboard: (text) => { void clip.writeText(text); }, looksSensitive: (name) => frontApp.looksSensitive(name),
    openExternal: (url) => { void shell.openExternal(url).catch(() => {}); }, openPath: (p) => shell.openPath(p),
    log: (line) => console.log(line),
  });
  frontApp.alsoSensitive((label) => phone.sensitive(label));
  app.on("will-quit", () => { try { phone.stop(); } catch { /* quitting anyway */ } });
}

// ---- The TV --------------------------------------------------------------------------
// Its remote's window (tv/tv.js), and the TV as Ask works it. The keys TVs gave this computer are kept sealed, as the sign-in is.
let tv = null;
function setupTv() {
  tv = createTv({
    BrowserWindow, ipcMain, webPrefs, hardenWindow, fitToDisplay, knobs: { num, bool, txt, list }, payload: knobsPayload,
    store: createSessionFile({ fs, file: path.join(app.getPath("userData"), "tvs.json"), safeStorage, isReady: () => app.isReady(), platform: process.platform }),
    name: () => txt("desktop.tv.asName", "X0 Bot"), log: (line) => console.log(line),
  });
  app.on("will-quit", () => { try { tv.stop(); } catch { /* quitting anyway */ } });
}

// What the runner's window may ask for: narrow, checked here, and only from that window (no other window has these
// calls). Its switch, the container setting, a project's Allow or "Don't allow" (or back to the default, not allowed),
// Stop, and the audit folder. No project runs here until the person allows it in this window.
const fromRunnerWin = (e) => isFrom(e, runnerWin);
ipcMain.handle("runner:state", async (e) => (fromRunnerWin(e) && runner ? runner.snapshot() : null));
ipcMain.handle("runner:knobs", (e) => (fromRunnerWin(e) ? knobsPayload() : null));
ipcMain.handle("runner:set", async (e, key, value) => {
  if (!fromRunnerWin(e) || !runner || typeof value !== "boolean") return null;
  if (key === "enabled") runner.setEnabled(value);
  else if (key === "container") runner.setContainer(value);
  return runner.snapshot({ fetchProjects: false });
});
ipcMain.handle("runner:project", async (e, id, name, action) => {
  if (!fromRunnerWin(e) || !runner) return null;
  if (!["allow", "deny", "ask"].includes(action)) return null;
  await runner.setProject(String(id || ""), String(name || "").slice(0, 120), action);
  return runner.snapshot({ fetchProjects: false });
});
ipcMain.handle("runner:checkDocker", async (e) => {
  if (!fromRunnerWin(e) || !runner) return null;
  await runner.checkDocker();
  return runner.snapshot({ fetchProjects: false });
});
ipcMain.on("runner:stop", (e) => { if (fromRunnerWin(e) && runner) runner.stopWork(); });
ipcMain.on("runner:openAudit", (e) => { if (fromRunnerWin(e) && runner) shell.openPath(runner.auditDir).catch(() => {}); });

// ---- What the app window is allowed to ask for -------------------------------
// Narrow on purpose: the renderer gets the backend URL, the session, and the
// ability to store one. It never gets fs, and it never gets the config file
// path — a renderer that can write arbitrary paths is a renderer that can be
// talked into writing arbitrary paths. And only the app window gets any of it.
const fromApp = (e) => isFrom(e, appWin);
/** The name this computer goes by: the Mac's own ("Aanya's MacBook Air"),
 *  else its host name ("DESKTOP-4K2AB1", "aanya-thinkpad"; a Mac's
 *  "Aanyas-MacBook-Air.local" made readable). Read once. */
let COMPUTER_NAME = null;
function computerName() {
  if (COMPUTER_NAME !== null) return COMPUTER_NAME;
  let name = "";
  if (process.platform === "darwin") {
    try { name = String(require("child_process").execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 800, encoding: "utf8" })).trim(); } catch { name = ""; }
  }
  if (!name) {
    try { name = os.hostname().replace(/\.local$/i, ""); } catch { name = ""; }
    if (process.platform === "darwin") name = name.replace(/[-_]+/g, " ");
  }
  name = name.trim();
  COMPUTER_NAME = name.slice(0, 64);
  return COMPUTER_NAME;
}
ipcMain.handle("app:env", (e) => {
  if (!fromApp(e)) return null;
  const navigate = pendingScreen;
  pendingScreen = null;
  return {
    baseUrl: cfg.baseUrl,
    session: forWindow(authSession),
    // Signed out, and this computer's key may sign it in again (resumeIfSignedOut): the window waits (app:resumed) rather
    // than drawing the sign-in for the moment that takes.
    resuming: !authSession && keeper.has(),
    // The key that is actually bound, so the window can name it rather than
    // say "your hotkey" to someone whose first choice was taken.
    hotkey: oneKeyShown() || prettyKey(cfg.hotkey),
    // The note-taker is here (the window declares DeskNotes).
    notes: true,
    // A Mac can open the permission for the computer's sound from a note.
    systemAudioSettings: process.platform === "darwin",
    // Ask is here, so the window declares its one-time setup card
    // (DeskAskSetup) and reads its states with askSetup().
    askSetup: askOn(),
    // This process shows the server's notices (notices.js), and "add this"
    // carries what is on the screen to Nudj (addThis.js): the window
    // declares DeskNotices and DeskAddThis as this process's bootstrap does,
    // so the flags it relays here say the same.
    notices: noticesCan(),
    addThis: true,
    // Which desktop this is. The server draws Sign in with Apple on a Mac and
    // leaves it out on the others; the window only reports, it never decides.
    os: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
    // Which macOS, for the update card: a build for newer Macs is not offered to one that cannot open it.
    osVersion: systemVersion(),
    // This computer's name, for "Sign in on <name>?" on the phone when it signs
    // in by QR (linkSignIn.js). Only a label: the server cleans it and the
    // person sees it before approving.
    deviceName: computerName(),
    // What the window reports in its own bootstrap: the build (package.json's
    // version, which the page cannot read) and how many times this install
    // has launched, counted once per launch here so both surfaces agree.
    appVersion: app.getVersion(),
    launchCount: Number(localState.launchCount) || 1,
    // Whether this copy can put an update in place of itself. The window
    // tells the server, which then sends the one-click card.
    selfUpdate: updater.canSelfUpdate(),
    // Installed from the Microsoft Store, which keeps it up to date itself.
    store: !!process.windowsStore,
    // Installed from the Mac App Store: kept up to date by it, and without what its sandbox and review take away
    // (edition.js). Its own name, because `store` has always meant the Microsoft Store to the server.
    macStore: EDITION.macStore,
    // A Store copy's update the Store will not put in by itself: the version waiting ("" when none). The window tells
    // the server, which draws the update card; its button asks the Store (app:installUpdate). Present at all only from a
    // main process that can ask.
    ...(process.windowsStore ? { storeUpdate: (() => { try { return storeUpdate().ready(); } catch { return ""; } })() } : {}),
    // The cached knobs, so the first paint is already the server's.
    knobs: knobsPayload(),
    // A screen the main process asked for before the page could hear it.
    navigate,
  };
});
// Every window of ours loads knobs.js and asks for them; a page that is not one of ours (a webview, a site) never does.
ipcMain.handle("app:knobs", (e) => (fromOwnPage(e) ? knobsPayload() : null));

/** This computer's settings, as the window's pages show them. The bound keys
 *  are the ones actually bound, which is not always what was asked for. */
function localSettings() {
  // THE ONE KEY, while it is bound (or still being bound): the one way in,
  // so every key the window's pages used to name is it — "Hold Fn" where
  // they said hold, the key where they said press. `oneKey` is the key
  // asked for, also when it could not be bound and the chord stood in.
  const one = oneKeyShown();
  return {
    pill: cfg.pill !== false, pauseFlush: cfg.pauseFlush !== false, autoStart: loginStart().shown(),
    // Call Blip by voice (dictation/wake): the switch, and whether this build has it and the server allows it.
    wake: cfg.wake === true, wakeReady: bool("desktop.wake.allowed", true),
    // What it is doing, in a few words, while it is on and not simply listening ("getting ready", "can't use the microphone").
    wakeSays: cfg.wake === true ? wakeSays() : "",
    // Dictation with no internet (dictation/offline): the switch, whether this build has it and the server allows it, and what
    // it is doing while it is on and not simply ready.
    offline: offlineSwitch(), offlineReady: bool("desktop.offline.allowed", true), offlineSays: offlineSwitch() ? offlineSays() : "",
    live: !!cfg.live, tap: one ? cfg.tap !== false : !!cfg.tap && tapActive, tapKeys: one ? [] : cfg.tapKeys.slice(),
    hotkey: one || prettyKey(cfg.hotkey), hold: one ? true : !!cfg.hold && holdActive, holdKey: one || cfg.holdKey,
    // No notes chord with the one key (bindHotkeys is not asked for one): the window says "take notes" with the key instead.
    // A notes key of the person's own is named either way.
    notesHotkey: cfg.notesKey !== undefined ? keyChoice.pretty(chosenBound.notes, process.platform === "darwin") : cfg.oneKey ? "" : prettyKey(cfg.notesHotkey),
    // The keys they may choose (shared/keyChoice.js): each as keycaps' words ("" for none), and whether another app holds it now.
    keyChoice: true,
    notesKey: cfg.notesKey !== undefined ? keyChoice.pretty(cfg.notesKey, process.platform === "darwin")
      : cfg.oneKey ? "" : prettyKey(cfg.notesHotkey),
    askKey: keyChoice.pretty(cfg.askKey || "", process.platform === "darwin"),
    notesKeyTaken: chosenTaken.notes, askKeyTaken: chosenTaken.ask,
    os: process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux",
    oneKey: cfg.oneKey || "", oneKeyLabel: one, oneKeyOn: !!one,
  };
}
// What the window may change, and of what type. Nothing else is written.
const SETTABLE = { pill: "boolean", pauseFlush: "boolean", autoStart: "boolean", live: "boolean", tap: "boolean", wake: "boolean", offline: "boolean" };
ipcMain.handle("app:config", (e) => (fromApp(e) ? localSettings() : null));
// A key for notes or for Ask, pressed in Settings: checked and bound here, answered with whether it took and every setting again.
ipcMain.handle("app:setKey", (e, feature, accel) => {
  if (!fromApp(e)) return null;
  const r = setChosenKey(String(feature || ""), typeof accel === "string" ? accel : "");
  return Object.assign({}, r, { config: localSettings() });
});
// Ask's Paste: the clipboard's text, to the app's own window only, and not without end.
// A site signed in on this computer (siteView.js). The cookies and storage never leave this process: the window gets a yes, or a count.
ipcMain.handle("site:open", async (e, a) => (fromApp(e) ? siteViews.open(a) : { ok: false }));
ipcMain.handle("site:storage", async (e, guestId) => (fromApp(e) ? siteViews.storage(guestId) : 0));
ipcMain.handle("site:save", async (e, guestId) => (fromApp(e) ? siteViews.save(guestId) : false));
ipcMain.handle("app:readClipboard", async (e) => (fromApp(e) ? (await clip.readText()).slice(0, 20000) : ""));
// The insert card's Paste with a picture on the clipboard (media.js mediaFromClipboard): the picture as a PNG, to the app's
// own window only, and not past what an upload may be. Nothing there (or words only): null.
ipcMain.handle("app:readClipboardImage", async (e) => {
  if (!fromApp(e)) return null;
  const bytes = await clip.readPng();
  return bytes && bytes.length > 0 && bytes.length <= 50 * 1024 * 1024 ? { bytes, name: "Pasted picture.png" } : null;
});
ipcMain.handle("app:setConfig", async (e, key, value) => {
  if (!fromApp(e)) return null;
  if (Object.prototype.hasOwnProperty.call(SETTABLE, key) && typeof value === SETTABLE[key]) await setLocal(key, value);
  // The one key: only one of this system's own choices (oneKey.js).
  else if (key === "oneKey" && typeof value === "string" && oneKey.choices(process.platform).some((c) => c.id === value)) await setLocal(key, value);
  return localSettings();
});
ipcMain.handle("app:setSession", (e, v) => {
  if (!fromApp(e)) return null;
  // Signed in from the window while this process still held a sign-in: the window had shown the sign-in screen to someone who
  // was never signed out (the case boot.js unreached() closes). Said so, so the next time it happens the log names it.
  authLog(v && typeof v === "object"
    ? (signedIn() ? "signed in from the window, though still signed in here (the window had shown the sign-in screen)" : "signed in from the window")
    : "signed out from the window (they chose to)");
  // They chose to: this computer's key goes too, here and on the server, so nothing signs them back in.
  if (!(v && typeof v === "object") && primaryInstance) void keeper.forget();
  // The window signed in or out. The tray shares the session, so it adopts it
  // here — and signing out drops the tone too, or the tray would go on
  // showing (and dictating with) the tone of an account nobody is in.
  adoptSession(v && typeof v === "object" ? v : null);
  // Somebody has just signed in, or out: what was asked here before was not theirs.
  if (ask) ask.forget();
  if (!signedIn()) signedOut();
  refreshTray();
  void refreshAccountTone();
  return forWindow(authSession);
});
// The window's token, renewed here when it is spent (see refreshSession: one
// holder of the refresh token, not two). Null once the account is gone.
// The window, opened signed out while this computer's key may sign it in again: waits for that try, and has the session it
// made (null: the sign-in is drawn after all).
ipcMain.handle("app:resumed", async (e) => {
  if (!fromApp(e)) return null;
  if (!authSession && keeper.has()) { windowWaited = true; try { await resumeIfSignedOut(); } catch { /* signed out, then */ } }
  return forWindow(authSession);
});
ipcMain.handle("app:session", async (e) => {
  if (!fromApp(e)) return null;
  await refreshSession();
  return forWindow(authSession);
});
// The window's request was refused (401) with the token it holds: renewed here once (forceRenewal's pace), and the token it should
// try again with. Null only once the account is really gone; the window shows the sign-in then, and not before.
ipcMain.handle("app:sessionRenew", async (e) => {
  if (!fromApp(e)) return null;
  await forceRenewal();
  return forWindow(authSession);
});
// A screenshot for the Bots app's Attach (media.js): on a Mac, the system's own
// picker (drag over an area, or Space and click a window; Esc is nothing). The
// picture comes back as bytes and the file is gone at once. Where there is no
// such picker, or Screen Recording is refused (the picture would be the
// wallpaper), the window is told so and offers a picture file instead.
let CAPTURING = false;
ipcMain.handle("app:captureScreen", async (e) => {
  if (!fromApp(e)) return null;
  if (process.platform !== "darwin") return { unavailable: true };
  // The Mac App Store's copy has no screenshot tool to run (edition.js): the window offers a picture from this computer.
  if (!EDITION.screenshotTool) return { unavailable: true };
  let access = "unknown";
  try { access = systemPreferences.getMediaAccessStatus("screen"); } catch { /* an old macOS */ }
  if (access === "denied" || access === "restricted") return { unavailable: true, why: "screen" };
  if (CAPTURING) return { cancelled: true };
  CAPTURING = true;
  const file = path.join(os.tmpdir(), `tz-shot-${process.pid}-${Date.now()}.png`);
  try {
    await new Promise((resolve) => execFile("/usr/sbin/screencapture", ["-i", "-x", "-t", "png", file], { timeout: 5 * 60 * 1000 }, () => resolve()));
    const data = await fs.promises.readFile(file).catch(() => null);
    if (!data || data.length < 64) return { cancelled: true };
    const d = new Date();
    const at = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} at ${String(d.getHours()).padStart(2, "0")}.${String(d.getMinutes()).padStart(2, "0")}`;
    return { name: `Screenshot ${at}.png`, bytes: new Uint8Array(data) };
  } finally {
    CAPTURING = false;
    fs.promises.unlink(file).catch(() => {});
  }
});
// Whether the OS lets Tailzu use the microphone ("granted", "denied",
// "not-determined", "restricted"), for the Bots app's microphone card. Read
// here because only the main process can see it; "unknown" where the system
// keeps no such answer (Linux), which the window treats as nothing to ask.
ipcMain.handle("app:micStatus", (e) => {
  if (!fromApp(e)) return null;
  try {
    return typeof systemPreferences.getMediaAccessStatus === "function" && process.platform !== "linux"
      ? systemPreferences.getMediaAccessStatus("microphone") : "unknown";
  } catch { return "unknown"; }
});
// Whether the OS lets Tailzu use the camera, for the window's permissions step
// and a call's own camera button. Read here because only the main process can
// see it; "unknown" where the system keeps no such answer (Linux), which the
// window treats as nothing to ask.
ipcMain.handle("app:camStatus", (e) => {
  if (!fromApp(e)) return null;
  try {
    return typeof systemPreferences.getMediaAccessStatus === "function" && process.platform !== "linux"
      ? systemPreferences.getMediaAccessStatus("camera") : "unknown";
  } catch { return "unknown"; }
});
// Whether this Mac lets Tailzu see the screen (Screen Recording), for the
// window's permissions step: Ask looks at the window in front of you with it,
// and a note hears the other side of a call. Only the Mac keeps such an
// answer, so anywhere else it is "unknown" — nothing to ask for.
ipcMain.handle("app:seeStatus", (e) => {
  if (!fromApp(e)) return null;
  if (process.platform !== "darwin") return "unknown";
  try {
    return typeof systemPreferences.getMediaAccessStatus === "function"
      ? systemPreferences.getMediaAccessStatus("screen") : "unknown";
  } catch { return "unknown"; }
});
// Whether this Mac lets Tailzu type into other apps (Accessibility), for the
// Bots app's arrival card: "granted" or "denied", read without prompting
// (isTrustedAccessibilityClient(false)). Other systems have no such switch:
// "unknown", which the window takes as nothing to ask for.
ipcMain.handle("app:axStatus", (e) => {
  if (!fromApp(e)) return null;
  if (process.platform !== "darwin") return "unknown";
  try { return systemPreferences.isTrustedAccessibilityClient(false) === true ? "granted" : "denied"; } catch { return "unknown"; }
});
ipcMain.on("app:openExternal", (e, url) => {
  // Only ever http(s), and mail: a renderer handing this a file:// or a shell
  // scheme is the whole reason this check exists. A mailto: opens the mail app
  // with a message written and nothing sent (Nudj's Send to an address:
  // the person presses Send there themselves).
  if (fromApp(e) && typeof url === "string" && /^(?:https?:\/\/|mailto:[^\s]+$)/i.test(url)) shell.openExternal(url).catch(() => {});
});
ipcMain.on("app:dictate", (e) => { if (fromApp(e)) toggleDictation(); });
// The update card's button. The window names the build; updater.js checks the
// address, the version and the checksum itself, downloads, verifies, and puts
// it in place. Then this quits so the swap can finish and the new build start.
ipcMain.handle("app:installUpdate", async (e, u) => {
  if (!fromApp(e)) return { ok: false, reason: "refused" };
  const version = String((u && u.version) || "");
  if (compareVersions(app.getVersion(), version) >= 0) return { ok: false, reason: "current" };
  // THE STORE'S COPY: never a file of ours over it. The Store is asked, in its own window over ours, and the app comes
  // back on the new version. A "no" there is the person's; anything else opens the Store on X0 Bot's page, at its
  // Update button, so the click always ends somewhere it can be done.
  // THE MAC APP STORE'S COPY: the same rule, and the App Store's own list of updates is where the click ends.
  if (EDITION.macStore) {
    shell.openExternal(MAC_STORE_UPDATES_LINK).catch(() => {});
    return { ok: false, reason: "opened" };
  }
  if (process.windowsStore) {
    let r;
    try { r = await storeUpdate().request(); } catch (err) { r = { ok: false, reason: "failed" }; storeLog(`asked from the card: ${(err && err.message) || err}`); }
    if (r.ok || r.reason === "canceled") return r;
    shell.openExternal(storeProductLink()).catch(() => {});
    storeLog(`the Store's page opened instead (${r.reason})`);
    return { ok: false, reason: "opened" };
  }
  // Already fetched and checked in the background: put in now, no second download.
  if (silentUpdater && silentUpdater.staged() === version) {
    const r = await silentUpdater.installNow();
    if (r.ok) setTimeout(() => { quitInstall = "done"; quitting = true; app.quit(); }, 300);
    if (r.ok || r.reason === "busy") return r;
  }
  const send = (p) => { try { if (!e.sender.isDestroyed()) e.sender.send("app:updateProgress", p); } catch { /* window gone */ } };
  // The sign-in settled first, as on a silent update (sessionRefresh.js); renewing goes on if the update does not go in.
  await refresher.settle();
  let r;
  try { r = await updater.update({ url: u && u.url, version, sha512: u && u.sha512 }, send); } catch (err) { refresher.release(); throw err; }
  if (r.ok) setTimeout(() => { quitting = true; app.quit(); }, 300);
  else refresher.release();
  return r;
});
// Apple / Google. The window asks; the main process owns the browser window,
// the PKCE secret and the code exchange, and hands back only the session.
ipcMain.handle("app:oauth", async (e, provider) => {
  if (!fromApp(e)) return { ok: false, error: "refused" };
  try {
    const raw = await oauthSignIn(String(provider || ""));
    adoptSession(raw);
    if (ask) ask.forget();
    refreshTray();
    void refreshAccountTone();
    return { ok: true, session: forWindow(authSession) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});
// Anything the window wrote could have been the tone. Cheaper to re-read than
// to have the window guess which of its writes mattered.
ipcMain.on("app:changed", (e) => { if (fromApp(e)) void refreshAccountTone(); });
// Every bootstrap the window receives — labels and flags, `desktop.shell`
// among them. Newer than this process's own fetch more often than not.
ipcMain.on("app:boot", (e, v) => {
  if (!fromApp(e) || !v || typeof v !== "object") return;
  const labels = v.labels && typeof v.labels === "object" ? v.labels : {};
  const flags = v.flags && typeof v.flags === "object" ? v.flags : {};
  // Over the cached response, so what only this process's fetch carries
  // (theme, navigation, media) is not dropped from the cache.
  adoptBoot(Object.assign({}, BOOT || {}, { labels, flags }));
});

// ---- Dictation toggle --------------------------------------------------------

/** DICTATION NEEDS AN ACCOUNT, exactly as it does on the phones.
 *
 *  Every path into recording comes through toggleDictation — the hotkey,
 *  hold-to-talk, the tray item, the window's "Dictate now" — so this is the one
 *  place that has to ask.
 *
 *  It was open, because a static fallback token authenticated a signed-out
 *  machine against a synthetic user. That made the desktop the one surface
 *  where you could dictate without registering, and put the words somewhere
 *  their owner could never read them: a history no account owns. (That
 *  fallback is gone entirely now; this is still the one place that asks.)
 *
 *  Refusing silently would be worse than the hole. A hotkey that does nothing
 *  reads as a broken hotkey, so this says what is wrong and opens the one
 *  window that can fix it. */
let lastSignInNudge = 0;
function requireAccount() {
  if (signedIn()) return true;
  pill("error", { label: txt("desktop.pill.signIn", "Sign in to talk") });
  openAppWindow();          // lands on the gate — render() shows it when there is no session
  // ONCE, NOT ONCE PER KEY REPEAT. Hold-to-talk calls this from `keydown`,
  // which auto-repeats for as long as the key is down — so an unthrottled
  // notification here would answer a two-second hold with a stack of twenty
  // identical toasts.
  const now = Date.now();
  if (now - lastSignInNudge > num("desktop.notify.nudgeThrottleMs", 5000)) {
    lastSignInNudge = now;
    notify(t("notify.signIn"));
  }
  return false;
}

/** OUT OF WORDS IS ANSWERED BEFORE THE MIC OPENS, not after the upload.
 *
 *  The server already says so in the bootstrap (`quota.exceeded`). Recording
 *  anyway meant talking for a minute and then being told, by a 429, that none
 *  of it would be written — so the answer comes first: the window opens on the
 *  screen the server names for it, and a notification says why. Throttled like
 *  the sign-in nudge, for the same key-repeat reason. */
let lastQuotaNudge = 0;
function requireWords() {
  if (!bool("quota.exceeded", false)) return true;
  pill("error", { label: txt("desktop.pill.err.words", "Out of words this month") });
  const now = Date.now();
  if (now - lastQuotaNudge > num("desktop.notify.nudgeThrottleMs", 5000)) {
    lastQuotaNudge = now;
    openAppWindow(str("quota.screenId", "paywall"));
    notify(txt("desktop.notify.wordsOut", "You're out of words this month."));
  } else {
    openAppWindow();
  }
  return false;
}

/** Hand the recorder a token that is actually alive.
 *
 *  tokenNow() is synchronous by design — the hotkey path cannot afford a
 *  round-trip on every press — but a machine left alone overnight wakes with a
 *  spent access token, and spending it costs the whole dictation: you speak,
 *  and the answer is "HTTP 401" after the fact.
 *
 *  So the refresh happens only when the token is actually stale, which is once
 *  an hour at worst and never on a press that follows another. The session id
 *  is re-checked after the await: a second press can arrive while the POST is
 *  in flight, and starting a capture the user has already cancelled would leave
 *  the mic open with the tray saying "ready". */
async function startRecording(sid) {
  // With no internet a renewal only waits to fail, and the first words went into that wait. The offline writer gets
  // ready instead, while they talk.
  const away = offlineNow();
  if (away) offline.warm();
  else if (tokenStale()) await refreshSession();
  // Superseded while we waited — either stopped, or replaced by a newer press.
  if (!recording || sid !== activeSession) {
    // Stopped before the recorder was ever told to start: nothing recorded,
    // and nothing will answer for it, so it is settled here. It used to sit
    // on "writing", waiting for an answer that could not come.
    if (sid === activeSession) { if (peekWatch) peekWatch.end(sid); settleSession(sid); pill("rest"); }
    return;
  }
  // The refresh may have failed, which means the session is gone rather than
  // merely old. Stop instead of recording into a void.
  if (!signedIn()) {
    if (peekWatch) peekWatch.end(sid);
    recording = false;
    hideOverlay();   // toggleDictation already raised it for a live session
    refreshTray();
    pill("rest");
    requireAccount();
    return;
  }
  sendToRecorder("start-recording", {
    // The account's token, always: dictation requires one, so there is no
    // longer a fallback path that writes to a user nobody can read.
    //
    // NO TONE. It used to send this process's idea of the tone, which was
    // "none" whenever it had not (yet) read the account — offline at login,
    // a failed read — and a stale one after the voice was changed on the
    // phone; the server took it over the account's own. The server writes
    // in the account's voice (its tone and its preset) when none is sent,
    // exactly as it does for the phone.
    baseUrl: cfg.baseUrl, token: tokenNow(), language: cfg.language,
    live: cfg.live, session: sid,
    // Was never forwarded, so the recorder read it as absent — and absent
    // means on. Turning it off in config.json did nothing.
    pauseFlush: cfg.pauseFlush,
    // Whether a stretch the server can't be reached for may be written on this computer (recorder/offline.js).
    offline: offline.state().ready,
    // The sentences it shows when capture fails. Sent with the session rather
    // than read from a file over there: the recorder is a page with no disk of
    // its own, and this way it always has the copy this launch resolved.
    strings: SHELL.notify,
    // And every other number and word it uses (thresholds, mic constraints,
    // error copy) — the knobs as of this press.
    knobs: knobsPayload(),
  });
}

function toggleDictation() {
  // Only the START is gated. A stop must always go through, or a refusal that
  // arrives mid-dictation (a session expiring while the mic is open) would
  // strand the recorder running with no way to end it.
  if (!recording && !requireAccount()) return;
  if (!recording && !requireWords()) return;
  if (!recorderWin || recorderWin.isDestroyed()) createRecorderWindow();
  // One microphone: a dictation starting ends a question still open, and
  // puts away a finished answer's card, which may still be saying it: the
  // microphone would write its voice into what they are about to say. Ask's
  // conversation (desktop.agent.thread) is not ended by it: it stops
  // listening, and listens again once the dictation is over (ask.js
  // dictationStarts).
  if (!recording && ask) ask.dictationStarts();
  if (!recording) { talk.end("dictation"); winVoice.end("dictation"); }
  recording = !recording;
  if (recording) {
    activeSession = ++sessionSeq;
    // WHICH APP THIS IS GOING INTO, asked now, while it is still the one in
    // front (frontApp.js). The recorder starts without waiting for it; the
    // name follows, and is in place well before anything is written.
    const sid = activeSession;
    const focused = BrowserWindow.getFocusedWindow();
    const ours = !!focused && focused === appWin;
    // Where its words go is decided on what it says (routing.js).
    // On Linux no text box can be read (frontApp.focusedField answers null there): the field is unknown, not absent.
    routing.start(sid, { ours, blind: process.platform === "linux" });
    const named = ours ? Promise.resolve({ label: "X0 Bot" }) : frontApp.frontInfo();
    named
      .then((info) => {
        if (!info || sid !== activeSession) return;
        // A money/health app (or a private window, while the server has them
        // off: frontApp.offLimits): the screen is not read — not its text
        // around the field, not the field's own text. The request is marked
        // private so the server keeps nothing either. A private window is
        // otherwise read as any other, marked privateWindow: nothing of it is kept.
        const off = frontApp.offLimits(info);
        routing.target(sid, info);
        sendToRecorder("recording-target", { session: sid, targetApp: info.label, privateField: off, privateWindow: !!info.private });
        // No field will be read: the recorder is told at once, so a short
        // first stretch does not wait for one (an off-limits window says so
        // itself, through recording-target).
        if (ours || off || !bool("desktop.field.read", true)) {
          if (!off) sendToRecorder("recording-field", { session: sid, field: null });
          if (ours || off) return;
        }
        // THE FIELD: its kind and label, and what is written before the
        // cursor, which becomes the session's context and what its first
        // paste joins (frontApp.focusedField).
        if (bool("desktop.field.read", true)) {
          frontApp.focusedField({ chars: num("desktop.field.chars", 1000), timeoutMs: num("desktop.field.timeoutMs", 1200) })
            .then((field) => {
              if (sid !== activeSession) return;
              // No text field (or none readable): said so, so a short first
              // stretch is not held waiting for a selection that is not coming.
              if (!field) { routing.field(sid, null); sendToRecorder("recording-field", { session: sid, field: null }); return; }
              // What is selected in it goes too: said with a selection, an
              // instruction ("make this bullet points") rewrites it.
              if (!bool("desktop.field.selection", true)) delete field.selection;
              if (typeof field.before === "string") {
                fieldText.set(sid, field.before);
                if (fieldText.size > 32) fieldText.delete(fieldText.keys().next().value);
              }
              routing.field(sid, field);
              sendToRecorder("recording-field", { session: sid, field });
            })
            .catch(() => { if (sid === activeSession) sendToRecorder("recording-field", { session: sid, field: null }); });
        }
        // THE SCREEN AROUND THE FIELD: the conversation, the recipient, the
        // subject (screenRead.readScreen) — the accessibility tree first, and
        // on-device OCR of the window only where the tree is empty or thin
        // (Google Docs, a PDF, Figma). Other people's words: the server reads
        // it only to understand this message, never writes it.
        if (bool("desktop.surroundings.read", true)) {
          screenRead.readScreen(info, {
            axChars: num("desktop.surroundings.chars", 2000),
            axTimeoutMs: num("desktop.surroundings.timeoutMs", 1400),
            ocr: bool("desktop.ocr.read", true),
            minChars: num("desktop.ocr.minChars", 80),
            maxSide: num("desktop.ocr.maxSide", 1600),
            ocrTimeoutMs: num("desktop.ocr.timeoutMs", 3000),
            cacheMs: num("desktop.ocr.cacheMs", 15000),
          })
            .then((text) => {
              if (text && sid === activeSession) sendToRecorder("recording-around", { session: sid, surroundings: text });
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    pillWords = 0;
    listeningSince = Date.now();
    clearTimeout(writingTimer);
    pill("listening");
    // BLIP PEEKS OVER THE TEXT BOX while this records (ask.js
    // createPeekWatch), once the app is named: the same naming as above,
    // never a second one, and nothing here waits for it or hears from it.
    // Tailzu's own window is known by this process's id. Started before the
    // recorder is, so a start that is refused (signed out) ends it too.
    if (peekWatch) peekWatch.start(sid, named.then((info) => (ours ? { pid: process.pid } : info)));
    // Overlay BEFORE the start call: when the token is fresh startRecording
    // runs to completion synchronously, and a failure inside it hides an
    // overlay that this line had not raised yet. With the pill on, the live
    // words are its caption instead.
    if (cfg.live && !pillOn()) { showOverlay(); overlayText(""); }
    void startRecording(activeSession);
  } else {
    sendToRecorder("stop-recording", { session: activeSession });
    pill("writing");
    if (peekWatch) peekWatch.stop(activeSession);
    awaitWriting(activeSession, Date.now() - listeningSince);
  }
  refreshTray();
}

/**
 * A STOP IS ALWAYS ANSWERED, OR IT IS SETTLED ANYWAY.
 *
 * The recorder answers every stop with a result or an error, and its upload
 * gives up after a time of its own. But a recorder that hangs, or an answer
 * lost between the two processes, left the pill on "writing" (and its guard
 * raising it every second) until the next press. So a stop has a deadline,
 * later than the recorder's own and longer for a longer recording; past it
 * the session is settled as a failure. A late answer is still pasted: only
 * the state moves on.
 */
let writingTimer = null;
function awaitWriting(sid, listenedMs) {
  clearTimeout(writingTimer);
  writingTimer = setTimeout(() => {
    if (sid !== activeSession || recording) return;
    if (peekWatch) peekWatch.end(sid);
    settleSession(sid);
    pill("error", { label: pillError("") });
  }, num("desktop.pill.writingMaxMs", 120000) + 2 * listenedMs);
}

// ---- Hold-to-talk (low-level key hook) ---------------------------------------
// globalShortcut has no key-up events, so hold-to-talk needs uiohook-napi. It's
// an optional native dep with prebuilt binaries; if it fails to load we degrade
// to the toggle hotkey and say so once.

/** Both the left and right key for a side-agnostic name ("Ctrl" → either one).
 *  Nobody thinks of them as different keys, and which one is under the hand
 *  depends on what the other hand is doing. */
function tapCodes(name, UiohookKey) {
  const exact = UiohookKey[name];
  const right = UiohookKey[`${name}Right`];
  return [exact, right].filter((c) => typeof c === "number");
}

/**
 * The talk chord, and with `notes` the notes chord: what the keys were before
 * the one key, and still are on Linux. Also the one key's stand-in when it
 * cannot be bound (`quiet`: that says so itself). Answers the chord bound.
 */
function bindHotkeys(o) {
  // A HOTKEY THAT DOES NOT REGISTER LEAVES NO APP AT ALL.
  //
  // There is no window here by design: the tray and the hotkey are the whole
  // surface. So when Windows says another process already owns
  // Ctrl+Shift+Space — an IME usually does — the app is running, invisible,
  // and unusable, and the only thing it said about it was a notification that
  // disappears in a few seconds telling you to edit a file you have never
  // opened.
  //
  // So: try the fallbacks. Each is chosen to be unlikely to be owned, and
  // whichever takes becomes the hotkey for this run and is written back to the
  // config so the next run starts where this one ended up.
  // Ctrl+Alt+Space is NOT on this list. Claude's desktop app takes it, and a
  // fallback that lands on another assistant's prompt bar is worse than no
  // fallback: the key appears to work and belongs to someone else.
  const candidates = [cfg.hotkey].concat(list("desktop.hotkey.fallbacks", [
    "CommandOrControl+Shift+F12", "CommandOrControl+Alt+Shift+Space", "CommandOrControl+Alt+D",
  ]));
  let bound = null;
  for (const key of candidates) {
    if (!key || typeof key !== "string") continue;
    try {
      if (globalShortcut.register(key, toggleDictation)) { bound = key; break; }
    } catch { /* an unparseable accelerator is just another failed candidate */ }
  }

  if (bound && bound !== cfg.hotkey) {
    const taken = cfg.hotkey;
    cfg.hotkey = bound;
    try { saveConfig({ hotkey: bound }); } catch { /* config we cannot write is not fatal */ }
    refreshTray();
    if (!o.quiet) notify(fmt("notify.hotkeyTaken", { taken: prettyKey(taken), bound: prettyKey(bound) }));
  } else if (!bound && !o.quiet) {
    // Nothing took. The tray is the only way in, so say that rather than
    // naming a key that does not work.
    notify(t("notify.noHotkey"));
  }
  // A notes key of the person's own (Settings) is bound by bindChosenKeys, and replaces this one.
  if (!o.notes || cfg.notesKey !== undefined) return bound;

  // The notes hotkey, with its own fallbacks. A taken chord is said once; the
  // tray still starts notes either way.
  let notesBound = null;
  for (const key of [cfg.notesHotkey].concat(list("desktop.notes.hotkey.fallbacks", ["CommandOrControl+Alt+Shift+N"]))) {
    if (!key || typeof key !== "string" || key === bound) continue;
    try { if (globalShortcut.register(key, toggleNotes)) { notesBound = key; break; } } catch { /* next */ }
  }
  if (notesBound && notesBound !== cfg.notesHotkey) {
    const taken = cfg.notesHotkey;
    cfg.notesHotkey = notesBound;
    try { saveConfig({ notesHotkey: notesBound }); } catch { /* not fatal */ }
    notify(fmt("notify.notesHotkeyTaken", { taken: prettyKey(taken), bound: prettyKey(notesBound) }));
  }
  return bound;
}

// ---- The keys a person chooses for themselves: notes and Ask (shared/keyChoice.js) --
// Each is one chord, pressed in the window's Settings. Bound with or without the one key, beside whatever else starts the same
// thing (the one key and "take notes", Alt twice, the tray). No fallbacks here: a chord another app holds is refused when it is
// chosen, said so, and the one before stays.
const chosenBound = { notes: null, ask: null };   // the chord in force for each, or null
const chosenTaken = { notes: false, ask: false }; // chosen, but another app holds it now (said in Settings and the tray)

/** Ask from its key: the tray's "Ask", never the card's Do it (a key pressed again must not send or delete anything). */
function askByKey() {
  if (!askOn() || !signedIn()) { openAppWindow(); return; }
  if (!recording) void ask.tap({ menu: true, why: "the Ask key" });
}
const chosenRun = { notes: () => toggleNotes(), ask: askByKey };
const chosenWanted = (feature) => (feature === "notes" ? cfg.notesKey : cfg.askKey);

/** Bind what was chosen (at start, and again after a change). */
function bindChosenKeys() {
  if (!app.isReady()) return;
  for (const feature of keyChoice.FEATURES) {
    if (chosenBound[feature]) { try { globalShortcut.unregister(chosenBound[feature]); } catch { /* gone */ } chosenBound[feature] = null; }
    chosenTaken[feature] = false;
    const want = keyChoice.clean(chosenWanted(feature));
    if (!want) continue;
    let ok = false;
    try { ok = globalShortcut.register(want, chosenRun[feature]); } catch { ok = false; }
    if (ok) chosenBound[feature] = want; else chosenTaken[feature] = true;
  }
}

/**
 * A key chosen in the window. Answers { ok } or { ok: false, why }:
 *   "bad"     not a chord that may be chosen (keyChoice.clean)
 *   "same"    it is the talk chord, or the other feature's key
 *   "taken"   another app holds it: the key before stays
 * "" takes the key away.
 */
function setChosenKey(feature, value) {
  if (keyChoice.FEATURES.indexOf(feature) < 0) return { ok: false, why: "bad" };
  const want = keyChoice.clean(value);
  if (want === null) return { ok: false, why: "bad" };
  const mac = process.platform === "darwin";
  const field = feature === "notes" ? "notesKey" : "askKey";
  if (want) {
    const other = feature === "notes" ? "ask" : "notes";
    const inUse = [chosenBound[other], cfg.oneKey ? null : cfg.hotkey, feature === "ask" && cfg.notesKey === undefined && !cfg.oneKey ? cfg.notesHotkey : null];
    if (inUse.some((k) => keyChoice.same(k, want, mac))) return { ok: false, why: "same" };
    // Tried before it is kept: a chord another app holds never replaces one that works.
    const before = chosenBound[feature];
    if (!keyChoice.same(before, want, mac)) {
      let ok = false;
      try { ok = globalShortcut.register(want, chosenRun[feature]); } catch { ok = false; }
      if (!ok) return { ok: false, why: "taken" };
      try { globalShortcut.unregister(want); } catch { /* bound again just below */ }
    }
  }
  // The notes chord from before the choice goes when notes gets a key of the person's own (or none).
  if (feature === "notes" && cfg.notesKey === undefined && !cfg.oneKey) { try { globalShortcut.unregister(cfg.notesHotkey); } catch { /* not bound */ } }
  saveConfig({ [field]: want });
  bindChosenKeys();
  refreshKeys();
  return { ok: true };
}

// ---- The one key (oneKey.js) -------------------------------------------------------
// Hold it to talk, tap it for hands-free; Ask and meeting notes are said, not
// keyed (routing.js). Bound through the key hook (Right ⌥ / ⌘ / Ctrl / Alt)
// or the Fn helper (native/tzkey.swift). Neither, and the talk chord stands
// in, said once.
let oneKeyWatch = null;      // oneKey.bindOneKey's handle
let oneKeyMark = null;       // the binding now in force (see bindOneKeyNow)
let oneKeyHook = null;       // { uIOhook, UiohookKey }, once the hook is running
let oneKeyState = "off";     // off | binding | bound | fallback
let oneKeyWhy = "";          // why the last binding fell back (oneKey.bindOneKey's reason)
let fallbackKey = null;      // the chord registered while the one key cannot be
// With X0 in front on a screen whose bot listens (app:talkTo), the key is his: the window's own voice (windowVoice.js)
// takes every branch below, and nothing is typed. Everywhere else it is exactly as it was.
const oneKeyGesture = oneKey.createHoldTap({
  press: oneKeyPress,
  finish: () => { if (winVoice.listening()) winVoice.finish(); else if (recording) toggleDictation(); },
  cancel: () => { if (winVoice.active()) winVoice.end("chord"); else if (recording) cancelDictation(); },
  talking: () => recording || winVoice.listening(),
  // A held press that came up quickly: the bot listens hands-free until the first pause.
  freed: () => winVoice.free(),
  tapOn: () => cfg.tap !== false,
  armMs: () => num("desktop.oneKey.armMs", 200),
  tapMs: () => num("desktop.oneKey.tapMs", 300),
  // Two taps: talk mode (talk.js), or with X0 in front a voice chat with the bot on screen. While either is on, the key
  // is theirs: held, their turn; a tap ends it.
  double: () => (winVoiceOn("chat") ? startWindowVoice("chat", "key") : startTalk()),
  // Two taps work in the window even while talk mode is off (the screen asked for them); elsewhere as talk mode says.
  doubleMs: () => (talkOn() || winVoiceOn("chat") ? num("desktop.talk.doubleTapMs", 400) : 0),
  inTalk: () => talk.active() || winVoice.mode() === "chat",
  talkHold: () => (winVoice.mode() === "chat" ? winVoice.hold() : talk.bargeIn("key")),
  talkRelease: () => (winVoice.mode() === "chat" ? winVoice.release() : talk.release()),
  talkTap: () => (winVoice.mode() === "chat" ? winVoice.end("tap") : talk.end("tap")),
});
/** The key went down alone: talk. A question up (its card's Do it, a reply it
 *  listens for, a run at work) is answered instead, as Ask's pair did. With X0
 *  in front on a screen whose bot listens, he hears it: held, one turn while it
 *  is down; tapped, one turn until the first pause or the next tap. */
function oneKeyPress(how) {
  if (ask && ask.active()) { void ask.tap({ why: "the one key" }); return "other"; }
  if (recording) return "talk";
  if (winVoiceOn("hold")) return startWindowVoice(how === "tap" ? "free" : "hold", "key") ? "talk" : "none";
  toggleDictation();
  return recording ? "talk" : "none";
}
/** The one key's name while it is bound or being bound; "" otherwise. */
function oneKeyShown() {
  return oneKeyBound || (oneKeyState === "binding" && cfg.oneKey ? oneKey.keyLabel(cfg.oneKey, process.platform) : "");
}
function tzkeyPath() {
  return app.isPackaged ? path.join(process.resourcesPath, "tzkey") : path.join(__dirname, "..", "..", "build", "tzkey");
}
/** Bind cfg.oneKey (again): the last binding goes first. */
/**
 * ASK'S PAIR WHILE THE ONE KEY IS ON (askPair.js): Alt twice asks. Made again whenever the one key is bound, because the
 * one key's own keycode is never half of it (Right Alt as the one key leaves Left Alt twice for Ask). Nothing while there
 * is no hook, or with desktop.agent.pairWithOneKey off. Never mid-dictation, in talk mode or while the bot on X0's screen
 * listens: one microphone. A card that is up is answered, and a run at work stopped, as the pair always did (ask.tap).
 */
function makeAskPair() {
  askPair = NO_ASK_PAIR;
  if (!oneKeyHook || !cfg.oneKey || !bool("desktop.agent.pairWithOneKey", true)) return;
  askPair = createAskPair({
    UiohookKey: oneKeyHook.UiohookKey, platform: process.platform, key: askKey(),
    oneKeyCode: oneKey.hookCode(cfg.oneKey, oneKeyHook.UiohookKey),
    onAsk: () => {
      if (!askOn() || recording) return;
      if ((talk && talk.active()) || (winVoice && winVoice.active())) return;
      void ask.tap({ why: "Alt twice" });
    },
    // The server's timings, read on every tap, as the dictation pairs' are.
    timings: {
      altGrMs: () => num("desktop.tap.altGrMs", 30), maxHoldMs: () => num("desktop.tap.maxHoldMs", 350),
      minHoldMs: () => num("desktop.tap.minHoldMs", 15),
      gapMs: () => num("desktop.tap.gapMs", 400), minGapMs: () => num("desktop.tap.minGapMs", 70),
      otherKeyTtlMs: () => num("desktop.tap.otherKeyTtlMs", 8000),
    },
  });
}

function bindOneKeyNow() {
  if (oneKeyWatch) { oneKeyWatch.stop(); oneKeyWatch = null; }
  oneKeyGesture.reset();
  oneKeyBound = "";
  makeAskPair();
  if (!cfg.oneKey) { oneKeyState = "off"; return; }
  oneKeyState = "binding";
  const key = cfg.oneKey, label = oneKey.keyLabel(key, process.platform);
  // This binding's own mark: a key hook answers before bindOneKey returns, and
  // an answer for a binding since replaced is not this one's.
  const watch = oneKeyMark = {};
  oneKeyWatch = oneKey.bindOneKey({
    key, platform: process.platform, session: oneKey.linuxSession(process.platform, process.env), gesture: oneKeyGesture, hook: oneKeyHook,
    // The Fn helper only for Fn: no other key, on any system, looks for it.
    helper: oneKey.needsHelper(key) ? { path: tzkeyPath(), exists: (f) => fs.existsSync(f), spawn } : null,
    bound: () => {
      if (oneKeyMark !== watch) return;
      oneKeyState = "bound";
      oneKeyBound = label;
      // A chord that stood in for an earlier key goes: one key.
      if (fallbackKey) { try { globalShortcut.unregister(fallbackKey); } catch { /* gone */ } fallbackKey = null; }
      refreshKeys();
    },
    failed: (why) => {
      if (oneKeyMark !== watch || oneKeyState === "fallback") return;
      oneKeyState = "fallback";
      oneKeyWhy = why;
      oneKeyBound = "";
      // Talking stays possible: the chord, with its fallbacks, as before.
      const bound = fallbackKey || bindHotkeys({ notes: false, quiet: true });
      if (bound) fallbackKey = bound;
      // Said once for each key and reason, not on every launch.
      const said = key + ":" + why;
      if (localState.oneKeyWarned !== said) {
        localState.oneKeyWarned = said;
        saveLocalState();
        notify(!bound ? txt("desktop.notify.oneKeyNone", "{key} can't be used here, and no other key was free. Use Dictate in the tray menu.", { key: label })
          : why === "wayland" ? txt("desktop.notify.oneKeyWayland", "{key} can't be heard in a Wayland session, so talk with {bound}. An X11 session gives you {key}.", { key: label, bound: prettyKey(bound) })
          : why === "denied" ? txt("desktop.notify.oneKeyDenied", "X0 Bot can't use {key} until it's allowed in Privacy & Security › Accessibility. Talk with {bound} for now.", { key: label, bound: prettyKey(bound) })
          : txt("desktop.notify.oneKeyUnavailable", "{key} can't be used on this computer, so talk with {bound}. Pick another key in Settings.", { key: label, bound: prettyKey(bound) }));
      }
      refreshKeys();
    },
  });
}
function rebindOneKey() {
  if (!app.isReady()) return;
  bindOneKeyNow();
  refreshKeys();
}
/** macOS said no to the key, and the person may have just allowed Tailzu
 *  (they come back to the window from System Settings): tried again then. */
function retryOneKey() {
  if (oneKeyState !== "fallback" || oneKeyWhy !== "denied" || process.platform !== "darwin") return;
  let trusted = false;
  try { trusted = systemPreferences.isTrustedAccessibilityClient(false) === true; } catch { trusted = false; }
  if (trusted) rebindOneKey();
}
/** Everything that names the keys, told again. */
function refreshKeys() { refreshTray(); pillSend({ hint: pillHint() }); }

function setupKeyHook() {
  let uIOhook, UiohookKey;
  try {
    ({ uIOhook, UiohookKey } = require("uiohook-napi"));
  } catch {
    // The one key: Fn has a helper of its own; any other key falls back.
    if (cfg.oneKey) { bindOneKeyNow(); return; }
    if (cfg.hold) notify(t("notify.holdUnavailable"));
    if (cfg.tap) notify(t("notify.tapUnavailable"));
    return;
  }

  // ASK'S CARD TAKES ITS CLICK THE MOMENT THE POINTER IS ON IT. The card's window lets clicks through except over the
  // card, and it learned the pointer had arrived from a check every 30 ms (ask.js feedCursor), or a move the window
  // was handed: a pointer that landed on Do it and clicked at once could still be in that gap, and the click went to
  // the app under the card. Every move the hook sees is handed over too, as it happens.
  uIOhook.on("mousemove", (e) => {
    if (!ask || typeof ask.pointerAt !== "function" || !ask.cardUp()) return;
    try {
      const p = process.platform === "win32" && typeof screen.screenToDipPoint === "function" ? screen.screenToDipPoint({ x: e.x, y: e.y }) : { x: e.x, y: e.y };
      ask.pointerAt(p.x, p.y);
    } catch { /* the 30 ms check still runs */ }
  });

  // THE ONE KEY: no hold key and no pair that dictates. Ask's own pair stays beside it (askPair.js): "tap Alt twice" is
  // what the site and Ask's cards say, and with the one key on (the default) it used to do nothing at all.
  if (cfg.oneKey) {
    uIOhook.on("keydown", (e) => {
      // Esc still stops a question, or what Ask is doing.
      if (e.keycode === UiohookKey.Escape) escPressed();
      askPair.keyDown(e.keycode, e.time);
    });
    uIOhook.on("keyup", (e) => askPair.keyUp(e.keycode, e.time));
    uIOhook.on("mousedown", () => askPair.other());
    uIOhook.on("wheel", () => askPair.other());
    try { uIOhook.start(); uiohookRef = uIOhook; oneKeyHook = { uIOhook, UiohookKey }; } catch { oneKeyHook = null; }
    bindOneKeyNow();
    return;
  }

  if (cfg.hold) {
    const code = UiohookKey[cfg.holdKey];
    if (!code) {
      notify(fmt("notify.unknownHoldKey", { key: cfg.holdKey }));
    } else {
      // keydown auto-repeats while held; the !recording / recording guards make
      // start fire once on press and stop once on release.
      uIOhook.on("keydown", (e) => { if (e.keycode === code && !recording) toggleDictation(); });
      uIOhook.on("keyup", (e) => { if (e.keycode === code && recording) toggleDictation(); });
      holdActive = true;
    }
  }

  // THE DOUBLE-TAP IS WATCHED WHENEVER THE HOOK LOADS, and gated on cfg.tap at
  // the moment of each pair, so the tray can switch it off and on without a
  // restart. A gesture that misfires needs an off switch within reach.
  {
    // Each name becomes its own watcher with its own pair-timer, so a pair is
    // always the same key twice. One shared timer would fire on Ctrl-then-Alt,
    // which is not a gesture anyone is making on purpose.
    // Ask's key joins them (Alt by default): its pair asks about the screen
    // instead of dictating, while Ask is on. Off, it is a dictation key again.
    const names = [...new Set([...cfg.tapKeys, ...(askOn() ? [askKey()] : [])])];
    const groups = names
      .map((name) => ({ name, codes: tapCodes(name, UiohookKey) }))
      .filter((g) => {
        if (g.codes.length) return true;
        if (cfg.tap) notify(fmt("notify.unknownTapKey", { key: g.name }));
        return false;
      });
    const codes = groups.flatMap((g) => g.codes);
    if (!codes.length) {
      /* every name was unknown — each already said so */
    } else {
      // The guards, and what each of them is for, live in tapDetector.js —
      // split out because the way this key misfires is a sequence of events
      // with timings, and a global key hook cannot be asked to reproduce one
      // on demand. It can be tested; this file cannot.
      const nameFor = (keycode) => {
        const g = groups.find((x) => x.codes.includes(keycode));
        return g ? g.name : null;
      };
      // The timings are the server's, read on every tap rather than once here,
      // so retuning one does not wait for a restart.
      const taps = createTapDetector({
        names: groups.map((g) => g.name),
        onPair: (name) => {
          if (askOn() && name === askKey()) {
            // The tray's switch is the off switch for this pair too: a
            // gesture that misfires opens a microphone and reads the screen
            // whichever of the two it starts.
            if (!cfg.tap) return;
            // Mid-dictation it still ends the dictation, as it always has.
            if (recording) { toggleDictation(); return; }
            void ask.tap({ why: "Alt twice" });
            return;
          }
          if (cfg.tap) toggleDictation();
        },
        // Windows' AltGr (Right Alt on most layouts that have it) comes as a left Ctrl press and then Right Alt: without
        // this, Right Alt twice was a Ctrl tap and an Alt tap each time, cancelling each other, and did nothing (tapDetector.js).
        ...(process.platform === "win32" && typeof UiohookKey.Ctrl === "number" && typeof UiohookKey.AltRight === "number"
          ? { altGr: { ctrl: "Ctrl", ctrlCode: UiohookKey.Ctrl, alt: "Alt", altRightCode: UiohookKey.AltRight } } : {}),
        altGrMs: () => num("desktop.tap.altGrMs", 30),
        maxHoldMs: () => num("desktop.tap.maxHoldMs", 350),
        minHoldMs: () => num("desktop.tap.minHoldMs", 15),
        gapMs: () => num("desktop.tap.gapMs", 400),
        minGapMs: () => num("desktop.tap.minGapMs", 70),
        otherKeyTtlMs: () => num("desktop.tap.otherKeyTtlMs", 8000),
      });
      uIOhook.on("keydown", (e) => {
        // Esc stops a question, or what Ask is doing. (The key reaches the
        // app too; nothing here can hold it back.)
        if (e.keycode === UiohookKey.Escape) escPressed();
        taps.keyDown(nameFor(e.keycode), e.keycode, e.time);
      });
      uIOhook.on("keyup", (e) => taps.keyUp(nameFor(e.keycode), e.keycode, e.time));
      // Ctrl+click and Ctrl+wheel are the commonest uses of the key that press
      // no other key at all. To the detector the mouse is another key.
      uIOhook.on("mousedown", () => taps.other());
      uIOhook.on("wheel", () => taps.other());
      tapActive = true;
    }
  }

  try {
    uIOhook.start();
    uiohookRef = uIOhook;
  } catch {
    holdActive = false;
    tapActive = false;
  }
}

// ---- Paste into the focused app (OS-native, no native module) ----------------
// The text goes on the clipboard; we synthesize the paste shortcut for the
// frontmost app. macOS needs Accessibility permission granted once.
//
// ONE PASTE AT A TIME. A pause-flush pastes each stretch as it lands, and two
// can land together (the last stretch and the final one). Each used to write
// the clipboard and fire its keystroke a moment later — and a PowerShell takes
// half a second to start, when one has to be — so the second write replaced the first before its
// keystroke: the second text pasted twice and the first not at all. Each
// paste now waits for the keystroke before it, and a little after it for the
// target app to read the clipboard.
let pasting = Promise.resolve();
/** Take back the last `times` pastes with the app's own undo (⌘Z, Ctrl+Z),
 *  after any paste still going: the pill's "Ask instead" (routing.js). */
function undoPastes(times) {
  pasting = pasting.then(async () => {
    if (process.platform !== "win32" || !await frontApp.windowsKey("z", times)) return false;
    await new Promise((r) => setTimeout(r, num("desktop.paste.delayMs", 120)));
    return true;
  }).then((undone) => undone || new Promise((done) => {
    const [file, args] = undoCommand(process.platform, times);
    execFile(file, args, { timeout: 10000, windowsHide: true }, () => setTimeout(done, num("desktop.paste.delayMs", 120)));
  })).catch(() => { /* an undo that failed must not stop the pastes after it */ });
  return pasting;
}
//
// THE CLIPBOARD IS THE PERSON'S. What they had copied (its text) is put back
// once the keystroke has landed and the app has had time to read it, unless
// something else has been copied since; so their copy is not lost, and the
// dictated words do not stay there for every app and clipboard manager to
// read. Only text can be kept: a copied picture is still replaced, as before.
function paste(text) {
  const delay = num("desktop.paste.delayMs", 120);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  pasting = pasting.then(async () => {
    const restore = bool("desktop.paste.restoreClipboard", true);
    const before = restore ? await clip.readText() : "";
    await clip.writeText(text);
    // Small delay so the clipboard write settles before the paste keystroke.
    await wait(delay);
    await new Promise((done) => pasteIntoFocusedApp(done));
    if (!before) return wait(delay);
    await wait(Math.max(delay, num("desktop.paste.restoreMs", 400)));
    if (await clip.readText() === text) await clip.writeText(before);
  }).catch(() => { /* one failed paste must not stop the ones after it */ });
}

function pasteIntoFocusedApp(done) {
  // A hung helper must not hold every later paste behind it. And no console
  // window: PowerShell is a console program, and started without this it
  // opened one (for the moment before -WindowStyle Hidden takes hold) that
  // could take the foreground, so Ctrl+V went to it or to whatever Windows
  // brought forward after it, not to the app being written in.
  const opts = { timeout: 10000, windowsHide: true };
  if (process.platform === "darwin") {
    execFile("osascript", ["-e", 'tell application "System Events" to keystroke "v" using command down'], opts,
      (err) => { if (err) notifyAccessibility(); done(); });
  } else if (process.platform === "win32") {
    // By the PowerShell that is already running (frontApp.windowsKey), and one of its own only when that one can't be used.
    const ps = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')";
    const own = () => execFile("powershell", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], opts, () => done());
    frontApp.windowsKey("v").then((pressed) => (pressed ? done() : own()), own);
  } else {
    // Linux (X11): xdotool. Wayland users may need wtype instead.
    execFile("xdotool", ["key", "--clearmodifiers", "ctrl+v"], opts, () => done());
  }
}

/**
 * ONE PERMISSION IS MISSED, AND THE WINDOW IS THERE TO SAY SO: its card goes
 * up over the app (sdui/permCard.js), the page behind it blurred, with the
 * one thing that is missing and the furthest this system lets us go towards
 * granting it. True when the window took it.
 *
 * Only while the window is actually on screen. A card drawn behind a hidden
 * window is not an ask, so the caller keeps whatever it did before — a
 * notification, usually — for that case.
 */
function permNeeded(kind) {
  if (!appWin || appWin.isDestroyed() || !appWin.isVisible() || appWin.isMinimized()) return false;
  if (appWin.webContents.isLoading()) return false;
  try { appWin.webContents.send("perm-needed", String(kind)); return true; } catch { return false; }
}

let warnedAccessibility = false;
function notifyAccessibility() {
  // The window is up: its card says it, with the button that opens the page.
  if (permNeeded("ax")) return;
  if (warnedAccessibility) return;
  warnedAccessibility = true;
  new Notification({
    title: txt("desktop.notify.accessibilityTitle", "X0 Bot needs Accessibility"),
    body: txt("desktop.notify.accessibilityBody",
      "Text was copied. To auto-paste, enable X0 Bot under System Settings → Privacy & Security → Accessibility."),
  }).show();
}

// ---- Ask: point at it, explain it, do small things (ask.js) --------------------
// Tap Alt twice and ask about the app in front. The guide (guide.html) shows
// what it found; the agent (agent.js) reads the screen as text through the
// driver (driver.js) and does what was asked, asking first before anything
// that sends, deletes or pays. Off where there is no driver (Linux) or when
// the server says so.
let ask = null;
// Blip over the text box while a dictation records (ask.js createPeekWatch),
// made with Ask in setupAsk.
let peekWatch = null;
function askKey() { return str("desktop.agent.tapKey", "Alt"); }
function askOn() { return !!ask && bool("desktop.agent.enabled", true) && driver.available(); }

/** A request to the server with the account's token, renewed once on a 401,
 *  answered as the Response itself (the guide's voice is audio, not JSON). */
async function authorizedFetch(p, init) {
  if (tokenStale()) await refreshSession();
  const send = () => {
    const headers = Object.assign({}, (init && init.headers) || {});
    const tok = tokenNow();
    if (tok) headers.Authorization = "Bearer " + tok;
    return fetch(cfg.baseUrl + p, Object.assign({}, init || {}, { headers }));
  };
  let res = await send();
  if (res.status === 401 && authSession && authSession.refresh_token) {
    const before = tokenNow();
    await forceRenewal();
    if (signedIn() && tokenNow() !== before) res = await send();
  }
  return res;
}

/** "Look at the screen when it's needed", for every app: ON by default. Only
 *  an explicit false (the tray's "Ask again for all of them", or the setup
 *  card's Turn off) is off; absent, or anything else kept, is on. */
function picturesForAll() { return localState.askPicturesAlwaysAll !== false; }
/** The apps said "Always" to on the picture card (ask.js permit). */
function picturesAllowed() {
  return Array.isArray(localState.askPicturesAlways) ? localState.askPicturesAlways.filter((a) => typeof a === "string") : [];
}
/** Asked again before a picture of `app` is sent, or of any app: of any
 *  app, pictures for every app are turned off too (false, kept: the default
 *  is on), and the setup card is told. */
function forgetPictures(app) {
  localState.askPicturesAlways = app == null ? [] : picturesAllowed().filter((a) => a.toLowerCase() !== String(app).toLowerCase());
  const every = app == null && picturesForAll();
  if (every) localState.askPicturesAlwaysAll = false;
  saveLocalState();
  refreshTray();
  if (every) askSetup.push();
}

// ASK'S "THIS COMPUTER" (localfiles.js): the person's own files, found, sorted,
// moved and so on here, only inside the usual folders (Downloads, Desktop and
// Documents, plus Pictures, Videos and Music, where the system keeps them). There is no setting for them: nothing is asked before Ask may
// work there, it is said in the privacy policy (x0bot.com/privacy section 10).
// The kinds of change they said yes to once are kept here, on this computer.
/**
 * OPENED, AND IN FRONT. A page opened in the browser or a document opened in its app came up behind the app they were
 * in, or only flashed in the taskbar, on Windows: the system lets only the program with the user's last input put a
 * window in front, and that was not us. So on Windows the app windows are noted first, and after the opening the
 * helper brings the new one (or the one answering to `hint`: "browser", a file's name) forward (uia-agent.ps1
 * TzBringForward). Elsewhere, and if the helper cannot, it is only opened, as before.
 */
async function openInFront(open, hint) {
  const d = process.platform === "win32" ? driver : null;
  let before = null;
  if (d && typeof d.windows === "function" && typeof d.front === "function" && bool("desktop.agent.bringToFront", true)) {
    try { const w = await d.windows(); before = w && w.ok && Array.isArray(w.windows) ? w.windows : null; } catch { before = null; }
  }
  const r = await open();
  if (before) void Promise.resolve(d.front(before, hint, num("desktop.agent.frontWaitMs", 4000))).catch(() => {});
  return r;
}

/** The computer itself, for Ask: shut down, lock, volume, a screenshot (src/agent/system.js). */
const computer = createSystem({
  execFile, log: (m) => console.log(m),
  // A shutdown they set for later is about to be done: a notice, and a click on it stops it.
  warn: (act, ms, stop) => {
    if (!Notification.isSupported()) return;
    const what = { shutdown: "Shutting down", restart: "Restarting", signout: "Signing out", hibernate: "Hibernating" }[act] || "Going";
    const n = new Notification({ title: `${what} in ${Math.round(ms / 1000)} seconds`, body: txt("desktop.system.stopNote", "Click here to stop it.") });
    n.on("click", stop);
    n.show();
  },
  // The whole of the screen the pointer is on, in full size: a file in Pictures, and on the clipboard to paste.
  screenshot: async () => {
    const at = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const size = { width: Math.round(at.size.width * at.scaleFactor), height: Math.round(at.size.height * at.scaleFactor) };
    const all = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
    const src = all.find((x) => String(x.display_id) === String(at.id)) || all[0];
    if (!src || src.thumbnail.isEmpty()) return "";
    const d = new Date(), two = (n) => String(n).padStart(2, "0");
    const name = `Screenshot ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.png`;
    const dir = path.join(app.getPath("pictures"), "Screenshots");
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, name), src.thumbnail.toPNG());
    await clip.writeImage(src.thumbnail);
    return name;
  },
});
const localFiles = createLocalFiles({
  shell, userData: app.getPath("userData"), home: app.getPath("home"),
  // A file opened from here comes to the front in its app (openInFront), by its name in the window's title.
  inFront: (open, name) => openInFront(open, name),
  // This program and where it lives are never touched, wherever it was put (a Downloads folder, say).
  protect: [process.execPath, path.dirname(process.execPath), typeof app.getAppPath === "function" ? app.getAppPath() : ""],
  // The usual folders, always (null): no list of the person's own is kept any more.
  roots: () => null,
  // Where the system really keeps them: a Windows Desktop or Documents moved into OneDrive, a Mac's in iCloud Drive.
  // Pictures, Videos and Music too while desktop.files.moreFolders is on (the server's switch).
  more: () => !EDITION.macStore && bool("desktop.files.moreFolders", true),
  // The rest of the home folder and the other drives, never their system or app parts (desktop.files.everywhere).
  // Never in the Mac App Store's copy, whose sandbox reaches Downloads and nothing else by path (edition.js).
  everywhere: () => EDITION.filesEverywhere && bool("desktop.files.everywhere", true),
  usual: () => (EDITION.usualFolders || ["downloads", "desktop", "documents", ...(bool("desktop.files.moreFolders", true) ? ["pictures", "videos", "music"] : [])]).map((n) => { try { return app.getPath(n); } catch { return ""; } }).filter(Boolean),
  // Its refusals' words: the server's labels (desktop.files.*), today's as the fallback.
  txt,
});
function deviceKinds() {
  return Array.isArray(localState.askDeviceOk) ? localState.askDeviceOk.filter((k) => typeof k === "string") : [];
}

// The Mac's Screen Recording page in System Settings, for Ask's card when a
// look was refused for want of it (run/text.js TEXT.needScreen). A fixed
// address: the card's button opens this and nothing else.
const SCREEN_RECORDING_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
/**
 * ASK macOS FOR THE SCREEN, which is the system's own dialog and the whole of
 * the ask the first time: "X0 Bot would like to record this computer's
 * screen", over whatever app is in front. It is asking for the window list
 * that does it — the helper never asks (tzax.swift) — and the same asking is
 * what puts Tailzu in the settings page's list, so there is a switch there to
 * turn on afterwards.
 */
function promptScreenRecording() {
  try { desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } }).catch(() => {}); } catch { /* nothing else to try */ }
}
function openScreenRecordingSettings() {
  promptScreenRecording();
  shell.openExternal(SCREEN_RECORDING_SETTINGS).catch(() => {});
}

// ASK'S ONE-TIME SETUP CARD, in the app window ("Let Ask see what you see.",
// ask.js createAskSetup): its three rows' states, read on this computer, and
// its buttons. Each button opens one fixed page, the same way the note's and
// the guide's do, and the window can open nothing else with them.
const ACCESSIBILITY_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
// The microphone and camera pages, for the two systems that keep such a
// switch. A Mac shows its own prompt the first time, and never again once it
// has been told no; Windows has no prompt for an app to show at all. So when
// opening one of these is the only way left, the window asks for it by name
// and the address is fixed here, as every other settings page is.
const MEDIA_SETTINGS = {
  darwin: { microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone", camera: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera" },
  win32: { microphone: "ms-settings:privacy-microphone", camera: "ms-settings:privacy-webcam" },
};
function openMediaSettings(what) {
  const page = (MEDIA_SETTINGS[process.platform] || {})[what];
  if (!page) return false;
  shell.openExternal(page).catch(() => {});
  return true;
}
const askSetup = createAskSetup({
  ipcMain, fromApp, platform: process.platform, systemPreferences,
  knobs: { str },
  localState,
  // The tray lists what goes without asking, the yes for every app among it.
  saveLocalState: () => { saveLocalState(); refreshTray(); },
  screenDenied: () => !!ask && ask.screenDenied(),
  openAccessibility: () => { shell.openExternal(ACCESSIBILITY_SETTINGS).catch(() => {}); },
  // The guide's own path: macOS is asked for the window list once, so
  // Tailzu is in the page's list to be switched on, and the page opens.
  openScreenRecording: openScreenRecordingSettings,
  // The first press is the system's own dialog, with nowhere to go.
  promptScreenRecording,
  openMediaSettings,
  // Through quit, not exit: a note being taken is finished on the server
  // (before-quit), and the helpers are stopped (will-quit), as on any quit.
  relaunch: () => { relaunchAsked = true; app.relaunch(); app.quit(); },
  send: (state) => {
    if (appWin && !appWin.isDestroyed() && !appWin.webContents.isLoading()) appWin.webContents.send("ask-setup", state);
  },
});

/** The names it answers to: the server's (its own and the guide's), and theirs for it. */
function wakeNames() {
  const own = list("desktop.router.names", ["X0", "Blip", "Tailzu"]).filter((n) => typeof n === "string" && n.trim());
  return (own.length ? own : ["X0", "Blip", "Tailzu"]).concat(accountNickname ? [accountNickname] : []);
}

/** What the recorder is started with for a question or a talk turn (its "ask" mode). */
function recorderStart(sid) {
  return { baseUrl: cfg.baseUrl, token: tokenNow(), language: cfg.language, session: sid, strings: SHELL.notify, knobs: knobsPayload() };
}

// A few seconds of the window in front, for a question about a video playing in it (agent/watch/clipper.js): a hidden window
// of its own records it, with the computer's sound where it can be heard, never the microphone. Made with Ask, once.
let clipper = null;

function setupAsk() {
  if (ask) return;
  clipper = clipper || createClipper({
    BrowserWindow, ipcMain, desktopCapturer, webPrefs, hardenWindow, spawn,
    tapPath: () => (fs.existsSync(audiotapPath()) ? audiotapPath() : null),
    // A note being taken has the computer's sound (its own helper): the clip is frames only then.
    notesBusy: () => !!notes,
    knob: (name, fallback) => (typeof fallback === "number" ? num(name, fallback) : typeof fallback === "boolean" ? bool(name, fallback) : str(name, fallback)),
    log: (line) => console.log("[ask]", line),
  });
  ask = createAsk({
    BrowserWindow, screen, ipcMain, knobs: { num, bool, str, txt, list },
    // Something moving: a clip of the window in front (clipper above).
    recordClip: (o) => clipper.record(o),
    /**
     * THEIR PART, MOVED TO X0 BOT'S OWN BROWSER — the way the phone signs a site in (docs/sites.md). A sign-in handover
     * offers it, and this opens the app at that panel: a real page in our browser, signed in once and kept, so what is
     * typed goes to the site itself and never through us. The site is read off the window in front; without one the
     * It opens the SITES LIST, not a panel at a guessed address: the window knows the site in front only by its display
     * name ("Swiggy"), never its domain, and `https://Swiggy/` is not a page. The list's own Sign in button carries the
     * real address, so the person picks the site there and lands in our browser at the right place.
     */
    openPanel: () => { openAppWindow({ screenId: "bots.sites", params: {} }); },
    // The guide's window is raised under the pill, not over it (raiseGuide).
    webPrefs, hardenWindow, raisePill: raiseGuide, setBoundsExactly,
    // The card takes clicks: the pill, whose window lies over the card's foot, lets them through meanwhile.
    cardTakesClicks: (on) => {
      if (!on || !pillWin || pillWin.isDestroyed()) return;
      pillWin.setIgnoreMouseEvents(true, { forward: true });
      try { pillWin.webContents.send("pill", { unhover: true }); } catch { /* not loaded yet */ }
    },
    // The card's page: the server's UI bundle when there is one to use, the one built in otherwise (uiBundle.js).
    loadPage: (w, page, opts) => uiBundle().load(w, page, opts),
    // The question's card grows out of the pill, and the pill follows its
    // phases (pillAsk).
    pillAsk,
    // The card opened under a question that has the pill (ask.js openCard): the pill comes back under Blip.
    pillBare: (bare) => { if (pillState === "ask") { pillData = Object.assign({}, pillData, { bare: !!bare }); pillSend({ askBare: !!bare }); } },
    // A conversation's mute key (desktop.agent.muteHotkey), held only while one is up.
    globalShortcut,
    driver,
    // One microphone: a question opening it stops the bot on X0's screen listening.
    sendToRecorder: (channel, payload) => {
      if (channel === "start-recording") winVoice.end("dictation");
      sendToRecorder(channel, payload);
    },
    createRecorderWindow,
    recorderReady: () => !!recorderWin && !recorderWin.isDestroyed(),
    // Questions take their ids from the same count as dictations, so the
    // recorder never mistakes one for the other's late answer.
    nextSession: () => ++sessionSeq,
    recorderStart,
    frontInfo: () => frontApp.frontInfo(),
    // A dictation recording keeps the microphone; a question waits its turn.
    dictating: () => recording,
    // The names it answers to: its own, Blip, and theirs for it.
    names: () => wakeNames(),
    // A question "hey Blip" opened: its words without the call, and that it was a real one (the brake, wake.js).
    dropCall: (text) => wakeListener.dropCall(text),
    calledAndAsked: () => { wake.used(); },
    // The one key as bound ("Fn"): what its cards tell the person to press.
    oneKey: () => oneKeyBound,
    // The card's button when the Mac has not let Tailzu see the screen; none
    // elsewhere (a look on Windows needs no permission).
    screenSettings: process.platform === "darwin" ? openScreenRecordingSettings : null,
    // The language dictation uses, so a question is heard in it too.
    language: () => cfg.language,
    requireAccount,
    baseUrl: () => cfg.baseUrl,
    token: async (renew) => {
      if (renew && authSession) authSession.expires_at = 0;
      if (renew || tokenStale()) await refreshSession();
      return tokenNow();
    },
    authorizedFetch,
    // The same one-at-a-time paste dictation uses; resolved once it is in.
    paste: (text) => { paste(text); return pasting; },
    // The server's hand-off: ask.js has already checked that this is a link
    // run/openLink.js safeOpenUrl allows (an email, a message, a search or a route)
    // and nothing else.
    // In the browser, and the browser in front (openInFront): a page that opened behind the app they were in was a
    // page they never saw.
    openExternal: (url) => openInFront(() => shell.openExternal(url).then(() => true, () => false), "browser"),
    // A question's picture is cropped here, from the window the driver
    // captured at Alt twice, before anything of it leaves (ask.js crop).
    nativeImage,
    // The apps whose pictures may go without the card asking each time:
    // "Always for <app>" on it. This computer's own choice, kept with the
    // rest of what it remembers about itself, never sent anywhere, and taken
    // back from the tray (forgetPictures).
    picturesAlways: picturesAllowed,
    // "Look at the screen when it's needed", for every app: ON by default,
    // kept beside that list (askPicturesAlwaysAll; absent is on, only false is
    // off). Turned off from the tray ("Ask again for all of them") or the
    // setup card; back to the default at sign-out, like the list.
    picturesAlwaysAll: picturesForAll,
    // Answers read, not heard: the card's speaker button, remembered here (ask.js toggleVoice).
    voiceOff: () => localState.askVoiceOff === true,
    setVoiceOff: (off) => { localState.askVoiceOff = off === true; saveLocalState(); },
    // The card's text size, as they last asked for it ("make it bigger"): ask.js keeps it to its own ladder.
    textScale: () => (typeof localState.askTextScale === "number" ? localState.askTextScale : 1),
    setTextScale: (v) => { localState.askTextScale = Number(v) || 1; saveLocalState(); },
    // A look's word on Screen Recording changed: the setup card is told, so
    // it can offer the restart a granted permission still needs — and when the
    // look was refused for want of it, the window's own card asks for it where
    // the person just missed it.
    lookPermission: (denied) => { askSetup.push(); if (denied === true) permNeeded("see"); },
    // The pill's Blip is the one that peeks over the text box: where he starts from, and the pill told he is away.
    pillBlip: pillBlipAt,
    page: (o) => pageRead.readPage(pageRead.pageDeps({ driver, dictating: () => recording }), o),
    // A note from Ask's pages to another of ours (ask.js guide:note): routed, read by nobody here.
    note: (from, to, data) => routeNote(from, to, data),
    // Ask at work (shown, its state, hidden), for the surfaces.
    diag: askLog,
    event: (name, data) => {
      // A question up is a use: Blip does not walk off to rest at the edge in the middle of it, whether or not Ask's own
      // window has taken him from the pill yet; its end starts the clock to the edge again.
      if (name === "ask" && data && typeof data.shown === "boolean" && data.shown !== askUp) {
        askUp = data.shown;
        if (!askUp) restSince = Date.now();
        updateRest();
      }
      appEvent(name, data);
    },
    blipAway: (away, o) => {
      // Ask's own window has him for as long as its question lasts: he does not go and rest at the edge meanwhile.
      const was = askHoldsBlip;
      askHoldsBlip = !!(away && o && o.held);
      blipOut = !!away;
      // Handed back: a question was a use, and the clock to the edge starts again from its end.
      if (was && !askHoldsBlip) restSince = Date.now();
      pillSend({ blipAway: !!away, blipHeld: askHoldsBlip });
      updateRest();
    },
    system: computer,
    // The TV at home (tv/tv.js), once one has let this computer in.
    tv: { enabled: () => !!tv && tv.enabled(), has: () => !!tv && tv.has(), can: (act) => !!tv && tv.can(act), run: (act, v) => tv.run(act, v) },
    // A window that is a phone's screen (phone/phone.js): worked by looking, from the first step.
    shows: (title) => !!phone && phone.shows(title),
    // The person's own files (localfiles.js): planned here, shown on a card,
    // done here. A kind of change they approved once is not asked again.
    device: {
      enabled: askOn,
      plan: (tool, args) => localFiles.plan(tool, args),
      remembered: (tool) => deviceKinds().includes(tool),
      remember: (tool) => {
        if (localFiles.riskOf(tool) !== "write" || deviceKinds().includes(tool)) return;
        localState.askDeviceOk = deviceKinds().concat(tool).slice(-20);
        saveLocalState();
      },
    },
    allowPicturesAlways: (name) => {
      const list = picturesAllowed();
      const key = String(name || "").trim().slice(0, 60);
      if (!key || list.some((a) => a.toLowerCase() === key.toLowerCase())) return;
      // Kept short: past a hundred apps, the ones said yes to longest ago go.
      localState.askPicturesAlways = list.concat(key).slice(-100);
      saveLocalState();
      refreshTray();
    },
  });
  // Where the cursor is while a dictation records, for Blip to peek over the
  // text box: asked of Ask's helper only while it is already running, of the
  // dictation's own app, never of a sensitive app (nor a private window, with them off), and
  // every failure silent (createPeekWatch).
  peekWatch = createPeekWatch({
    driver, ask, knobs: { num },
    on: () => askOn() && bool("desktop.dictation.peek", true),
    labelOf: frontApp.label,
    sensitive: frontApp.looksSensitive,
  });
  if (askOn()) driver.start();
}
// A talk turn is recorded as a question is: talk.js takes its own sessions first.
// The window's own voice takes its sessions before either.
ipcMain.on("ask-audio", (e, p) => { if (isFrom(e, recorderWin) && !winVoice.audioIn(p) && !talk.audioIn(p) && ask) ask.audioIn(p); });
// A question "hey Blip" opened: what was said before the recorder's own microphone did (dictation/wake).
ipcMain.handle("ask-head", (e, p) => (isFrom(e, recorderWin) && p && Number.isFinite(p.until) ? wakeListener.tail(p.until) : null));
ipcMain.on("ask-pause", (e, p) => { if (isFrom(e, recorderWin) && !winVoice.paused(p) && !talk.paused(p) && ask) ask.paused(p); });
// The live stream's final text for a question, after (or before) its clip.
ipcMain.on("ask-text", (e, p) => { if (isFrom(e, recorderWin) && !winVoice.textIn(p) && !talk.textIn(p) && ask) ask.textIn(p); });

// ---- Where the one key's words go (routing.js, router.js) ---------------------------
// A text box in focus: typed as they come, as dictation always was. "Tailzu,
// …", a question with no text box in front, "take notes", a task for a bot:
// held until the key comes up, then handed to Ask, to notes or to the bot
// (the backend's own pick, as "Ask any bot"), with the pill saying where they
// went and one tap to have them typed instead. On wherever the one key is
// (a Mac, Windows), the chord standing in for it included; off on Linux.
const withinMs = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);
/** The setup card's state, as the brain reads it: read, see, pictures. */
function grantsNow() {
  try { const st = askSetup.state(); return { read: st.read, see: st.see, pictures: st.pictures }; } catch { return undefined; }
}

/**
 * ASKED AT THE TURN THAT NEEDS IT. The setup card is answered once; what it
 * has not allowed and this ask needs ("read": using the apps, "see": the
 * screen) is asked for now: the Mac's own page for it opens, the pill says
 * why, and the ask waits (desktop.route.grantWaitMs) until it is on. Given
 * already, or a system with no such permission: nothing is asked. True once
 * they are all on; false when the wait ran out (Ask then does what it can).
 */
async function needGrant(missing) {
  const want = (Array.isArray(missing) ? missing : []).filter((g) => g === "read" || g === "see");
  const off = () => { const g = grantsNow() || {}; return want.filter((k) => g[k] !== "on" && g[k] !== "na"); };
  let left = off();
  if (!left.length) return true;
  const first = left[0];
  pill("routed", { label: first === "read"
    ? txt("desktop.route.needRead", "Your turn: let X0 use your apps")
    : txt("desktop.route.needSee", "Your turn: let X0 see your screen"), alt: "", kind: "yourTurn" });
  try { askSetup.act({ kind: first === "read" ? "openAccessibility" : "openScreenRecording" }); } catch { /* the card in the app still asks */ }
  askSetup.push();
  const until = Date.now() + Math.max(5000, num("desktop.route.grantWaitMs", 90000));
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    left = off();
    if (!left.length) { askSetup.push(); return true; }
  }
  return false;
}

/** A routine, saved from what was said: the server's draft, then the routine. */
async function saveRoutine(goal) {
  const tz = -new Date().getTimezoneOffset();
  const dr = await apiJson("/v1/routines/draft", { method: "POST", body: JSON.stringify({ message: String(goal).slice(0, 2000), tz }) });
  if (!dr || !dr.draft || !dr.draft.token) return null;
  const made = await apiJson("/v1/routines", { method: "POST", body: JSON.stringify({ token: dr.draft.token, tz }) });
  return made && made.routine ? { text: [made.routine.task, made.routine.when].filter(Boolean).join(" · ") || txt("desktop.route.routineSaved", "Routine saved") } : null;
}
/** Meeting notes started (true) or stopped (false). */
function notesTo(start) {
  if (start && !notes) void startNotes();
  else if (!start && notes && notes.state === "recording") stopNotes();
}
/**
 * The last asks a bot answered from this computer ({ said, by, answer, at }, three at most, none older than six hours): sent with
 * the next one, so "and tomorrow?" goes back to the bot that just answered and is read as the follow-up it is.
 */
const botTalk = [];
const BOT_TALK_MS = 6 * 3600 * 1000;
function botRecent() {
  const now = Date.now();
  while (botTalk.length && now - botTalk[0].at > BOT_TALK_MS) botTalk.shift();
  return botTalk.map((t) => ({ said: t.said, by: t.by, answer: t.answer }));
}
function keepBotTalk(said, by, answer) {
  botTalk.push({ said: String(said).slice(0, 400), by, answer: String(answer || "").slice(0, 300), at: Date.now() });
  while (botTalk.length > 3) botTalk.shift();
}
/** Which bot answers (the backend's pick, "Ask any bot"'s), told the one named. */
function whichBot(message, slug) {
  const recent = botRecent();
  return withinMs(apiJson("/v1/shell/route", {
    method: "POST", body: JSON.stringify(Object.assign({ message: String(message).slice(0, 2000) }, slug ? { bot: slug } : {}, recent.length ? { recent } : {})),
  }), num("desktop.route.whichMs", 4000));
}
/** A task for a bot → { name, text, needs } or null. */
function sendBot(message, slug) {
  const recent = botRecent();
  return apiJson("/v1/shell/ask", {
    method: "POST", body: JSON.stringify(Object.assign({ message: String(message).slice(0, 2000), bot: slug, device: "desktop", mode: "voice" }, recent.length ? { recent } : {})),
  }).then((j) => {
    if (!j || !j.shell) return null;
    const r = { name: (j.shell.bot && j.shell.bot.name) || "", text: String(j.shell.text || ""), needs: Number(j.shell.needs) || 0 };
    keepBotTalk(message, (j.shell.bot && j.shell.bot.slug) || slug, r.text);
    return r;
  });
}
/** The bot's answer, said; a click opens it among the rest (Activity), or the page it names ("add this": the Plan page, or its card). */
function botAnswered(r) {
  notify(r.text
    ? txt("desktop.route.botAnswer", "{bot}: {text}", { bot: r.name, text: r.text.length > 180 ? r.text.slice(0, 179) + "…" : r.text })
    : txt("desktop.route.botOnIt", "{bot} is on it.", { bot: r.name }), () => openAppWindow(r.open || (bool("bots.app", false) ? "bots.activities" : undefined)));
}

/**
 * "ADD THIS" (addThis.js): words that point at the screen, going to Nudj, carry what they point at to its one box. The
 * selection comes from the dictation's own field read; else the page in front (the helper's tree, never scrolled for this), else
 * the visible window's text (the same read as the words around a field). Never a sensitive app or a private window: routing.js
 * and pageRead.js both refuse one. Off until the server's box reads it (desktop.plan.addThis).
 */
const addThis = createAddThis({
  on: () => signedIn() && bool("desktop.plan.addThis", false),
  // A private window is never read for this, whatever the server allows elsewhere: adding it to the plan keeps it.
  page: (words) => pageRead.readPage(Object.assign(pageRead.pageDeps({ driver, dictating: () => recording }), {
    front: async () => { const i = await frontApp.frontInfo(); return i && i.private ? Object.assign({}, i, { sensitive: true }) : i; },
  }), { question: String(words || ""), needWhole: false }),
  screen: async () => {
    const info = await frontApp.frontInfo();
    if (!info || info.private || frontApp.offLimits(info)) return "";
    return screenRead.readScreen(info, {
      axChars: Math.min(8000, num("desktop.plan.addThis.chars", 12000)),
      axTimeoutMs: num("desktop.surroundings.timeoutMs", 1400),
      ocr: bool("desktop.ocr.read", true),
      minChars: num("desktop.ocr.minChars", 80),
      maxSide: num("desktop.ocr.maxSide", 1600),
      ocrTimeoutMs: num("desktop.ocr.timeoutMs", 3000),
      cacheMs: num("desktop.ocr.cacheMs", 15000),
    });
  },
  post: (p, body) => apiJson(p, { method: "POST", body: JSON.stringify(body) }),
  act: async (item, action) => {
    await apiJson(str("push.actions.path", "/v1/widgets/act"), { method: "POST", body: JSON.stringify({ item, action, key: actKey() }) });
    return true;
  },
  tz: () => -new Date().getTimezoneOffset(),
  knobs: { num, str },
});

const routing = createRouting({
  on: () => !!cfg.oneKey && bool("desktop.route.enabled", true),
  signals: () => ({ names: wakeNames(), askOn: askOn(), notesOn: !!notes }),
  type: (sid, chunks) => {
    const written = chunks.filter((c) => c && c.text);
    for (const c of written) paste(spaced(sid, c.text, c.join));
    pastedIn.delete(sid);
    if (written.length && appWin && !appWin.isDestroyed()) appWin.webContents.send("app:dictated");
    return pasting;
  },
  undo: undoPastes,
  ask: (message, o) => (ask && askOn() ? ask.askHeard(message, o) : false),
  // THE ONE KEY'S BRAIN (POST /v1/ask/decide): what was meant, in any language.
  // The setup card's state goes with it, so what it needs and has not been
  // given comes back, and is asked for only then (needGrant).
  decide: (i) => apiJson("/v1/ask/decide", {
    method: "POST",
    // tz: the person's offset from UTC in minutes, for the context the server keeps (src/context there).
    body: JSON.stringify(Object.assign({}, i, { words: String(i.words || "").slice(0, 2000), grants: askOn() ? grantsNow() : undefined, tz: -new Date().getTimezoneOffset() })),
  }),
  routine: saveRoutine,
  needGrant: (missing) => needGrant(missing),
  askCancel: () => { if (ask) ask.cancel("route"); },
  notes: notesTo,
  whichBot,
  sendBot,
  botAnswered,
  addThis,
  pill: (state, data) => pill(state, data),
  pillRest: () => { if (!recording && (pillState === "routed" || pillState === "writing" || pillState === "done")) pill("rest"); },
  knobs: { num, bool, txt },
  log: (m) => console.log("[route] " + m),
});

/**
 * Esc: talk mode ends; a dictation under way is thrown away (the pill has no ✕ while Blip is in it), otherwise it
 * stops a question, or what Ask is doing. The key reaches the app too; nothing here can hold it back.
 */
function escPressed() {
  // The bot on X0's screen stops listening first; what he heard of the turn is dropped.
  if (winVoice.active()) { winVoice.end("esc"); return; }
  // Talk mode ends, and what Ask is doing for it stops too; never on the agent's own Esc.
  if (talk.active() && !(ask && ask.ownEsc())) { talk.end("esc"); if (ask) ask.escape(); return; }
  if (recording && bool("desktop.pill.escCancels", true)) { cancelDictation(); return; }
  if (ask) ask.escape();
}

// ---- Talk mode (talk.js) ----------------------------------------------------------
// Two taps of the one key: a conversation with Blip, turn after turn, until a
// tap, Esc, a press on the pill, a long quiet or desktop.talk.maxMs ends it.
// Each turn is recorded as a question is (the recorder's "ask" mode,
// streamed, ended by the first real pause), sent to POST /v1/talk, and said
// through the pill (pill/voice.js). Off until the server turns it on
// (desktop.talk.enabled), once /v1/talk is there.
function talkOn() { return !!cfg.oneKey && bool("desktop.talk.enabled", false); }

/** Two taps: a dictation the first tap started is already thrown away (oneKey.js); a question up gives way. */
function startTalk() {
  if (!talkOn()) return false;
  if (recording) cancelDictation();
  if (ask && (ask.active() || ask.shown())) ask.cancel("talk");
  winVoice.end("dictation");
  return talk.start();
}

/**
 * THE PAGE in front, for a talk turn's `page` ({ outline, text, where, source }): the whole of it, not only what is
 * on screen (src/context/pageRead.js). The turn's words decide whether a page drawn as pixels may be scrolled through.
 * talk.js never asks it for a sensitive app (nor a private window, with them off).
 */
function pageFor(_info, words) {
  return pageRead.readPage(pageRead.pageDeps({ driver, dictating: () => recording }), { question: String(words || "") });
}

// What the pill is saying for talk mode, and what waits for each sentence to be said.
let talkSaid = 0;
const talkSaying = new Map();   // id → done
/** Say it through the pill (made if it is not there, hidden when the pill is off): resolves once said, or
 *  after desktop.talk.voiceWaitMs, so a sentence the pill never reports holds nothing up for good. */
function talkPlay(m) {
  const id = ++talkSaid;
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); talkSaying.delete(id); resolve(); };
    const timer = setTimeout(done, Math.max(1000, num("desktop.talk.voiceWaitMs", 20000)));
    talkSaying.set(id, done);
    const w = createPillWindow();
    const send = () => { if (!w.isDestroyed()) w.webContents.send("pill", { say: Object.assign({ id }, m) }); };
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", send); else send();
  });
}
function talkSpoken(id) { const done = talkSaying.get(Number(id)); if (done) done(); }
function talkHush() {
  pillSend({ hush: true });
  for (const done of [...talkSaying.values()]) done();
}

const talk = createTalk({
  id: () => crypto.randomUUID(),
  nextSession: () => ++sessionSeq,
  // One clip per turn, as a question's: streamed for its words, ended by the first real pause. A watch
  // (desktop.talk.bargeVoice) is only its level: not streamed, and thrown away.
  record: async (sid, o) => {
    if (tokenStale()) await refreshSession();
    if (!recorderWin || recorderWin.isDestroyed()) createRecorderWindow();
    sendToRecorder("start-recording", Object.assign(recorderStart(sid), {
      live: !(o && o.watch), pauseFlush: false, mode: "ask", pauseEndMs: num("desktop.talk.pauseEndMs", 1200),
    }));
  },
  stopRecording: (sid) => sendToRecorder("stop-recording", { session: sid }),
  cancelRecording: (sid) => sendToRecorder("cancel-recording", { session: sid }),
  front: () => {
    const focused = BrowserWindow.getFocusedWindow();
    return focused && focused === appWin ? Promise.resolve({ label: "X0 Bot" }) : frontApp.frontInfo();
  },
  ours: () => { const focused = BrowserWindow.getFocusedWindow(); return !!focused && focused === appWin; },
  field: () => {
    if (!bool("desktop.field.read", true)) return Promise.resolve(null);
    return frontApp.focusedField({ chars: num("desktop.field.chars", 1000), timeoutMs: num("desktop.field.timeoutMs", 1200) })
      .then((f) => (f ? (bool("desktop.field.selection", true) && f.selection ? { selection: f.selection } : {}) : null));
  },
  pageFor,
  grants: () => (askOn() ? grantsNow() : undefined),
  post: (p, body, o) => authorizedFetch(p, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: o && o.signal,
  }),
  voice: (text, o) => voiceOf({ authorizedFetch, num, bool }, text, { locale: (o && o.lang) || "" }),
  play: talkPlay,
  hush: talkHush,
  // Updates while it is already up go straight to the page: several a second while they speak.
  pill: (state, data) => {
    if (pillState !== state) { pill(state, data); return; }
    pillData = data || {};
    if (pillOn()) pillSend(Object.assign({ state }, data || {}));
  },
  pillRest: () => { if (pillState === "talk") pill("rest"); },
  ask: (goal, o) => (ask && askOn() ? ask.askHeard(goal, o) : false),
  askBusy: () => !!ask && (ask.active() || ask.shown()),
  type: (text) => { paste(text); return pasting; },
  routine: saveRoutine,
  notes: notesTo,
  // The bot the server named, or the backend's pick when it named none.
  bot: async (goal, bot) => {
    let slug = bot && bot.slug, name = bot && bot.name;
    if (!slug) {
      const who = await whichBot(goal).catch(() => null);
      if (!who || !who.slug || who.slug === "tailzu") return null;
      slug = who.slug; name = who.name;
    }
    const r = await sendBot(goal, slug);
    return r ? Object.assign({}, r, { name: r.name || name || slug }) : null;
  },
  told: botAnswered,
  requireAccount: () => requireAccount() && requireWords(),
  failed: (p) => {
    const message = String((p && p.message) || "");
    pill("error", { label: pillError(message) });
    notify(fmt("notify.dictationFailed", { message }));
  },
  knobs: { num, bool, txt },
  log: (m) => console.log("[talk] " + m),
});

// ---- The window's own voice (windowVoice.js) ----------------------------------------
// A screen of the app window can hold a bot who listens: a double-click on him, or (with X0 in front) the one key, held
// or tapped twice. His words are recorded as a talk turn is (the recorder's "ask" mode, ended by a pause of about 0.9 s)
// and go to the window on app:voice, which draws them and runs the screen's own action with them. No pill, nothing
// pasted, nothing sent to /v1/talk. The window says after every paint whether its screen takes the one key (app:talkTo:
// it does not while a text field other than the bot's own box has the focus), so with X0 in front and no talkTo the key
// types as it always did, and with X0 not in front the pill works as it always did.
let appTalkTo = null;
ipcMain.on("app:talkTo", (e, v) => {
  if (!fromApp(e)) return;
  appTalkTo = v && typeof v === "object" ? { hold: v.hold === true, chat: v.chat === true } : null;
});
/** The one key goes to the bot on X0's screen: X0 is the window in front, shown, and its screen said `kind` (hold, chat). */
function winVoiceOn(kind) {
  if (!appTalkTo || appTalkTo[kind] !== true || !bool("desktop.window.voice", true)) return false;
  if (!appWin || appWin.isDestroyed() || !appWin.isVisible()) return false;
  return BrowserWindow.getFocusedWindow() === appWin;
}
/** This computer does not let X0 use the microphone (the window then runs the screen's onBlocked). */
function micBlocked() {
  try {
    if (process.platform === "linux" || typeof systemPreferences.getMediaAccessStatus !== "function") return false;
    const s = systemPreferences.getMediaAccessStatus("microphone");
    return s === "denied" || s === "restricted";
  } catch { return false; }
}
const winVoice = createWindowVoice({
  nextSession: () => ++sessionSeq,
  record: async (sid, o) => {
    if (tokenStale()) await refreshSession();
    if (!recorderWin || recorderWin.isDestroyed()) createRecorderWindow();
    sendToRecorder("start-recording", Object.assign(recorderStart(sid), {
      live: true, pauseFlush: false, mode: "ask", pauseEndMs: Number(o && o.pauseEndMs) || num("desktop.window.pauseEndMs", 900),
    }));
  },
  stopRecording: (sid) => sendToRecorder("stop-recording", { session: sid }),
  cancelRecording: (sid) => sendToRecorder("cancel-recording", { session: sid }),
  send: (m) => { if (appWin && !appWin.isDestroyed()) appWin.webContents.send("app:voice", m); },
  requireAccount: () => requireAccount() && requireWords(),
  blocked: micBlocked,
  changed: () => refreshTray(),
  knobs: { num, bool, txt },
  log: (m) => console.log("[window voice] " + m),
});
/** The bot on X0's screen starts listening. One microphone: a dictation, talk mode or a question gives way first, and a
 *  turn of his own the window is still sending is let go (its words are on their way already). */
function startWindowVoice(mode, by, silenceMs) {
  if (winVoice.listening()) return false;
  if (winVoice.active()) winVoice.end("tap");
  if (recording) cancelDictation();
  talk.end("window");
  if (ask && (ask.active() || ask.shown())) ask.cancel("window");
  return winVoice.start(mode, by, { silenceMs });
}
// The window: a double-click on him (start), a tap on him or voiceStop (stop), its action run with a chat's turn
// (again), its own Escape (cancel). A session named that is not the one on is an old one's late word: nothing.
ipcMain.on("app:voice", (e, m) => {
  if (!fromApp(e) || !m || typeof m !== "object") return;
  const cmd = String(m.cmd || ""), session = Number(m.session) || 0;
  const current = !session || session === winVoice.session();
  if (cmd === "start") startWindowVoice(m.mode === "chat" ? "chat" : "once", "click", Number(m.silenceMs) || 0);
  else if (cmd === "stop") { if (current) winVoice.end("tap"); }
  else if (cmd === "cancel") { if (current) winVoice.end("esc"); }
  else if (cmd === "again") { if (current && !winVoice.again(session) && winVoice.phase() === "waiting") winVoice.end("tap"); }
});

// ---- IPC from the recorder window -------------------------------------------
// Clear recording state ONLY when the message belongs to the current session.
// A slow upload from a previous session finishing mid-recording must not flip
// state for the session that's still capturing.
function settleSession(session) {
  if (session !== activeSession) return;
  activeSession = 0;
  recording = false;
  clearTimeout(writingTimer);
  hideOverlay();
  refreshTray();
}

/** What the recognizer heard for a stretch (its raw transcript), for routing. */
function heardIn(p) { return p && typeof p.heard === "string" ? p.heard.slice(0, 4000) : ""; }

/** A message from the recorder, and only from the recorder, with its text as
 *  a trimmed string whatever was sent; null for anything else. A rewrite of
 *  a selection comes with that selection's own edges (`edges`: the
 *  whitespace it started and ended with), put back around it here so a
 *  paragraph selected with its line break keeps it. */
function fromRecorder(e, payload) {
  if (!isFrom(e, recorderWin) || !payload || typeof payload !== "object") return null;
  let text = typeof payload.text === "string" ? payload.text.trim() : "";
  const ws = (s) => (typeof s === "string" && /^\s{0,64}$/.test(s) ? s : "");
  if (text && Array.isArray(payload.edges)) text = ws(payload.edges[0]) + text + ws(payload.edges[1]);
  return Object.assign({}, payload, { text });
}

ipcMain.on("dictation-result", (e, payload) => {
  const p = fromRecorder(e, payload);
  if (!p) return;
  const { session, text: t } = p;
  // Thrown away with the pill's ✕: late or not, none of it is pasted.
  if (cancelled.has(session)) { cancelled.delete(session); return; }
  const current = session === activeSession;
  settleSession(session);
  // WHERE THE WORDS GO (routing.js): typed, as below, or held until now and
  // handed to Ask, notes or a bot, which paste nothing here. "labelled": typed,
  // and the pill says so with the other choice beside it.
  const routed = routing.end(session, { text: t, heard: heardIn(p), join: p.join, offline: p.offline === true }, current);
  if (t && p.offline) saidOffline();
  if (routed === "routed") { if (peekWatch && current) peekWatch.end(session); return; }
  // Paste regardless of session age — late-arriving words are still the
  // user's words and belong at the cursor.
  if (current && routed !== "labelled") pill(t || pillWords ? "done" : "rest", { words: pillWords + (t ? countWords(t) : 0) });
  if (t && appWin && !appWin.isDestroyed()) appWin.webContents.send("app:dictated");
  if (t) paste(spaced(session, t, p.join));
  pastedIn.delete(session);
  // Blip watched them land (peek), and hops once they have: after this paste,
  // and any still before it. Nothing written at all: it just goes.
  if (peekWatch && current) {
    if (t || pillWords) pasting.then(() => peekWatch.done(session));
    else peekWatch.end(session);
  }
});

// A chunk of a session that is still running: paste it and leave the mic open.
// settleSession is deliberately NOT called — that is the entire difference
// between flushing on a pause and stopping on one.
ipcMain.on("dictation-segment", (e, payload) => {
  const p = fromRecorder(e, payload);
  if (!p || cancelled.has(p.session)) return;
  const { session, text: t } = p;
  if (p.failed) {
    notify(fmt("notify.dictationFailed", { message: txt("desktop.notify.segmentLost", "segment lost — still listening") }));
    return;
  }
  // Held (routing.js): "Tailzu, …", a question with no text box: nothing is
  // pasted until the key comes up and the words are routed.
  if (routing.chunk(session, { text: t, heard: heardIn(p), join: p.join, offline: p.offline === true }) === "hold") return;
  if (!t) return;
  paste(spaced(session, t, p.join));
  if (p.offline) saidOffline();
  if (session === activeSession) {
    pillWords += countWords(t);
    pill("flash");
    if (cfg.live) { if (pillOn()) pill("caption", { text: "" }); else overlayText(""); }
    // The caret has moved on: Blip follows once the words are in.
    if (peekWatch) pasting.then(() => peekWatch.pasted(session));
  }
});

// Nobody said anything for a long time. Close the mic rather than leave it
// open on a desk somebody walked away from.
ipcMain.on("dictation-idle", (e, payload) => {
  const p = fromRecorder(e, payload);
  if (p && p.session === activeSession && recording) toggleDictation();
});

ipcMain.on("dictation-error", (e, payload) => {
  const p = fromRecorder(e, payload);
  if (!p) return;
  if (winVoice.error(p)) return;
  if (talk.error(p)) return;
  // A question's failure is said on the guide's card, not as a toast.
  if (ask && ask.error(p)) return;
  const { session, code } = p, message = String(p.message || ""), detail = String(p.detail || "");
  if (cancelled.has(session)) { cancelled.delete(session); return; }
  routing.forget(session);
  // Blip goes at once: there is nothing to watch land.
  if (peekWatch) peekWatch.end(session);
  // `message` is words for the person, and it is all the notification says.
  // What actually went wrong ("NotReadableError: …", "HTTP 500 …") used to be
  // pasted into it; it is logged here instead.
  if (detail) console.warn("[dictation] " + (code ? code + ": " : "") + detail);
  // Known by its code now that the message is a sentence: the stream's own,
  // or the one the recorder reads out of a refused upload.
  const quota = code === "quota_exceeded";
  if (session === activeSession) {
    // An error that ends a session still listening closes the microphone
    // too. The recorder does so itself for every error it knows ends one;
    // this is for any it does not, so the mic is never left open on a
    // session nothing will write.
    if (recording) sendToRecorder("cancel-recording", { session });
    pill("error", { label: pillError(message, quota) });
  }
  settleSession(session);
  // The server could not be reached, and this computer isn't set to write alone: how to be ready for the next time.
  const hint = code === "network" && bool("desktop.offline.allowed", true) && !offlineSwitch()
    ? " " + txt("desktop.offline.hint", "Turn on “Write without internet” in the tray, and I'll write even then.") : "";
  notify(fmt("notify.dictationFailed", { message: message + hint }));
  // The server refused for words: the cached `quota.exceeded` was stale, so
  // ask again, and the next press is answered before the mic opens.
  if (quota) void refreshBoot();
});

// Live partials from the recorder → overlay captions (current session only).
// A question's go to Ask instead, which matches them against the screen while
// they are still being said; they are never captions, and never typed.
ipcMain.on("live-partial", (e, payload) => {
  const p = fromRecorder(e, payload);
  // The window's own voice: its words go to the bot on X0's screen, never to the captions or Ask.
  if (p && winVoice.partial(p)) return;
  if (p && talk.partial(p)) return;
  if (p && ask && ask.partial(p)) return;
  if (!p || p.session !== activeSession) return;
  if (pillOn()) pill("caption", { text: p.text });
  else overlayText(p.text);
});

// ---- App lifecycle -----------------------------------------------------------
// ONE TAILZU, NOT AS MANY AS THE ICON IS CLICKED.
//
// There was no instance lock, and this app has no window. So double-clicking
// the desktop shortcut while it was already in the tray started a SECOND copy
// that drew nothing — and the first symptom of that is not a duplicate, it is
// the hotkey: the second copy asks Windows for the same accelerator, Windows
// says it is taken, and the notification blames "another app". The other app
// was Tailzu.
//
// From the outside both halves look like a broken shortcut: click, nothing
// opens, and a warning about a key that worked yesterday.
//
// Now a second launch hands the click to the copy that is already running, and
// that copy opens the window — which is the only sensible answer to someone
// who just asked for the app and is looking at a desktop.
// The lock was taken at the top, before the sign-in was read (primaryInstance).
if (primaryInstance) {
  // A tulmi:// link opened while the app runs (Windows, Linux) arrives here,
  // in the second launch's arguments.
  app.on("second-instance", (_e, argv) => {
    const said = Array.isArray(argv) ? argv.map(String) : [];
    const link = said.find((a) => /^tulmi:/i.test(a));
    // The computer's own start, come after someone opened the app by hand (Windows takes its time over that list): they have
    // it already, and nobody asked for the window.
    if (!link && said.includes("--hidden")) return;
    try { if (link) openFromLink(link); else openAppWindow(); } catch { /* the tray is still there either way */ }
  });
}

// A MAC HAS NO SECOND COPY TO SAY SO: the app opened while it runs (a click on it in Applications, in Launchpad) is told to the
// one that runs, here. Unheard, a click after a start with the computer opened nothing: Blip was there, and no window came.
app.on("activate", () => {
  if (primaryInstance && app.isReady()) { try { openAppWindow(); } catch { /* the tray is still there */ } }
});

// ---- tulmi:// links (which screen a link may open: links.js) -----------------
let pendingLink = null;
function openFromLink(raw) {
  if (!app.isReady()) { pendingLink = raw; return; }
  openAppWindow(screenFromLink(raw) || undefined);
}
try {
  // Run from source (npm start), the scheme has to name this script as well.
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient("tulmi", process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient("tulmi");
} catch { /* the button then does nothing, as before */ }
// macOS hands a link to the running app (or to the one it starts) here.
app.on("open-url", (e, url) => { e.preventDefault(); openFromLink(url); });
app.whenReady().then(() => {
  // A second copy hands its link to the first (second-instance) and opens nothing itself: a window here would ask for the sign-in.
  if (!primaryInstance) return;
  // A link that started the app: macOS's came before ready, Windows' and Linux's are in its arguments.
  const first = pendingLink || process.argv.find((a) => /^tulmi:/i.test(String(a)));
  pendingLink = null;
  if (first) { try { openAppWindow(screenFromLink(first) || undefined); } catch { /* tray only */ } }
});

/** Started with the computer rather than by a person clicking something. Windows' and Linux's lists say so with --hidden (loginStart.js);
 *  a Mac is asked, and only from the Applications folder unless the person turned it on: macOS gives the login item to
 *  whichever copy looked at it last, and one opened from its disk image would take it along when it goes. */
function startedHidden() {
  if (process.argv.includes("--hidden")) return true;
  if (process.platform !== "darwin") return false;
  try { return (app.isInApplicationsFolder() || cfg.autoStart === true) && app.getLoginItemSettings().wasOpenedAtLogin === true; } catch { return false; }
}

/**
 * DRAGGED TO THE TRASH IS UNINSTALLED.
 *
 * A Mac has no uninstaller: people drag the app to the Trash. A menu-bar app
 * with no window keeps running from there, holding the hotkey, and its login
 * item starts it again at the next login, from the Trash. So it checks that
 * its own executable is still where it was started, and when it is not (or
 * it was started from the Trash), it removes its login item and quits.
 * Windows' uninstaller does the same from build/installer.nsh; the check is
 * harmless there.
 *
 * Not a knob: this has to work on a machine that never reaches the server
 * again.
 */
function watchForUninstall() {
  if (!app.isPackaged) return;
  const exe = process.execPath;
  const gone = () => {
    try { return exe.includes("/.Trash/") || !fs.existsSync(exe); } catch { return false; }
  };
  const check = () => {
    if (!gone()) return false;
    loginStart().gone();
    try { globalShortcut.unregisterAll(); } catch { /* quitting anyway */ }
    app.quit();
    return true;
  };
  if (check()) return true;
  const timer = setInterval(check, 30000);
  timer.unref?.();
  return false;
}

app.whenReady().then(async () => {
  // The second copy is on its way out (app.quit above), but `ready` can still
  // fire for it — and past this line it would build a tray, find its own
  // hotkey "taken by another app", and write a fallback into config.json.
  if (!primaryInstance) return;
  // Already in the Trash (a login item still pointing there): leave quietly.
  if (watchForUninstall()) return;

  // WHO THE NOTIFICATIONS ARE FROM.
  //
  // Windows titles a notification with the app's user-model id, and an
  // Electron app that never sets one is announced as "electron.app.Tailzu" —
  // which reads as a developer's leftover rather than as the product. Packaged
  // builds get this from the installer; saying it here covers the unpackaged
  // run too, and costs nothing when it is already right.
  if (process.platform === "win32") app.setAppUserModelId(LOGIN_NAME);
  const updatedNow = afterUpdateLaunch();
  // THE OTHER WINDOWS COPY (the site's, the Store's) RUNNING ALREADY: one of the two goes, before anything of this one is up,
  // or there would be two Blips and every press of the key pasted twice (oneCopy.js). Not after an update's own restart, which
  // leaves things as they were.
  if (process.platform === "win32" && app.isPackaged && await otherCopy().start(!updatedNow.relaunched)) { leaveNow(); return; }
  // Menu-bar / tray-only app — no dock icon on macOS.
  if (process.platform === "darwin" && app.dock) app.dock.hide();

  // THE WINDOW ANSWERS TO NO KEYS BUT ITS OWN.
  //
  // With no menu set, Electron installs its default one, and every shortcut in
  // it stays live in the app window even with the bar hidden: Ctrl+R reloads
  // the page and drops whatever screen was open, Ctrl+Shift+I opens developer
  // tools on a signed-in session, Ctrl+plus and minus zoom a layout drawn at
  // one size, Ctrl+W closes the window, F11 goes full screen — and Alt, one of
  // the two double-tap keys, shows and hides a File/Edit/View bar every time
  // it is tapped. None of that is this app.
  //
  // macOS keeps two things: the app menu, for ⌘Q, and an Edit menu — copy and
  // paste into a text field go through the menu there, and without it an email
  // address cannot be pasted into the sign-in box. Windows and Linux edit text
  // natively and need neither.
  //
  // TAILZU_DEVTOOLS=1 keeps Electron's menu, for whoever is building this.
  if (process.env.TAILZU_DEVTOOLS !== "1") {
    Menu.setApplicationMenu(process.platform === "darwin"
      ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }])
      : null);
  }

  // The microphone, auto-granted, to the two pages that record — the hidden
  // recorder and the app window (its Train tab has a mic of its own) — and
  // the camera to the app window alone, where a call is (docs/rooms.md).
  // Nothing to anyone else: not to the pill or the captions, and never to
  // remote content loaded by mistake.
  //
  // THE CAMERA USED TO BE REFUSED HERE, to everyone, which was right while
  // nothing in the app had one. A call does now, and this said no before the
  // computer was ever asked — so the camera button in a call could not have
  // worked on any system, however the person answered. Only the app window
  // may ask, and only for a camera: a window asking to record the screen
  // comes through a different permission, which is still nobody's.
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
    const types = (details && details.mediaTypes) || [];
    const audioOnly = types.length > 0 && types.every((m) => m === "audio");
    const fromNotesWin = !!notesWin && !notesWin.isDestroyed() && notesWin.webContents === wc;
    const fromApp = !!appWin && !appWin.isDestroyed() && appWin.webContents === wc;
    const records = fromApp || (!!recorderWin && !recorderWin.isDestroyed() && recorderWin.webContents === wc) || fromNotesWin;
    // Ask's clip window may capture the window in front, and the computer's
    // sound with it, while a clip it was asked for is being recorded, and
    // never otherwise (agent/watch/clipper.js). Electron 45 asks for it by
    // its own name, "display-capture"; Electron 31 asked for "media" and
    // named no types ([]), so this one is not held to there being some.
    const capture = permission === "display-capture" || (permission === "media" && types.length === 0);
    const clipping = !!clipper && clipper.owns(wc) && clipper.recording() && types.every((m) => m === "audio" || m === "video");
    // The note-taker's capture of the computer's sound on Windows asks for the
    // screen's video too; it drops it at once. Only that window, only then.
    const notesDesktop = fromNotesWin && process.platform === "win32" && notes && notes.system === "desktop";
    if (capture) { done(!!(clipping || (notesDesktop && permission === "display-capture"))); return; }
    done(permission === "media" && (clipping || (audioOnly && records) || notesDesktop || (fromApp && types.every((m) => m === "audio" || m === "video"))));
  });

  // One launch, counted once — here, where only the copy that holds the lock
  // gets to, and before anything reports it.
  localState.launchCount = (Number(localState.launchCount) || 0) + 1;
  saveLocalState();

  // The UI bundle's scheme, before the pill, the card or the resting Blip is made: a window made before it would
  // only ever have the built-in page.
  uiBundle().serve(protocol);
  setupSurfaces();
  createRecorderWindow();
  // The Windows helper that names the app in front starts now, so the first
  // press does not wait for PowerShell to load.
  frontApp.warmUp();
  setupAsk();
  if (pillOn()) createPillWindow();
  // The clock to the edge starts now. It was only ever started by a change of the pill's state, and the pill is born
  // at rest without one, so with no dictation he strolled the bottom of the screen for the whole run, never resting.
  updateRest();
  // The pill follows the screens, and is raised again after sleep and on
  // unlock (see replaceFloating).
  screen.on("display-added", replaceFloating);
  screen.on("display-removed", replaceFloating);
  screen.on("display-metrics-changed", replaceFloating);
  for (const ev of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(ev, () => { if (surfaces) surfaces.displaysChanged(); });
  powerMonitor.on("resume", replaceFloating);
  powerMonitor.on("unlock-screen", replaceFloating);
  // BLIP ON THE SCREEN AFTER THE COMPUTER STARTS. Started by Windows at login, the app comes up while Windows is still putting
  // its taskbar and screens together: Blip, placed then, was under the taskbar or nowhere to be seen until the app was opened.
  // So he is placed again as it settles (desktop.pill.settleMs: after these many ms), and then, for the rest of the run, looked
  // at now and then (desktop.pill.sightEveryMs) and put back if he is not where he should be.
  const hidden = startedHidden();
  startLog(hidden ? "started with the computer" : "opened");
  if (hidden) {
    for (const ms of String(str("desktop.pill.settleMs", "3000,10000,30000,90000")).split(",").map(Number).filter((n) => n > 0).slice(0, 8)) {
      setTimeout(replaceFloating, ms);
    }
  }
  setTimeout(() => startLog("Blip: " + blipSeen()), 15000);
  const sightEvery = num("desktop.pill.sightEveryMs", 30000);
  if (sightEvery > 0) setInterval(keepBlipInSight, Math.max(5000, sightEvery));

  setupPhone();
  setupTv();
  tray = new Tray(trayIcon());
  refreshTray();
  // Tailzu Code on this computer: on by default, online for Xode while signed in, unless the person turned it off (the tray, or its window).
  setupRunner();
  // The server's notifications on this computer, once the server says it sends them.
  setupNotices();

  // ASK THE SERVER NOW, window or no window. A login-item start never opens
  // one, and it is the launch that most needs the server's current answer —
  // it may run for days. The cache already answered for the moments before
  // this lands, and the timer keeps asking after it.
  powerMonitor.on("shutdown", () => { systemEnding = true; });   // macOS, Linux
  // The first launch after a silent update: one quiet notice, and the window
  // only if it was up (silentUpdate.js).
  if (updatedNow.updated && bool("desktop.update.notice", true)) {
    try { notify(txt("desktop.notify.updated", "Updated to {version}.", { version: updatedNow.updated }), null, { silent: true }); } catch { /* best effort */ }
  }
  const heard = refreshBoot();
  void heard.then(scheduleBootRefresh);
  // INTO THE COMPUTER'S LIST OF WHAT TO START, once, unless they said no (loginStart.js): after the server's first answer, which
  // has a say in it for someone who never did, or without it when that is slow to come.
  void Promise.race([heard, new Promise((r) => setTimeout(r, 15000))]).then(() => loginStart().atStart());
  scheduleLatestCheck();
  try { checkForUpdate(); } catch { /* a notice the OS refuses is not a failed launch */ }

  // THE WINDOW OPENS BEFORE ANYTHING THAT CAN FAIL.
  //
  // This used to be the last line of the ready handler, after the hotkey
  // registration, a notification and a login-item write. Any of those throwing
  // rejects the promise and the line never runs — leaving a tray icon and no
  // window, which is indistinguishable from an app that failed to start and is
  // precisely how it keeps being reported.
  //
  // A launch is someone asking to see the app. That should not be contingent
  // on whether a hotkey was available or whether Windows felt like accepting a
  // notification.
  //
  // A login start still opens nothing — nobody asked for it then; that is what
  // the --hidden argument is for.
  if (updatedNow.open || (!hidden && !updatedNow.hidden)) {
    try { openAppWindow(); } catch { /* the tray is still a way in */ }
  }

  if (configError) {
    try {
      new Notification({ title: txt("desktop.notify.configTitle", "X0 Bot — config problem"), body: configError }).show();
    } catch { /* a notification the OS refuses must not take the app down */ }
  }

  // THE ONE KEY binds itself (setupKeyHook): no chord, no notes chord, no
  // Ask pair. Without it (Linux, or turned off), the chords as they were.
  if (!cfg.oneKey) bindHotkeys({ notes: true });
  // And the keys the person chose for notes and for Ask, with the one key or without it.
  bindChosenKeys();
  refreshTray();

  setupKeyHook();

  // Come up already knowing who is signed in and what tone they chose, so the
  // first thing in the menu is right before the window has ever been opened.
  void refreshAccountTone();
  // Keep the access token ahead of the hotkey. Renewing on a timer means
  // tokenNow() is valid when a key is pressed; renewing on demand would spend
  // a network round-trip out of the start of someone's sentence.
  const keepFresh = setInterval(() => { keepSaved(); void refreshSession(); void resumeIfSignedOut(); if (authSession) void keeper.ensure(authSession); }, num("desktop.auth.keepFreshMs", 600000));
  // Signed in already: the key is made now if this computer has none yet (an app updated from a build without keys).
  if (authSession) void keeper.ensure(authSession);
  void resumeIfSignedOut();
  try { powerMonitor.on("resume", () => { void resumeIfSignedOut(); }); } catch { /* an event this platform lacks */ }
  app.on("will-quit", () => { clearInterval(keepFresh); clearTimeout(bootTimer); clearTimeout(latestTimer); frontApp.shutDown(); });
});

// ===================================================================== "hey X0"

/**
 * THE WAKE WORD'S DECISION, WIRED TO WHAT THIS COMPUTER IS DOING.
 *
 * The policy is `src/dictation/wake/wake.js` and is tested on its own. This is the part that knows the machine: it
 * gathers what else holds the microphone at the moment a word is heard, and starts the same thing the key starts — a
 * dictation — because the one key's brain is what decides whether what follows is a question about the screen or words
 * for the box in front (docs/ask-decide.md). A wake word is the key without the key, not a third way in.
 *
 * THE LISTENER (dictation/wake/listenerWin.js): a speech recognizer on this computer, held to the ways people call for
 * it (calling.js: its names, "hey buddy", "are you there", "can you help me"), in a hidden window whose microphone is
 * open only while the clock below says listening is allowed. A call brings Blip out, as Alt twice does (ask.tap); with
 * Ask off, it starts a dictation, as the key does.
 *
 * The person's own switch (cfg.wake: the tray's "Wake on your voice", and the settings window's), off until they turn
 * it on: being allowed the microphone once is not permission to listen all day. The server can only take it away
 * (desktop.wake.allowed), never turn it on.
 */
const { makeWake } = require("../dictation/wake/wake.js");
const { createWakeListener } = require("../dictation/wake/listenerWin.js");
const { makeModelStore } = require("../dictation/wake/model.js");
const { createOffline } = require("../dictation/offline/offline.js");
const { modelsFor } = require("../dictation/offline/languages.js");
const { asTarGz } = require("../dictation/offline/modelFile.js");

const wake = makeWake({
  // Read at each use: the server's own values can come after this line has run.
  settings: () => ({
    minHeard: num("desktop.wake.minHeard", 0.45), sureHeard: num("desktop.wake.sureHeard", 0.85),
    confirmMs: num("desktop.wake.confirmMs", 1600), cooldownMs: num("desktop.wake.cooldownMs", 2500),
    // Named anew: the old brake (restAfter, restMs) counted one call several times over, and went deaf for ten minutes.
    falseStarts: num("desktop.wake.falseStarts", 4), watchMs: num("desktop.wake.falseWatchMs", 120000),
    falseRestMs: num("desktop.wake.falseRestMs", 60000),
  }),
});

/** Whether the machine is locked or asleep, the way the notices already ask. Unknown counts as locked: the safe way round. */
function machineLocked() {
  try { return powerMonitor.getSystemIdleState(60) === "locked"; } catch { return true; }
}

/** What else has the microphone, now. Read at the moment of a hit rather than tracked, so nothing can go stale. */
function wakeNow() {
  wake.context({
    // Off by default, and its own switch: being allowed the microphone once is not permission to listen all day.
    on: wakeSwitch(),
    recording,
    askUp: !!ask && (ask.active() || ask.shown()),
    // A call, or talking with X0 in its own window: either has the microphone.
    callUp: (!!talk && typeof talk.active === "function" && !!talk.active()) || (!!winVoice && typeof winVoice.active === "function" && !!winVoice.active()),
    locked: machineLocked(),
    // The app in front is read only when a call is about to start something (wakeHeard), so an off-limits answer is for
    // that call: it does not keep the microphone shut after the person has moved on.
    offLimits: false,
  });
  return wake;
}

/**
 * A listener thought it heard the word. `score` is how sure it was, 0 to 1.
 * The app in front is checked only once the word is otherwise good enough to act on, because reading it costs a call.
 */
async function wakeHeard(score) {
  const said = wakeNow().heard(score);
  if (said !== "fire") return said;
  // An app that is off limits (money, health, a private window while the server has them off): nothing is started there.
  try {
    const info = await frontApp.frontInfo();
    if (info && frontApp.offLimits(info)) { wake.context({ offLimits: true }); return "ignored"; }
  } catch { /* unknown: the dictation's own guards still apply */ }
  wake.context({ offLimits: false });
  return wakeSummon() ? "fire" : "ignored";
}

/** Speech followed a middling hit. Confirms it, and nothing else: speech alone can never start anything. */
async function wakeSpeech() {
  if (wakeNow().speech() !== "fire") return false;
  return wakeSummon();
}

/**
 * Why a call would not be heard now, in a few words for the tray and Settings; "" while it listens, or is only waiting for
 * a dictation or a question to be over. It used to fail without a word: a model that would not download, or a microphone
 * the computer refuses, looked like a feature that does not work.
 */
function wakeSays() {
  const st = wakeListener.state();
  if (st.phase === "downloading" || st.phase === "loading") return txt("desktop.wake.gettingReady", "getting ready");
  if (st.phase === "error") {
    return /NotAllowed|Permission|denied/i.test(st.error) ? txt("desktop.wake.noMic", "can't use the microphone")
      : /NotFound|not found|NotReadable|Could not start/i.test(st.error) ? txt("desktop.wake.noDevice", "no microphone free")
        : /model|download|fetch|network/i.test(st.error) ? txt("desktop.wake.noModel", "couldn't download, trying again")
          : txt("desktop.wake.failed", "not working, trying again");
  }
  return wake.state().reason === "resting" ? txt("desktop.wake.resting", "resting a minute") : "";
}

/** The person's switch, and the server's leave for it. Signed out, nothing listens. */
function wakeSwitch() { return cfg.wake === true && bool("desktop.wake.allowed", true) && signedIn(); }

/**
 * A call was heard and it counts: Blip comes out, as Alt twice brings him (ask.tap), when Ask is on and the microphone
 * is free; otherwise the key's own dictation (desktop.wake.does "dictate" makes that the rule).
 */
function wakeSummon() {
  if (recording) return false;
  if ((talk && talk.active()) || (winVoice && winVoice.active())) return false;
  if (askOn() && str("desktop.wake.does", "ask") !== "dictate") {
    // The listener keeps its microphone a moment more: what is said in the same breath is the question's beginning.
    wakeListener.hold(num("desktop.wake.holdMs", 4000));
    void ask.tap({ why: "a call heard by voice", called: true });
    return true;
  }
  toggleDictation();
  return true;
}

const wakeListener = createWakeListener({
  BrowserWindow, ipcMain, webPrefs, hardenWindow,
  models: makeModelStore({ dir: path.join(app.getPath("userData"), "wake"), log: (l) => console.log("[wake]", l) }),
  names: () => wakeNames(),
  log: (l) => console.log("[wake]", l),
  onCall: (s) => wakeHeard(s.score),  // "fire" · "waiting" · "ignored"
  onSpeech: () => { void wakeSpeech(); },
});

/**
 * THE CLOCK THAT OPENS AND CLOSES THE MICROPHONE: listening exactly while wake.js would act on a call (the switch on, no
 * dictation, Ask down, no call, the machine unlocked). Read every tick rather than tracked through every place those
 * change, so nothing can go stale; only a change reaches the window. Off: the window and its model are let go.
 */
let wakeWasOn = false;
let wakeSaid = "";
function wakeTick() {
  const on = wakeSwitch();
  if (!on) { if (wakeWasOn) wakeListener.off(); wakeWasOn = false; wakeSaid = ""; return; }
  wakeWasOn = true;
  wake.tick();
  wakeListener.sync(wakeNow().state().on);
  // The tray's row and the settings window say how it is, when that changes.
  const says = wakeSays();
  if (says !== wakeSaid) { wakeSaid = says; 
    refreshTray();
    try { if (appWin && !appWin.isDestroyed() && !appWin.webContents.isLoading()) appWin.webContents.send("app:config", localSettings()); } catch { /* window gone */ }
  }
}
app.whenReady().then(() => { setInterval(wakeTick, Math.max(250, num("desktop.wake.tickMs", 700))); });

/**
 * DICTATION WITH NO INTERNET (dictation/offline/offline.js). The person's own switch (the tray's and the settings window's "Write
 * without internet"); on, the speech models for their languages are downloaded ahead, and a stretch the server cannot be reached for is
 * written on this computer. The server names the models (desktop.offline.models), can take the switch away (desktop.offline.allowed), and
 * can have it on for whoever has said nothing (desktop.offline.default).
 */
const offline = createOffline({
  BrowserWindow, ipcMain, webPrefs, hardenWindow,
  store: makeModelStore({
    dir: path.join(app.getPath("userData"), "offline"), log: (l) => console.log("[offline]", l),
    convert: asTarGz, keep: () => offlineModels().map((m) => m.url),
  }),
  wanted: () => offlineModels(),
  log: (l) => console.log("[offline]", l),
});
function offlineModels() {
  let system = [], country = "", zone = "";
  try { system = app.getPreferredSystemLanguages(); } catch { /* the zone may still say */ }
  try { country = app.getLocaleCountryCode(); } catch { /* as above */ }
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* as above */ }
  return modelsFor({ language: cfg.language, system, country, zone, models: obj("desktop.offline.models", {
    "en": "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz",
    "en-in": "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-in-0.4.tar.gz",
    "hi": "https://alphacephei.com/vosk/models/vosk-model-small-hi-0.22.zip",
    "te": "https://alphacephei.com/vosk/models/vosk-model-small-te-0.42.zip",
    "es": "https://alphacephei.com/vosk/models/vosk-model-small-es-0.42.zip",
    "fr": "https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip",
    "de": "https://alphacephei.com/vosk/models/vosk-model-small-de-0.15.zip",
    "pt": "https://alphacephei.com/vosk/models/vosk-model-small-pt-0.3.zip",
    "it": "https://alphacephei.com/vosk/models/vosk-model-small-it-0.22.zip",
    "ru": "https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip",
    "ja": "https://alphacephei.com/vosk/models/vosk-model-small-ja-0.22.zip",
    "tr": "https://alphacephei.com/vosk/models/vosk-model-small-tr-0.3.zip",
  }) });
}
function offlineSwitch() {
  return bool("desktop.offline.allowed", true) && (typeof cfg.offline === "boolean" ? cfg.offline : bool("desktop.offline.default", false));
}
/** This computer says it has no network at all. One that has, and cannot reach the server, is only found out by trying. */
function offlineNow() { try { return typeof net.isOnline === "function" && !net.isOnline(); } catch { return false; } }
/** What it is doing, in a few words; "" while it is simply ready. */
function offlineSays() {
  const st = offline.state();
  return st.phase === "downloading" ? txt("desktop.offline.gettingReady", "downloading")
    : st.phase === "error" ? txt("desktop.offline.noModel", "couldn't download, trying again") : "";
}
let offlineSaidLast = "";
function offlineTick() {
  offline.sync(offlineSwitch());
  const says = offlineSwitch() ? offlineSays() : "";
  if (says === offlineSaidLast) return;
  offlineSaidLast = says;
  refreshTray();
  try { if (appWin && !appWin.isDestroyed() && !appWin.webContents.isLoading()) appWin.webContents.send("app:config", localSettings()); } catch { /* window gone */ }
}
app.whenReady().then(() => { offlineTick(); setInterval(offlineTick, Math.max(1000, num("desktop.offline.tickMs", 5000))); });

// A stretch the recorder could not send. Only its window, and no more than an hour of sound.
ipcMain.handle("offline:write", (e, p) => {
  if (!isFrom(e, recorderWin) || !p || !(p.pcm instanceof ArrayBuffer) || p.pcm.byteLength > 16000 * 2 * 3600) return null;
  if (cancelled.has(p.session)) return null;
  return offline.write(new Int16Array(p.pcm));
});

/** Words written here are plain, and may be a little off: said the first time in a while, not on every paste. */
let offlineSaidAt = 0;
function saidOffline() {
  const now = Date.now();
  if (now - offlineSaidAt < num("desktop.offline.sayEveryMs", 1800000)) { offlineSaidAt = now; return; }
  offlineSaidAt = now;
  notify(txt("desktop.offline.wrote", "No internet, so I wrote that on this computer. Give the words a quick look."));
}

// The recorder window's own way in to the same decision, for a spotter living there (the listener above has its own
// window and channels, listenerWin.js). Only the recorder window, like every other handler's sender check.
ipcMain.handle("wake:heard", (e, score) => (isFrom(e, recorderWin) ? wakeHeard(typeof score === "number" ? score : 0) : null));
ipcMain.handle("wake:speech", (e) => (isFrom(e, recorderWin) ? wakeSpeech() : null));
ipcMain.handle("wake:state", (e) => (isFrom(e, recorderWin) ? wakeNow().state() : null));

app.on("window-all-closed", (e) => { e.preventDefault(); }); // stay alive in the tray
app.on("will-quit", () => {
  if (runner) { try { runner.shutdown(); } catch { /* quitting anyway */ } }
  globalShortcut.unregisterAll();
  try { uiohookRef?.stop(); } catch { /* already stopped */ }
  try { driver.stop(); } catch { /* not running */ }
  // The keys are let go: the other Windows copy, waiting for this one to be gone, may take them.
  if (twoCopies) twoCopies.stop();
});
