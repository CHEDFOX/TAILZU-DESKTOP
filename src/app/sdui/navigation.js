// Navigation and painting: going to a screen and back, switching tabs,
// paint() and repaint(), and wiring what a paint drew.

let CURRENT_ACTIONS = {};

/**
 * WHERE YOU ARE, COUNTED. Every move to another stack entry (go, back, a tab, a replace) adds one. Something started on one
 * screen that finishes later (a call's answer, its onSuccess) checks it was not left behind: an answer that lands after the
 * person moved on must not write into, repaint over, or navigate away from the screen they moved to (actions.js callEndpoint).
 */
let NAV = 0;

/** The same place: the same screen with the same params. */
function sameEntry(a, b) {
  if (!a || !b || a.screenId !== b.screenId) return false;
  try { return JSON.stringify(a.params || {}) === JSON.stringify(b.params || {}); } catch { return false; }
}

/**
 * WHERE THEY WERE ON EACH PAGE. A page left is remembered by how far down it was; coming back to it (its tab in the sidebar, Back, a
 * screen already further down the stack) opens it there. A page opened anew starts at its top, as ever, and a chat opens at its end
 * (keepEnds, which runs after this). In memory, for as long as the window is open.
 */
const PLACES = new Map();
const PLACES_MAX = 60;
const placeOf = (e) => { try { return e.screenId + " " + JSON.stringify(e.params || {}); } catch { return e.screenId; } };
/** The stack entry being come back to: the next time it is drawn, it is drawn where it was. */
let RETURN_TO = null;
const returning = (entry) => { RETURN_TO = entry || null; };
function placeLeft(entry, held) {
  if (!entry || !held) return;
  const k = placeOf(entry);
  PLACES.delete(k);
  PLACES.set(k, held.scrolls);
  while (PLACES.size > PLACES_MAX) PLACES.delete(PLACES.keys().next().value);
}

/**
 * GOING SOMEWHERE, WITHOUT A PATH THAT GROWS FOREVER.
 *
 * Every tap used to push, so a session spent moving between a few screens (the sidebar's bots, Settings, a space and back)
 * left a stack of every one of them, and Back retraced the whole walk. Now:
 *   - the screen already up: nothing (a double click is one visit, not two);
 *   - a screen already in the stack: back to it, dropping what was above it (A, B, A is just A);
 *   - `root` (the sidebar's destinations, which are places of their own like the tabs): a fresh stack with it alone;
 *   - anything else: on top.
 */
function go(screenId, params, o) {
  if (!screenId) return;
  const entry = params ? { screenId, params } : { screenId };
  const top = STACK[STACK.length - 1];
  if (o && o.root) {
    if (STACK.length === 1 && sameEntry(top, entry)) return;
    const tab = TABS.find((t) => t.screenId === screenId);
    TAB_ID = tab ? tab.id : TAB_ID;
    STACK = [entry];
  } else {
    if (sameEntry(top, entry)) return;
    const at = STACK.findIndex((e) => sameEntry(e, entry));
    if (at >= 0) { STACK = STACK.slice(0, at + 1); returning(STACK[at]); }
    else STACK.push(entry);
  }
  NAV++;
  paint();
}

/**
 * `replace`: this screen in place of the one up, nothing behind it added. Going UP (a back arrow that names its parent, "Stop for
 * now": kit.ts up) is a replace too, so a parent already further down is gone back to rather than copied over the top.
 */
function replaceTop(screenId, params) {
  if (!screenId || !STACK.length) return;
  const entry = params ? { screenId, params } : { screenId };
  const at = STACK.findIndex((e) => sameEntry(e, entry));
  if (at >= 0 && at < STACK.length - 1) { STACK = STACK.slice(0, at + 1); returning(STACK[at]); NAV++; paint(); return; }
  STACK[STACK.length - 1] = entry;
  NAV++;
  paint();
}

/**
 * A screen the MAIN PROCESS asked for — the paywall, when the hotkey was
 * refused for being out of words. The window may still be booting, so the
 * request waits for render() to lay the landing tab down and goes on top of
 * it; and a second request for the screen already showing is not a second
 * copy of it.
 */
