// Boot: where the window lands, the first render once signed in, and the
// start that wires the window to the main process.

/**
 * WHERE THE WINDOW OPENS: the tab the server names, else the first. `onboard`
 * is the one landing that is no tab: where a new account starts, with the
 * whole window to itself (hideChrome), so it is taken as it is rather than
 * swapped for a tab the server did not ask for.
 */
function landingFor(boot, tabs) {
  if (boot && boot.initialScreenId === "onboard") return { tabId: "", screenId: "onboard", onboard: true };
  const tab = tabs.find((t) => (t.screenId || t.id) === (boot && boot.initialScreenId)) || tabs[0];
  return { tabId: tab ? tab.id : "", screenId: tab ? (tab.screenId || tab.id) : "home", onboard: false };
}

async function render() {
  const signedIn = !!(SESSION && SESSION.access_token);
  $("gate").hidden = signedIn;
  $("shell").hidden = true;
  if (!signedIn) {
    // Ask as a stranger, so the gate is drawn by the same server that draws
    // everything behind it. A failure here is not fatal: the markup already
    // carries every word, and someone signing in on a dead connection has a
    // bigger problem than the heading being one release old.
    // gateBoot() memoises it, and the art and the phone-method switch already
    // read the same answer — so this is the one request, not a second.
    // (The bootstrap itself already went to the knobs and on to the main
    // process as it arrived — see received().)
    const anon = await gateBoot();
    if (anon) {
      BOOT = anon;                 // role() resolves typography against it too
      applyTheme(anon.theme);
      paintChrome(anon.flags && anon.flags["desktop.shell"]);
    }
    return;
  }
  BOOT = await bootstrap();
  applyTheme(BOOT.theme);
  paintChrome(BOOT.flags && BOOT.flags["desktop.shell"]);
  DESK = !!(BOOT.flags && BOOT.flags["desktop.desk"] === true);
  $("shell").dataset.look = DESK ? "desk" : "rail";
  document.documentElement.dataset.look = DESK ? "desk" : "";
  try { localStorage.setItem(LOOK_KEY, DESK ? "desk" : "rail"); } catch { /* next open just waits */ }
  TABS = BOOT.navigation && BOOT.navigation.kind === "tabs" ? BOOT.navigation.tabs : [];
  renderTabs();
  paintMast();
  // WHERE THE SERVER SAYS, when the server says somewhere this window has.
  //
  // We report `formFactor: "desktop"` now, so the intro and the two setup
  // steps are not offered to us at all and `initialScreenId` is a tab. This
  // still checks, because a backend older than that field answers
  // `onboarding_keyboard` — and a window has no keyboard to enable, so
  // landing there would be a dead end with no way out. Anything that is not
  // one of our tabs falls back to the first one.
  //
  // The tab id is taken from the SAME tab, not from TABS[0]: a bar lighting
  // one tab while another's screen is drawn is worse than a bar that is
  // simply wrong, because the first tap on it does nothing.
  const landing = landingFor(BOOT, TABS);
  TAB_ID = landing.tabId;
  STACK = [{ screenId: landing.screenId }];
  // The paper goes up before the shell shows, so the rail does not flash for
  // the round trip to the first screen.
  if (landing.onboard) document.documentElement.dataset.onboard = "1";
  // A screen the main process asked for while this was booting goes on top
  // of the landing tab, so Back still leads somewhere.
  const pending = PENDING_SCREEN && typeof PENDING_SCREEN === "object" ? PENDING_SCREEN : PENDING_SCREEN ? { screenId: PENDING_SCREEN } : null;
  if (pending && (pending.params || pending.screenId !== STACK[0].screenId)) STACK.push(pending.params ? { screenId: pending.screenId, params: pending.params } : { screenId: pending.screenId });
  PENDING_SCREEN = null;
  // Shown in the look the server chose, ONCE ITS FIRST PAGE IS DRAWN: laid out (hidden from sight) meanwhile, so the frame
  // (the old top bar of the desk look) is not seen for the round trip before the page says to hide it.
  const sh = $("shell");
  sh.style.visibility = "hidden";
  sh.hidden = false;
  try { await paint(); } finally { sh.style.visibility = ""; }
}

