/**
 * ASK, IN THE MAIN PROCESS: the guide's window, the question's microphone,
 * and the agent's hands (agent.js), wired to each other.
 *
 * Tap Alt twice (desktop.agent.tapKey) and say something about the app in
 * front. The recorder records one clip in "ask" mode (recorder/), ended by
 * the first real pause, Alt twice again, or a ceiling; it comes here whole,
 * and the agent asks /v1/agent with it and a text snapshot of the screen
 * (driver.js). What comes back is drawn by the guide (guide.html): the card,
 * the ring, Blip pointing; what is done is done by the driver, risky things
 * only after "Do it" on the card or Alt twice.
 *
 * The question is streamed as well (desktop.agent.liveStream): its words come
 * here as they are said, and the agent matches them against the screen while
 * they are still being said (a tentative ring), then answers from the
 * stream's text with no transcription to wait for. A question about something
 * drawn sends one picture of it, cropped here, only once the card has been
 * answered "Allow once" or "Always for <app>".
 *
 * The card grows out of the pill (main.js pillAsk): the pill's halves part,
 * the card is opened on the pill's display and tied to it by a thread, and
 * the pill's bead follows the card's phase until the card folds back into it.
 * While it explains, the answer may mark up the screen (draw), in the guide
 * window's own coordinates.
 *
 * The same window also carries Blip while a dictation records (peek): small,
 * over the text box at the cursor, reading over their shoulder, and gone when
 * the words have landed. createPeekWatch (peek.js) is what asks where the
 * cursor is while the dictation runs (main.js wires it to dictation's
 * moments); the peek itself only ever shows when no question has the guide.
 *
 * A task asked on the phone (askQuiet) is the same run with none of that: no
 * Blip, no card, no voice, no microphone. Its answer is read on the phone.
 *
 * Beside it: pillAsk.js (what a question may do with the pill) and
 * askSetup.js (the main process's side of Ask's one-time setup card in the
 * app window: what is allowed on this computer, and the card's buttons).
 *
 * Kept apart from main.js, with everything it needs handed in, so the order
 * of what happens can be read in one place and tested without Electron.
 */
const agentCore = require("./run/agent.js");
const { voiceAnswer } = require("./voiceAnswer.js");
const { PEEK_STATES, PEEK_GONE_MS, PEEK_HOME_MS, peekFrame } = require("./peek.js");

// What the guide can draw (guide/ draw).
const MARKS = new Set(["box", "circle", "underline", "highlight", "arrow", "number", "label", "path"]);
/** The events of Ask's stream this build handles itself (agent.js onEvent and its terminals): any other goes to the pages. */
const KNOWN_EVENTS = new Set(["heard", "say", "point", "draw", "card", "steps", "progress", "open", "flow", "ui",
  "action", "device", "done", "error", "look", "approve", "handover", "ask", "job", "field", "receipt", "task"]);
/** The card's text sizes, smallest to largest; 1 is as it was drawn. */
const TEXT_SCALES = [0.9, 1, 1.15, 1.3, 1.5, 1.75];
// The ones drawn round (or under, or over) a frame.
const FRAMED = new Set(["box", "circle", "underline", "highlight"]);

/** A sentence out loud, as a message for the guide (or the pill, talk.js). The
 *  built-in voice with a real locale, by default: the server's voice
 *  (/v1/speak, the read-aloud voice chosen in Settings) counts its words
 *  against the month's, and Ask must never use up what dictation needs.
 *  Where the server turns it on, and it fails, the built-in voice still
 *  speaks. `c`: { authorizedFetch, num, bool }. */
async function voiceOf(c, text, opts) {
  const rate = c.num("desktop.agent.voiceRate", 1.04);
  if (c.bool("desktop.agent.serverVoice", false)) {
    try {
      const res = await c.authorizedFetch("/v1/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, format: "mp3" }),
        signal: AbortSignal.timeout(Math.max(1000, c.num("desktop.agent.voiceFetchMs", 8000))),
      });
      if (res.ok) return { type: "voice", audio: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg" };
    } catch { /* the built-in voice */ }
  }
  return { type: "voice", text, speak: true, locale: (opts && opts.locale) || "", rate };
}