let PENDING_SCREEN = null;
function navigateTo(target) {
  // A screen id, or { screenId, params }: a link's (main.js screenFromLink, a space's invite).
  const params = target && typeof target === "object" && target.params && typeof target.params === "object" ? target.params : undefined;
  const screenId = target && typeof target === "object" ? target.screenId : target;
  if (typeof screenId !== "string" || !screenId) return;
  if (!SESSION || !STACK.length) { PENDING_SCREEN = params ? { screenId, params } : screenId; return; }
  const top = STACK[STACK.length - 1];
  if (top && top.screenId === screenId && !params) return;
  // Coming back from connecting an app in the middle of onboarding: stay on
  // it, and read it again so the app shows as connected.
  if (top && top.screenId === "onboard") { paint(true); return; }
  go(screenId, params);
}
/**
 * Back: the screen under this one. On a screen with nothing under it that is not a tab's own (one the sidebar opened, a link's),
 * the tab it belongs to: a × or a back arrow there used to do nothing at all.
 */
function back() {
  if (STACK.length > 1) { STACK.pop(); returning(STACK[STACK.length - 1]); NAV++; paint(); return; }
  const tab = TABS.find((t) => t.id === TAB_ID) || TABS[0];
  if (tab && STACK[0] && STACK[0].screenId !== tab.screenId) { TAB_ID = tab.id; STACK = [{ screenId: tab.screenId }]; returning(STACK[0]); NAV++; paint(); }
}
function switchTab(tabId) {
  const tab = TABS.find((t) => t.id === tabId);
  if (!tab) return;
  // The tab that is up, at its own page: nothing to do (a second click is not a reload that blanks what is there).
  if (TAB_ID === tabId && STACK.length === 1 && STACK[0].screenId === tab.screenId) return;
  TAB_ID = tabId;
  STACK = [{ screenId: tab.screenId }];
  returning(STACK[0]);
  NAV++;
  paint();
}
/**
 * THE TAB THAT IS UP, PRESSED AGAIN (TabAgain): to the top of its page, and the page fetched again. A chat, which hangs from its end or
 * holds itself there, stays where it is.
 */
async function tabAgain() {
  const view = $("view"), main = $("main");
  if (main) main.scrollTop = 0;
  if (view) for (const el of [view, ...view.querySelectorAll("*")]) if (el.scrollTop > 0 && !el.hasAttribute("data-end")) el.scrollTop = 0;
  await paint(true);
}