(async function start() {
  // Listen before asking, so nothing sent in between is missed: the main
  // process pushes new knobs whenever it adopts a bootstrap, and asks for a
  // screen when it refuses the hotkey for being out of words.
  try { window.tailzuApp.onKnobs((k) => { K.setKnobs(k); paintFirst(); }); } catch { /* tray only */ }
  try { window.tailzuApp.onNavigate((id) => navigateTo(id)); } catch { /* tray only */ }
  // A dictation just landed. Today is a list of them, so it redraws — after a
  // moment, so the note is in history before the page asks for it.
  try {
    window.tailzuApp.onDictated(() => {
      if (onLiveTab()) setTimeout(() => { lastLiveRefresh = Date.now(); void paint(true); }, K.num("desktop.desk.refreshMs", 1500));
    });
  } catch { /* an older main process */ }
  // A Store copy: an update the Store will not put in by itself came (or went). The page is drawn again, with the
  // update card (or without it), when it is one that carries it.
  try {
    window.tailzuApp.onStoreUpdate((v) => {
      if (!ENV || (ENV.storeUpdate || "") === v) return;
      ENV.storeUpdate = v;
      const top = STACK[STACK.length - 1];
      if (top && (/^bots\.(home|talk|activities|you)$/.test(top.screenId) || (DESK && /^desk_/.test(top.screenId)))) void paint(true);
    });
  } catch { /* an older main process */ }
  // The app put itself in the computer's list of what starts with it, or was turned off there: a page with that switch shows it.
  try {
    window.tailzuApp.onConfig((c) => {
      if (!c || typeof c !== "object") return;
      LOCAL = c;
      if (!gateUp()) keyShow();
    });
  } catch { /* an older main process */ }
  // A note was organised: the Notes pages redraw to show it (in the Bots app, Notes' pages and Home's Notes tile).
  try {
    window.tailzuApp.onNotes(() => {
      const top = STACK[STACK.length - 1];
      if (!top) return;
      if ((DESK && (top.screenId === "desk_notes" || top.screenId === "desk_note")) || /^bots\.(notes|note|home)$/.test(top.screenId)) void paint(true);
    });
  } catch { /* an older main process */ }

  // EVERY SCRIPT FIRST. This runs while boot.js is being read, before the scripts after it in app.html — media.js among them,
  // which declares FileUpload, AudioPlay, TextSelect and PasteFiles. The await below can come back before those have run, and
  // the first screen was then asked for without them: Talk drew no + in its box (nor selectable words, nor a pasted
  // picture) until that screen was fetched again. DOMContentLoaded is after every one of them.
  if (document.readyState === "loading") await new Promise((r) => document.addEventListener("DOMContentLoaded", r, { once: true }));

  ENV = await window.tailzuApp.env();
  SESSION = ENV.session || null;
  // SIGNED OUT, BUT ABOUT TO BE SIGNED IN AGAIN (main.js resumeIfSignedOut, with this computer's key): nothing is drawn until
  // that try is over, so the sign-in does not flash up for the second it takes and the window is not reloaded after it. A try
  // that takes too long (desktop.auth.resumeWaitMs) leaves the sign-in to be drawn, and a later one reloads the window as before.
  if (!SESSION && ENV.resuming && typeof window.tailzuApp.resumed === "function") {
    const waited = await Promise.race([
      Promise.resolve(window.tailzuApp.resumed()).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), Math.max(1000, K.num("desktop.auth.resumeWaitMs", 12000)))),
    ]);
    SESSION = waited || null;
  }
  // The main process's cached bootstrap: the server's words and numbers for
  // this first paint, before this window has asked the server anything.
  if (ENV.knobs) K.setKnobs(ENV.knobs);
  paintFirst();
  if (ENV.navigate) PENDING_SCREEN = ENV.navigate;
  // Ask's permission states, asked now so the first page that carries the
  // setup card has them rather than drawing it twice.
  askSetupWatch();

  $("dictate").addEventListener("click", () => {
    window.tailzuApp.dictate();
    toast(K.txt("desktop.toast.listening", "Listening — {key} stops",
      { key: ENV.hotkey || K.txt("desktop.toast.yourHotkey", "your hotkey") }));
  });
  $("settingsLink").addEventListener("click", () => go("settings"));
  $("back").addEventListener("click", back);
  $("signOut").addEventListener("click", () => { void signOutHere(); });
  // The masthead's settings and word count both open the settings page the
  // server names for the desk.
  const openSettings = () => go(K.str("desktop.desk.settingsScreenId", "desk_settings"));
  $("gear").addEventListener("click", openSettings);
  $("quota").addEventListener("click", openSettings);
  // This computer's own settings. An older main process has no such call;
  // the pages then show the defaults the server wrote next to each switch.
  try { LOCAL = (await window.tailzuApp.config()) || {}; } catch { LOCAL = {}; }

  if (!SESSION) {
    const b = await gateBoot();
    const flags = (b && b.flags) || {};
    AUTH.phoneOn = flags["auth.enablePhone"] === true || flags["auth.enablePhone"] === "true";
    AUTH_TREE = flags["auth.screen"] || null;
    // The onboarding's own conditions ask the boot flags too (its phone field is
    // behind auth.enablePhone), and BOOT is where visible() looks. Only for
    // that tree: the one before it was drawn with no BOOT, and is left as it was.
    if (b && AUTH_TREE && AUTH_TREE.type === "OnboardStage") BOOT = b;
    paintGate();
    void dressGate("entry");
  }

  try {
    await render();
  } catch (e) {
    unreached(e);
  }
})();