function createAsk(ctx) {
  const { BrowserWindow, screen, ipcMain, knobs: K } = ctx;
  const num = K.num, bool = K.bool, str = K.str, txt = K.txt;
  // Handed in by the tests, which play a Mac and a Windows PC on any machine.
  const platform = ctx.platform || process.platform;

  let win = null;          // the guide's window
  let bounds = null;       // where it is, in screen DIP
  let ready = false;
  const queue = [];        // what to send once it has loaded
  // THE CARD'S OWN WINDOW (desktop.guide.companion, on): Blip over the pill, his antenna and the card hanging from it, in a
  // small window that takes its own clicks, while the window over the screen (`win`) only draws the rings and the marks
  // and never takes one. Decided when the overlay is made; both follow it until they go.
  let split = false;
  let cwin = null;         // the card's own window
  let cready = false;
  const cqueue = [];
  let session = 0;         // the recorder session that is a question, while one records
  let listening = false;
  let listenTimer = null;
  let clipDue = false;     // a question's clip is still to come back from the recorder
  let clipTimer = null;
  let onAudio = null;      // who the next recorded question is for (begin, or an ASK's reply)
  let reply = null;        // the ASK's reply it is, when it is one
  // An ASK said and waiting for its answer, the microphone NOT open: the next press of the one key (or Alt twice)
  // opens it for the answer. Nobody answering in replyWaitMs: the run ends quietly.
  let replyWait = null, replyTimer = null;
  /**
   * THE CONVERSATION (desktop.agent.thread, on). The person's word for it is a thread; it is called a conversation
   * here because "the thread" in this file and in guide/ is already the line that ties the card to the pill.
   *
   * Ask is a conversation, not a question. Alt twice starts it, and it goes on until Ask is turned off. Each answer
   * stays on the card; once it has been said the microphone opens again, the way an ASK's reply opens it
   * (askOpensMic), and the next question is asked and answered IN THE SAME CARD, the turns before it kept small
   * above it (guide/messages.js turn). Each question is a run of its own (agent.js begin, step 0 of a new /v1/agent
   * run): the server remembers the conversation itself, every Ask with its answer kept in the person's context and
   * fed to step 0. The earlier turns are NOT sent as the request's `history`: the server reads a run's mode from
   * the first `said` in its history and takes any `did` in it as "this run has acted already", so an earlier turn
   * there would have a new question answered as the old one's follow-up (TAILZU-BACKEND src/agent/run.ts runStep).
   *
   * Turned off by Alt twice once it has had an answer, by Esc, or by the card's ✕ (cancel): only then does the card
   * go, and a run still at work in it stops with it. A turn's microphone waits up to threadIdleMs for someone to
   * speak; nobody does, and the conversation ends itself, so a microphone is never left open on a desk somebody
   * walked away from. The privacy rules are each run's own, every turn: a sensitive app, a private field or (with
   * them off) a private window refuses, and the refusal ends the conversation with its message. A dictation
   * starting while it is up does not end it: it stops listening (one microphone, never both) and listens again once
   * the dictation is over (dictationStarts). Off, Ask is what it was: one question, one card, gone doneMs after.
   *
   * `turns`: questions asked in it so far. `kept`: it has had an answer and the card is the conversation's now
   * (Alt twice is Ask off from then on). `quietAt`: when the open microphone gives up waiting; `answered`: the last
   * turn was answered, so the next gets a fresh threadIdleMs (a turn that failed buys no more time: a noisy room
   * that keeps tripping the microphone still ends it). `spoke`: someone has spoken into this turn's microphone.
   * `wake`: the waiting turn's go, once someone speaks (or its clip comes back). `paused`: a dictation has the
   * microphone. `tok`: which "open the microphone once the answer has been said" may still happen.
   */
  let convo = null;
  const threadOn = () => bool("desktop.agent.thread", true);
  // The server's idle time for this conversation (flow idleMs) over the knob, never past the ceiling here: an open
  // microphone is this computer's to limit.
  const threadIdleMs = () => Math.min(Math.max(100, num("desktop.agent.threadIdleMaxMs", 600000)),
    Math.max(100, convo && convo.idleMs ? convo.idleMs : num("desktop.agent.threadIdleMs", 120000)));
  // Counts the questions begun and thrown away, so a tap still waiting to
  // learn which app is in front can tell it has been overtaken.
  let asking = 0;
  let naming = 0;          // the question whose app is being named, until its run begins
  /**
   * A QUIET RUN (askQuiet): a task or a question sent to this computer from the phone (TAILZU-BACKEND src/computer, the
   * tasks surface). Nobody asked Ask anything HERE, so nothing of Ask's comes out: no Blip, no card, no ring, no voice, no
   * microphone. The answer goes to the chat it was asked in. The run and every rule of it are the same as any other's; only
   * what the guide is told is held back (hushed), except a card that needs an answer: what pays, sends or deletes is
   * still asked about on this screen, and the card goes away again once it has been answered.
   *
   * { goal, last, asked, out, left }: `last` is the last thing it said, `asked` that it stopped on a question, `out` that a
   * card of its is up, `left` that the last card was not agreed to. Null when no quiet run is on.
   */
  let hush = null;
  let confirmWait = null;  // the card's Do it / Not now, while it is up
  let confirmAt = 0;       // when that card was put up
  let permitWait = null;   // the picture card's Allow once / Always / Not now, while it is up
  let offered = null;      // the button on the card that is up (guide offer), until it is clicked or the card goes
  // THE LIVE STREAM'S WORDS, for the question recording now. Partials as they
  // come (shown to the agent as previews), the text so far with the clip, and
  // the stream's final text, which can arrive a moment after the clip or
  // just before it.
  let streamed = false;    // the question now recording goes to the stream too
  let streamText = "";     // what the stream has heard of it so far
  let finalText = null;    // the stream's last word on it, once that has come
  let finalWait = null;    // its clip, back and waiting a moment for that
  let previewing = false;  // the run has begun, and may be shown the words
  let woken = false;       // the question now being asked was opened by a spoken call
  // The driver's units: UI Automation reports physical pixels, AX reports
  // points, which are already Electron's DIP.
  const pixels = platform === "win32";
  let hideTimer = null;
  let goneTimer = null;    // the window itself going, after the card has folded away
  // THE PILL, while a question has it (main.js pillAsk): the phase it was
  // last given (null once it is given back), and where its capsule is, in
  // screen DIP, as main last said. The card is opened on that display and
  // tied to it (dock).
  let pillPhase = null;
  let pillAt = null;
  let drawSeq = 0;         // the marks' ids, d1, d2, ...: never reused, so one fading out is never taken for a new one
  let marksHere = 0;       // marks drawn on the guide's display since it was put there, or last cleared
  // THE PEEK, while a dictation records: Blip is up (or ducking) over a text
  // box in the guide's window, and the window's going once it has ducked.
  let peeking = false;
  /**
   * WHO HAS BLIP. There is one of him, and three windows that draw him: the pill's (and his resting window at the screen's
   * edge, main.js), the peek's over a text box, and the card's. `blipWith` is where he is out of the pill: "peek", "card"
   * (from its page having drawn him until it says he is home), or "" when the pill has him. Whoever is done with him gives
   * back only its own (blipHome): a question's show used to give him back whoever had him, meaning the peek, so a
   * conversation's second question, and the "didn't catch that" card, put a second Blip at the foot of the screen beside
   * the one talking, for as long as the conversation lasted.
   */
  let blipWith = "";
  let lentAt = 0;          // when the pill last heard that the peek has him
  function takeBlip(who) {
    if (typeof ctx.blipAway !== "function") return;
    // The pill draws him again by itself after a while (desktop.pill.blipAwayMaxMs), in case a peek's end is never told: in a
    // dictation longer than that he was in both places. Told again, now and then, while the peek is up.
    if (blipWith === who && !(who === "peek" && Date.now() - lentAt > num("desktop.pill.blipAwayMaxMs", 90000) / 3)) return;
    // Held: Ask always gives him back, and a conversation can run on far past the time a peek's Blip is lent for.
    try { ctx.blipAway(true, who === "card" ? { held: true } : undefined); blipWith = who; lentAt = Date.now(); } catch { /* the pill keeps him */ }
  }
  /** Back with the pill, from `who` (from wherever he is, when not said). */
  function blipHome(who) {
    if (!blipWith || (who && blipWith !== who)) return;
    blipWith = "";
    try { ctx.blipAway(false); } catch { /* the pill shows him again on its own */ }
  }
  let peekGone = null;
  // The last look said the Mac has not let Tailzu see the screen
  // (no_screen_permission), until a look says otherwise: the setup card's
  // "Restart Tailzu to finish" when the system says it has.
  let screenDenied = false;
  // None of this file's timers keeps a process alive by itself: in the app
  // Electron does that, and the tests end when their run does.
  const soft = (t) => { if (t && typeof t.unref === "function") t.unref(); return t; };
  /** A line for ask.log (main.js): what started a question, and whether Blip came out for it. Never what was said. */
  const diag = (line) => { try { if (typeof ctx.diag === "function") ctx.diag(line); } catch { /* the log only */ } };
  let showAt = 0;          // when the last question was put up, for the log
  let outCheck = null;     // the check that his page took him from the pill

  // ---- the window ---------------------------------------------------------------
  function displayFor(pt) {
    return pt ? screen.getDisplayNearestPoint({ x: Math.round(pt.x), y: Math.round(pt.y) }) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  }
  /** What the window covers on a display. On a Mac the whole display: the
   *  menu bar's items (File, Edit, ...) are things to point at, and a window
   *  over the work area starts just below them. On Windows the work area: a
   *  topmost window over the taskbar too reads to Windows as a full-screen
   *  app, and it holds back notifications for one. */
  function areaOf(display) {
    return platform === "darwin" && display.bounds ? display.bounds : display.workArea;
  }
  /** How far in from the window's edges the card keeps: the menu bar and
   *  the Dock, on a Mac; nothing on Windows. */
  function insetOf(display, b) {
    const wa = display.workArea || b;
    return {
      top: Math.max(0, wa.y - b.y), left: Math.max(0, wa.x - b.x),
      right: Math.max(0, b.x + b.width - (wa.x + wa.width)), bottom: Math.max(0, b.y + b.height - (wa.y + wa.height)),
    };
  }
  const sameRect = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  /** The guide's window over `display`, made or moved there. True when it
   *  was (and the card has been told its new area, and where the pill is
   *  from there); false when it was already there. */
  function ensureWindow(display) {
    const area = areaOf(display);
    if (win && !win.isDestroyed()) {
      if (!sameRect(bounds, area)) {
        bounds = Object.assign({}, area);
        ctx.setBoundsExactly(win, bounds);
        // The marks up were drawn in the window's coordinates on the display
        // it has left: kept, a circle round a menu on one screen went on
        // being drawn on the other, round whatever was there. They go; the
        // answer draws on in this one's.
        send({ type: "clear" });
        marksHere = 0;
        send({ type: "area", inset: insetOf(display, bounds) });
        dock();
        return true;
      }
      return false;
    }
    bounds = Object.assign({}, area);
    ready = false;
    queue.length = 0;
    marksHere = 0;
    if (!cwin || cwin.isDestroyed()) split = bool("desktop.guide.companion", true) && typeof ctx.loadPage === "function";
    // THE PILL'S RECIPE: never focused (the app you asked about keeps the
    // keyboard, and a paste still lands in it), click-through except over the
    // card, over full-screen apps and every Space. A Mac's frameless panel is
    // let over the menu bar, which AppKit would otherwise push it below.
    const w = win = new BrowserWindow(Object.assign({}, bounds, {
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
      focusable: false, resizable: false, movable: false, hasShadow: false, show: false,
      // The window is never the active one (focusable: false), so on a Mac every click on the card is a "first" click,
      // which AppKit spends activating the window instead of handing to the button: Do it, Not now and Continue took two
      // clicks, or none. A first click goes to the button.
      acceptFirstMouse: true,
      ...(platform === "darwin" ? { type: "panel", enableLargerThanScreen: true } : {}),
      webPreferences: ctx.webPrefs({ backgroundThrottling: false }),
    }));
    try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* one space */ }
    w.setIgnoreMouseEvents(true, { forward: true });
    // Off by default: someone sharing their screen to show a colleague
    // "where's export" should be seen being shown. A knob for those who want
    // the guide out of every capture.
    if (bool("desktop.guide.contentProtection", false)) { try { w.setContentProtection(true); } catch { /* unsupported */ } }
    ctx.hardenWindow(w);
    w.webContents.once("did-finish-load", () => { if (win !== w) return; ready = true; for (const m of queue.splice(0)) w.webContents.send("guide", m); });
    // A page that crashed (the GPU, memory) leaves a window that is still
    // there and draws nothing, so every later run would go on unseen, its
    // Do it card included. It is thrown away instead, the run with it, and
    // the next card builds a new one. The pill and the recorder do the same.
    w.webContents.on("render-process-gone", () => {
      if (win !== w) return;
      console.warn("[ask] the guide's page went away; a new one is made for the next question");
      win = null; ready = false; bounds = null; shown = false; queue.length = 0;
      pageInside = false; boxInside = false; box = null;
      try { if (typeof ctx.cardTakesClicks === "function") ctx.cardTakesClicks(false); } catch { /* none */ }
      clearTimeout(goneTimer); goneTimer = null;
      // A peek in it went with it; the next caret builds a new one.
      peeking = false; clearTimeout(peekGone); peekGone = null; blipHome("peek");
      try { w.destroy(); } catch { /* already gone */ }
      // Nothing is left to fold back into the pill: it is given back at once.
      cancel("guide gone");
    });
    // Only this window's own close: a late one from a window already
    // replaced must not forget the new one.
    w.on("closed", () => { if (win === w) { win = null; ready = false; bounds = null; pageInside = false; boxInside = false; box = null; try { if (typeof ctx.cardTakesClicks === "function") ctx.cardTakesClicks(false); } catch { /* none */ } } });
    // The server's UI bundle when main hands a loader in (uiBundle.js), the built-in page otherwise.
    if (typeof ctx.loadPage === "function") {
      // From a bundle only where this app's loader serves a page with its query (tailzuGuide.pageQueryOk): before it, both
      // windows came up empty from one (scripts/ui-bundle.js NOT_NAMED).
      if (split) ctx.loadPage(w, "guide", { query: { layer: "marks" }, needs: "tailzuGuide.pageQueryOk" }); else ctx.loadPage(w, "guide");
    } else w.loadFile("src/agent/guide/guide.html");
    send({ type: "area", inset: insetOf(display, bounds) });
    dock();
    return true;
  }
  /** Which window a message is for, split in two: the overlay draws what is on the screen (rings, marks, the peek), the
   *  card's own window everything of the card and Blip; both hear when a question shows and goes. */
  const OVERLAY_ONLY = new Set(["draw", "clear", "area", "point", "unpoint", "peek", "peekLevel", "unpeek", "dock", "cursor"]);
  function routeOf(m) {
    if (!split) return "overlay";
    const t = m && m.type;
    // The server's ui commands go to both halves: the card's (its text size) and the marks layer's (a board).
    if (t === "show" || t === "hide" || t === "ui") return "both";
    return OVERLAY_ONLY.has(t) ? "overlay" : "card";
  }
  function send(m) {
    const to = routeOf(m);
    if (to !== "card" && win && !win.isDestroyed()) { if (ready) win.webContents.send("guide", m); else queue.push(m); }
    if (to !== "overlay" && cwin && !cwin.isDestroyed()) { if (cready) cwin.webContents.send("guide", m); else cqueue.push(m); }
  }
  /**
   * THE CARD'S OWN WINDOW, made or moved: as wide as the card, as tall as it may grow, standing on the pill (or, with no
   * pill to stand on, low and centred on the display). Blip is at its foot, over the pill; the card hangs above him.
   * It is never click-through: what is drawn in it is its shape (guide:shape), so the system itself gives it every click
   * on Blip or the card and the app below every other one. Where shapes are not offered (a Mac) it lets clicks through
   * except where its page says the pointer is on one of them (guide:mouse).
   */
  /**
   * WHERE BLIP AND THE CARD STAND: the spot on the display that covers least of what is on it. Each candidate is where his
   * feet are (the column's bottom middle): the bottom corners and middle, and the sides a little above the middle. What
   * they would cover is weighed: the answer's rings and marks most (that is what the answer is about), then what has the
   * cursor and the pointer, then the window's text and controls. The card is counted at the size it was last, open or
   * not, so opening it never has to move them. They move only for a spot clearly better than where they are.
   */
  let busyRects = [];          // what is on the screen, screen DIP: { x, y, w, h, wt }
  let markRects = [];          // the answer's rings and marks, screen DIP
  let spotAt = null;           // where they stand now: { cx, bottom, display id }
  let cardH = 200;             // the card's height when it was last drawn
  const colW = () => Math.round(Math.max(200, num("desktop.guide.width", 348) * textScale() + 32));
  function candidates(area) {
    const m = num("desktop.guide.companionMargin", 12), w = colW();
    const left = area.x + w / 2 + m, right = area.x + area.width - w / 2 - m, mid = area.x + area.width / 2;
    const low = area.y + area.height - m, high = area.y + area.height * .6;
    return [{ cx: right, bottom: low }, { cx: left, bottom: low }, { cx: mid, bottom: low }, { cx: right, bottom: high }, { cx: left, bottom: high }];
  }
  /** What a spot would cover: Blip's box, the antenna's reach and the card above it. */
  function footprint(c) {
    // Blip at his biggest (he grows while he listens: guide/frame.js growTarget).
    const bh = num("desktop.guide.blipHeight", 84) * Math.max(1, num("desktop.guide.growListening", 2.2)), w = num("desktop.guide.width", 348) * textScale();
    const blipBox = { x: c.cx - bh * .8, y: c.bottom - bh * 1.25, w: bh * 1.6, h: bh * 1.25 };
    const top = blipBox.y - num("desktop.guide.antennaReach", 46) - cardH;
    return [blipBox, { x: c.cx - w / 2, y: top, w, h: cardH }];
  }
  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  function costOf(c) {
    const parts = footprint(c);
    let cost = 0;
    const p = screen.getCursorScreenPoint();
    const pointer = { x: p.x - 40, y: p.y - 40, w: 80, h: 80, wt: num("desktop.guide.spotPointer", 6) };
    for (const r of [...busyRects, ...markRects, pointer]) for (const f of parts) cost += overlap(f, r) * r.wt;
    return cost;
  }
  function safestSpot(display) {
    const area = display.workArea || display.bounds;
    const all = candidates(area).map((c) => ({ c, cost: costOf(c) }));
    let best = all[0];
    for (const o of all) if (o.cost < best.cost) best = o;
    // Where they are, kept unless another spot is clearly better: no hopping about for a few pixels.
    if (spotAt && spotAt.display === display.id) {
      const here = all.find((o) => Math.abs(o.c.cx - spotAt.cx) < 2 && Math.abs(o.c.bottom - spotAt.bottom) < 2);
      if (here && best.cost > here.cost * num("desktop.guide.spotKeep", .7) - 400) best = here;
    }
    return best.c;
  }
  function companionBounds(display, spot) {
    const area = display.workArea || display.bounds;
    const w = colW();
    const tall = Math.max(240, Math.min(area.height - 16, num("desktop.guide.companionMaxH", 760)));
    const x = Math.round(Math.max(area.x, Math.min(area.x + area.width - w, spot.cx - w / 2)));
    const y = Math.round(Math.max(area.y, spot.bottom - tall));
    return { x, y, width: w, height: Math.round(spot.bottom - y) };
  }
  /** Over to the safest spot, if it is somewhere else: a short glide, not a jump. */
  let glideTimer = null, goTok = 0;
  /** Plain data of at most 4 KB as JSON (a note between our pages), or undefined. */
  const smallNote = (v) => { try { const j = JSON.stringify(v); return j && j.length <= 4096 ? JSON.parse(j) : undefined; } catch { return undefined; } };
  function placeCompanion(display) {
    if (!split || !cwin || cwin.isDestroyed()) return;
    const cb = cwin.getBounds();
    const d = display || displayFor({ x: cb.x + cb.width / 2, y: cb.y + cb.height / 2 });
    // The whole of him (guide/body.js): where he goes, and when, is his page's to say; it is told what there is.
    if (bodyMode()) { sendWhere(d); return; }
    const spot = safestSpot(d);
    const to = companionBounds(d, spot);
    spotAt = { cx: spot.cx, bottom: spot.bottom, display: d.id };
    glideTo(to, 160);
  }
  /** The card's window over to `to` in `ms`: eased in and out when it is a walk (over a fifth of a second), a quick
   *  glide when it is not; `done` once it is there. Not out (nothing in it to see move), or motion reduced: at once. */
  function glideTo(to, ms, done) {
    if (!cwin || cwin.isDestroyed()) { if (done) done(); return; }
    const from = cwin.getBounds();
    clearInterval(glideTimer);
    if (sameRect(from, to) || !ms || !companionOut || reducedMotion()) { if (!sameRect(from, to)) ctx.setBoundsExactly(cwin, to); if (done) done(); return; }
    const walk = ms > 200;
    let i = 0;
    const steps = Math.max(8, Math.round(ms / 20));
    glideTimer = setInterval(() => {
      if (!cwin || cwin.isDestroyed()) { clearInterval(glideTimer); return; }
      i++;
      const u = i / steps, k = walk ? u * u * (3 - 2 * u) : 1 - Math.pow(1 - u, 3);
      const lerp = (a, b) => Math.round(a + (b - a) * k);
      try { cwin.setBounds({ x: lerp(from.x, to.x), y: lerp(from.y, to.y), width: to.width, height: to.height }); } catch { /* gone */ }
      if (i >= steps) { clearInterval(glideTimer); ctx.setBoundsExactly(cwin, to); if (done) done(); }
    }, 20);
  }
  /**
   * THE WHOLE OF HIM (desktop.guide.body, guide/body.js): his page is told what there is (sendWhere) and says what it
   * wants done (guide:go, guide:blip). Where he stands, when he walks, how he comes off the pill and goes home: all of
   * it is the page's, which the server can change (uiBundle.js) without a release. This side only does what a page
   * cannot: move its window, and have the pill let go of him or take him back.
   */
  const bodyMode = () => split && bool("desktop.guide.body", true);
  let companionOut = false;    // the card's window has Blip (from showCompanion until companionAway)
  let homeTimer = null;        // the card has gone: the page has this long to take him home, or he is handed back anyway
  /**
   * WHAT THERE IS, for his page (a "where" message): its window, the work area, where Blip is now (the pill's Blip, or
   * resting at the screen's edge: `edge`), and every spot he and the card could stand in with what each would cover
   * (cost) and the margin, so it can choose for itself. Screen DIP throughout.
   */
  function whereFacts(display) {
    const cb = cwin && !cwin.isDestroyed() ? cwin.getBounds() : null;
    const d = display || (cb ? displayFor({ x: cb.x + cb.width / 2, y: cb.y + cb.height / 2 }) : screen.getPrimaryDisplay());
    const area = d.workArea || d.bounds;
    let pillBlip = null;
    try { pillBlip = typeof ctx.pillBlip === "function" ? ctx.pillBlip() : null; } catch { pillBlip = null; }
    if (pillBlip && !(Number.isFinite(pillBlip.x) && Number.isFinite(pillBlip.y))) pillBlip = null;
    const spots = candidates(area).map((c) => ({ cx: Math.round(c.cx), bottom: Math.round(c.bottom), cost: Math.round(costOf(c)) }));
    return {
      type: "where", win: cb, work: { x: area.x, y: area.y, width: area.width, height: area.height },
      pillBlip: pillBlip ? { x: Math.round(pillBlip.x), y: Math.round(pillBlip.y), edge: !!pillBlip.edge } : null,
      spots, colW: colW(), margin: num("desktop.guide.companionMargin", 12), reduced: reducedMotion(),
    };
  }
  function sendWhere(display) { if (bodyMode() && cwin && !cwin.isDestroyed()) send(whereFacts(display)); }
  /**
   * DID HIS PAGE TAKE HIM? A few seconds after a question goes up, his page should have drawn him and the pill let go. If
   * not, the log says what his page was doing (whether it thought it could be seen, and where Blip was in it), and it is
   * asked to draw again: a page Windows had stopped drawing starts again when it is.
   */
  function checkOut() {
    showAt = Date.now();
    clearTimeout(outCheck);
    outCheck = soft(setTimeout(() => {
      outCheck = null;
      if (!shown || blipWith === "card" || !cwin || cwin.isDestroyed()) return;
      const wc = cwin.webContents;
      const ask = (js) => { try { return typeof wc.executeJavaScript === "function" ? Promise.resolve(wc.executeJavaScript(js, false)) : Promise.reject(new Error("no page to ask")); } catch (e) { return Promise.reject(e); } };
      ask('[document.visibilityState, typeof BODY === "object" ? JSON.stringify({ out: BODY.out, hidden: BODY.hidden, H: Math.round(BODY.H), phase: typeof PLAN === "object" ? PLAN.phase : "" }) : "no whole Blip on this page"].join(" ")')
        .then((v) => diag("blip still in the pill " + (Date.now() - showAt) + " ms after the question: page " + String(v).slice(0, 200) + "; window " + (cwin && !cwin.isDestroyed() ? (cwin.isVisible() ? "shown" : "hidden") + " " + JSON.stringify(cwin.getBounds()) : "gone")))
        .catch((e) => diag("blip still in the pill; his page did not answer: " + String((e && e.message) || e).slice(0, 120)));
      try { if (typeof wc.invalidate === "function") wc.invalidate(); } catch { /* nothing to draw again */ }
    }, Math.max(1000, num("desktop.guide.outCheckMs", 3000))));
  }
  /** He is home (guide:blip "home", or his page never said so in time): the pill has him, and his window lets go. */
  function handBack() {
    clearTimeout(homeTimer); homeTimer = null;
    if (shown) return;
    blipHome("card");
    // A frame or two of both, the same size and pose in the same place, rather than a frame of neither; and his page
    // told he is home, in case it was not the one that said so.
    soft(setTimeout(() => { if (!shown) { send({ type: "home" }); companionAway(); } }, 60));
  }
  /** Home at once, no walk: he is wanted elsewhere (a dictation). Nothing for a card that is up: it keeps him. */
  function homeNow() {
    if (shown || !companionOut) return;
    clearTimeout(homeTimer); homeTimer = null;
    send({ type: "home" });
    companionAway();
    blipHome("card");
  }
  const reducedMotion = () => bool("desktop.guide.reducedMotion", false);
  const shapes = () => platform !== "darwin" && bool("desktop.guide.companionShape", true);
  function ensureCompanion(display) {
    if (!split) return;
    if (cwin && !cwin.isDestroyed()) { placeCompanion(display); return; }
    const spot = safestSpot(display);
    spotAt = { cx: spot.cx, bottom: spot.bottom, display: display.id };
    const b = companionBounds(display, spot);
    cready = false;
    cqueue.length = 0;
    const w = cwin = new BrowserWindow(Object.assign({}, b, {
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true,
      focusable: false, resizable: false, movable: false, hasShadow: false, show: false,
      acceptFirstMouse: true,
      ...(platform === "darwin" ? { type: "panel", enableLargerThanScreen: true } : {}),
      webPreferences: ctx.webPrefs({ backgroundThrottling: false }),
    }));
    try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* one space */ }
    // Nothing drawn yet: nothing of it takes a click (one pixel, since an empty shape is the whole window again).
    if (shapes() && typeof w.setShape === "function") { try { w.setShape([{ x: 0, y: 0, width: 1, height: 1 }]); } catch { /* no shapes here */ } }
    else w.setIgnoreMouseEvents(true, { forward: true });
    if (bool("desktop.guide.contentProtection", false)) { try { w.setContentProtection(true); } catch { /* unsupported */ } }
    ctx.hardenWindow(w);
    // The card's text at the size they asked for (guide.ui "text"), before anything else is drawn in it.
    if (textScale() !== 1) cqueue.push({ type: "ui", act: "text", data: { scale: textScale() } });
    w.webContents.once("did-finish-load", () => { if (cwin !== w) return; cready = true; for (const m of cqueue.splice(0)) w.webContents.send("guide", m); });
    w.webContents.on("render-process-gone", () => {
      if (cwin !== w) return;
      console.warn("[ask] the card's page went away; a new one is made for the next question");
      cwin = null; cready = false; cqueue.length = 0; companionOut = false;
      // He went with it: the pill has him.
      blipHome("card");
      try { w.destroy(); } catch { /* already gone */ }
      cancel("guide gone");
    });
    w.on("closed", () => { if (cwin === w) { cwin = null; cready = false; } });
    ctx.loadPage(w, "guide", { query: { layer: "card" }, needs: "tailzuGuide.pageQueryOk" });
  }
  /** Both windows thrown away, quietly (nothing is up in them): the next show makes them again, split or not as asked. */
  function remakeWindows() {
    const a = win, b = cwin;
    win = null; ready = false; bounds = null; queue.length = 0;
    pageInside = false; boxInside = false; box = null;
    cwin = null; cready = false; cqueue.length = 0; companionOut = false;
    clearTimeout(goneTimer); goneTimer = null;
    try { if (typeof ctx.cardTakesClicks === "function") ctx.cardTakesClicks(false); } catch { /* none */ }
    peeking = false; clearTimeout(peekGone); peekGone = null; blipHome();
    for (const w of [a, b]) if (w && !w.isDestroyed()) { try { w.destroy(); } catch { /* already gone */ } }
  }
  /** Up, over the pill (its Blip is this one now). */
  function showCompanion() {
    if (!split || !cwin || cwin.isDestroyed()) return;
    if (!cwin.isVisible()) cwin.showInactive();
    try { cwin.setAlwaysOnTop(true, str("desktop.pill.level", "screen-saver"), 2); cwin.moveTop(); } catch { /* default level */ }
    companionOut = true;
    clearTimeout(homeTimer); homeTimer = null;
    // The whole of him: the pill lets go when his page says it has drawn him (guide:blip "out"). Else it lets go now.
    if (!bodyMode()) takeBlip("card");
  }
  /**
   * NOTHING IN IT ANY MORE. On Windows it is never hidden: a window Windows has hidden and shown again took no clicks at all
   * after it (scripts/guideClicks.js, on CI's Windows desktop: the first card answered, every one after it went nowhere),
   * as the old guide window did. It stays up with nothing drawn, its shape one pixel (its page sends no parts once Blip is
   * down), which costs nothing and takes nothing. Elsewhere it is hidden.
   */
  function companionAway() {
    companionOut = false;
    if (!cwin || cwin.isDestroyed()) return;
    if (platform === "win32" && !bool("desktop.guide.hideCompanionOnWindows", false)) {
      if (shapes() && typeof cwin.setShape === "function") { try { cwin.setShape([{ x: 0, y: 0, width: 1, height: 1 }]); } catch { /* no shapes here */ } }
      return;
    }
    try { cwin.hide(); } catch { /* gone */ }
  }

  // main.js hands in a raise that leaves the pill over the guide: the thread
  // comes out of the gap between the pill's halves only if the pill is drawn
  // over its first few pixels (main.js raiseGuide).
  function showWindow() {
    if (!win || win.isDestroyed()) return;
    clearTimeout(goneTimer); goneTimer = null;
    if (!win.isVisible()) win.showInactive();
    ctx.raisePill(win);
    // Split, the overlay never takes a click, and nothing in it needs the pointer.
    if (split) win.setIgnoreMouseEvents(true, { forward: true }); else feedCursor();
  }

  // Where the pointer is, in the window's own coordinates, every frame or two
  // (desktop.guide.cursorMs, 30 ms) while the window is up and only when it
  // moved. At ten a second a quick move onto a button and a click landed
  // before the window took clicks, and went to the app under the card. The
  // card works out from it
  // whether it is under the pointer (guide/messages.js TAKING CLICKS), which a pointer
  // that has not moved since the card arrived could never tell it otherwise.
  // It stops by itself once the window is hidden or gone.
  let cursorTimer = null;
  let cursorLast = "";
  // WHO SAYS THE CARD TAKES CLICKS: the page (the pointer it has seen, guide:mouse) or main itself, from the card's box
  // (guide:box) and where the pointer is now, every tick, moved or not. Either is enough; only both saying no lets the
  // clicks through again. `box` is in the window's own coordinates.
  let pageInside = false, boxInside = false, box = null;
  function applyMouse() {
    if (!win || win.isDestroyed()) return;
    const take = pageInside || boxInside;
    if (take) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
    // The pill's window lies over the foot of the card, where its buttons are: while the card takes clicks, the
    // pill takes none (main.js pill:hover asks takingClicks).
    if (typeof ctx.cardTakesClicks === "function") { try { ctx.cardTakesClicks(take); } catch { /* the pill keeps its own */ } }
  }
  /**
   * NOTHING ON IT ANY MORE: the window is hidden, except on Windows, where it stays shown with nothing drawn and every
   * click let through. A click-through window that Windows had hidden and shown again took no clicks at all after it:
   * the card asked for its clicks (setIgnoreMouseEvents(false)) and was visible, and every press on Do it, Not now or
   * the X went nowhere, on every card but the first (scripts/guideClicks.js, on CI's Windows desktop). Drawn empty it
   * costs nothing, and the 30 ms pointer check stops with the card (feedCursor).
   */
  function putWindowAway() {
    if (!win || win.isDestroyed()) return;
    if (platform === "win32" && !bool("desktop.guide.hideWindowOnWindows", false)) return;
    win.hide();
  }
  /** The window going: nothing of it takes clicks, and the pill has its own back. */
  function letClicksGo() {
    pageInside = false; boxInside = false; box = null;
    applyMouse();
  }
  function boxTest(x, y) {
    const b = box;
    const inside = !!b && shown && x >= b.x - b.slack && x <= b.x + b.w + b.slack && y >= b.y - b.slack && y <= b.y + b.h + b.slack;
    if (inside !== boxInside) { boxInside = inside; applyMouse(); }
  }
  function feedCursor() {
    if (cursorTimer) return;
    cursorTimer = setInterval(() => {
      try {
        // Hidden, gone, or (kept shown on Windows) with nothing on it: no card, no peek, nothing that takes a click.
        if (!win || win.isDestroyed() || !win.isVisible() || (!shown && !peeking && !box)) { clearInterval(cursorTimer); cursorTimer = null; cursorLast = ""; return; }
        const p = screen.getCursorScreenPoint();
        const b = win.getBounds();
        boxTest(p.x - b.x, p.y - b.y);
        const key = `${p.x - b.x},${p.y - b.y}`;
        if (key === cursorLast) return;
        cursorLast = key;
        send({ type: "cursor", x: p.x - b.x, y: p.y - b.y });
      } catch { clearInterval(cursorTimer); cursorTimer = null; cursorLast = ""; }
    }, Math.max(16, Math.min(200, num("desktop.guide.cursorMs", 30))));
    if (cursorTimer && cursorTimer.unref) cursorTimer.unref();
  }

  // ---- the pill ------------------------------------------------------------------
  /** Docked: on, and there is a pill to dock to. With desktop.guide.dock off
   *  the card is what it was before it had one, and the pill is left alone. */
  // Split, the pill has no part in a question: Blip and the card are their own (and find their own place).
  const docking = () => !split && typeof ctx.pillAsk === "function" && bool("desktop.guide.dock", true);
  /**
   * The pill to a phase of the question: "listening", "thinking", "showing",
   * "closing". Main says no while a dictation has it (null). Each phase once:
   * the same one again is asked of main only when the card needs to know
   * where the pill is now (`fresh`, at show, which is always a question's
   * first phase: main puts the pill under the cursor for it). Returns the
   * capsule in screen DIP, or null.
   */
  function pillTo(phase, fresh) {
    if (!docking()) return null;
    // Never had it: there is nothing to close.
    if (phase === "closing" && pillPhase === null) return null;
    if (!fresh && phase === pillPhase) return pillAt;
    let r = null;
    // `bare`: the card is closed, so the pill under Blip goes and he stands alone (pill/bots.js).
    try { r = ctx.pillAsk(phase, !!fresh, { bare }); } catch (e) { console.warn("[ask] the pill would not take the question:", (e && e.message) || e); }
    pillPhase = phase;
    if (phase !== "closing") {
      const ok = r && [r.x, r.y, r.w, r.h].every((v) => typeof v === "number" && Number.isFinite(v)) && r.w > 0 && r.h > 0;
      const was = pillAt;
      pillAt = ok ? { x: r.x, y: r.y, w: r.w, h: r.h } : null;
      // Taken back mid-card (an error of dictation's said on the pill, "Out
      // of words this month", then the next phase), main puts it under the
      // cursor again, which can be elsewhere: the card is told, or its
      // thread would go on rising from where the pill was. At show the
      // caller tells it.
      if (!fresh && shown && !sameCapsule(was, pillAt)) dock();
    }
    return pillAt;
  }
  const sameCapsule = (a, b) => (!a && !b) || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
  /** The next phase, for a card that is up; nothing for one put away. */
  function phaseTo(phase) { if (shown) pillTo(phase); }
  /** The pill back to dictation: at rest, unless a dictation has it by now. */
  function letPill() {
    if (pillPhase === null) return;
    pillPhase = null; pillAt = null;
    try { ctx.pillAsk(null); } catch (e) { console.warn("[ask] the pill would not let go:", (e && e.message) || e); }
  }
  /**
   * Tell the card where the pill is, in its window's own coordinates, so it
   * grows from it (guide/ dock). `pill: null` when no question has the pill
   * (off, or a dictation's): the card grows from a seed of its own. And
   * `seed: false` with it when the pill is on another display than the guide
   * (a ring there took it there): no seed, no tether, the card placed as it
   * was before it had a pill. The pill never follows the guide.
   */
  function dock() {
    if (!bounds) return;
    const r = pillAt;
    if (!r) { send({ type: "dock", pill: null }); return; }
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const here = cx >= bounds.x && cx < bounds.x + bounds.width && cy >= bounds.y && cy < bounds.y + bounds.height;
    send(here ? { type: "dock", pill: { x: r.x - bounds.x, y: r.y - bounds.y, w: r.w, h: r.h } } : { type: "dock", pill: null, seed: false });
  }
  /** A screen frame (the driver's units) in screen DIP, or null. */
  function dip(frame) {
    if (!Array.isArray(frame) || frame.length !== 4) return null;
    let [x, y, w, h] = frame.map(Number);
    if (![x, y, w, h].every(Number.isFinite)) return null;
    if (pixels) {
      try {
        const r = screen.screenToDipRect(null, { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) });
        x = r.x; y = r.y; w = r.width; h = r.height;
      } catch { /* as they are: right on a display at 100% */ }
    }
    return { x, y, w, h };
  }
  /** A screen point (the driver's units, [x, y]) in screen DIP, or null. */
  function dipPoint(pt) {
    if (!Array.isArray(pt) || pt.length !== 2) return null;
    let [x, y] = pt.map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (pixels && typeof screen.screenToDipPoint === "function") {
      try {
        const q = screen.screenToDipPoint({ x: Math.round(x), y: Math.round(y) });
        x = q.x; y = q.y;
      } catch { /* as it is: right on a display at 100% */ }
    }
    return { x, y };
  }
  /** A DIP rectangle as the guide window's own coordinates. */
  function local(r) { return r && bounds ? [r.x - bounds.x, r.y - bounds.y, r.w, r.h] : null; }
  function localPoint(p) { return p && bounds ? { x: p.x - bounds.x, y: p.y - bounds.y } : null; }

  // ---- the marks -----------------------------------------------------------------
  // What the agent draws (agent.js draw) comes in the driver's units, frames
  // [x, y, w, h] and points [x, y], and goes to the guide in its window's own.
  // A mark is drawn where the guide is or not at all: one with any part off
  // its window is dropped. The window moves for a mark only when it is the
  // first on the guide's display and lies on another (draw): the card opens
  // on the pill's display, under the pointer, and the app asked about can
  // be on the next one, where every mark of an answer that only draws
  // ("1, 2, 3") was dropped.
  const onWindow = {
    frame: (f) => !!bounds && f[2] >= 0 && f[3] >= 0 && f[0] < bounds.width && f[1] < bounds.height && f[0] + f[2] > 0 && f[1] + f[3] > 0,
    point: (p) => !!bounds && p[0] >= 0 && p[1] >= 0 && p[0] <= bounds.width && p[1] <= bounds.height,
  };
  function markFrame(f) {
    const r = dip(f), l = r && local(r);
    return l && onWindow.frame(l) ? l : null;
  }
  function markPoint(p) {
    const q = dipPoint(p), l = q && bounds ? [q.x - bounds.x, q.y - bounds.y] : null;
    return l && onWindow.point(l) ? l : null;
  }
  /** A frame or a point, by its length, as the guide's own. */
  const markSpot = (s) => (Array.isArray(s) && s.length === 4 ? markFrame(s) : markPoint(s));
  /** The guide's draw message for a mark, or null when it is not to be drawn. */
  function markOf(mark) {
    const m = mark && typeof mark === "object" ? mark : {};
    const kind = String(m.kind || "");
    if (!MARKS.has(kind) || !bounds) return null;
    const out = { type: "draw", id: "", kind };
    if (m.frame != null) { if (!(out.frame = markFrame(m.frame))) return null; }
    if (m.at != null) { if (!(out.at = markSpot(m.at))) return null; }
    if (m.from != null || m.to != null) {
      out.from = markSpot(m.from); out.to = markSpot(m.to);
      if (!out.from || !out.to) return null;
    }
    if (m.points != null) {
      if (!Array.isArray(m.points) || m.points.length < 2) return null;
      out.points = m.points.map(markPoint);
      if (out.points.some((p) => !p)) return null;
    }
    // Somewhere to draw it, of the kind it needs: a ring, a line under or a
    // swipe over goes round a frame, an arrow from one place to another, a
    // path through its points. The guide draws what it is sent, and a box
    // sent only a point had nothing to go round.
    if (FRAMED.has(kind) ? !out.frame : kind === "arrow" ? !out.from : kind === "path" ? !out.points : !out.frame && !out.at) return null;
    if (m.closed === true) out.closed = true;
    const n = Math.round(Number(m.n));
    if (Number.isFinite(n) && n >= 1 && n <= 9) out.n = n;
    // A number is its numeral (the card's step 2 is the badge "2"), and a
    // label is its words: without them there is nothing to show.
    else if (kind === "number") return null;
    const text = typeof m.text === "string" ? m.text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48) : "";
    if (text) out.text = text;
    else if (kind === "label") return null;
    return out;
  }
  /** Where a mark is, in screen DIP: the middle of its frame, or its first
   *  point. Null when it has no place to be, or is no mark the guide draws. */
  function markPlace(mark) {
    const m = mark && typeof mark === "object" ? mark : {};
    if (!MARKS.has(String(m.kind || ""))) return null;
    const s = [m.frame, m.at, m.from, Array.isArray(m.points) ? m.points[0] : null].find((v) => Array.isArray(v));
    if (!s) return null;
    if (s.length === 4) { const r = dip(s); return r && { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }
    return dipPoint(s);
  }

  // ---- what the agent drives ---------------------------------------------------
  // What agent.js calls (its §3 guide), turned into the guide window's
  // messages. When the card goes away is the agent's to say (hide), except
  // for what only this file knows about (a question nobody said: cardError).
  let shown = false;
  /**
   * THE CARD ON DEMAND (desktop.agent.cardOnDemand, on by default). A question is asked, heard, worked on and answered from the
   * pill and out loud: the guide's window is up (its voice, its rings and marks), but its card is not drawn (`bare`). It opens
   * when it is wanted: a press on the pill, their asking to see it (the server's CARD), or a card that needs an answer (a
   * confirm, an approval, the picture card, an offer). With the voice off nothing would show at all, so then it opens as before.
   */
  let bare = false;
  function onDemand() { return bool("desktop.agent.cardOnDemand", true) && bool("desktop.agent.speak", true) && !voiceOff(); }
  /** The card, drawn now: it grows out of the pill with what the question has said so far. */
  function openCard() {
    if (!shown || !bare) return;
    bare = false;
    send({ type: "card" });
    // Docked, the pill under him comes back: the card's thread rises from it.
    if (docking() && pillPhase && pillPhase !== "closing" && typeof ctx.pillBare === "function") { try { ctx.pillBare(false); } catch { /* the pill keeps how it was */ } }
  }
  /** A card with a question on it, and the wait for its answer: `pick` turns
   *  what the guide (or Alt twice) answered into what the agent is given,
   *  `silent` is what no answer is. */
  /** The ids the card on screen may answer with, besides its main button and the two named ones (approve/deny/edit). */
  let cardButtons = new Set();

  /**
   * THE ONE MOMENT THIS WINDOW MAY TAKE THE KEYBOARD: a card with boxes to type into. Off again the moment it is
   * answered. `setFocusable` is the whole of it on Windows and Linux; on a Mac a panel also has to be told it may become
   * the key window, which `setFocusable` does. Giving focus BACK to the app they were in is the caller's (agent.js uses
   * the driver's `open`), because only it knows which app that was.
   */
  function keyboard(on) {
    const kw = split && cwin && !cwin.isDestroyed() ? cwin : win;
    if (!kw || kw.isDestroyed()) return;
    try { kw.setFocusable(!!on); } catch { /* a platform that cannot: the boxes simply will not take a key */ }
    if (on) { try { kw.focus(); } catch { /* not focusable here */ } }
  }

  /**
   * A CARD ANSWERED OUT LOUD (desktop.agent.voiceConfirm). Once what the card says has been said, the microphone opens
   * for one short answer, ended by its first pause: "yes", "do it", "haan" is the main button, "no", "not now", "nahi"
   * is no, and "change it" is Edit where the card has it. Anything else, or nothing, leaves the card waiting for its
   * buttons and Alt twice, as it always did. Only where the question was heard on the live stream (its words are what
   * is matched, here), never while a dictation or a muted conversation has the microphone, and never on a sign-in
   * card, whose boxes are typed into. `o.edit`: the card has an Edit button; `o.no`: what "no" answers (a server card's "deny", a Do it card's false).
   */
  let cardMic = null;   // { answer, take } while a card's microphone is open, or due to open
  function voiceCard(answer, o) {
    if (!bool("desktop.agent.voiceConfirm", true) || !bool("desktop.agent.liveStream", true)) return;
    const mic = cardMic = { answer, take: null };
    afterSpeech().then(() => {
      if (cardMic !== mic || confirmWait !== answer || listening || onAudio) return;
      if ((convo && convo.muted) || (ctx.dictating && ctx.dictating()) || !agent.active()) return;
      mic.take = (audio, said) => {
        if (cardMic !== mic) return;
        cardMic = null;
        send({ type: "badge", text: "" });
        const words = squash(said && said.text);
        const v = voiceAnswer(words);
        console.log(`[ask] the card was answered out loud: ${v || "not an answer"}`);
        if (confirmWait !== answer || !v) { if (confirmWait === answer) phaseTo("showing"); return; }
        if (words) send({ type: "heard", text: words });
        answer(v === "yes" ? true : v === "edit" && o.edit ? "edit" : o.no);
      };
      onAudio = mic.take;
      record(true, Math.max(1500, num("desktop.agent.voiceConfirmMs", 8000)));
      phaseTo("listening");
      send({ type: "badge", text: txt("desktop.agent.voiceConfirmHint", "Say yes or no") });
    });
  }
  /** The card's microphone, closed: the card was answered another way, or went. */
  function closeCardMic() {
    const mic = cardMic;
    if (!mic) return;
    cardMic = null;
    if (mic.take && onAudio === mic.take) { dropListening(); send({ type: "badge", text: "" }); }
  }

  /** How long a card waits for its answer: longer for a task from the phone, whose person has to come to it (agent.js `answered`). */
  function answerMs() { return Math.max(0, hush ? num("desktop.tasks.confirmMs", 5 * 60000) : num("desktop.agent.confirmMs", 60000)); }

  function holdCard(message, pick, silent, opts) {
    if (confirmWait) confirmWait(false);
    // A card that needs an answer is always drawn: what it would do has to be seen.
    openCard();
    phaseTo("showing");
    send(message);
    confirmAt = Date.now();
    return new Promise((resolve) => {
      let timer = null;
      const answer = (yes) => {
        clearTimeout(timer);
        if (confirmWait === answer) confirmWait = null;
        if (cardMic && cardMic.answer === answer) closeCardMic();
        resolve(pick(yes));
      };
      confirmWait = answer;
      // A quiet run's card is answered by hand: nobody said anything here, so no microphone opens for it.
      if (!(opts && opts.noVoice) && !hush) voiceCard(answer, { edit: !!(opts && opts.edit), no: opts && opts.no !== undefined ? opts.no : false });
      // The agent stops waiting after confirmMs, and so does the card: a
      // wait left open would take the next Alt twice, meant as a new
      // question, as the answer to one nobody is asking any more.
      timer = soft(setTimeout(() => answer(false), answerMs()));
    }).then((v) => v, () => silent);
  }
  const guide = {
    show(state, data) {
      clearTimeout(hideTimer);
      if (confirmWait) confirmWait(false);
      if (permitWait) permitWait("no");
      offered = null;
      // A question has the guide now: the guide ends any peek itself on show,
      // and the window stays for the card. (Only the peek gives him back: in a card already up, or on his way home from
      // one, he stays where he is.)
      peeking = false; clearTimeout(peekGone); peekGone = null; blipHome("peek");
      // A new card: whatever the last one was still saying stops.
      quiet();
      // THE CARD GROWS OUT OF THE PILL. The pill first: main parts it on the
      // display under the cursor (on the question's first phase) and says
      // where it is. The guide opens on that display, told where the pill is
      // before it shows anything, so the thread starts from it. Without a
      // pill (off, or a dictation's), the cursor's display, as before.
      // A conversation's next question is asked in the card already up
      // (`more`): the pill stays where it is, and the card keeps the turns
      // before it. Put under the cursor again, it took the card with it.
      const more = !!convo && convo.kept && shown;
      // Split or not is decided before the pill is touched, and kept while the windows last. A new question with nothing
      // up, when the server has changed its mind since they were made, makes them again: kept for the life of the app, a
      // card that hung from the pill went on doing so long after the card's own window was turned on.
      const wantSplit = bool("desktop.guide.companion", true) && typeof ctx.loadPage === "function";
      if (!more && !shown && wantSplit !== split && ((win && !win.isDestroyed()) || (cwin && !cwin.isDestroyed()))) remakeWindows();
      if ((!win || win.isDestroyed()) && (!cwin || cwin.isDestroyed())) split = wantSplit;
      // A conversation's next question keeps the card as it is; a new one starts closed, unless it cannot be heard.
      if (!more) bare = onDemand();
      const r = pillTo(state === "listening" || state === "thinking" ? state : "showing", !more);
      const anchor = (data && data.anchor) || screen.getCursorScreenPoint();
      const where = displayFor(r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : anchor);
      if (!ensureWindow(where)) dock();
      showWindow();
      // The card's own window, on the pill (a conversation's next question keeps it where it is).
      if (split && !more) { markRects = []; ensureCompanion(where); }
      showCompanion();
      // Said first: a question up calls Blip in from resting at the screen's edge (main.js), so where he is now is with the
      // pill on the screen they are using, and he comes out of it from there.
      if (typeof ctx.event === "function") { try { ctx.event("ask", { shown: true, state, app: (data && data.app) || "", more }); } catch { /* theirs only */ } }
      // His page is told what there is before it hears the question: where it is, and where Blip is now.
      sendWhere(where);
      shown = true;
      diag("show " + state + (more ? " (next in a conversation)" : "") + (split ? (bodyMode() ? " whole-blip" : " split") : " one-window"));
      if (bodyMode() && !more) checkOut();
      // The key that answers the card: the one key, tapped once, or Ask's own pair.
      send(Object.assign({ type: "show", state, app: (data && data.app) || "", anchor: localPoint(anchor), key: oneKeyName() || str("desktop.agent.tapKey", "Alt"), once: !!oneKeyName() }, more ? { thread: true } : {}, bare ? { bare: true } : {}));
      // A conversation's card is a chat from its first question, with the
      // microphone's button (and its key, when that could be had) in it.
      if (convo) send(muteMessage(convo));
      send({ type: "voiceOff", off: voiceOff() });
    },
    // listening / thinking / acting (with what it is doing) / done (with
    // what it has to say about it).
    state(s, data) {
      if (typeof ctx.event === "function") { try { ctx.event("ask", { shown: true, state: String(s || "") }); } catch { /* theirs only */ } }
      // Whatever the agent says next, it has stopped waiting on the card: it
      // was answered, or its confirmMs or the run's deadline ran out.
      if (confirmWait) confirmWait(false);
      if (permitWait) permitWait("no");
      const text = typeof data === "string" ? data : "";
      // The pill's bead follows: amber while the microphone is open (an
      // ASK's reply opens it again), cream while it thinks, and while it
      // shows what it has (acting, done).
      phaseTo(s === "listening" || s === "thinking" ? s : "showing");
      if (s === "acting") { send({ type: "state", state: "doing", label: text }); return; }
      // Over (its deadline, say) while an ASK's reply records: that
      // microphone has nobody left to answer.
      if (s === "done") dropReply();
      send({ type: "state", state: s });
      if (s === "done" && text) guide.say(text);
    },
    heard(t) { permitGone(); send({ type: "heard", text: String(t || "") }); },
    // What is on the screen now (agent.js adopt): for the spot Blip and the card take, which covers least of it.
    busy(items) {
      if (!split) return;
      const wt = { focus: 6, text: 1, control: .6 };
      busyRects = (Array.isArray(items) ? items : []).slice(0, 400).map((i) => {
        const r = i && dip(i.frame);
        return r ? Object.assign(r, { wt: wt[i.kind] || .6 }) : null;
      }).filter(Boolean);
      if (shown) placeCompanion();
    },
    // A long answer comes a sentence at a time (`append`): each is added to
    // what the card says, and said after the one before it.
    say(t, opts) {
      permitGone();
      const o = opts || {};
      const text = String(t || "");
      if (!text) return;
      phaseTo("showing");
      send(o.append ? { type: "say", text, append: true } : { type: "say", text });
      // READ, NOT HEARD (the card's speaker button): someone who would rather read keeps the words and loses the voice.
      if (bool("desktop.agent.speak", true) && !voiceOff()) sayAloud(text, o);
    },
    // `tentative`: a guess while they are still talking, or the part of the
    // window a picture is being taken of. Drawn lightly, with nothing tied
    // to it; the answer's own ring replaces it.
    point(frame, caption, opts) {
      permitGone();
      const r = dip(frame);
      if (!r) return;
      // A guess while they are still talking leaves the bead amber: the
      // microphone is still open. Only an answer's ring is showing.
      if (!(opts && opts.tentative)) phaseTo("showing");
      // The ring is on another display: the guide goes there. Found from the
      // DIP rectangle, as displays are: on a scaled display a physical pixel
      // position can lie in the next display's DIP, and the guide would move
      // there and draw the ring off its own edge.
      const d = displayFor({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
      if (!sameRect(bounds, areaOf(d))) { ensureWindow(d); showWindow(); }
      const m = { type: "point", frame: local(r), caption: caption || "" };
      if (opts && opts.tentative) m.tentative = true;
      send(m);
      // What the answer rings is what they must see: Blip and the card stand clear of it.
      if (split && !(opts && opts.tentative)) { markRects.push(Object.assign({}, r, { wt: 12 })); placeCompanion(); }
    },
    // A word in the card's header about the answer: "1 picture sent".
    badge(t) { permitGone(); send({ type: "badge", text: String(t || "") }); },
    unpoint() { permitGone(); send({ type: "unpoint" }); },
    steps(items) { permitGone(); send({ type: "steps", items: items || [] }); },
    confirm(text, risk) {
      return holdCard({ type: "confirm", text: String(text || ""), risk: risk === "always" ? "always" : "confirm" }, (v) => v === true, false);
    },
    // The server's own card for something in a connected app (agent.js
    // approve): its words as they came, and the person's answer, "approve",
    // "edit" or "deny". Alt twice is the yes, on the same timing as any
    // confirm card. Silence, or the card taken away, answers "".
    approve(card) {
      const c = card && typeof card === "object" ? card : {};
      const text = (v, n) => String(v == null ? "" : v).slice(0, n);
      // Six, not three: a sign-in card draws the page's own ways in (up to four) beside Continue and Stop.
      const buttons = (Array.isArray(c.buttons) ? c.buttons : []).slice(0, 6).map((b) => ({ id: text(b && b.id, 16), label: text(b && b.label, 40) }));
      /**
       * THE BOXES OF A SIGN-IN CARD, and the one moment this window may take the keyboard.
       *
       * It is never focusable otherwise, and that is load-bearing: the app being worked on keeps the keyboard, and a
       * dictation's paste must land in it (the pill's recipe, above). A card with boxes is the one thing that cannot work
       * that way, so the window is made focusable while it is up and put back the moment it is answered — in a `finally`,
       * so a thrown or cancelled card cannot leave the window able to steal the next keystroke.
       *
       * Nothing typed is kept here: the values pass through to the caller, which sets them into the page and drops them.
       */
      const fields = (Array.isArray(c.fields) ? c.fields : []).slice(0, 6)
        .map((f) => ({ id: text(f && f.id, 16), kind: text(f && f.kind, 8), label: text(f && f.label, 48) }))
        .filter((f) => f.id && f.label);
      // Which ids this card may answer with, for the guard in `guide:confirm`. Replaced per card, never added to.
      cardButtons = new Set(buttons.map((b) => b.id).filter((id) => id && id !== "approve" && id !== "deny" && id !== "edit"));
      if (fields.length) keyboard(true);
      const done = holdCard({
        type: "confirm", text: "", risk: "confirm",
        card: { title: text(c.title, 80), app: text(c.app, 60), label: text(c.label, 60), preview: text(c.preview, 1400), note: text(c.note, 240), buttons, ...(fields.length ? { fields } : {}) },
      }, (v) => (v === true ? "approve" : v && typeof v === "object" && v.id ? v : typeof v === "string" && v ? v : ""), "",
      // A sign-in card is typed into, never answered out loud; "no" is its Deny, "change it" its Edit when it has one.
      { noVoice: fields.length > 0, edit: buttons.some((b) => b.id === "edit"), no: buttons.some((b) => b.id === "deny") ? "deny" : "" });
      return fields.length ? done.finally(() => keyboard(false)) : done;
    },
    // The card going is the conversation over, whoever put it away.
    hide() { dropConvo(); hide(); },
    // They asked to see it written (the server's CARD).
    card() { openCard(); },
    /**
     * Every event of Ask's stream, as it comes (agent.js onEvent): to the surfaces ("agent"), so a surface can follow the
     * conversation; and one this build has no case for to Ask's pages too ({ type: "server", event }), which a newer page
     * may know. Both small and plain (smallNote), never anything else.
     */
    seen(ev) {
      const e = smallNote(ev);
      if (e === undefined || !e || typeof e.t !== "string") return;
      if (typeof ctx.event === "function") { try { ctx.event("agent", e); } catch { /* theirs only */ } }
      if (!KNOWN_EVENTS.has(e.t)) send({ type: "server", event: e });
    },
    /**
     * THE SERVER'S UI COMMANDS (agent.js "ui"): what they told Ask about itself. "voice" and "text" are done here, at once,
     * so the answer that follows is already said (or not) and drawn at the new size; every other act is the pages' (a
     * board on the marks layer, and whatever comes next), passed on unread: a new one is a bundle, not a release.
     */
    ui(act, data) {
      const a = String(act || "").slice(0, 32);
      const d = data && typeof data === "object" && !Array.isArray(data) ? data : {};
      if (!a) return;
      if (a === "voice") { setVoice(d.off === true); return; }
      if (a === "text") { stepText(Number(d.step)); return; }
      send({ type: "ui", act: a, data: d });
    },
    // A button on the finished card for what stopped the answer: only
    // "screenSettings", the Mac's Screen Recording page (agent.js
    // TEXT.needScreen), and only where this computer can open it. Its click
    // opens that page and nothing else (guide:offer).
    offer(kind) {
      if (kind !== "screenSettings" || typeof ctx.screenSettings !== "function" || !shown) return;
      openCard();
      offered = kind;
      send({ type: "offer", kind, text: txt("desktop.agent.screenSettingsButton", "Open Screen Recording settings") });
    },
    error(msg) {
      if (confirmWait) confirmWait(false);
      if (permitWait) permitWait("no");
      dropReply();
      // Refused before anything was shown (a bank; a private window while
      // the server has them off): the card comes up to say so.
      if (!shown) guide.show("error", {}); else phaseTo("showing");
      send({ type: "state", state: "error" });
      if (msg) send({ type: "say", text: String(msg) });
    },
    // A mark on the screen while it explains (agent.js draw): converted to
    // the guide's own coordinates, given a fresh id, or dropped. The first
    // one on the guide's display, when it lies on another, takes the guide
    // there, as a ring does; after that the guide stays with what it has
    // drawn, and a mark elsewhere is dropped.
    draw(mark) {
      if (!shown || !win || win.isDestroyed()) return;
      let m = markOf(mark);
      if (!m && marksHere === 0) {
        const p = markPlace(mark);
        const d = p && displayFor(p);
        if (d && !sameRect(bounds, areaOf(d))) { ensureWindow(d); showWindow(); m = markOf(mark); }
      }
      if (!m) { console.log("[ask] a mark was dropped: it is not on the guide's display, or it is not one it can draw"); return; }
      m.id = "d" + (++drawSeq);
      marksHere++;
      send(m);
      // So is what it marks.
      if (split) { const p = markPlace(mark); if (p) { markRects.push({ x: p.x - 60, y: p.y - 40, w: 120, h: 80, wt: 12 }); placeCompanion(); } }
    },
    clear() { marksHere = 0; markRects = []; send({ type: "clear" }); },
  };
  /** An error only this file knows of, on a card it then puts away itself. */
  function cardError(msg) {
    // What it says ends a conversation too ("I couldn't tell which window
    // this is" may be a bank's): the card goes doneMs after, as it always did.
    dropConvo();
    guide.error(msg);
    later(num("desktop.agent.doneMs", 9000));
  }
  function later(ms) {
    clearTimeout(hideTimer);
    hideTimer = soft(setTimeout(() => { if (!agent.active() && !listening) hide(); }, ms));
  }
  function hide() {
    clearTimeout(hideTimer);
    const was = shown;
    shown = false;
    if (was && typeof ctx.event === "function") { try { ctx.event("ask", { shown: false }); } catch { /* theirs only */ } }
    bare = false;
    offered = null;
    if (confirmWait) confirmWait(false);
    if (permitWait) permitWait("no");
    quiet();
    send({ type: "hide" });
    // No window to fold back into the pill (its page went away): the pill is
    // given back at once, and Blip with it.
    if (!win || win.isDestroyed()) { clearTimeout(goneTimer); goneTimer = null; homeNow(); letPill(); return; }
    // Already folding: the first hide's time stands. A second one (the run's
    // own, right behind a cancel) used to put the window's going off again.
    if (goneTimer && !was) return;
    // THE CARD FOLDS BACK INTO THE PILL. The guide folds the card into the
    // thread's end and pulls the thread down into the bead (foldMs); the
    // pill is told at once, and holds its gap open until the thread is home
    // (pill/ askCloseDelayMs) before it clicks shut. The window stays up
    // for the fold, and then the pill is given back: at rest, unless a
    // dictation has it by now. A card that came back up in the meantime (a
    // new question; the not-heard card, put up right after the run's own
    // hide and meant to stay doneMs) keeps both.
    pillTo("closing");
    clearTimeout(goneTimer);
    goneTimer = soft(setTimeout(() => {
      goneTimer = null;
      // (A quiet run goes on without its card: hushed.)
      if (shown || (agent.active() && !hush)) return;
      // A peek that took the window meanwhile keeps it (peek clears this
      // timer itself; this is the second lock). The pill is still let go:
      // the dictation has it, so nothing of it changes, and the question no
      // longer holds a phase it would otherwise keep until the next one.
      if (peeking) { companionAway(); letPill(); return; }
      if (win && !win.isDestroyed()) { letClicksGo(); putWindowAway(); }
      // The card's own window goes with its Blip, and the pill has its own Blip back.
      if (split) {
        // The whole of him: his page takes him home (guide:go, then guide:blip "home"); told where home is now.
        if (bodyMode()) { sendWhere(); clearTimeout(homeTimer); homeTimer = soft(setTimeout(handBack, Math.max(500, num("desktop.guide.homeMaxMs", 8000)))); }
        else { companionAway(); blipHome("card"); }
      }
      letPill();
    }, Math.max(0, num("desktop.guide.foldMs", 620)) + 80));
  }

  // ---- the voice -------------------------------------------------------------------
  // What a card says is said in the order it was written, one sentence after
  // the other, and only while that card is up. Each sentence's audio is
  // fetched as soon as it is written; it is played once the one before has
  // been heard (the guide's "spoken"), and dropped if the card it belonged to
  // was put away, replaced, or a question started recording meanwhile. One
  // that arrived late used to play over nothing, or over the next question.
  let voiceTok = 0;                 // which card's voice may still be heard
  let speech = Promise.resolve();   // this card's sentences, in order
  let spokenWait = null;            // releases the sentence being said
  /** Nothing more is said: what is playing stops, what is on its way is dropped. */
  function quiet() {
    voiceTok++;
    speech = Promise.resolve();
    if (spokenWait) spokenWait();
    send({ type: "hush" });
  }
  /**
   * THE VOICE OFF (the card's speaker button, guide:voice). Some answers are for reading: in a meeting, in a library, or because a
   * long answer is quicker read than heard. Off, nothing is said — what is being said stops at once (quiet) — and the words stay on the
   * card as they always do. Remembered on this computer (main.js localState.askVoiceOff), so it is a choice made once, not per answer.
   * The server's desktop.agent.speak still turns the voice off for everyone; this only ever turns it off for one person.
   */
  const voiceOff = () => typeof ctx.voiceOff === "function" && ctx.voiceOff() === true;
  function toggleVoice() { setVoice(!voiceOff()); }
  /** The voice off or on, as the speaker button sets it, or as they said it ("don't speak", "talk to me again"). */
  function setVoice(off) {
    try { if (typeof ctx.setVoiceOff === "function") ctx.setVoiceOff(off === true); } catch { /* kept for this run only */ }
    if (off) quiet();
    send({ type: "voiceOff", off: off === true });
  }
  /**
   * THE CARD'S TEXT SIZE ("make it bigger", "smaller", "normal size"): a step up or down a short ladder, or back to 1 for
   * step 0. Remembered on this computer (main.js localState.askTextScale), like the voice. The card and its window grow
   * with it (colW), and the page draws every size of it from one number (guide.html --ts).
   */
  function textScale() {
    const v = typeof ctx.textScale === "function" ? Number(ctx.textScale()) : 1;
    return TEXT_SCALES.includes(v) ? v : 1;
  }
  function stepText(step) {
    const i = TEXT_SCALES.indexOf(textScale());
    const next = step === 0 || !Number.isFinite(step) ? 1 : TEXT_SCALES[Math.max(0, Math.min(TEXT_SCALES.length - 1, i + (step > 0 ? 1 : -1)))];
    try { if (typeof ctx.setTextScale === "function") ctx.setTextScale(next); } catch { /* this run only */ }
    send({ type: "ui", act: "text", data: { scale: next } });
    if (split && cwin && !cwin.isDestroyed()) placeCompanion();
  }
  function sayAloud(text, opts) {
    const tok = voiceTok;
    const got = voice(text, opts);
    speech = speech.then(() => got).then((m) => {
      // Nor while a dictation records: its microphone would write Blip's
      // words into what they are writing.
      if (!m || tok !== voiceTok || !shown || listening || (ctx.dictating && ctx.dictating())) return undefined;
      send(m);
      return spoken();
    });
  }
  /** Until the guide says it has finished saying it, and never longer than
   *  voiceWaitMs, so one that never says so holds nothing up for good. */
  function spoken() {
    return new Promise((resolve) => {
      let timer = null;
      const done = () => { clearTimeout(timer); if (spokenWait === done) spokenWait = null; resolve(); };
      spokenWait = done;
      timer = soft(setTimeout(done, Math.max(0, num("desktop.agent.voiceWaitMs", 15000))));
    });
  }
  /** What has been written so far, said; bounded the same way. */
  function afterSpeech() {
    const cap = new Promise((r) => soft(setTimeout(r, Math.max(0, num("desktop.agent.voiceWaitMs", 15000)) + 2000)));
    return Promise.race([speech, cap]);
  }
  /** Everything the card has been given to say, said, however long that
   *  takes: each sentence is held up at most voiceWaitMs, so it settles. A
   *  finished answer's card stays up for it (agent.js scheduleHide): timed
   *  from the end of the stream, it put the card away, and the voice with
   *  it, two sentences into an answer that came as eight. */
  function allSaid() {
    const s = speech;
    return s.then(() => (speech === s ? undefined : allSaid()));
  }
  function voice(text, opts) { return voiceOf({ authorizedFetch: ctx.authorizedFetch, num, bool }, text, opts); }

  // ---- the picture ---------------------------------------------------------------
  // A question about something drawn (an equation, a chart, a photo) is
  // answered from one picture of it. Taken from the window the driver
  // captured at Alt twice, cropped here to the part asked about, and sent
  // only with their say-so for the app it is of: the card, every time, or
  // "Always for <app>", which this computer remembers (main.js's local
  // state). The knob turns pictures off everywhere.
  const appKey = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();
  // WHAT "ALWAYS" IS REMEMBERED BY: the question's app as frontApp.js
  // names it for that (its pictureKey), set as the question begins. The
  // app's own name, never a window's title: a browser's label is the page's
  // title, which the page writes ("Always for Chrome: Dashboard" covered any
  // page calling itself that), and every Store app on Windows seen only as
  // its frame is "Application Frame Host". Those have no key, and no Always.
  let pictureApp = null;   // { label, key } of the question's app
  /** The key for `app`, when it is the question's app and has one; else null. */
  function pictureKey(app) {
    const p = pictureApp;
    return p && p.key && appKey(p.label) === appKey(app) ? p.key : null;
  }
  /** "never", "always" or "ask", for pictures of this app. "always" only
   *  ever from this computer's own say-so: the server may turn pictures off
   *  everywhere, but a server value that skipped the card would send a
   *  picture of whatever is in front with nobody asked. That say-so is
   *  "Always for <app>" on the card, or "Look at the screen when it's
   *  needed", which is for every app and ON by default on this computer
   *  (main.js picturesForAll: said in the privacy policy, x0bot.com/privacy
   *  section 10, not asked) until it is turned off from the tray or the setup
   *  card: browser pages and unnamed Store apps too, which have no Always of
   *  their own. */
  function pictures(app) {
    if (str("desktop.agent.pictures", "ask") === "never") return "never";
    if (typeof ctx.picturesAlwaysAll === "function" && ctx.picturesAlwaysAll() === true) return "always";
    const key = appKey(pictureKey(app));
    const always = typeof ctx.picturesAlways === "function" ? ctx.picturesAlways() : [];
    if (key && Array.isArray(always) && always.some((a) => appKey(a) === key)) return "always";
    return "ask";
  }
  /** The picture card, until it is answered: "once", "always" (remembered
   *  for this app) or "no". Unanswered in confirmMs, put away, or the card
   *  replaced, it is no. `about.region`: "window" when the picture is the
   *  whole window, which the card then says, not "this part". */
  function permit(app, about) {
    if (permitWait) permitWait("no");
    // The name whole, as the run has it (up to 60). The card cuts it short
    // on screen itself.
    const name = String(app || "").replace(/\s+/g, " ").trim().slice(0, 60);
    // Remembered by the very key pictures() looks for next time. Without
    // one the card offers no Always, and a guide that still shows the
    // button sends this once and remembers nothing.
    const key = String(pictureKey(app) || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const whole = !!about && about.region === "window";
    // To work the app by looking (the hands that see), not only to answer about it.
    const act = whole && about.act === true;
    // ONE LINE. The card asks to see, and nothing more: what is sent, and to
    // whom, is the privacy policy's to say (its Ask section), where it can
    // be said whole. Two knobs still, the part of the screen and the whole
    // window, so either can be worded on its own from the server.
    // The picture card is a question: drawn, whatever the card's mode.
    openCard();
    send({
      type: "permission", app: name, always: !!key,
      text: act
        ? txt("desktop.agent.permitHandsText", "To do this I need to see the window.")
        : whole
        ? txt("desktop.agent.permitWindowText", "To answer that I need to see it.")
        : txt("desktop.agent.permitText", "To answer that I need to see it."),
    });
    return new Promise((resolve) => {
      let timer = null;
      const answer = (choice) => {
        clearTimeout(timer);
        if (permitWait !== answer) return;
        permitWait = null;
        let c = choice === "once" || choice === "always" ? choice : "no";
        if (c === "always" && !key) c = "once";
        if (c === "always" && typeof ctx.allowPicturesAlways === "function") {
          try { ctx.allowPicturesAlways(key); } catch { /* still yes, for this once */ }
        }
        resolve(c);
      };
      permitWait = answer;
      timer = soft(setTimeout(() => { if (permitWait === answer) permitGone(); }, answerMs()));
    });
  }
  /** The picture card's question, settled without a click: nobody answered
   *  in confirmMs, here or in the run, which stops waiting at the same time
   *  and may already be telling the guide the answer. It is a no, and the
   *  card is taken off its question first: nothing else the run sends moves
   *  it from there, and its buttons stayed up under the answer, asking a
   *  question already settled. */
  function permitGone() {
    if (!permitWait) return;
    permitWait("no");
    send({ type: "state", state: "thinking" });
  }
  /**
   * The part of the look's picture under `frame`, as a JPEG no longer on its
   * long side than desktop.agent.pictureMaxSide (or `o.maxSide`). The picture is exactly the
   * look's window, so a frame in the driver's units maps into it by the
   * window's frame and the picture's own size. No frame is the whole window.
   * Null when there is no picture to crop, and when the frame misses the
   * window or is too small in the picture to see anything in: the whole
   * window in its place sent the title bar and the address bar, which the
   * part asked about was cut below, on a card that asked about "this part".
   *
   * `frame` comes back with it: the part of the window the picture really
   * shows, in the driver's units (the frame asked for, cut to the window, or
   * the whole window). The answer's marks in the picture are places in THIS
   * picture.
   */
  function crop(look, frame, o) {
    try {
      const img = look && look.image;
      const win = look && look.window && look.window.frame;
      const ok = (f) => Array.isArray(f) && f.length === 4 && f.every((n) => typeof n === "number" && Number.isFinite(n));
      if (!img || typeof img.data !== "string" || !img.data || !ok(win) || win[2] <= 0 || win[3] <= 0 || !ctx.nativeImage) return null;
      if (frame != null && !ok(frame)) return null;
      const pic = ctx.nativeImage.createFromBuffer(Buffer.from(img.data, "base64"));
      if (!pic || pic.isEmpty()) return null;
      const size = pic.getSize();
      const sx = size.width / win[2], sy = size.height / win[3];
      let rect = { x: 0, y: 0, width: size.width, height: size.height };
      let shows = win.slice();
      if (frame != null) {
        const x0 = Math.max(0, Math.floor((frame[0] - win[0]) * sx)), y0 = Math.max(0, Math.floor((frame[1] - win[1]) * sy));
        const x1 = Math.min(size.width, Math.ceil((frame[0] + frame[2] - win[0]) * sx)), y1 = Math.min(size.height, Math.ceil((frame[1] + frame[3] - win[1]) * sy));
        if (x1 - x0 < 8 || y1 - y0 < 8) return null;
        rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        const l = Math.max(frame[0], win[0]), t = Math.max(frame[1], win[1]);
        shows = [l, t, Math.min(frame[0] + frame[2], win[0] + win[2]) - l, Math.min(frame[1] + frame[3], win[1] + win[3]) - t];
      }
      let out = rect.x === 0 && rect.y === 0 && rect.width === size.width && rect.height === size.height ? pic : pic.crop(rect);
      const max = Math.max(64, (o && o.maxSide) || num("desktop.agent.pictureMaxSide", 1024));
      const got = out.getSize();
      if (Math.max(got.width, got.height) > max) {
        out = out.resize(got.width >= got.height ? { width: max, quality: "good" } : { height: max, quality: "good" });
      }
      const data = out.toJPEG(Math.max(1, Math.min(100, num("desktop.agent.pictureQuality", 82))));
      return data && data.length ? { mime: "image/jpeg", data, frame: shows } : null;
    } catch (e) {
      console.warn("[ask] the picture could not be cropped:", (e && e.message) || e);
      return null;
    }
  }

  // ---- the clip ------------------------------------------------------------------
  /**
   * A few seconds of the look's window, recorded now, for a question about
   * something moving in it (run/video.js, agent.js allowedClip, which has
   * already had the person's say-so as it has for a picture). Main records it
   * (agent/watch/clipper.js): the window found by its title, which goes no
   * further than this computer, and the computer's own sound where it can
   * be heard, never the microphone. What comes back is checked again in the
   * run before anything goes.
   */
  async function clip(look, o) {
    const w = look && look.window;
    const title = w && typeof w.title === "string" ? w.title : "";
    if (!title.trim()) return null;
    try {
      return await ctx.recordClip(Object.assign({}, o, { title, frame: Array.isArray(w.frame) ? w.frame.slice() : null }));
    } catch (e) {
      console.warn("[ask] the clip could not be recorded:", (e && e.message) || e);
      return null;
    }
  }

  // ---- the microphone ------------------------------------------------------------
  /** Opens the microphone for a question (`question`), streamed when
   *  desktop.agent.liveStream is on, or for an ASK's reply, which is only
   *  ever its audio. `ceiling`: how long it may stay open, when not
   *  listenMaxMs (a conversation's turn, waiting for someone to speak). */
  /** `head`: a spoken call opened this question, and its first words are with the wake listener (recorder/live.js). */
  function record(question, ceiling, head) {
    if (!ctx.recorderReady()) ctx.createRecorderWindow();
    // Nothing is said while a question records: the microphone would hear it.
    quiet();
    session = ctx.nextSession();
    listening = true;
    clipDue = true;
    clearTimeout(clipTimer);
    streamed = !!question && bool("desktop.agent.liveStream", true);
    streamText = ""; finalText = null; finalWait = null; previewing = false;
    ctx.sendToRecorder("start-recording", Object.assign(ctx.recorderStart(session), { live: streamed, pauseFlush: false, mode: "ask", ...(head && streamed ? { head: true } : {}) }));
    clearTimeout(listenTimer);
    listenTimer = soft(setTimeout(stopListening, typeof ceiling === "number" ? Math.max(0, ceiling) : num("desktop.agent.listenMaxMs", 15000)));
  }
  function stopListening() {
    clearTimeout(listenTimer);
    if (!listening) return;
    listening = false;
    ctx.sendToRecorder("stop-recording", { session });
    // The clip comes back in a moment. If it never does (the recorder's page
    // crashed, a message lost between the processes), the question ends as
    // one nobody heard, not as a card on "Listening" for good.
    const sid = session;
    clearTimeout(clipTimer);
    clipTimer = soft(setTimeout(() => { if (sid === session && clipDue && !listening) noClip(); }, Math.max(0, num("desktop.agent.clipWaitMs", 8000))));
  }
  /** The question's clip will not come: whoever waits for it gets nothing
   *  but what the stream heard of it, if it was streamed (its final text,
   *  when that came without the clip, else what it had so far). */
  function noClip() {
    clearTimeout(listenTimer); clearTimeout(clipTimer);
    listening = false; clipDue = false; previewing = false;
    const take = onAudio; onAudio = null;
    const words = streamed && take !== reply ? finalText || streamText : "";
    if (take) take(null, { text: words, final: !!words && words === finalText });
  }
  /** An ASK's reply that is still wanted, or being recorded, given up. */
  function dropReply() {
    if (reply && onAudio === reply) dropListening();
    reply = null;
  }
  function dropListening() {
    clearTimeout(listenTimer); clearTimeout(clipTimer);
    if (listening) ctx.sendToRecorder("cancel-recording", { session });
    listening = false; clipDue = false;
    onAudio = null;
    finalWait = null;
    previewing = false;
    naming = 0;
    asking++;
  }
  const squash = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  /** The recorder's clip for the question it was recording, with what the
   *  stream heard of it (`text`). Handed on with the stream's final text:
   *  at once when that is already here, else once it comes, or after
   *  desktop.agent.finalTextMs, with the text there was. */
  function audioIn(p) {
    if (!p || p.session !== session) return;
    listening = false; clipDue = false; previewing = false;
    clearTimeout(listenTimer); clearTimeout(clipTimer);
    const take = onAudio; onAudio = null;
    const audio = p.data ? { mime: String(p.mime || "audio/webm"), data: Buffer.from(p.data) } : null;
    if (!take) return;
    // An ASK's reply, or a question that was not streamed: the clip is all.
    if (take === reply || !streamed) { take(audio, { text: "", final: false }); return; }
    const said = typeof p.text === "string" ? squash(p.text) : streamText;
    // No voice in the clip and no words in the stream: nobody said
    // anything, and there is nothing to wait for.
    if (!audio && !said) { take(null, { text: "", final: false }); return; }
    const w = finalWait = {
      go() {
        clearTimeout(w.timer);
        if (finalWait !== w) return;
        finalWait = null;
        // The final text, when it came and has words, is the stream's own
        // reading of the whole question; otherwise what it had so far.
        take(audio, finalText ? { text: finalText, final: true } : { text: said, final: false });
      },
      timer: null,
    };
    if (finalText !== null) { w.go(); return; }
    w.timer = soft(setTimeout(() => w.go(), Math.max(0, num("desktop.agent.finalTextMs", 400))));
  }
  /** The stream's final text (ask-text), for the question it was. */
  function textIn(p) {
    if (!p || !session || p.session !== session || !streamed) return;
    finalText = squash(p.text);
    if (finalWait) finalWait.go();
  }
  /** A partial: the question's words so far, shown to the agent (which may
   *  ring what they name, tentatively) while they are still being said.
   *  True when it was this question's, whether or not it was shown. */
  function partial(p) {
    if (!p || !session || p.session !== session) return false;
    // Only while the question is being said: the stream's last words after
    // the stop come as its final text, and change nothing on screen.
    if (!streamed || !listening) return true;
    streamText = squash(p.text);
    // The first words into a conversation's waiting microphone: someone is
    // asking the next question.
    if (streamText) spoke();
    if (previewing) preview(streamText);
    return true;
  }
  /** The words without the call that opened the question ("hey Blip, …"), when one did. */
  function uncalled(text) {
    if (!woken || typeof ctx.dropCall !== "function") return text;
    try { return ctx.dropCall(text); } catch { return text; }
  }
  function preview(text) {
    text = uncalled(text);
    if (!text || typeof agent.preview !== "function" || !agent.active()) return;
    try { agent.preview(text); } catch (e) { console.warn("[ask] preview failed:", (e && e.message) || e); }
  }

  // ---- the agent -------------------------------------------------------------
  // The driver, with its own Escape marked. KEY escape is posted as a real
  // key event, and the key hook that hears the person's Esc hears the
  // agent's too: without this, "close this dialog and open settings" was
  // stopped by its own first step.
  let selfEscUntil = 0;
  const hands = {
    key: {
      value: async (chord) => {
        const esc = /\besc(ape)?\b/i.test(String(chord));
        if (esc) selfEscUntil = Date.now() + 5000;
        try { return await ctx.driver.key(chord); } finally {
          if (esc) selfEscUntil = Date.now() + Math.max(0, num("desktop.agent.selfKeyMs", 600));
        }
      },
    },
  };
  // And its look, watched for what it says about the Mac's Screen Recording
  // permission. macOS can say it is granted while the helper, started
  // before it was, is still refused until Tailzu restarts: the setup card
  // offers the restart only then (main.js "ask-setup"). Only an answer that
  // says something counts: a look that timed out says nothing either way.
  // A driver with no look keeps none, as agent.js expects.
  if (ctx.driver && typeof ctx.driver.look === "function") {
    hands.look = {
      value: async (o) => {
        const r = await ctx.driver.look(o);
        const denied = !!r && r.ok === false && r.error === "no_screen_permission";
        if (r && (r.ok === true || denied) && denied !== screenDenied) {
          screenDenied = denied;
          if (typeof ctx.lookPermission === "function") {
            try { ctx.lookPermission(denied); } catch (e) { console.warn("[ask] the setup card could not be told:", (e && e.message) || e); }
          }
        }
        return r;
      },
    };
  }
  const driver = Object.create(ctx.driver, hands);
  // Handed in by the tests, which watch what the run is told; agent.js's own
  // otherwise.
  const agent = (ctx.createAgent || agentCore.createAgent)({
    driver,
    // Everything the run tells the guide, kept back while it is a quiet one (hushed).
    guide: Object.fromEntries(Object.keys(guide).map((k) => [k, (...a) => (hush ? hushed(k, a) : guide[k](...a))])),
    post: agentCore.makePost({ baseUrl: ctx.baseUrl, token: ctx.token, fetch: ctx.fetch || ((...a) => fetch(...a)) }),
    approveElsewhere: () => txt("desktop.agent.approveElsewhere", "I need your OK in X0 Bot first."),
    // "This computer": the person's own files, done here by localfiles.js and
    // only inside the usual folders, Downloads, Desktop and Documents (main.js hands it in).
    device: ctx.device,
    // The computer itself: shut down, volume, lock (src/agent/system.js, handed in by main.js).
    ...(ctx.system ? { system: ctx.system } : {}),
    // Their part moved to X0 Bot's own browser, on a sign-in handover (main.js openPanel).
    ...(typeof ctx.openPanel === "function" ? { openPanel: ctx.openPanel } : {}),
    // The whole page in front for step 0 (src/context/pageRead.js, handed in by main.js).
    ...(typeof ctx.page === "function" ? { page: ctx.page } : {}),
    // The server's confirm card's buttons: a task's yes or no, with the
    // account's token the way every call here is made. Those two routes and
    // nothing else, whatever the card named.
    call: async (route) => {
      const r = route && typeof route === "object" ? route : {};
      const none = { status: 0, body: null };
      if (r.method !== "POST" || !agentCore.isTaskRoute(r.path) || typeof ctx.authorizedFetch !== "function") return none;
      try {
        const res = await ctx.authorizedFetch(r.path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(r.body && typeof r.body === "object" ? r.body : {}),
          signal: AbortSignal.timeout(Math.max(1000, num("desktop.agent.approveCallMs", 25000))),
        });
        return { status: res.status, body: await res.json().catch(() => null) };
      } catch { return none; }
    },
    paste: (text) => ctx.paste(text),
    // The server's `open` (a hand-off for the person to finish: an email in
    // Gmail, a message, a search or a route): only a link safeOpenUrl allows,
    // checked here again, and opened by main. Anything else is not opened,
    // whatever asked. A page opened as a step of a run comes with their words
    // (`said`) and is held to the run's own rule, openablePage: a site's search,
    // or a site they named. Held to safeOpenUrl it was refused after all, and
    // "search Google for flights" never opened.
    open: (url, said) => {
      const link = typeof said === "string" ? agentCore.openablePage(url, said)?.url : agentCore.safeOpenUrl(url);
      return link && typeof ctx.openExternal === "function" ? ctx.openExternal(link) : false;
    },
    // An ASK's answer. NOT the microphone at once (desktop.agent.askOpensMic, off): straight after an answer it
    // was listening before they had decided to say anything, and it heard the room. The question stays on the card
    // with "Hold {key} to answer"; the next press opens the microphone for the answer (tap), and a reply in ask mode
    // ends at its first pause. Nobody answers within replyWaitMs: null, and the run ends quietly.
    // In a conversation it IS the microphone at once (askOpensMic): opening it after each answer is what was asked
    // for there, and an ASK that waited for a key would be the one turn of it that did not listen.
    // The server may say which (flow askReplyMic, o.mic); a muted conversation's microphone stays shut whatever it says.
    listen: (o) => new Promise((resolve) => {
      // A quiet run's question is asked in the chat (hushed kept its words), and the run ends with it.
      if (hush) { hush.asked = true; resolve(null); return; }
      const mic = o && (o.mic === "open" || o.mic === "key") ? o.mic : "";
      const open = convo && convo.muted ? false : mic ? mic === "open" : askOpensMic();
      if (open) {
        onAudio = reply = resolve;
        afterSpeech().then(() => { if (onAudio === resolve && !listening && agent.active()) record(); });
        return;
      }
      clearTimeout(replyTimer);
      replyWait = resolve;
      const key = oneKeyName();
      send({ type: "badge", text: key
        ? txt("desktop.agent.replyHintOneKey", "Hold {key} to answer", { key })
        : txt("desktop.agent.replyHint", "Tap {key} twice to answer", { key: str("desktop.agent.tapKey", "Alt") }) });
      replyTimer = soft(setTimeout(() => { if (replyWait === resolve) { replyWait = null; resolve(null); } }, Math.max(5000, num("desktop.agent.replyWaitMs", 90000))));
    }),
    // The words it shows the person that are its own (the plan card's "This computer").
    txt: (key, fallback, vars) => txt(key, fallback, vars),
    knob: (name, fallback) => {
      // The card's "Listening" on an ASK (agent.js ask) says what listen() above does.
      if (name === "desktop.agent.askOpensMic") return askOpensMic();
      // A list (desktop.agent.videoApps): the server's, when the knobs can read one.
      if (Array.isArray(fallback)) return typeof K.list === "function" ? K.list(name, fallback) : fallback;
      if (typeof fallback === "boolean") return bool(name, fallback);
      if (typeof fallback === "number") return num(name, fallback);
      return str(name, fallback);
    },
    // The language dictation is set to, so a question is heard and answered
    // in it too ("auto" and none are the server's own choice).
    language: () => (typeof ctx.language === "function" ? ctx.language() : ctx.language) || "",
    // The names it answers to, their own for it among them, taken off the
    // front of a question here as the server takes them: "Jarvis, where's
    // export?" was matched with "jarvis" in it, and found nothing.
    names: ctx.names,
    // A finished answer's card stays up until all of it has been said.
    afterSpeech: allSaid,
    platform: platform === "win32" ? "win" : "mac",
    now: () => Date.now(),
    log: (...a) => console.log("[ask]", ...a),
    // The picture path: whether this app's pictures may go, the card that
    // asks, and the crop of the part asked about.
    pictures,
    permit: (app, about) => (hush ? cardOut(() => permit(app, about)) : permit(app, about)),
    crop,
    // A run is over: in a conversation the card stays for the next question (convoEnded).
    onEnd: (end) => (hush ? quietOver(end) : convoEnded(end)),
    // And the clip, for something moving: only where main can record one.
    ...(typeof ctx.recordClip === "function" ? { clip } : {}),
  });

  /** Where the pointer is, in the driver's units (UI Automation's are
   *  physical pixels), for "what's this?" said while pointing at it. */
  function pointerNow() {
    try {
      const p = screen.getCursorScreenPoint();
      if (pixels && typeof screen.dipToScreenPoint === "function") {
        const q = screen.dipToScreenPoint({ x: p.x, y: p.y });
        return { x: q.x, y: q.y };
      }
      return { x: p.x, y: p.y };
    } catch { return null; }
  }

  /** The window in front, or null when it could not be told. */
  const front = () => Promise.resolve().then(() => ctx.frontInfo()).catch(() => null);

  /** Alt twice. Starts a question; or, mid-question, ends it; or answers the
   *  card's Do it; or, while it works, stops it. The tray's "Ask about this
   *  screen" is the same, except that it is never Do it (`menu`): a menu
   *  item that says ask must not send or delete anything. */
  async function tap(opts) {
    const menu = !!(opts && opts.menu);
    // Someone here is asking: a task from the phone gives way, and the phone is told (quietOver).
    if (hush && !hush.out) cancel("asked here");
    diag("tap from " + (opts && typeof opts.why === "string" ? opts.why : menu ? "the tray menu" : "somewhere unnamed") + (shown ? ", a question up" : "") + (agent.active() ? ", at work" : ""));
    if (confirmWait) {
      if (agent.active()) {
        // Do it, only for a card up long enough to have been read. The same
        // gesture while it works means stop, and a pair begun before the card
        // came up was that: approving it would send what they meant to stop.
        // 800 ms by default: the card takes a quarter of that to fade in,
        // and a pair is up to 400 ms long, so it was there to be read before
        // the pair's first tap.
        if (!menu && Date.now() - confirmAt >= Math.max(0, num("desktop.agent.confirmTapMs", 800))) confirmWait(true);
        else cancel("tap");
        return;
      }
      confirmWait(false);
    }
    // The picture card's own answers are its buttons. The gesture while it
    // is up means stop, as it does while a run works: a picture is never
    // sent on a pair of taps that may have been begun to stop it.
    if (permitWait) { cancel("tap"); return; }
    // A question waiting for its answer: this press is the answer. The microphone opens for it now.
    if (replyWait) {
      const answer = replyWait; replyWait = null; clearTimeout(replyTimer);
      send({ type: "badge", text: "" });
      onAudio = reply = answer;
      record();
      return;
    }
    // A CONVERSATION THAT HAS HAD AN ANSWER: the gesture is Ask off, whatever
    // it is doing (waiting for the next question, hearing it, working on it).
    // Before its first answer it means what it always has: the question being
    // said is over (Alt twice again ends the clip), a run at work stops.
    if (convo && convo.kept) { cancel("ask off"); return; }
    if (listening) { stopListening(); return; }
    if (agent.active() || onAudio || naming || finalWait) { cancel("tap"); return; }
    // One microphone: while a dictation records, it keeps it.
    if (ctx.dictating && ctx.dictating()) return;
    if (!ctx.requireAccount()) return;
    // A card still up from the last question (saying it, or in its doneMs)
    // starts no conversation of its own: this question's is a new one.
    dropConvo();
    if (threadOn()) {
      convo = { turns: 1, kept: false, quietAt: 0, answered: false, spoke: false, wake: null, idleTimer: null, paused: false, resumeTimer: null, tok: 0, muted: false, hotkey: "" };
      muteKey(convo, true);
    }
    return question(false, !!(opts && opts.called));
  }
  /**
   * A question: the microphone first, then the app in front named and the
   * run begun. `later`: a conversation's next question, in the card that is
   * up. Its microphone opens as soon as the last answer has been said, so
   * the app is named and the screen read only once someone speaks into it
   * (spoke: its first words, or its clip): read when the microphone opened,
   * it was a screen from up to threadIdleMs before, maybe another app's, and
   * a sensitive app brought to the front while it waited would not have been
   * refused.
   */
  /** `called`: "hey Blip" opened it (dictation/wake). What they said in the same breath is the question; the call alone is
   *  not one, so the microphone opens again for what they called him for. */
  async function question(later, called) {
    const mine = ++asking;
    woken = !!called;
    let recalls = 0;
    // Where the pointer was at Alt twice, not wherever it has wandered by
    // the time the app is named.
    let pointer = later ? null : pointerNow();
    let begun = false, early = null;
    const answer = (audio, said) => {
      const text = uncalled((said && said.text) || "");
      if (woken && audio && !text && said && said.text && recalls++ < 1) { woken = false; onAudio = take; record(true); previewing = begun; return; }
      if (called && (audio || text) && typeof ctx.calledAndAsked === "function") ctx.calledAndAsked();
      // The stream's words are a question too, when the clip itself is
      // missing (no recorder would start beside the stream).
      if (audio || text) { void agent.heard(audio, { text, final: !!(said && said.final) }); return; }
      // Nothing said: the run that was waiting for it ends, and the card says so.
      agent.cancel("not heard");
      cardError(oneKeyName()
        ? txt("desktop.agent.notHeardOneKey", "I didn't catch that. Hold {key} and ask again.", { key: oneKeyName() })
        : txt("desktop.agent.notHeard", "I didn't catch that. Tap {key} twice and ask again.", { key: str("desktop.agent.tapKey", "Alt") }));
    };
    // A clip back before the run has begun (a short "undo", or Alt twice
    // again while the app was still being named) is held for it. A
    // conversation's turn still waiting for its first words starts on it.
    const take = (audio, said) => {
      if (begun) { answer(audio, said); return; }
      early = { audio, said };
      if (later) spoke();
    };
    onAudio = take;
    if (later) {
      const c = convo;
      // Open until someone speaks; the idle timer (convoIdle) is what ends a
      // wait nobody answers, and listenMaxMs counts from their first words.
      record(true, Math.max(0, c.quietAt - Date.now()) + num("desktop.agent.listenMaxMs", 15000));
      await new Promise((resolve) => { c.wake = resolve; });
      if (mine !== asking || convo !== c) return;   // Ask off, or a dictation, meanwhile
      // The clip back with nothing in it: nobody spoke. Listening again,
      // to the same deadline; past it, the conversation is over.
      if (early && !early.audio && !(early.said && early.said.text)) { early = null; onAudio = null; convoQuiet(c); return; }
      pointer = pointerNow();
    } else {
      // The microphone first: what they say in the moment it takes to name
      // the app is not lost.
      record(true, undefined, woken);
    }
    // NOT KNOWING WHICH WINDOW IS NOT "FINE". A bank is refused before
    // anything is read (and a private window, while the server has them off;
    // otherwise one is read, and the server is told so it keeps nothing), and
    // a front window that could not be named (System Events slow to wake or
    // not allowed, the helper busy) may be a bank: it is asked once more, and
    // then refused like one.
    naming = mine;
    let info = await front();
    if (!info && mine === asking) info = await front();
    // Stopped (Esc, a dictation, a recorder error) while the app was being named.
    if (mine !== asking) return;
    naming = 0;
    if (!info) {
      dropListening();
      cardError(oneKeyName()
        ? txt("desktop.agent.unknownWindowOneKey", "I couldn't tell which window this is, so I didn't look. Hold {key} and ask again.", { key: oneKeyName() })
        : txt("desktop.agent.unknownWindow", "I couldn't tell which window this is, so I didn't look. Tap {key} twice to try again.", { key: str("desktop.agent.tapKey", "Alt") }));
      return;
    }
    begun = true;
    pictureApp = { label: info.label || "", key: typeof info.pictureKey === "string" && info.pictureKey.trim() ? info.pictureKey : null };
    // A conversation's next question (`later`) carries the ones before it, answers and all (agent.js thread).
    agent.begin({ app: info.label || "", privateWindow: !!info.private, sensitive: !!info.sensitive, pointer, thread: later });
    // Refused: a bank (a private window, with them off). The card says so,
    // and goes doneMs after (agent.js begin): a conversation ends with it.
    if (!agent.active()) { dropListening(); dropConvo(); return; }
    if (early) { const a = early; early = null; answer(a.audio, a.said); return; }
    // Still being said: the words so far (spoken while the app was being
    // named) are shown to it now, and every partial after them as it comes.
    previewing = listening;
    if (previewing && streamText) preview(streamText);
  }
  /** Esc, the card's ✕, Alt twice while it works (or, in a conversation, at
   *  any time once it has had an answer): Ask off. The conversation ends,
   *  any run in it stops, and the card goes. */
  function cancel(reason) {
    dropConvo();
    if (replyWait) { const w = replyWait; replyWait = null; clearTimeout(replyTimer); w(null); }
    dropListening();
    if (confirmWait) confirmWait(false);
    if (permitWait) permitWait("no");
    agent.cancel(reason);
    hide();
  }

  // ---- the conversation (desktop.agent.thread) --------------------------------------
  /** An ASK's reply opens the microphone at once: the knob, or a conversation. */
  function askOpensMic() { return bool("desktop.agent.askOpensMic", false) || (!!convo && threadOn()); }
  /** The conversation is over, and nothing of it is left to happen: no turn
   *  waiting for words, no microphone due to open, no idle or dictation
   *  watch. Whatever is on screen is the caller's: the card is left as it is
   *  (cancel hides it; a refusal's card goes doneMs after, the agent's). */
  function dropConvo() {
    const c = convo;
    if (!c) return;
    convo = null;
    c.tok++;
    clearTimeout(c.idleTimer); c.idleTimer = null;
    clearInterval(c.resumeTimer); c.resumeTimer = null;
    // Its key is nobody's once it is over: Alt+M types into the app again.
    muteKey(c, false);
    // A turn still waiting for its first words lets go (question() sees it
    // has been overtaken, and returns).
    const w = c.wake; c.wake = null;
    if (w) w();
  }

  /**
   * MUTE. Listening after every answer is what a conversation is, and it is
   * also a microphone hearing whatever is said near it: a colleague, a call.
   * Muted, the microphone is closed and stays closed; the card stays, says
   * so, and waits, with no idle timer running (a muted conversation is not
   * one nobody is at: it ends when they unmute and then say nothing, or turn
   * Ask off). Unmuted, the microphone opens for the next question, with a
   * fresh threadIdleMs. Two ways, the card's microphone button
   * (guide:mute) and a key of its own (desktop.agent.muteHotkey, "Alt+M"),
   * held only while a conversation is up: a global shortcut swallows its
   * key everywhere, and outside a conversation Alt+M is the app's.
   *
   * Muted mid-question, what was being said is dropped (the run waiting
   * for it with it, the card kept); an ASK's reply being recorded is no
   * reply, and that run ends as one nobody answered. A run already at work
   * goes on: muting is about the microphone, and it stays closed when the
   * run is over.
   */
  function toggleMute() { const c = convo; if (c) setMute(c, !c.muted); }
  function setMute(c, on) {
    if (convo !== c || c.muted === !!on) return;
    // Its key pressed before the first card is even up (the app still being
    // named): there is no card to wait muted on, so it is Ask off.
    if (on && !shown) { cancel("mute"); return; }
    c.muted = !!on;
    console.log("[ask] the conversation is " + (on ? "muted" : "listening again"));
    send(muteMessage(c));
    if (on) {
      clearTimeout(c.idleTimer); c.idleTimer = null;
      c.tok++;   // a microphone due to open once the answer is said does not
      c.kept = true;   // the card is the conversation's now, muted or not
      if (reply && onAudio === reply) { const r = reply; dropListening(); reply = null; r(null); }
      else if (listening || clipDue || finalWait || naming || (onAudio && !agent.active())) {
        // A question still being heard (or a turn waiting for one): dropped,
        // and the run that was waiting for its words stops, card kept.
        if (agent.active()) agent.cancel("mute", { keep: true });
        dropListening();
      }
      const w = c.wake; c.wake = null;
      if (w) w();
      if (!agent.active() && !confirmWait && !permitWait && !c.paused) { quiet(); send({ type: "state", state: "muted" }); phaseTo("showing"); }
      return;
    }
    c.quietAt = 0;
    nextTurn();
  }
  /** What the card is told about its microphone button: muted or not, and
   *  the key that does the same, when it could be had. */
  function muteMessage(c) { return { type: "mute", muted: !!c.muted, key: c.hotkey || "" }; }
  /** The mute key, held while conversation `c` is up (`on`) or let go. A key
   *  another app already holds, or a name Electron does not take, leaves the
   *  card's button as the only way: said in the log, never as an error. */
  function muteKey(c, on) {
    const gs = ctx.globalShortcut;
    if (!gs || typeof gs.register !== "function") return;
    if (!on) {
      if (!c.hotkey) return;
      const k = c.hotkey; c.hotkey = "";
      try { gs.unregister(k); } catch { /* already gone */ }
      return;
    }
    const k = String(str("desktop.agent.muteHotkey", "Alt+M") || "").trim();
    if (!k) return;
    let ok = false;
    try { ok = gs.register(k, () => { if (convo === c) setMute(c, !c.muted); }) === true; } catch (e) { console.warn("[ask] the mute key could not be had:", (e && e.message) || e); }
    if (ok) c.hotkey = k; else console.log(`[ask] the mute key (${k}) is taken: the card's button only`);
  }
  /** Someone is speaking into a conversation's waiting microphone (its
   *  first words, or its clip back): the wait is over, the question has
   *  begun, and it may take listenMaxMs from now, as a first question may. */
  function spoke() {
    const c = convo;
    if (!c || !c.wake) return;
    c.spoke = true;
    clearTimeout(c.idleTimer); c.idleTimer = null;
    if (listening) { clearTimeout(listenTimer); listenTimer = soft(setTimeout(stopListening, num("desktop.agent.listenMaxMs", 15000))); }
    const w = c.wake; c.wake = null;
    w();
  }
  /** Nobody has spoken by the conversation's deadline. Streamed, the
   *  stream would have heard any words by now: it is over, the microphone
   *  closes and the card goes. Not streamed, only the clip can say whether
   *  anyone spoke: the microphone stops, and the clip decides (convoQuiet). */
  function convoIdle(c) {
    if (convo !== c || c.spoke || c.paused || c.muted || !c.wake) return;
    // Stopped already (its pause), its clip on the way: the clip decides.
    if (!listening && clipDue) return;
    if (!listening || (streamed && !streamText)) { console.log("[ask] the conversation ended: nobody spoke"); cancel("idle"); return; }
    stopListening();
  }
  /** A waiting turn's clip came back with nobody in it: listening again
   *  until the deadline; past it, the conversation is over. */
  function convoQuiet(c) {
    if (convo !== c) return;
    if (Date.now() >= c.quietAt - 50) { console.log("[ask] the conversation ended: nobody spoke"); cancel("idle"); return; }
    nextTurn(true);
  }
  /**
   * The microphone open for the conversation's next question, in the card
   * that is up. `again`: the same turn listening again (its clip had nobody
   * in it), not a new one: the card is left as it is. A dictation that has
   * the microphone by now pauses the conversation instead.
   */
  function nextTurn(again) {
    const c = convo;
    if (!c || c.paused || !shown) return;
    // Something of the last question is still going (it should not be): it is not talked over.
    if (agent.active() || listening || onAudio || naming || finalWait || confirmWait || permitWait || replyWait) return;
    if (ctx.dictating && ctx.dictating()) { pauseConvo(); return; }
    // Muted: the answer stays as it is, the card says so, and nothing opens
    // or times out until they unmute (setMute).
    if (c.muted) { clearTimeout(c.idleTimer); c.idleTimer = null; c.quietAt = 0; send({ type: "state", state: "muted" }); phaseTo("showing"); return; }
    if (!c.quietAt || c.answered) { c.quietAt = Date.now() + threadIdleMs(); c.answered = false; }
    if (Date.now() >= c.quietAt) { console.log("[ask] the conversation ended: nobody spoke"); cancel("idle"); return; }
    clearTimeout(hideTimer);
    if (!again) {
      c.turns++;
      // The card keeps what was asked and answered, small, above the next
      // question (guide/messages.js turn), and listens.
      send({ type: "turn" });
    }
    phaseTo("listening");
    c.spoke = false;
    clearTimeout(c.idleTimer);
    c.idleTimer = soft(setTimeout(() => convoIdle(c), Math.max(0, c.quietAt - Date.now())));
    void question(true);
  }
  /**
   * agent.js onEnd: a run is over. True when the card stays for the
   * conversation's next question, which is asked once everything the answer
   * had to say has been said (as an ASK's reply waits, askOpensMic), and
   * never later than speechMaxMs. The card goes as it always did (false)
   * when there is no conversation, when the window may not be read (a
   * refusal's message is its last word), and when the card offers the way to
   * the Mac's Screen Recording settings: every next question would stop at
   * the same place.
   */
  function convoEnded(end) {
    const c = convo;
    if (!c) return false;
    // The server's word on what comes after this answer (flow afterAnswer): "close" ends the conversation here, as
    // if it were off. It cannot start one: with the switch off there is no conversation to keep.
    const flow = end && end.flow;
    if (!threadOn() || !shown || (end && end.refused) || offered || (flow && flow.afterAnswer === "close")) { dropConvo(); return false; }
    if (flow && flow.idleMs) c.idleMs = flow.idleMs;
    c.kept = true;
    if (end && end.how === "done") c.answered = true;
    const tok = ++c.tok;
    const cap = new Promise((r) => soft(setTimeout(r, Math.max(0, num("desktop.agent.speechMaxMs", 180000)))));
    Promise.race([allSaid(), cap]).then(() => { if (convo === c && c.tok === tok) nextTurn(); });
    return true;
  }
  /** A question is open: heard, being put into words, or at work. */
  function busy() { return listening || !!onAudio || !!naming || !!finalWait || agent.active(); }
  /**
   * A dictation is starting (main.js toggleDictation). One microphone: a
   * conversation that is up stops listening and waits, card and all, and
   * listens again once the dictation is over; a run at work in it stops, as
   * any question's run gives way to a dictation. Anything else of Ask's
   * (a first question, a finished answer's card) gives way as it always has.
   */
  function dictationStarts() {
    if (convo && convo.kept && shown) { pauseConvo(); return; }
    if (shown || busy()) cancel("dictation");
    // The key is held: he listens at once, at the pill or the text box. Left to walk home from the card first, there was
    // nobody listening for the seconds it took, and then two of him.
    homeNow();
  }
  function pauseConvo() {
    const c = convo;
    if (!c) return;
    c.tok++;
    clearTimeout(c.idleTimer); c.idleTimer = null;
    // The run first, the card kept: the answers it is waiting for below are
    // then nobody's, and end nothing.
    if (agent.active()) agent.cancel("dictation", { keep: true });
    if (replyWait) { const w = replyWait; replyWait = null; clearTimeout(replyTimer); w(null); }
    dropListening();
    reply = null;
    if (confirmWait) confirmWait(false);
    if (permitWait) permitWait("no");
    const w = c.wake; c.wake = null;
    if (w) w();
    if (c.paused) return;
    c.paused = true;
    quiet();
    send({ type: "state", state: "paused" });
    // Back once the dictation is over, with a fresh threadIdleMs: they were
    // here a moment ago. Watched rather than told: a dictation ends in a
    // dozen places in main.js (written, cancelled, failed, gone idle).
    clearInterval(c.resumeTimer);
    c.resumeTimer = setInterval(() => {
      if (convo !== c) { clearInterval(c.resumeTimer); c.resumeTimer = null; return; }
      if (ctx.dictating && ctx.dictating()) return;
      clearInterval(c.resumeTimer); c.resumeTimer = null;
      c.paused = false;
      c.quietAt = 0;
      nextTurn();
    }, Math.max(50, num("desktop.agent.threadResumePollMs", 250)));
    soft(c.resumeTimer);
  }

  /**
   * A question already said: the one key's words, routed here (routing.js)
   * when they were for Ask. The same run as tap()'s, without the microphone:
   * the app in front is named, the run begins, and the words go in as the
   * question's final caption. True when it took them; false when it could
   * not (a dictation still has the microphone, signed out, the window could
   * not be told, a bank, a private window while the server has them off:
   * their cards say so).
   */
  /** `o.trusted`: the one key's brain read a task or a message they asked
   *  for in so many words (no money, nothing deleted): its ordinary steps are
   *  not asked about again (run/risk.js classifyRisk). */
  async function askHeard(text, o) {
    const words = String(text || "").replace(/\s+/g, " ").trim();
    if (!words) return false;
    diag("asked in words, from " + (o && typeof o.why === "string" ? o.why : o && o.trusted ? "one of our pages" : "the voice"));
    if (ctx.dictating && ctx.dictating()) return false;
    // Whatever was up (a finished answer's card, a question still out) gives way.
    if (confirmWait || permitWait || listening || onAudio || naming || finalWait || agent.active() || shown) cancel("restart");
    if (!ctx.requireAccount()) return false;
    const mine = ++asking;
    const pointer = pointerNow();
    naming = mine;
    let info = await front();
    if (!info && mine === asking) info = await front();
    if (mine !== asking) return false;
    naming = 0;
    if (!info) {
      cardError(txt("desktop.agent.unknownWindowOneKey", "I couldn't tell which window this is, so I didn't look. Hold {key} and ask again.", { key: oneKeyName() }));
      return false;
    }
    pictureApp = { label: info.label || "", key: typeof info.pictureKey === "string" && info.pictureKey.trim() ? info.pictureKey : null };
    agent.begin({ app: info.label || "", privateWindow: !!info.private, sensitive: !!info.sensitive, pointer, trusted: !!(o && o.trusted === true), thread: "recent" });
    if (!agent.active()) return false;     // refused: a bank (a private window, with them off)
    void agent.heard(null, { text: words, final: true });
    return true;
  }
  /**
   * A TASK FROM THE PHONE: the same run as askHeard's, quietly (hush). Answers { ok: true } once it has begun, or
   * { ok: false, why }: "busy" (Ask or a dictation is in use here: theirs is never cut short for it), "signed_out",
   * "unknown_window", or "private" / "sensitive" (what is in front is not to be read).
   */
  async function askQuiet(text) {
    const words = squash(text);
    if (!words) return { ok: false, why: "empty" };
    if (hush || shown || busy() || (ctx.dictating && ctx.dictating())) return { ok: false, why: "busy" };
    if (!ctx.requireAccount()) return { ok: false, why: "signed_out" };
    const mine = ++asking;
    naming = mine;
    let info = await front();
    if (!info && mine === asking) info = await front();
    // A question or a dictation began here while the app was being named.
    if (mine !== asking) return { ok: false, why: "busy" };
    naming = 0;
    if (ctx.dictating && ctx.dictating()) return { ok: false, why: "busy" };
    if (!info) return { ok: false, why: "unknown_window" };
    diag("a task from the phone");
    pictureApp = { label: info.label || "", key: typeof info.pictureKey === "string" && info.pictureKey.trim() ? info.pictureKey : null };
    hush = { goal: words, last: "", asked: false, out: false, left: false };
    agent.begin({ app: info.label || "", privateWindow: !!info.private, sensitive: !!info.sensitive, pointer: null, trusted: true, thread: "recent", quiet: true });
    if (!agent.active()) { hush = null; return { ok: false, why: info.sensitive ? "sensitive" : "private" }; }
    quietEvent({ on: true });
    void agent.heard(null, { text: words, final: true });
    return { ok: true };
  }
  /** How the quiet run goes, for the surface that began it: { on: true }, { needs: true } (a card is up here), and at its end
   *  { on: false, how, text }: "done", "ask" (`text` is its question), "left" (a card was not agreed to), "error" or "stopped". */
  function quietEvent(data) { if (typeof ctx.event === "function") { try { ctx.event("quiet", data); } catch { /* theirs only */ } } }
  /** What a quiet run tells the guide: its last words kept, a card that needs an answer drawn, and nothing else. */
  function hushed(method, args) {
    const h = hush;
    // A long answer comes a sentence at a time (`append`), as guide.say has it.
    if (method === "say" && args[0]) h.last = args[1] && args[1].append && h.last ? h.last + " " + args[0] : String(args[0]);
    if (method === "error" && args[0]) h.last = String(args[0]);
    if (method === "state" && args[0] === "done" && args[1]) h.last = String(args[1]);
    if (method === "confirm" || method === "approve") return cardOut(() => guide[method](...args));
    // The run was called off (agent.js cancel): the only end that comes this way.
    if (method === "hide") { quietOver({ how: "stopped" }); return undefined; }
    return undefined;
  }
  /** A quiet run's card: Ask comes out for this one question, with what was asked over it, and goes again once it is answered. */
  async function cardOut(question) {
    const h = hush;
    h.out = true;
    h.left = true;     // until it is answered: one that could not even be drawn was not agreed to
    quietEvent({ needs: true });
    guide.show("showing", { app: pictureApp ? pictureApp.label : "" });
    guide.heard(h.goal);
    try {
      const answer = await question();
      h.left = !answer || answer === "deny" || answer === "no";
      return answer;
    } finally {
      h.out = false;
      if (hush === h) hide();
    }
  }
  /** The quiet run is over. True: there is no card of its to put away later (agent.js keptBy). */
  function quietOver(end) {
    const h = hush;
    if (!h) return true;
    // agent.js ends a run nobody answered "quiet": here that is its question, which the chat asks instead.
    // One it stopped itself (its time was up, the same step again and again) ends "done" there, with why in its words.
    const how = end.how === "quiet" ? (h.asked ? "ask" : "error") : end.how !== "done" ? end.how : h.left ? "left" : end.stop ? "error" : "done";
    if (h.out) hide();
    hush = null;
    quietEvent({ on: false, how, text: String(h.last || "").slice(0, 1500) });
    return true;
  }
  /** The one key, as it is bound (main.js), or "" when the old keys are in use. */
  function oneKeyName() { try { return (typeof ctx.oneKey === "function" && ctx.oneKey()) || ""; } catch { return ""; } }

  // ---- the peek, while a dictation records ----------------------------------------
  // Blip over the text box at the cursor (guide/peek.js peek), in the guide's own
  // window: put on the field's display, its frames turned to DIP and then to
  // the window's own coordinates, as a ring is. Decoration on top of
  // dictation: anything wrong with it is dropped without a word, and it never
  // takes the guide from a question.
  /** A question has the guide, or is on its way to it. */
  const questionUp = () => shown || listening || !!onAudio || !!naming || !!finalWait || !!confirmWait || !!permitWait || agent.active();
  /**
   * Blip at the caret (`caretFrame`) over its text box (`fieldFrame`), both
   * [x, y, w, h] in the driver's units or null, doing `state` (listening,
   * writing, done). True when it was sent; false, and nothing shown, while a
   * question has the guide or when neither frame says where the cursor is
   * (a peek already up then ducks: it never stays where it can no longer
   * know the cursor is).
   */
  function peek(caretFrame, fieldFrame, state) {
    if (questionUp()) return false;
    const c = dip(peekFrame(caretFrame)), f = dip(peekFrame(fieldFrame));
    if (!c && !f) { unpeek(); return false; }
    // The field's display, which is where the box is. Except for a tall one
    // (past desktop.guide.peekTallField: a document, where the guide peeks
    // over the caret's line rather than the box's top): its text view can be
    // scrolled far past the screen's edges, its middle on no display at all,
    // and the caret's display is the one Blip stands on.
    const by = !f || (c && f.h > num("desktop.guide.peekTallField", 120)) ? c : f;
    ensureWindow(displayFor({ x: by.x + by.w / 2, y: by.y + by.h / 2 }));
    if (!win || win.isDestroyed()) return false;
    clearTimeout(peekGone); peekGone = null;
    // A card still folding back into the pill (a dictation started as an
    // answer went): the guide puts it away for the peek, and the pill is
    // given back now rather than after the fold. A dictation has it, so
    // nothing of the pill changes (main.js pillAsk).
    if (goneTimer) { clearTimeout(goneTimer); goneTimer = null; letPill(); }
    showWindow();
    // Still on his way home from a question: he is home now, and goes to the text box from there.
    homeNow();
    // The first caret of a peek: Blip comes from the pill (where he stands there, ctx.pillBlip), and the pill lets him go.
    let home = null;
    if (!peeking && typeof ctx.pillBlip === "function") {
      const at = ctx.pillBlip();
      // Already in screen DIP (the pill's window bounds), unlike the driver's frames.
      const h = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y, w: 1, h: 1 } : null;
      if (h && local(h)) { home = local(h); takeBlip("peek"); }
    } else if (blipWith === "peek") takeBlip("peek");
    peeking = true;
    send(Object.assign({ type: "peek", caret: local(c), field: local(f), state: PEEK_STATES.has(state) ? state : "listening" }, home ? { home } : {}));
    return true;
  }
  /** The voice's level (0..1) for Blip's antenna, while it peeks. */
  function peekLevel(v) {
    // Not before the page is there: the voice comes thirty times a second,
    // and a page that never loaded would have queued every one of them for
    // the whole dictation. A level is gone by the next one anyway.
    if (!peeking || !ready || questionUp()) return;
    const n = Number(v);
    send({ type: "peekLevel", v: Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0 });
  }
  /** Blip ducks below the edge at once, and the window goes once it is
   *  down: unless a peek or a question has it again by then. */
  function unpeek() {
    if (!peeking) return;
    peeking = false;
    send({ type: "unpeek" });
    clearTimeout(peekGone);
    // Down, then the hop back to the pill when he came from it; the window goes once he is home.
    peekGone = soft(setTimeout(() => {
      peekGone = null;
      blipHome("peek");
      if (peeking || goneTimer || questionUp()) return;
      if (win && !win.isDestroyed()) { letClicksGo(); putWindowAway(); }
    }, PEEK_GONE_MS + (blipWith === "peek" ? PEEK_HOME_MS : 0)));
  }

  // ---- from the guide window ---------------------------------------------------------
  const fromOverlay = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;
  const fromCard = (e) => !!cwin && !cwin.isDestroyed() && e.sender === cwin.webContents;
  const fromGuide = (e) => fromOverlay(e) || fromCard(e);
  ipcMain.on("guide:mouse", (e, inside) => {
    // The card's own window, where shapes are not offered: through, except over what is drawn in it.
    if (fromCard(e)) { if (!shapes()) { try { cwin.setIgnoreMouseEvents(!inside, { forward: true }); } catch { /* gone */ } } return; }
    if (!fromOverlay(e) || split) return;
    pageInside = !!inside;
    applyMouse();
  });
  // What is drawn in the card's own window (Blip, his antenna, the card), as its shape: every click on them is its own.
  ipcMain.on("guide:shape", (e, rects) => {
    if (!fromCard(e) || !shapes() || typeof cwin.setShape !== "function") return;
    const r = (Array.isArray(rects) ? rects : []).slice(0, 8)
      .filter((q) => q && [q.x, q.y, q.w, q.h].every((v) => Number.isFinite(v)) && q.w > 0 && q.h > 0)
      .map((q) => ({ x: Math.round(q.x), y: Math.round(q.y), width: Math.round(q.w), height: Math.round(q.h) }));
    try { cwin.setShape(r.length ? r : [{ x: 0, y: 0, width: 1, height: 1 }]); } catch { /* no shapes here */ }
    // The card's height, for where they stand next (the second part is the card's, when it is up).
    if (r[1] && r[1].height > 40) cardH = r[1].height;
  });
  // A press on Blip: the card.
  ipcMain.on("guide:openCard", (e) => { if (fromCard(e)) openCard(); });
  // THE PAGE'S OWN MOVES (the whole of him, guide/body.js): its window's floor to a point on the screen, over `ms`
  // (DIP; kept on the work area), answered with "moved" and what there is now. Only while a question has it.
  ipcMain.on("guide:go", (e, to) => {
    if (!fromCard(e) || !split || !to || typeof to !== "object") return;
    const cx = Number(to.cx), bottom = Number(to.bottom), ms = Math.max(0, Math.min(8000, Number(to.ms) || 0));
    if (!Number.isFinite(cx) || !Number.isFinite(bottom)) return;
    const d = displayFor({ x: cx, y: bottom - 4 }), area = d.workArea || d.bounds;
    const spot = { cx: Math.max(area.x, Math.min(area.x + area.width, cx)), bottom: Math.max(area.y + 40, Math.min(area.y + area.height, bottom)) };
    spotAt = { cx: spot.cx, bottom: spot.bottom, display: d.id };
    const tok = ++goTok;
    glideTo(companionBounds(d, spot), ms, () => { if (tok === goTok) send(Object.assign(whereFacts(d), { type: "moved", tok: Number(to.tok) || 0 })); });
  });
  // The pill lets go of Blip ("out": his page has drawn him) or has him back ("home": he walked back to it).
  ipcMain.on("guide:blip", (e, what) => {
    if (!fromCard(e) || !split) return;
    if (what === "out") diag("blip out " + (showAt ? Date.now() - showAt + " ms after the question" : "") + (companionOut ? "" : " (not taken: no question has his window)"));
    else if (what === "home") diag("blip home");
    if (what === "out" && companionOut) takeBlip("card");
    else if (what === "home") handBack();
  });
  // A note from Ask's pages to another of ours ("pill", "surface:<name>"): plain data, small, for whatever the pages
  // agree between them. Nothing here reads it (main.js routes it; notes to Ask's pages come back in through note()).
  ipcMain.on("guide:note", (e, to, data) => {
    if (!fromGuide(e) || typeof ctx.note !== "function" || typeof to !== "string") return;
    const n = smallNote(data);
    if (n !== undefined) { try { ctx.note("guide", to, n); } catch { /* nobody there */ } }
  });
  ipcMain.on("guide:box", (e, b) => {
    if (!fromOverlay(e) || split) return;
    const ok = b && typeof b === "object" && [b.x, b.y, b.w, b.h, b.slack].every((v) => typeof v === "number" && Number.isFinite(v)) && b.w > 0 && b.h > 0;
    box = ok ? { x: b.x, y: b.y, w: b.w, h: b.h, slack: Math.max(0, Math.min(60, b.slack)) } : null;
    try {
      const p = screen.getCursorScreenPoint();
      const wb = win.getBounds();
      boxTest(p.x - wb.x, p.y - wb.y);
    } catch { /* the next tick */ }
  });
  // A yes or a no; on the server's card also "edit" and "deny" (Not now),
  // which are answers of their own. Anything else is read as a no.
  // The card's answer. `true` is its main button; "edit" and "deny" are the two named ones; anything else must be the ID OF A
  // BUTTON THIS CARD WAS GIVEN (agent.js's ways in) and is matched against them, so a renderer cannot invent an answer. An id
  // that is not one of them is no answer at all and the card keeps waiting, rather than being read as the main button — which
  // is what happened while this coerced every string to `true`.
  ipcMain.on("guide:confirm", (e, yes) => {
    if (!fromGuide(e) || !confirmWait) return;
    if (yes === "edit" || yes === "deny") { confirmWait(yes); return; }
    // A sign-in card's answer carries what was typed: { id, values }. Only the main button may carry them.
    if (yes && typeof yes === "object" && yes.id === "approve") { confirmWait({ id: "approve", values: yes.values }); return; }
    if (typeof yes === "string" && yes) { if (cardButtons.has(yes)) confirmWait(yes); return; }
    confirmWait(!!yes);
  });
  ipcMain.on("guide:permit", (e, choice) => { if (fromGuide(e) && permitWait) permitWait(String(choice || "")); });
  ipcMain.on("guide:dismiss", (e) => { if (fromGuide(e)) cancel("dismiss"); });
  // The conversation's microphone button: muted, or listening again.
  ipcMain.on("guide:mute", (e) => { if (fromGuide(e)) toggleMute(); });
  // The speaker button: answers said aloud, or only shown (toggleVoice).
  ipcMain.on("guide:voice", (e) => { if (fromGuide(e)) toggleVoice(); });
  // The card's button (guide offer): only the one it was given, once. The
  // settings page comes up over the card, which goes: there is nothing more
  // to do on it.
  ipcMain.on("guide:offer", (e, kind) => {
    if (!fromGuide(e) || !offered || String(kind || "") !== offered) return;
    offered = null;
    try { ctx.screenSettings(); } catch (err) { console.warn("[ask] the settings would not open:", (err && err.message) || err); }
    cancel("settings");
  });
  ipcMain.on("guide:spoken", (e) => { if (fromGuide(e) && spokenWait) spokenWait(); });

  return {
    tap,
    askHeard,
    askQuiet,
    /** A task from the phone is being done, with nothing of Ask's on the screen: the keys here are still the person's. */
    quiet: () => !!hush && !hush.out,
    /** Stop, on the tasks surface's card: that task and nothing else of Ask's. */
    stopQuiet() { if (hush) cancel("stopped here"); },
    cancel,
    /** A dictation is starting: a conversation pauses for it, anything else of Ask's gives way (main.js toggleDictation). */
    dictationStarts,
    /** The account changed (main.js): the next question goes on from nothing asked under the last one. */
    forget() { if (agent && typeof agent.forget === "function") agent.forget(); },
    /** A conversation is up: Ask stays on, turn after turn, until it is turned off. */
    conversation: () => !!convo,
    /** A card is up and has said where it is: worth handing it the pointer's moves (main.js, the input hook). */
    cardUp: () => !split && !!box && shown && !!win && !win.isDestroyed(),
    /** Where the pointer is now, in screen DIP, as the input hook saw it move: the card takes clicks at once. */
    pointerAt(x, y) {
      if (!box || !shown || !win || win.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const b = win.getBounds();
      boxTest(x - b.x, y - b.y);
    },
    /** The card is taking clicks now (the pointer is on it): the pill, over its foot, takes none meanwhile. */
    takingClicks: () => !split && !!win && !win.isDestroyed() && win.isVisible() && (pageInside || boxInside),
    /** The conversation's microphone muted (or not): the card's button and the mute key say the same. */
    muted: () => !!convo && convo.muted,
    /** The server's knobs changed: the guide's card takes them at once (its words are labels), not from the next launch. */
    knobs(k) {
      if (win && !win.isDestroyed() && ready) win.webContents.send("knobs", k);
      if (cwin && !cwin.isDestroyed() && cready) cwin.webContents.send("knobs", k);
    },
    audioIn,
    textIn,
    partial,
    /** The recorder's pause, for the question it is recording. */
    paused(p) { if (p && p.session === session && listening) stopListening(); },
    /** The voice's level, for the dots. */
    level(p) {
      if (!p || p.session !== session || !listening || !Array.isArray(p.bands)) return false;
      const v = p.bands.reduce((a, b) => a + (Number(b) || 0), 0) / Math.max(1, p.bands.length);
      // The bands too: the card's bars follow each of them, as the pill's do (guide/frame.js drawWave).
      const bands = p.bands.slice(0, 24).map((b) => Math.max(0, Math.min(1, Number(b) || 0)));
      send({ type: "level", v, bands });
      return true;
    },
    /** A recorder error for the question: said on the card, not as a toast. */
    error(p) {
      if (!p || p.session !== session) return false;
      listening = false; clipDue = false; onAudio = null; naming = 0;
      finalWait = null; previewing = false;
      clearTimeout(listenTimer); clearTimeout(clipTimer);
      asking++;
      if (agent.active()) agent.cancel("recorder");
      cardError(String(p.message || ""));
      return true;
    },
    /** The recorder's page crashed: a question it was recording will not come back. */
    recorderGone() { if (clipDue) noClip(); },
    active: busy,
    /** A card is up: a run's, or a finished answer's, which may still be
     *  saying it. A dictation starting puts it away (main.js toggleDictation). */
    shown: () => shown,
    /** A question is up with its card closed (the card on demand). */
    cardClosed: () => shown && bare,
    /** A press on the pill while a question has it: the card, if it is closed; otherwise the question put away. */
    pillPress() { if (shown && bare) openCard(); else cancel("pill"); },
    /** A note to Ask's pages from another of ours (main.js routes it): passed on as it came, plain data. */
    note(from, data) { const n = smallNote(data); if (n !== undefined) send({ type: "note", from: String(from || ""), data: n }); },
    // Blip over the text box while a dictation records (createPeekWatch).
    // Never a card: none of these makes the question active or shown.
    peek,
    peekLevel,
    unpeek,
    peeking: () => peeking,
    /** The last look was refused for want of Screen Recording (and none
     *  since has been let through). */
    screenDenied: () => screenDenied,
    /** An Esc now is the agent's own (talk mode leaves it be). */
    ownEsc: () => Date.now() < selfEscUntil,
    escape() {
      // The agent's own Escape, heard by the same hook: for a moment after
      // it sends one, an Esc is its, not theirs.
      if (Date.now() < selfEscUntil) return false;
      // A finished answer's card too: it stays up while it is said, and Esc
      // is how its voice is stopped.
      if (listening || onAudio || naming || finalWait || agent.active() || confirmWait || permitWait || shown) { cancel("esc"); return true; }
      return false;
    },
  };
}

module.exports = { createAsk, voiceOf };