async function paint(force) {
  const cur = STACK[STACK.length - 1];
  if (!cur) return;
  paint._at = Date.now();
  // A LOOP THAT OUTLIVES ITS SCREEN HOLDS A LIVE MICROPHONE BEHIND A WINDOW
  // THE USER BELIEVES THEY HAVE LEFT. Ended here, before the next screen can
  // start one of its own.
  stopSession();
  if (MIC) { try { MIC.rec.stop(); } catch {} MIC = null; }
  // The bot's own voice (listen.js) is the exception: it stops only when the screen changes (another screen, or other params).
  // A write's paint(true) or a quiet reload of the same screen keeps a voice chat going while the feed updates under it.
  if (typeof voiceLeave === "function") voiceLeave(cur);
  // A sound or an upload started on another screen stops with it (media.js).
  if (typeof mediaLeave === "function") mediaLeave(cur);
  // Words typed in a kept box and not yet sent to the server go now, before another screen comes (draftKeep.js).
  if (!force && typeof draftKeepFlush === "function") draftKeepFlush();
  const view = $("view");
  // THE SCREEN THAT IS UP STAYS UP UNTIL THE NEXT ONE IS READY.
  //
  // This used to blank the view to "Loading…" the instant a navigation began,
  // so every screen change was three frames the eye could count: the old
  // screen gone, grey text on black, the new screen. On slide-to-begin that
  // was the blink between the pill and the session. Now the old screen holds
  // while the next is fetched and is replaced in ONE frame when it lands.
  //
  // A GENUINELY SLOW FETCH IS NOT A BLACK SHEET. It used to swap the page
  // for "Loading…" on the legacy ground, which is black — on the desk's paper
  // that was a dark slab across the window until the screen arrived. Now the
  // page that is up stays up, quietened and out of reach, and a thin amber
  // line runs along the top until the next one lands (#main[data-wait]).
  // Its delay is desktop.screen.waitMs. The old knob, slowMs, still timed the
  // black sheet on builds before this one, so the server holds that one high
  // (a minute) and those builds simply keep the old page up instead.
  const seq = paint._seq = (paint._seq || 0) + 1;
  const fresh = force || !paint._last || paint._last !== cur.screenId;
  let slow = 0;
  const main = $("main");
  // While the next screen is on its way the one still up takes no clicks: a click on it would act for a screen that is leaving
  // (two navigations, or a jump somewhere else once the first lands). Not for a reload of the same screen.
  const leaving = !force && repaint._target !== cur && !!paint._last;
  const settled = () => { delete main.dataset.wait; view.removeAttribute("aria-busy"); view.inert = false; };
  // BACK IS INSTANT. The copy of this entry kept when it was last drawn is shown at once, and fetched again behind it; the
  // fresh copy is drawn quietly over it only if it changed (a screen marked never-kept, cacheTtlSeconds 0, is always fetched).
  const shown = !force && cur.kept && repaint._target !== cur ? cur.kept : null;
  if (shown) {
    settled();
    land(cur, shown, false);
  } else if (leaving) view.inert = true;
  if (!paint._last) {
    // tz-loading: held out of sight while the onboarding holds the window, so
    // Blip stands on paper and not over a grey word.
    view.innerHTML = '<div class="pad tz-loading" style="color:var(--label)">' + esc(K.txt("desktop.screen.loading", "Loading…")) + "</div>";
  } else if (fresh && !shown) {
    slow = setTimeout(() => {
      if (seq !== paint._seq) return;
      dropField();
      main.dataset.wait = "1";
      view.setAttribute("aria-busy", "true");
    }, K.num("desktop.screen.waitMs", 700));
  }
  // Another page: a setup card that finished while it was in view has been
  // seen ticked, and the home page drops it from here on.
  if (paint._last !== cur.screenId) ASK_HOLD = false;
  paint._last = cur.screenId;
  let screen;
  // Offline, Home is drawn as the Offline page kept from the last time it was fetched (outbox.js); else fetched as ever.
  const kept = typeof offlineInstead === "function" ? offlineInstead(cur) : null;
  try {
    screen = kept || await fetchScreen(cur.screenId, cur.params);
  } catch (err) {
    clearTimeout(slow);
    if (seq !== paint._seq) return;
    settled();
    // The kept copy is up: it stays, rather than a working page swapped for an error because one fetch behind it failed.
    if (shown && !(err && err.quota)) return;
    // Out of words is not a broken screen: it is the one the server names
    // for it, in place of the one that was refused.
    const quotaScreen = K.str("quota.screenId", "paywall");
    if (err && err.quota && cur.screenId !== quotaScreen) {
      STACK[STACK.length - 1] = { screenId: quotaScreen };
      return paint(true);
    }
    dropField();
    // A bot standing over an error is no help: the onboarding lets go.
    leaveOnboard();
    // The second line says what to do when there is something to say (a
    // refused request, no network); the error itself goes to the console.
    const why = userText(err, "");
    view.innerHTML = '<div class="pad"><p style="color:var(--danger)">' +
      esc(K.txt("desktop.screen.loadFailed", "Couldn't load this screen.")) + "</p>" +
      (why ? '<p style="color:var(--label);font-size:13px">' + esc(why) + "</p>" : "") + "</div>";
    return;
  }
  clearTimeout(slow);
  // A newer navigation started while this one was in flight. Its screen is
  // the one that should land; this one would paint over it a moment later.
  if (seq !== paint._seq) return;
  settled();
  if (shown) {
    // Drawn already from the kept copy: the fresh one goes over it the way a live update does, keeping what was typed since.
    if (!kept) keep(cur, screen);
    if (STACK[STACK.length - 1] !== cur || CURRENT_SCREEN !== shown) return;
    if (JSON.stringify(screen) === JSON.stringify(shown)) return;
    const live = window.TailzuLive;
    const patch = live && live.mergeLiveState ? live.mergeLiveState(shown.state || {}, STATE || {}, screen.state || {}) : [];
    for (const [path, value] of patch) setStatePath(path, value);
    CURRENT_ACTIONS = screen.actions || {};
    repaint._next = cur;
    repaint(screen);
    return;
  }
  if (!kept) keep(cur, screen);
  land(cur, screen, !kept);
}