/**
 * SIGNED IN, AND THE FIRST SCREEN COULD NOT BE HAD (the network not up yet after logging in to Windows or waking, a request
 * timing out, the server failing for a moment). The window used to show the SIGN-IN SCREEN here, with "Couldn't reach X0 Bot"
 * in small type under it: to the person, signed out. They signed in again, and auth.log said only "signed in from the window",
 * with no sign-out before it, because there had been none. That was the sign-out the renewal fixes never touched.
 *
 * Now the sign-in screen is shown only when the main process says the account is gone (no session). Otherwise: a panel saying
 * the server could not be reached, a Try again button, and tries on its own (2 s, doubling, at most every 30 s; at once when
 * the system says the network is back, or the window comes to the front).
 */
const REACH = { timer: null, tries: 0, busy: false };
function unreached(err) {
  if (!(SESSION && SESSION.access_token)) {
    // Really signed out: the sign-in, and why the screen behind it could not be had.
    hideUnreached();
    $("gate").hidden = false;
    $("shell").hidden = true;
    fail(userText(err, K.txt("desktop.gate.offline", "Couldn't reach X0 Bot. Check your connection and try again.")));
    return;
  }
  $("gate").hidden = true;
  $("shell").hidden = true;
  // The failure's own detail to the console; the person is told the one thing that matters: still signed in, trying again.
  userText(err, "");
  showUnreached(K.txt("desktop.reach.text", "Couldn't reach X0 Bot. You're still signed in, and it's trying again."));
  clearTimeout(REACH.timer);
  const wait = Math.min(K.num("desktop.reach.maxMs", 30000), K.num("desktop.reach.firstMs", 2000) * Math.pow(2, REACH.tries++));
  REACH.timer = setTimeout(reachAgain, wait);
}
async function reachAgain() {
  if (REACH.busy) return;
  clearTimeout(REACH.timer); REACH.timer = null;
  REACH.busy = true;
  try { await render(); REACH.tries = 0; hideUnreached(); } catch (e) { unreached(e); } finally { REACH.busy = false; }
}
function showUnreached(text) {
  let el = $("unreached");
  if (!el) {
    el = document.createElement("div");
    el.id = "unreached";
    el.setAttribute("role", "status");
    const p = document.createElement("p");
    p.id = "unreachedText";
    const b = document.createElement("button");
    b.type = "button";
    b.id = "unreachedTry";
    b.textContent = K.txt("desktop.reach.try", "Try again");
    b.addEventListener("click", () => { REACH.tries = 0; void reachAgain(); });
    el.append(p, b);
    document.body.appendChild(el);
  }
  $("unreachedText").textContent = text;
  el.hidden = false;
}
function hideUnreached() { const el = $("unreached"); if (el) el.hidden = true; }
window.addEventListener("online", () => { if (REACH.timer) { REACH.tries = 0; void reachAgain(); } });
document.addEventListener("visibilitychange", () => { if (!document.hidden && REACH.timer) void reachAgain(); });