/** The copy of a screen kept on its stack entry, for an instant Back. Never one the server says is not to be kept. */
function keep(entry, screen) {
  if (screen && screen.cacheTtlSeconds !== 0) entry.kept = screen; else delete entry.kept;
}

/** A screen landing for its stack entry: its state, its actions, its chrome, drawn. `fetched`: it came from the server now. */
function land(cur, screen, fetched) {
  STATE = Object.assign({}, screen.state || {});
  // (Leaving a page leaves a key being chosen, too: keyChoose.js.)
  if (typeof keyStop === "function") keyStop();
  STATE.desktop = typeof desktopState === "function" ? desktopState() : Object.assign({}, LOCAL);
  // The same screen fetched again (a write's refresh): an @ field still holding words keeps them (mention.js).
  if (repaint._target === cur && typeof mentionCarry === "function") mentionCarry();
  // A box marked `keep`: its kept words go into the state before the screen is drawn (draftKeep.js), so it never shows empty and
  // the @ field does not read the server's empty draft as a send.
  if (typeof draftKeepLand === "function") draftKeepLand(screen);
  // `online`, `outbox`, `outboxWaiting` (outbox.js), and the Offline page kept while online.
  if (typeof offlineState === "function") Object.assign(STATE, offlineState());
  if (fetched && typeof offlineKeep === "function") offlineKeep(cur, screen);
  // Picks belong to the thread that was on screen. A new screen has none.
  CHAT_PICKED = {};
  CURRENT_ACTIONS = screen.actions || {};
  $("title").textContent = label(screen.title) || "";
  // Back leads somewhere from anything but a tab's own page (back() takes a lone screen home to its tab).
  const tabPage = (TABS.find((t) => t.id === TAB_ID) || TABS[0] || {}).screenId;
  $("back").hidden = STACK.length <= 1 && (!tabPage || cur.screenId === tabPage);
  applyChrome(screen);
  // The stack entry this screen is for: a repaint of it (or a fetch of it again) is the same screen; another entry is not.
  repaint._next = cur;
  repaint(screen);
  micFollow();
  camFollow();
  seeFollow();
  axFollow();
}

/**
 * A SCREEN THAT OWNS THE WINDOW.
 *
 * `hideChrome` and `hideHeader` are how the catalog says "this screen is the
 * whole surface" — the paywall says it, and so does the history view with its
 * own back chevron. Neither word appeared anywhere in this renderer, so the
 * paywall drew inside the rail and under the crumb: full-bleed art in a strip,
 * beside a nav bar it had asked not to have.
 *
 * Two more things a full-bleed screen needs that a padded column does not. Its
 * root asks for `flex: 1`, which means nothing inside a plain block — so the
 * view becomes a flex column for it and the root can actually fill. And it
 * scrolls no more: a screen the size of the window has nothing to scroll, and
 * an overflow container would let one stray absolute child add a scrollbar to
 * a screen with no content below the fold.
 */
function applyChrome(screen) {
  const bare = screen.hideChrome === true;
  const shell = $("shell"), view = $("view");
  shell.dataset.chrome = bare ? "0" : "1";
  $("crumb").hidden = bare || screen.hideHeader === true;
  view.dataset.full = bare ? "1" : "0";
}

/** Find a node by type anywhere in a tree. The chat and the mic need their own
 *  node back — for the paths the server named on it, and for its handlers —
 *  and the renderer returns strings, so there is nothing to close over. */
function findNode(n, type) {
  if (!n || typeof n !== "object") return null;
  if (n.type === type) return n;
  for (const c of n.children || []) { const r = findNode(c, type); if (r) return r; }
  return null;
}

/**
 * Picking a variant.
 *
 * Handled here rather than by the server, for the same reason the phones
 * handle it locally: the click has to answer instantly and a round trip
 * cannot. The choice is written to paths the SERVER names, then `onSelect`
 * fires — so the server still decides what a pick MEANS, it just does not have
 * to be present for the row to respond.
 */
function wireChat(view, sc) {
  const host = view.querySelector("[data-chat]");
  if (!host) return;
  const n = findNode(sc.root, "ChatThread");
  if (!n) return;
  const p = deepResolve(n.props || {});
  const rows = (() => { const r = stateAt((n.bind && n.bind.thread) || ""); return Array.isArray(r) ? r : []; })();

  view.querySelectorAll("[data-pick]").forEach((el) => {
    el.addEventListener("click", async () => {
      const [i, j] = el.getAttribute("data-pick").split(":").map(Number);
      const options = (rows[i] && rows[i].options || []).filter((o) => o && o.text);
      const taken = options[j];
      if (!taken) return;
      // Snapshot in the order the server's pick endpoint expects: what was
      // taken, then the two that were not.
      const others = options.filter((_, k) => k !== j);
      setStatePath(String(p.chosenPath || "_chosen"), taken.text || "");
      setStatePath(String(p.anglePath || "_angle"), taken.angle || "");
      setStatePath(String(p.rejectedAPath || "_rejA"), (others[0] && others[0].text) || "");
      setStatePath(String(p.rejectedBPath || "_rejB"), (others[1] && others[1].text) || "");
      CHAT_PICKED[i] = j;
      repaint();
      if (n.on && n.on.onSelect) await run(n.on.onSelect, taken.text || "");
    });
  });

  // A new row below the fold is a row nobody sees. After the paint, so the
  // rows have measured — scrolling before that lands short.
  requestAnimationFrame(() => { host.scrollTop = host.scrollHeight; });
}

function wireMic(view, sc) {
  view.querySelectorAll("[data-mic]").forEach((el) => {
    if (el.hasAttribute("data-hold")) { wireHold(el, sc); return; }
    el.addEventListener("click", async () => {
      // Stop first: a second click on a live button is "stop", not "start
      // another one on top of the one already running".
      if (MIC) { try { MIC.rec.stop(); } catch { MIC = null; repaint(); } return; }
      const path = el.getAttribute("data-mic") || "";
      const n = findNode(sc.root, "VoiceToggle") || findNode(sc.root, "VoiceButton");
      try {
        await micStart(path, n || {});
      } catch (err) {
        MIC = null;
        repaint();
        const eh = n && n.on && n.on.onError;
        const msg = (err && err.name === "NotAllowedError")
          ? K.txt("desktop.voice.micBlocked", "microphone blocked — allow it in your system settings")
          : userText(err, K.txt("desktop.recorder.micError", "Couldn't start the microphone. Try again."));
        if (eh) await run(eh, msg); else toast(msg);
      }
    });
  });
}

/**
 * THE HELD MIC. Pressing starts, letting go stops, wherever the pointer is by
 * then: the button is redrawn on every state change (the mic going live is
 * one), so the release is listened for on the window, not on a button that
 * will already be a different element. Letting go while the permission prompt
 * or the device was still opening stops the take the moment it starts, rather
 * than leaving a microphone running behind a hand that has gone. The window
 * losing focus mid-hold is a let-go too: nothing else would ever say so.
 */
let HELD = false;
function wireHold(el, sc) {
  const path = el.getAttribute("data-mic") || "";
  const n = findNode(sc.root, "VoiceButton") || {};
  const ends = ["pointerup", "pointercancel", "keyup", "blur"];
  const release = () => {
    ends.forEach((t) => window.removeEventListener(t, release));
    HELD = false;
    if (MIC) { try { MIC.rec.stop(); } catch { MIC = null; if (n.bind && n.bind.state) setStatePath(n.bind.state, "idle"); repaint(); } }
  };
  const press = async () => {
    if (HELD || MIC) return;
    HELD = true;
    ends.forEach((t) => window.addEventListener(t, release));
    try {
      await micStart(path, n);
      if (!HELD && MIC) { try { MIC.rec.stop(); } catch { /* it ended on its own */ } }
    } catch (err) {
      ends.forEach((t) => window.removeEventListener(t, release));
      HELD = false;
      MIC = null;
      if (n.bind && n.bind.state) setStatePath(n.bind.state, "idle");
      repaint();
      // A blocked microphone is not "I couldn't hear that": it needs the
      // system's settings, and says so. Anything else is the node's own line.
      if (err && err.name === "NotAllowedError") toast(K.txt("desktop.voice.micBlocked", "microphone blocked — allow it in your system settings"));
      else if (n.on && n.on.onError) await run(n.on.onError, userText(err, K.txt("desktop.recorder.micError", "Couldn't start the microphone. Try again.")));
      else toast(userText(err, K.txt("desktop.recorder.micError", "Couldn't start the microphone. Try again.")));
    }
  };
  el.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; e.preventDefault(); void press(); });
  el.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); void press(); } });
}

/** First node in the tree carrying this event, and the action it names. */
function findEvent(n, name) {
  if (!n || typeof n !== "object") return null;
  if (n.on && n.on[name]) return n.on[name];
  for (const c of n.children || []) { const r = findEvent(c, name); if (r) return r; }
  return null;
}

/**
 * KitExtras' startAtEnd: a box marked data-end (a Stack or a Scroll; a space's feed) opens at its end, and stays there as things come
 * in while the person is within desktop.screen.endSlackPx of it; scrolled further up, their place is kept. `near`: for each box of the
 * last paint of this screen, whether it was at its end (null: a new screen, every box starts at its end).
 * A chat over its type box hangs from its end (column-reverse): there its end is 0 and up is below it.
 * `holdEndWhile` (data-hold: the state path that holds while an answer is on its way): asking from further up brings the end, and what
 * was asked with it, into sight, as sending a message does anywhere.
 */
const endBox = (p) => (p.startAtEnd === true ? " data-end" + (typeof p.holdEndWhile === "string" && p.holdEndWhile ? ' data-hold="' + esc(p.holdEndWhile) + '"' : "") : "");
const hangs = (el) => getComputedStyle(el).flexDirection === "column-reverse";
const fromEnd = (el) => (hangs(el) ? -el.scrollTop : el.scrollHeight - el.scrollTop - el.clientHeight);
/** For each of them at the last paint: an answer was on its way. */
let END_BUSY = [];
function nearEnds(view) {
  const slack = K.num("desktop.screen.endSlackPx", 80);
  return Array.from(view.querySelectorAll("[data-end]")).map((el) => fromEnd(el) <= slack);
}
function keepEnds(view, near) {
  const slack = K.num("desktop.screen.endSlackPx", 80), was = near ? END_BUSY : [];
  END_BUSY = [];
  view.querySelectorAll("[data-end]").forEach((el, i) => {
    const hold = el.getAttribute("data-hold"), busy = END_BUSY[i] = !!hold && truthy(stateAt(hold));
    let pinned = !near || near[i] !== false || (busy && !was[i]);
    const toEnd = () => { if (pinned && el.isConnected) el.scrollTop = hangs(el) ? 0 : el.scrollHeight; };
    toEnd();
    // Once laid out (a first paint measures late), and as pictures in it load.
    requestAnimationFrame(toEnd);
    let sees = null;
    el.addEventListener("scroll", () => { pinned = fromEnd(el) <= slack; sees = null; }, { passive: true });
    el.addEventListener("load", toEnd, true);
    // Hanging from its end, what is read further up moved with every line the answer took from under it (the type box's part grows).
    // (The browser holds it only some of the time. Seen again once it is still: a scroll of theirs says so.)
    const live = window.TailzuLive;
    if (!hangs(el) || typeof ResizeObserver !== "function" || !live || !live.backTo) return;
    let still = 0;
    const look = () => { clearTimeout(still); still = setTimeout(() => { if (el.isConnected && !pinned) sees = live.inSight(el); }, 60); };
    el.addEventListener("scroll", look, { passive: true });
    look();
    new ResizeObserver(() => { if (sees && !pinned && el.isConnected) { const kept = sees; live.backTo(el, kept); requestAnimationFrame(() => { sees = kept; }); } }).observe(el);
  });
}

/**
 * KitExtras' autoFocus: a field marked data-af takes the focus when its id first appears on this screen: on the screen's first
 * paint, or when a setState shows it (the email field after Create); never again while it stays (a repaint, a quiet reload).
 */
let AF_SHOWN = new Set();
function focusNew(view, same) {
  const now = new Set();
  let focus = null;
  view.querySelectorAll("[data-af]").forEach((el) => {
    const id = el.getAttribute("data-af");
    if (!id) return;
    now.add(id);
    if (!focus && !(same && AF_SHOWN.has(id))) focus = el;
  });
  AF_SHOWN = now;
  if (focus && typeof focus.focus === "function") {
    try { focus.focus({ preventScroll: true }); } catch { /* not focusable */ }
  }
}

/**
 * onAppear (nodes.js appearAt): each node's action runs once as it comes onto this screen, on the screen's first paint or when a
 * setState shows it; never again while it stays (a repaint, a quiet reload), and again if it goes and comes back. Run after the
 * paint has landed and been wired, one turn later, so an action that repaints does so on a finished page.
 */
let AP_SHOWN = new Set();
function appearNew(same) {
  const now = new Set();
  const due = [];
  for (const a of APPEARS) {
    now.add(a.key);
    if (!(same && AP_SHOWN.has(a.key))) due.push(a.action);
  }
  AP_SHOWN = now;
  for (const act of due) Promise.resolve().then(() => run(act)).catch(() => undefined);
}

let CURRENT_SCREEN = null;
function repaint(screen) {
  if (screen) CURRENT_SCREEN = screen;
  // The sign-in stage is up in the gate: a state change (its step) is for it. Nothing on it takes the one key.
  if (gateUp()) { paintGate(); if (typeof talkToFollow === "function") talkToFollow(); return; }
  const sc = CURRENT_SCREEN;
  if (!sc) return;
  // The same screen drawn again (a state change, a write's fetch, a quiet reload): what the person was doing in it is kept, the
  // field being typed in and every box's scroll (live.js holdView), and a box at its end stays there. Another screen starts fresh.
  const target = repaint._next || repaint._target || STACK[STACK.length - 1] || null;
  repaint._next = null;
  const same = !!target && repaint._target === target;
  const leftFor = same ? null : repaint._target;
  repaint._target = target;
  handlers = [];
  SUBMITS = [];
  PASTES = [];
  APPEARS = [];
  BT_PENDING = [];
  if (typeof draftKeepBegin === "function") draftKeepBegin();
  // Whatever was turning words over belongs to the DOM about to be replaced.
  stopFlips();
  IN_KIT = sc.look === "bots";
  let html;
  try { html = sc.root ? node(sc.root) : '<div class="pad">' + (sc.blocks || []).map(node).join("") + "</div>"; }
  finally { IN_KIT = false; }
  const view = $("view");
  // A page with its own ground (a Bots page is white) paints the view in it, so nothing dark shows around it
  // while it fades in. Every other page keeps the view's own.
  const ground = sc.theme && sc.theme.color && sc.theme.color.bg;
  view.style.background = typeof ground === "string" && /^#[0-9a-f]{3,8}$/i.test(ground) ? ground : "";
  // A desk page sits on the desk's own ground. A phone screen pushed from one
  // (the paywall, a live training session) keeps its own dark room.
  view.dataset.look = DESK && sc.look === "desk" ? "desk" : "legacy";
  const before = stageBefore(view);
  const live = window.TailzuLive;
  const held = same && live && live.holdView ? live.holdView(document) : null;
  if (leftFor && live && live.holdView) placeLeft(leftFor, live.holdView(document));
  const near = same ? nearEnds(view) : null;
  // Sideways rows: how many items each held, so one that gains an item slides to it (scrollX.js).
  const rows = same && typeof scrollXHold === "function" ? scrollXHold(view) : null;
  // His stage's box and the @ field: where they were, for after (stage.js, mention.js).
  if (typeof stagesBefore === "function") stagesBefore(view);
  view.innerHTML = html;
  // A stage glides its own steps in; a fade of the whole stage on top of that
  // would be two entrances. Anything else ends the onboarding if it was on.
  const staged = stageAfter(view, before);
  if (!staged) leaveOnboard();
  // A NEW SCREEN ARRIVES, IT DOES NOT SNAP. The first paint of a screen fades
  // its content in over the field, which stays where it was; a repaint of the
  // same screen — a state change mid-session — is instant, as it must be.
  if (repaint._id !== sc.screenId && view.firstElementChild && !staged) {
    view.firstElementChild.classList.add("tz-swap");
  }
  repaint._id = sc.screenId;
  // A ROOT THAT ASKS TO FILL GETS SOMETHING TO FILL. The phones lay every
  // screen in a flex column, so a root with `flex: 1` is the height of the
  // screen there. In a plain block that number means nothing, and a root
  // whose children are all placed absolutely — the live session: the field,
  // the caption, the end button — has no height of its own and collapsed to
  // zero: black, and a field with nowhere to be. The view becomes a column
  // for such a root, and only for such a root; a padded page is left alone.
  const root = view.firstElementChild;
  view.dataset.flex = root && parseFloat(getComputedStyle(root).flexGrow) > 0 ? "1" : "0";
  startFlips();

  bindHandlers(view);
  // A code field (keyboard "code") is written in capitals, as it is shown.
  const valueOf = (el) => (el.getAttribute("data-kb") === "code" ? String(el.value).toUpperCase() : el.value);
  view.querySelectorAll("[data-s]").forEach((el) => {
    const act = SUBMITS[Number(el.getAttribute("data-s")) - 1];
    if (act) el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); setStatePath(el.getAttribute("data-bind"), valueOf(el)); void run(act); } });
  });
  view.querySelectorAll("[data-bind]").forEach((el) => {
    const path = el.getAttribute("data-bind");
    if (!path) return;
    const kept = el.getAttribute("data-keep");
    el.addEventListener("input", () => { setStatePath(path, valueOf(el)); if (kept && typeof draftKeepTyped === "function") draftKeepTyped(kept); });
  });
  // A picture or a file pasted into a box that takes one goes on the message (media.js mediaPasted); words paste as words.
  view.querySelectorAll("[data-pf]").forEach((el) => {
    const act = PASTES[Number(el.getAttribute("data-pf")) - 1];
    if (act && typeof mediaPasted === "function") el.addEventListener("paste", (e) => { void mediaPasted(e, act); });
    // And files dropped on its box go the same way (media.js mediaDropBox, asked by shareIn.js).
    if (act) el.__tzPaste = act;
  });
  // A committed pill. `onComplete` is the phones' name for it and the catalog
  // sends the same tree to both, so the name is honoured rather than renamed.
  view.querySelectorAll("[data-ev='onComplete']").forEach((el) => {
    const ref = (sc.root && findEvent(sc.root, "onComplete")) || null;
    if (ref) el.addEventListener("click", () => { void run(ref); });
  });
  view.querySelectorAll("[data-toggle]").forEach((el) => {
    const path = el.getAttribute("data-toggle");
    if (!path) return;
    el.addEventListener("click", () => { setStatePath(path, !truthy(stateAt(path))); repaint(); });
  });
  wireChat(view, sc);
  wireMic(view, sc);
  wireField(view);
  // Live pages: a layer over each slot this paint drew (liveView.js).
  if (typeof wireLive === "function") wireLive(view);
  // Sites signed in or read on this computer: a layer over each slot this paint drew (siteView.js).
  if (typeof wireSite === "function") wireSite(view);
  // Last: the living tiles and cards (an overlay card is lifted out to the body, after everything above is wired), his stage and
  // its thought (stage.js), the @ field moved back in (mention.js).
  mountBotTiles(view);
  if (held) live.restoreView(document, held);
  else if (RETURN_TO === target && target && live && live.restoreView && PLACES.has(placeOf(target))) live.restoreView(document, { scrolls: PLACES.get(placeOf(target)), focus: null });
  if (RETURN_TO === target) RETURN_TO = null;
  if (rows) scrollXFollow(view, rows);
  // The kept boxes: which came onto the screen (asked for), which stayed (a change?), which went (draftKeep.js).
  if (typeof draftKeepMount === "function") draftKeepMount(same);
  keepEnds(view, near);
  focusNew(view, same);
  appearNew(same);
  // Whether this screen's bot takes the one key now (listen.js).
  if (typeof talkToFollow === "function") talkToFollow();
  document.querySelectorAll("#tabs .tab, #mtabs .mtab").forEach((b) => {
    b.setAttribute("aria-current", String(b.dataset.tab === TAB_ID && STACK.length <= 1));
  });
}
