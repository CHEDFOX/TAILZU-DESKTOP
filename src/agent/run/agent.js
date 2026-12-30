// TAILZU ASK: THE RUN ON THIS COMPUTER.
//
// Alt twice, a sentence about the app in front ("where's export?", "turn on
// captions", "open #design and tell them the mockups are ready"), and Blip
// points at the thing, explains it, or does a small job. The server is a
// stateless planner that answers one step at a time; everything that has to be
// trusted lives here:
//
//   the screen  read as an accessibility tree (driver.js) into a short list of
//               elements. Roles, labels, short values and a coarse region tag
//               leave this computer; frames, pixels and window titles do not.
//               The server answers with element ids and the frames are looked
//               up here, in a map that belongs to the snapshot it was sent.
//   the risk    the server sends one with every action, and risk.js works it
//               out again and takes the higher. A model talked into calling
//               "Send" free does not get to send anything without a yes.
//   the loop    post a step, hand its events to the guide as they stream in,
//               run at most one action, let the app settle, read the screen
//               again, say what changed, and go round — until the server says
//               done, or a stop: too many steps, too long, the same thing twice
//               to no effect, Esc.
//
// The screen is read twice at Alt twice, while they are still speaking: the
// tree, and a look at the window (driver.look) — its picture, and the text in
// it read by the system's own OCR, each line with its place. The lines join
// the tree as elements of their own (o1, o2…), so a label drawn on a canvas
// or a web page with no accessibility can still be named and pointed at. Then
// three ways to answer, cheapest first:
//
//   instant     "where's Export?" matched here, against the labels and the
//               lines (resolver.js): the ring, "Here's Export.", done, with no
//               request at all. The ring is up, tentatively, while they are
//               still saying it (preview).
//   picture     a question about something drawn ("explain this equation",
//               "what does this chart show"): ONE cropped picture of it goes
//               with the question, only with their permission for this app,
//               and the card says it went. Never from a sensitive app (nor a
//               private window while the server has them off); the window's
//               picture is checked like its tree.
//   clip        the same for something MOVING ("what's happening in this
//               video?", "what's this?" over a player): a few seconds of
//               the window instead of one still, with the computer's own
//               sound where it can be heard, never the microphone (video.js
//               decides; deps.clip records). Same say-so and card as a
//               picture, and never a private window. Too big, or nothing
//               recorded: the still picture goes instead.
//   text        everything else, as before; with the live caption's words
//               as the utterance when there are some, so the server has
//               nothing to transcribe.
//
// And the whole page, for understanding it (deps.page, context/pageRead.js):
// the window's text with the parts out of sight, read from the tree while
// they speak, after the snapshot; and, when that is thin and the question is
// about the whole thing ("summarise this"), read a screen at a time before
// the first step. It goes with step 0 only, as `page`, and is never acted on:
// only the snapshot's elements are.
//
// The answer may draw while it explains, the way a teacher uses a pen: a
// circle on part of a diagram, an arrow from a label to what it names, the
// places to click numbered in order. A mark names what it is on the way a
// point does, by an id of this screen, or, on a run that sent a picture, by
// a place in that picture (0–1000 across and down it). Both are turned into
// screen positions here, from frames and the picture's own region that never
// left this computer, and nothing new goes back. Marks belong to the screen
// they were drawn on, so they are cleared before anything changes it.
//
// Pure logic with every dependency injected (the driver, the guide window, the
// network, the clipboard paste, the microphone, the clock, the picture's crop
// and its permission), so a whole run can be played in a test without
// Electron, a screen or a server.
//
// This file is the loop (createAgent). Its parts, each in a file of its own
// here: screen.js (the elements sent), picture.js (OCR lines and the crop),
// video.js (whether a question is about something moving),
// marks.js (what an answer draws), changes.js (what an action changed),
// risk.js, actions.js (an action in words), stream.js (the step request and
// its event stream), text.js (the guide's words), approval.js (the server's
// confirm card), openLink.js (the "open" event), helpers.js.

const crypto = require("crypto");
const frontApp = require("../../context/frontApp.js");
const resolver = require("../resolver.js");
const localFiles = require("../localfiles.js");
const { TEXT } = require("./text.js");
const { safeOpenUrl, openablePage } = require("./openLink.js");

/** Words that take up what the last answer offered or named, and name nothing themselves: "yes", "haan karo", "open it", "take me there". */
const TAKES_UP = /^(?:(?:yes|yeah|yep|yup|ya|sure|ok(?:ay)?|alright|please|go ahead|do it|do that|sounds good|haa?n?|ji|theek hai|kar ?do|karo|bilkul)[\s,.!]*)+$|^(?:(?:yes|yeah|ok(?:ay)?|sure|please|haa?n)[\s,]+)?(?:open|show|visit|go to|take me to|check)(?: me)? (?:it|that|this|them|there|that one|the (?:link|page|site|website))(?: please)?[\s.!]*$|^take me there[\s.!]*$|^(?:हाँ|हां|जी|ठीक है|कर दो|करो|खोलो|खोल दो)(?:\s+(?:हाँ|हां|जी|कर दो|करो|खोलो|खोल दो))*[\s।!]*$/iu;
/**
 * The sites the last answer's closing offer names ("Want me to open trustpilot.com?", "Shall I open Trustpilot?"): all that a yes to it may open. Not
 * every word of the answer: that is made of what a page says, and "check the reviews.example first" would have been leave to go there.
 */
function offeredSites(answer) {
  const end = /[^.!?।]*(?:\.(?=\S)[^.!?।]*)*\?\s*$/u.exec(String(answer || ""));
  if (!end) return "";
  const offer = end[0].trim();
  const hosts = offer.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi) || [];
  // A name with its capital, past the sentence's own first word.
  const names = offer.split(/\s+/).slice(1).map((w) => w.replace(/[^\p{L}\p{N}.-]/gu, "")).filter((w) => /^\p{Lu}[\p{L}\p{N}]{3,}$/u.test(w));
  return [...hosts, ...names].join(" ");
}
const { appCandidates, siteFor } = require("./apps.js");
const { isTaskRoute, CARD_BUTTONS, approvalOf } = require("./approval.js");
const { str, squash, clip, errText, isFrame, elementsOf, focusedOf, within, sleep, WEB_APPS, BROWSERS } = require("./helpers.js");
const { MAX_ELEMENTS, SCREEN_CHARS, frameMap, ADDRESS_BAR, stripUrls, HAS_URL_TAIL, toRequestElements } = require("./screen.js");
const { sameWindow, ocrElements, pictureRegion, hasBytes, byteSize } = require("./picture.js");
const { wantsClip, isCall, PLAYERS } = require("./video.js");
const { resolveMark, picturePoint } = require("./marks.js");
const { describeChange, focusMoved, focusLandedOn, titleOf } = require("./changes.js");
const { maxRisk, sameApp, classifyRisk, askedRisk, lineAfter } = require("./risk.js");
const { actionLine, fingerprint, confirmText, acting } = require("./actions.js");
const { makePost } = require("./stream.js");
const { needsWhole } = require("../../context/pageRead.js");

/** What a device result may carry back, as the server reads it. */
const DEVICE_DATA_MAX = 5000;
/** The first words of a command to do something (saysDo), English; the server's desktop.agent.doWords replaces them. */
const DO_WORDS = Object.freeze(["send", "post", "submit", "reply", "tell", "message", "text", "email", "write", "open", "launch", "click", "press", "turn", "go", "start", "play", "type", "search", "close", "switch", "set", "add", "create", "make", "book", "call", "save", "share", "forward",
  "move", "copy", "rename", "organise", "organize", "sort", "tidy", "clean", "put", "fill", "enter", "select", "choose", "pick", "tap", "hit",
  "mute", "unmute", "pause", "resume", "stop", "skip", "next", "like", "follow", "join", "answer", "mark", "archive", "pin", "star",
  "paste", "translate", "rewrite", "summarise", "summarize", "navigate", "visit", "browse", "watch", "listen", "show", "find", "get",
  "download", "upload", "attach", "schedule", "remind", "enable", "disable", "change", "update", "edit", "insert", "format", "reload", "refresh",
  "zoom", "maximise", "maximize", "minimise", "minimize", "scroll", "undo", "redo", "accept", "decline", "ping", "dm", "draft", "compose"]);
/** A long job's plan, and the facts it keeps (the server takes the same: AgentJob). */
const JOB_PLAN_MAX = 12;
const JOB_NOTES_MAX = 8;
/** Device events one run may carry out. */
const DEVICE_PER_RUN = 6;
/** A remembered kind of change still asks when it touches more files than this. */
const DEVICE_BIG = 100;
/** The driver resolves within the timeout it is given, so a little more than
 *  that here only ever catches a driver that broke its promise. */
const SNAPSHOT_GRACE_MS = 250;
/** The server takes a picture up to this size (AGENT_IMAGE_MAX_BYTES) and
 *  answers 413 above it; a crop that big is not sent at all. */
const MAX_PICTURE_BYTES = 2000000;
/** What step 0's page may carry, whatever deps.page gave back. */
const PAGE_TEXT_MAX = 20000;
const PAGE_OUTLINE_MAX = 200;

const TERMINAL = new Set(["action", "ask", "done", "error", "look", "approve", "device", "handover"]);
const ACTION_KINDS = new Set(["press", "set", "type", "key", "scroll", "focus", "open", "click", "drag", "system"]);
/** Apps worked by looking, whatever their screen list says (desktop.agent.handsApps): they draw their own controls. */
const HANDS_APPS = ["Lightroom", "DaVinci Resolve", "Resolve", "Photoshop", "Premiere", "After Effects", "Illustrator", "Final Cut", "Blender", "Figma", "CapCut", "Canva"];
/** Roles that are no control to work an app with, and the window's own buttons, for counting what an app lists (handsOn). */
const NOT_CONTROLS = /^(?:menu|menubar|menuitem|text|heading|image|group|pane|window|static|label|separator|toolbar|statusbar|scrollbar|titlebar)$/i;
const TITLE_BAR = /^(?:minimi[sz]e|maximi[sz]e|restore( down)?|close|system)$/i;
/** A click or a drag at a place in the step's picture (the hands that see): no element behind it. */
const AT_PLACE = new Set(["click", "drag"]);
const isPlace = (p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n));
/** Actions that mean nothing without an element. */
const NEEDS_ID = new Set(["press", "set", "focus"]);
/** Ways in a handover card may draw (the server caps them at four; this is the window not trusting that). */
const WAYS_MAX = 4;
/** Boxes a handover card may draw (the server caps them at six; this is the window not trusting that). */
const FIELDS_MAX = 6;
const SCROLL_DIRS = new Set(["up", "down", "left", "right"]);

// ---- the run ----------------------------------------------------------------

const ABORTED = Symbol("aborted");

/** An async iterator over whatever post() gave back: an async iterable (a
 *  stream of events), or a plain array (handy for a fixed answer). */
function iteratorOf(source) {
  if (source && typeof source[Symbol.asyncIterator] === "function") return source[Symbol.asyncIterator]();
  if (source && typeof source[Symbol.iterator] === "function") {
    const it = source[Symbol.iterator]();
    return { next: async () => it.next(), return: async () => (it.return ? it.return() : { done: true }) };
  }
  return null;
}

/** Stop reading a stream. Not awaited: a generator stuck inside an await only
 *  finishes returning when that await does, and nothing here waits on it. */
function close(it) {
  try {
    const r = it && typeof it.return === "function" ? it.return() : null;
    if (r && typeof r.then === "function") r.then(null, () => {});
  } catch { /* already finished */ }
}

const hasAudio = (a) => !!(a && a.data && (a.data.length > 0 || a.data.size > 0 || a.data.byteLength > 0));

/** A press's answers that do not mean "nothing happened": the driver gave up
 *  waiting while the helper still ran it, the helper died part way, or the
 *  app took it and was slow to say so (an ok with pending or slow set). */
const UNSURE_PRESS = new Set(["timeout", "pending", "slow", "dead", "helper_exited"]);
function pressMayHaveHappened(r) {
  if (!r || typeof r !== "object") return false;
  if (r.ok === true) return r.pending === true || r.slow === true;
  return UNSURE_PRESS.has(str(r.error));
}

/**
 * @param {object} deps
 * @param {object} deps.driver   the §1 driver API
 * @param {object} deps.guide    { show, state, heard, say, point, unpoint, steps, confirm, approve?, hide, error, badge, draw?, clear?, offer? }:
 *        approve(card) shows the server's confirm card for a connected app and resolves
 *        "approve", "edit", "deny", or "" for no answer (confirmMs, or the card taken away);
 *        a guide without it cannot ask, and nothing is called
 *        point(frame, caption?, { tentative: true }?) and say(text, { speak, rate, locale?, append? });
 *        draw(mark) with a mark from resolveMark (driver units), clear() to take the marks away.
 *        draw and clear are called only when the guide has them: one without them draws nothing.
 *        offer("screenSettings"): a button on the finished card to the Mac's Screen Recording
 *        settings, after TEXT.needScreen; a guide without it says the words alone
 * @param {(req: object, audio: object|null, signal: AbortSignal, image?: {mime: string, data: Buffer}|null, video?: {mime: string, data: Buffer}|null) => AsyncIterable<object>|Promise<AsyncIterable<object>>} deps.post
 *        `image` only on the step that carries the picture, `video` only on the one that carries the clip
 * @param {(route: { method: "POST", path: string, body: object }) => Promise<{ status: number, body: object|null }>} [deps.call]
 *        the confirm card's button: the server route it names (a task's approve or deny), with
 *        the account's token. Status 0 when it could not be reached. Without it nothing is called.
 * @param {() => string} [deps.approveElsewhere]  the words for an approval that arrived with no card
 *        to ask it on (it is then left waiting, to be answered in Tasks)
 * @param {(url: string) => boolean|void|Promise<boolean|void>} [deps.open]  the server's `open` event
 *        (a hand-off: an email, a message, a search or a route): a link already checked by
 *        safeOpenUrl, to open in the person's browser or mail app. Resolves false (or throws)
 *        when it could not, and the fallback is tried. Without it an `open` does nothing.
 * @param {(text: string) => Promise<void>} deps.paste
 * @param {() => Promise<{mime: string, data: Buffer}|null>} deps.listen
 * @param {(name: string, fallback: any) => any} [deps.knob]
 * @param {"mac"|"win"} [deps.platform]
 * @param {() => number} [deps.now]
 * @param {(line: string) => void} [deps.log]
 * @param {(appName: string, title?: string) => boolean} [deps.sensitive]  defaults to frontApp.sensitiveWindow
 * @param {string|(() => string)} [deps.language]
 * @param {(look: object, frame: number[]) => {mime: string, data: Buffer, frame?: number[]}|Promise<{mime: string, data: Buffer, frame?: number[]}|null>|null} [deps.crop]
 *        the part of the look's picture under `frame` (driver units), as a
 *        file, with the part of the window it really shows (`frame`) when that
 *        is not quite what was asked for. Without it there is no picture path.
 * @param {(app: string) => "never"|"ask"|"always"|Promise<string>} [deps.pictures]
 *        whether pictures of this app may go. Without it there is no picture path.
 * @param {(look: object, o: { seconds: number, maxSide: number, fps: number, maxBytes: number, sound: boolean }) => Promise<{mime: string, data: Buffer, sound?: boolean, seconds?: number}|null>} [deps.clip]
 *        a clip of the look's window, recorded now for `seconds`: video/webm (or mp4),
 *        with the computer's own sound when `sound` and the platform allows (`sound`
 *        in the answer says whether it is in it), never the microphone. Null when
 *        nothing could be recorded. Without it (or without `pictures`) there is no clip path.
 * @param {(app: string, about: { region: "element"|"window" }) => Promise<"once"|"always"|"no">} [deps.permit]
 *        the guide's permission card, told whether the picture is one image or
 *        the whole window (ringed on screen while it asks). Without it, "ask" is no.
 * @param {string[]|(() => string[])} [deps.names]  the names it answers to, taken
 *        off the front of a question (its own, the guide's, their nickname for it)
 * @param {() => Promise<void>} [deps.afterSpeech]  settles once everything the guide
 *        has been given to say so far has been said. A finished run's card stays up
 *        for it, and doneMs after. Without it, doneMs from the moment the run ends.
 * @param {(o: { question: string, needWhole: boolean }) => Promise<{ outline: string[], text: string, where: string, source: string, truncated: boolean }|null>} [deps.page]
 *        the whole page in front (pageRead.readPage): with needWhole false the tree's
 *        read only; with true, the read a screen at a time when the tree has little.
 *        Without it, step 0 carries no page.
 * @param {(end: { how: "done"|"error"|"quiet", stop: string, refused: boolean }) => boolean} [deps.onEnd]
 *        the run is over, however it ended except a cancel: `stop` is why it stopped short ("" when it
 *        did not), `refused` that it stopped because the window must not be read (a sensitive app, a
 *        private window while the server has them off). True when the caller keeps the card (Ask's
 *        thread: the next question is asked in it), and then the agent neither hides it nor schedules
 *        its hide: putting it away is the caller's. Without it, or false, the card goes as it always has.
 */
function createAgent(deps) {
  const d = deps || {};
  const driver = d.driver || {};
  const guide = d.guide || {};
  const knob = typeof d.knob === "function" ? d.knob : (_name, fallback) => fallback;
  const now = typeof d.now === "function" ? d.now : Date.now;
  const platform = d.platform === "win" || d.platform === "mac" ? d.platform : process.platform === "win32" ? "win" : "mac";
  const sensitive = typeof d.sensitive === "function" ? d.sensitive : frontApp.sensitiveWindow;
  // The picture path needs both the crop and the per-app policy; with
  // either missing, no picture is taken with the look, let alone sent.
  const canPicture = typeof d.crop === "function" && typeof d.pictures === "function";
  // The clip path the same: the recording and the per-app policy.
  const canClip = typeof d.clip === "function" && typeof d.pictures === "function";

  function log(line) { try { if (typeof d.log === "function") d.log(line); } catch { /* a logger must not stop a run */ } }
  function num(name, fallback) {
    let v;
    try { v = knob(name, fallback); } catch { v = fallback; }
    return typeof v === "number" && Number.isFinite(v) ? v : fallback;
  }
  function bool(name, fallback) {
    let v;
    try { v = knob(name, fallback); } catch { v = fallback; }
    return typeof v === "boolean" ? v : fallback;
  }
  function list(name, fallback) {
    let v;
    try { v = knob(name, fallback); } catch { v = fallback; }
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : fallback;
  }
  /** Whether a private window is read and acted in like any other (the
   *  server's switch; frontApp.privateWindowsOk reads the same one). */
  const privateOk = () => bool("desktop.agent.privateWindows", true);
  /** THE SERVER'S FLOW INSTRUCTIONS (the `flow` event, v1): obeyed when it sends them, unless this is off. */
  const flowOn = () => bool("desktop.agent.serverFlow", true);
  /** WHETHER THEIR QUESTION NEEDS A LOOK IS THE SERVER'S TO SAY (its flow, and its planner): step 0 is the words, and it asks for a clip
   *  or a picture. The word rules here (clipWanted, isVisualQuestion) are for a server that does not speak flow. One that does says so
   *  before the first question, in what the app starts with (desktop.agent.flowFirst), and by every answer after. */
  let speaksFlow = null;
  const serverDecides = () => flowOn() && (speaksFlow === null ? bool("desktop.agent.flowFirst", false) : speaksFlow);
  /** History the server takes, oldest first. Older turns fall off the front. */
  const historyMax = () => Math.max(1, Math.round(num("desktop.agent.historyMax", 16)));
  /**
   * THE CONVERSATION SO FAR (ask.js's thread): each question asked in it and what was answered, oldest first. Every
   * question is a run of its own and the server keeps nothing, so without these "what is it about?" after "how is this
   * movie?" reached it with no "it" at all. A question that is not the next turn of a conversation starts it afresh.
   */
  let thread = [];
  /** When its last turn ended, and whether any of it was asked over a private window, which nothing afterwards is told of. */
  let threadAt = 0;
  let threadPrivate = false;
  /**
   * How long an answer goes on being what "it" means to the one key, whose every ask is a run of its own (begin's thread: "recent"). "Tell me
   * about these pants", then "should I buy them?" a minute later, used to arrive as a question about nothing.
   */
  const recentMs = () => Math.max(0, num("desktop.agent.threadRecentMs", 5 * 60_000));
  // The server keeps the newest few whole and folds the rest into a line, as Talk does (prompt.ts threadBlock): twelve is plenty.
  const threadMax = () => Math.max(0, Math.min(12, Math.round(num("desktop.agent.threadTurnsMax", 12))));
  /** A finished run's question and answer, onto the conversation (a run with no question of its own adds nothing). */
  function rememberTurn(run) {
    const asked = clip(squash(run.goal || run.said || run.lastHeard), 500);
    if (!asked || threadMax() === 0) return;
    const did = run.history.filter((h) => h.did && h.result === "ok").map((h) => h.did);
    const answered = clip(squash(run.answer) || (did.length ? `Done: ${did.slice(-3).join("; ")}` : ""), 1500);
    // The app it was asked in: "what is it about" over the same window, or a question about another one.
    const app = clip(squash(run.firstApp || run.app), 60);
    thread.push(Object.assign({ asked }, app ? { app } : {}, answered ? { answered } : {}));
    while (thread.length > threadMax()) thread.shift();
    threadAt = Date.now();
    threadPrivate = threadPrivate || !!run.privateWindow;
  }
  /** Words the person reads (desktop.*, through `d.txt`, the knobs' reader); the English here without it. */
  function txt(key, fallback, vars) {
    let v;
    try { v = typeof d.txt === "function" ? d.txt(key, fallback, vars) : undefined; } catch { v = undefined; }
    return typeof v === "string" && v.trim() ? v : localFiles.fill(fallback, vars);
  }

  function language() {
    try { return str(typeof d.language === "function" ? d.language() : d.language); } catch { return ""; }
  }
  function isSensitive(name, title) {
    try { return !!sensitive(name, title || ""); } catch { return false; }
  }
  /** The browser's own address bar says it is a bank's page, whatever its title. Only the host is looked at, here. */
  function sensitiveAddress(snap) {
    return elementsOf(snap).some((e) => (e.role === "field" || e.role === "combo") && !e.secure && typeof e.value === "string"
      && ADDRESS_BAR.test(squash(e.label)) && frontApp.sensitiveSite(e.value));
  }
  function names() {
    try {
      const n = typeof d.names === "function" ? d.names() : d.names;
      const list = Array.isArray(n) ? n.filter((s) => typeof s === "string" && s.trim()) : [];
      return list.length ? list : resolver.NAMES;
    } catch { return resolver.NAMES; }
  }
  /** Their words against a screen, with this computer's bars. */
  function matchOn(text, screen) {
    // A window's label is its title: never something to point at, and never
    // on the server's list either.
    const els = elementsOf(screen).filter((e) => e.role !== "window");
    return resolver.match(text, els, {
      score: num("desktop.agent.matchScore", 0.85),
      margin: num("desktop.agent.matchMargin", 0.2),
      names: names(),
    });
  }

  /** The run in progress, or null. Everything a run does checks it is still
   *  this one, so a run that was cancelled or has finished can never touch
   *  the guide again, whatever arrives late on its stream. */
  let current = null;
  let seq = 0;
  let hideTimer = null;
  /** Which scheduled hide may still happen: a new question, or a cancel,
   *  moves it on, and a hide still waiting for the last answer's voice
   *  then never comes. */
  let hideGen = 0;

  const alive = (run) => !!run && current === run && !run.over;

  /** A guide call, fire-and-forget. The guide is another window in another
   *  process; one that throws, or answers with a rejection, is logged and
   *  the run goes on. */
  function callGuide(method, args) {
    const fn = guide && guide[method];
    if (typeof fn !== "function") return;
    try {
      const r = fn.apply(guide, args || []);
      if (r && typeof r.then === "function") r.then(null, (e) => log(`agent: guide.${method} failed: ${errText(e)}`));
    } catch (e) {
      log(`agent: guide.${method} threw: ${errText(e)}`);
    }
  }
  function tell(run, method, ...args) {
    if (!alive(run)) return;
    // Every answer the card says is kept for the conversation (rememberTurn), as it is said.
    if (method === "say" && typeof args[0] === "string" && args[0] && run.answer.length < 1500) run.answer = run.answer ? `${run.answer} ${args[0]}` : args[0];
    callGuide(method, args);
  }

  /** Whatever `p` gives, or ABORTED the moment the run is cancelled. */
  const race = (run, p) => Promise.race([p, run.aborted]);

  /** The card goes doneMs after the answer has been said. A long answer comes
   *  a sentence at a time and takes far longer to say than doneMs, and the
   *  hide stops the voice where it is: timed from the end of the stream, it
   *  cut off most of what was written, and the card with it. */
  function scheduleHide() {
    unscheduleHide();
    const gen = hideGen;
    const arm = () => {
      if (gen !== hideGen || current) return;
      hideTimer = setTimeout(() => { hideTimer = null; if (!current) callGuide("hide"); }, Math.max(0, num("desktop.agent.doneMs", 9000)));
      // A timer that only tidies the screen need not keep a process alive.
      if (hideTimer && typeof hideTimer.unref === "function") hideTimer.unref();
    };
    if (typeof d.afterSpeech !== "function") { arm(); return; }
    let said;
    try { said = d.afterSpeech(); } catch (e) { log(`agent: afterSpeech threw: ${errText(e)}`); }
    let cap = null;
    new Promise((resolve) => {
      // A finished answer's card waits for its voice to finish before its doneMs starts, but never longer than
      // desktop.agent.speechMaxMs: a voice that never says it has finished does not hold the card up for good.
      cap = setTimeout(resolve, Math.max(0, num("desktop.agent.speechMaxMs", 180000)));
      if (typeof cap.unref === "function") cap.unref();
      Promise.resolve(said).then(resolve, resolve);
    }).then(() => { clearTimeout(cap); arm(); });
  }
  function unscheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = null;
    hideGen++;
  }

  /**
   * The run is over. `how`: "done" (the card says `text`, if any), "error"
   * (the card shows `text` as an error), "quiet" (hide now, nothing to say).
   * Done and error stay on screen for doneMs.
   */
  function finish(run, how, text) {
    if (!alive(run)) return;
    // A tentative ring is a guess at an answer that is not coming now (the
    // look showed a refused window after preview drew it off the tree, the
    // request failed): it does not stay up beside the card.
    if (run.tentative) { run.tentative = false; tell(run, "unpoint"); }
    if (how === "done") {
      if (text) tell(run, "state", "done", text); else tell(run, "state", "done");
      // The conversation keeps what was asked and answered: not a stop's own words ("that took too many steps").
      if (text && !run.stop) run.answer = run.answer ? `${run.answer} ${text}` : text;
      if (!run.stop) rememberTurn(run);
    } else if (how === "error") {
      tell(run, "error", text || TEXT.failed);
    }
    run.over = true;
    current = null;
    clearTimeout(run.deadlineTimer);
    // Whatever is still in flight for this run — a stream, a fetch — is
    // dropped, not left to finish into nothing.
    try { run.controller.abort(); } catch { /* already */ }
    log(`agent ${run.tag}: ${how}${how === "done" && run.stop ? ` (${run.stop})` : ""} after ${run.step + 1} step(s)`);
    // THE CARD MAY STAY FOR THE NEXT QUESTION (ask.js's thread). Asked once the run is over, so whatever the caller
    // does next (open the microphone, begin the next run) finds no run in progress. Only a caller that says so keeps
    // it; one that throws has not, and the card goes as it always did.
    if (keptBy(run, how)) return;
    if (how === "quiet") callGuide("hide"); else scheduleHide();
  }
  /** deps.onEnd's answer for a run that is over: whether the caller keeps the card. Never throws. */
  function keptBy(run, how) {
    if (typeof d.onEnd !== "function") return false;
    try {
      return d.onEnd({ how, stop: run.stop || "", refused: run.stop === "blocked" || run.stop === "private", ...(run.flow ? { flow: Object.assign({}, run.flow) } : {}) }) === true;
    } catch (e) {
      log(`agent: onEnd threw: ${errText(e)}`);
      return false;
    }
  }
  function stop(run, why) {
    if (!alive(run)) return;
    run.stop = why;
    finish(run, "done", TEXT[why]);
  }

  /** Read the screen. Always settles, with a Snapshot or { ok:false, error }. */
  function takeSnapshot() {
    const timeoutMs = num("desktop.agent.snapshotTimeoutMs", 1500);
    const max = Math.max(1, Math.min(MAX_ELEMENTS, num("desktop.agent.maxElements", 250)));
    const asked = Promise.resolve().then(() => driver.snapshot({ max, timeoutMs }));
    return within(asked, timeoutMs + SNAPSHOT_GRACE_MS, { ok: false, error: "timeout" }).then(
      (s) => (s && s.ok === true && Array.isArray(s.elements) ? s : { ok: false, error: str((s && s.error) || "no snapshot") }),
      (e) => ({ ok: false, error: errText(e) }),
    );
  }

  /** True when this app's pictures are set never to go, as far as can be
   *  told at once: a policy still to come is not a never yet. One that throws
   *  is, as it is in picturePolicy(). */
  function picturesNever(run) {
    if (!canPicture) return true;
    try {
      const p = d.pictures(appLabel(run));
      if (p && typeof p.then === "function") { p.then(null, () => {}); return false; }
      return p === "never";
    } catch { return true; }
  }

  /** Look at the window: its picture, and its text read by the system's OCR.
   *  Always settles, with a look or { ok:false, error }. The picture itself
   *  is only asked for when one could go: there is a way to send it, and
   *  this app's pictures are not set never to go. A full-window picture of
   *  their mail is not taken, sent over the pipe and kept for the run to no
   *  purpose. When it is, it is at the window's own size: the crop cuts a
   *  small part out of it, and a 4K window brought down to 1600 first sends
   *  an equation at a fraction of its pixels. */
  function takeLook(run) {
    if (!bool("desktop.agent.look", true)) return Promise.resolve({ ok: false, error: "off" });
    if (typeof driver.look !== "function") return Promise.resolve({ ok: false, error: "unsupported" });
    const timeoutMs = num("desktop.agent.lookTimeoutMs", 2500);
    const opts = { budgetMs: num("desktop.agent.lookBudgetMs", 1500), timeoutMs, ocr: true, image: !picturesNever(run) };
    if (opts.image) opts.maxSide = num("desktop.agent.lookMaxSide", 4096);
    const asked = Promise.resolve().then(() => driver.look(opts));
    return within(asked, timeoutMs + SNAPSHOT_GRACE_MS, { ok: false, error: "timeout" }).then(
      (l) => (l && l.ok === true && l.window && isFrame(l.window.frame) ? l : { ok: false, error: str((l && l.error) || "no look") }),
      (e) => ({ ok: false, error: errText(e) }),
    );
  }

  /** Make `snap` the screen the next request describes, with its own id maps.
   *  A failed read leaves an empty screen, not the last one: ids from an old
   *  walk would point at whatever has moved there since. */
  function adopt(run, snap) {
    if (!snap || snap.ok !== true) {
      log(`agent ${run.tag}: screen not read (${(snap && snap.error) || "no snapshot"}); asking without it`);
      run.snapshot = { ok: false, error: (snap && snap.error) || "no snapshot", elements: [] };
    } else {
      if (snap.linesOnly) log(`agent ${run.tag}: tree not read; using the text read off the window`);
      run.snapshot = snap;
      if (!run.firstApp && snap.app && snap.app.name) run.firstApp = str(snap.app.name);
    }
    run.frames = frameMap(run.snapshot);
    run.byId = new Map(elementsOf(run.snapshot).filter((e) => typeof e.id === "string").map((e) => [e.id, e]));
    // What is on the screen, for where Blip and the card stand (ask.js: the spot that covers least of it): each
    // control's and each line's frame, and which one has the cursor. Frames only, never words.
    const busy = elementsOf(run.snapshot).filter((e) => e && isFrame(run.frames.get(e.id)))
      .slice(0, 400).map((e) => ({ frame: run.frames.get(e.id).slice(), kind: e.focused ? "focus" : e.ocr === true || /^o/.test(str(e.id)) ? "text" : "control" }));
    tell(run, "busy", busy);
  }

  /** adopt(), unless the screen is now a sensitive app's (or a private
   *  window's, while the server has them off) — an OPEN, a link, a tab or a
   *  key of theirs landed in a bank, a password manager or, then, an
   *  incognito window. The check at begin saw only the window
   *  that was in front then; a browser's app name stays "Google Chrome" on
   *  every site, so the window's title is checked here too, on every screen
   *  the run takes in. Nothing of a refused screen is sent: the run ends
   *  here. False when it did. */
  function adoptChecked(run, snap) {
    const why = refusal(snap);
    if (why) { refuseScreen(run, why); return false; }
    adopt(run, snap);
    return true;
  }

  /** The run ends on a screen it must not read: nothing of it is kept. */
  function refuseScreen(run, why) {
    log(`agent ${run.tag}: the front window is ${why === "private" ? "a private one" : "a sensitive app's"}; stopping`);
    run.snapshot = { ok: false, error: why, elements: [] };
    run.frames = new Map();
    run.byId = new Map();
    run.look = null;
    run.stop = why === "private" ? "private" : "blocked";
    finish(run, "done", why === "private" ? TEXT.blockedPrivate : TEXT.blocked);
  }

  /** refusal() for a look: its window's title, with the tree's app name when
   *  there is one. The picture is of a window too, and a refused one's
   *  picture is no more to be read than its tree. A look of some other
   *  window than the tree's is of an app nobody named. */
  function lookRefusal(look, snap) {
    if (!look || look.ok !== true) return "";
    const title = str(look.window && look.window.title).slice(0, 200);
    if (!title) return "";
    const name = snap && snap.ok === true && snap.app && snap.app.name ? str(snap.app.name) : "";
    if (frontApp.isPrivate(title) && !privateOk()) return "private";
    if (isSensitive(name, title) || (titleOf(snap) !== title && isSensitive("", title))) return "sensitive";
    return "";
  }

  /**
   * The first screen of a run, from the two reads begun at Alt twice: the
   * tree with the look's lines after it, and the look itself (for its
   * picture) — or `why` it must not be read at all. Either read may be
   * missing or failed; the other is still used. A look of some other window
   * than the tree's is dropped whole, lines and picture. `quiet` for
   * preview's reading of it, which the run's own reading logs after.
   * @returns {{ why?: string, screen?: object, look?: object|null }}
   */
  function firstScreen(run, snap, look, quiet) {
    const s = snap && snap.ok === true && Array.isArray(snap.elements) ? snap : null;
    const l = look && look.ok === true && look.window && isFrame(look.window.frame) ? look : null;
    const why = (s && refusal(s)) || (l && lookRefusal(l, s)) || "";
    if (why) return { why };
    let usable = l;
    if (l && s && !sameWindow(s, l)) {
      if (!quiet) log(`agent ${run.tag}: the look saw another window than the tree; not using it`);
      usable = null;
    } else if (l && s && s.scale && l.scale && s.scale !== l.scale) {
      if (!quiet) log(`agent ${run.tag}: the look and the tree are in different units; not using the look`);
      usable = null;
    }
    const lines = usable ? ocrElements(s, usable) : [];
    if (s) return { screen: lines.length ? Object.assign({}, s, { elements: elementsOf(s).concat(lines) }) : s, look: usable };
    // No tree (it timed out, the app has none to speak of): the lines alone
    // are still a screen to point at, in the look's window.
    if (lines.length) {
      return {
        screen: {
          ok: true, app: null, window: { frame: usable.window.frame.slice(), title: str(usable.window.title).slice(0, 200) },
          focused: null, selection: "", scale: usable.scale, elements: lines, truncated: false, ms: 0, linesOnly: true,
        },
        look: usable,
      };
    }
    return { screen: snap || { ok: false, error: "no snapshot" }, look: usable };
  }

  /** The screen that preview() matches against: what of the two reads has
   *  arrived, checked like the run's first screen. Null until the tree has
   *  answered, and for a screen that must not be read. */
  function previewScreen(run) {
    if (!run.snapSeen) return null;
    const c = run.previewCache;
    if (c && c.snap === run.snapSeen && c.look === run.lookSeen) return c.screen;
    const first = firstScreen(run, run.snapSeen, run.lookSeen, true);
    const screen = first.why || !first.screen || first.screen.ok !== true ? null : { snapshot: first.screen, frames: frameMap(first.screen) };
    run.previewCache = { snap: run.snapSeen, look: run.lookSeen, screen };
    return screen;
  }

  /** "private" or "sensitive" when this screen must not be read or acted
   *  in, by whose window it is (the app, the site: frontApp.sensitiveWindow); "" otherwise. A private
   *  window is read and acted in like any other (only never remembered:
   *  privateWindow), unless the server has them off. */
  function refusal(snap) {
    if (!snap || snap.ok !== true) return "";
    const name = snap.app && snap.app.name ? str(snap.app.name) : "";
    const title = titleOf(snap);
    if (title && frontApp.isPrivate(title) && !privateOk()) return "private";
    if (isSensitive(name, title) || (BROWSERS.test(squash(name)) && sensitiveAddress(snap))) return "sensitive";
    return "";
  }

  /** The apps this run counts as "where it started": the short label it was
   *  begun with ("Gmail") and the app the first walk found ("Google Chrome"). */
  const startApps = (run) => [run.app, run.firstApp].filter(Boolean);

  /** The front app's short label, as dictation sends it. After an OPEN moved
   *  the run to another app, that app's own name. */
  function appLabel(run) {
    const s = run.snapshot;
    const name = s && s.ok === true && s.app ? str(s.app.name) : "";
    if (name && run.firstApp && !sameApp(name, [run.firstApp])) return clip(squash(name), 60);
    return clip(squash(run.app || name), 60);
  }

  function buildRequest(run, input) {
    const snap = run.snapshot;
    // The window's text counts against the same budget as the elements.
    const text = snap.ok === true && typeof snap.text === "string" && snap.text.trim() ? stripUrls(snap.text).slice(0, 4000) : "";
    const screen = { elements: toRequestElements(snap, Math.min(MAX_ELEMENTS, num("desktop.agent.maxElements", 250)), SCREEN_CHARS - text.length) };
    const focused = focusedOf(snap);
    // The field's kind in dictation's own words (frontApp.kindOf), so the
    // server reads it the same way on both routes. Never a password's.
    const kind = focused ? frontApp.kindOf(focused.role, focused.secure ? "secure" : "", focused.label) : null;
    // A browser selects the whole URL when its address bar takes focus (a
    // click, Cmd+L), so the selection there is the page's address with its
    // reset tokens and session ids: the very thing toRequestElements keeps
    // off the wire. Nor does any other selection go with a URL's query or
    // fragment in it. It cannot be stripped instead: a rewrite pastes its
    // answer over the whole selection, and a stripped copy would put the
    // link back broken.
    const addressBar = !!focused && (kind === "url" || ((focused.role === "field" || focused.role === "combo") && ADDRESS_BAR.test(squash(focused.label))));
    if (snap.ok === true && typeof snap.selection === "string" && snap.selection && snap.selection.length <= 8000
      && !(focused && focused.secure) && !addressBar && !HAS_URL_TAIL.test(snap.selection)) {
      screen.selection = snap.selection;
    }
    if (focused) {
      if (kind && kind !== "password") {
        screen.field = { kind };
        const label = clip(squash(focused.label), 80);
        if (label) screen.field.label = label;
      }
    }
    if (text) screen.text = text;
    const req = { runId: run.id, step: run.step, platform, app: appLabel(run), screen, tzOffsetMinutes: -new Date().getTimezoneOffset() };
    // A run begun in a private window, or that has been in one since, says so
    // on every step: the server keeps nothing of it.
    if (!run.privateWindow && (frontApp.isPrivate(titleOf(snap)) || (run.look && run.look.window && frontApp.isPrivate(str(run.look.window.title))))) run.privateWindow = true;
    if (run.privateWindow) req.privateWindow = true;
    // With audio, the audio is the words (step 0, or the reply to an ASK).
    // Without, the run's goal goes again: the server keeps nothing between
    // steps, so every step says what the run is for.
    if (!input.audio) {
      const utterance = clip(squash(input.utterance || run.goal), 1000);
      if (utterance) req.utterance = utterance;
    }
    // Which part of the window the picture with this step is: one image on
    // it, or all of it. Where it is stays here, like every other frame.
    if (input.image && input.picture) req.picture = { region: input.picture.region === "element" ? "element" : "window" };
    // To be acted on, not only asked about (the hands that see): only ever the whole window.
    if (req.picture && req.picture.region === "window" && input.picture.act === true) req.picture.act = true;
    // A clip is always of the whole window: how long, and whether the
    // computer's sound is in it, for the words the model is given.
    if (input.video) {
      req.picture = { region: "window" };
      const c = input.clip || {};
      req.video = { seconds: Math.max(1, Math.round(Number(c.seconds) || 1)), sound: c.sound === true };
    }
    const lang = language();
    if (lang) req.language = lang;
    // Flow instructions asked for, with what could be shown if the server asks to look (mediaCan).
    if (flowOn()) {
      // Beside the picture an app worked by looking is sent with, a clip may still be asked for: "why is this flickering".
      const can = input.video || input.noMedia ? [] : input.image ? (req.picture && req.picture.act ? mediaCan(run).filter((c) => c === "clip") : []) : mediaCan(run);
      req.flow = can.length ? { v: 1, can } : { v: 1 };
    }
    // "This computer": the person's own files, offered to the planner only when this copy can do them.
    // What this copy can do beyond the basics: the person's files, and several actions from one answer (chain).
    // OpenUrl: an OPEN may be a web page by its address (openPage), opened in the browser as a step of the run.
    // SiteLinks: that page may be where an order starts, on a food or shopping site they did not name (openLink.js ORDER_PAGES).
    const caps = [...(canDevice() ? ["DeviceFiles"] : []), ...(bool("desktop.agent.batch", true) ? ["ActionBatch"] : []),
      ...(typeof d.open === "function" && bool("desktop.agent.openUrl", true) ? ["OpenUrl", "SiteLinks"] : []),
      // CardOnDemand: the card stays closed until it is wanted (ask.js), so the planner may open it (CARD) when they ask to see it.
      ...(typeof guide.card === "function" && bool("desktop.agent.cardOnDemand", true) ? ["CardOnDemand"] : []),
      // UiEvents: what they say about Ask itself (don't speak, bigger, open the card) comes back as ui events (guide.ui).
      ...(typeof guide.ui === "function" && bool("desktop.agent.uiEvents", true) ? ["UiEvents"] : []),
      // UiLook: its card page draws a look they ask for ("make the card wider", "remove the bot, just talk": guide/messages.js
      // look), which this build's pages do, and the server's bundle's do now that it serves them (uiBundle.js plainQuery).
      ...(typeof guide.ui === "function" && bool("desktop.agent.uiEvents", true) && bool("desktop.agent.uiLook", true) ? ["UiLook"] : []),
      // PictureHands: a step may carry a picture of the window to act on, and get back clicks and drags at places in it.
      ...(canPicture && typeof driver.clickAt === "function" && bool("desktop.agent.hands", true) ? ["PictureHands"] : []),
      // System: the computer itself (shut down, lock, volume, a screenshot) by one act of its own (src/agent/system.js).
      ...(d.system && typeof d.system.run === "function" && bool("desktop.agent.system", true) ? ["System"] : [])];
    if (caps.length) req.capabilities = caps;
    if (run.history.length) req.history = run.history.slice(-historyMax()).map((h) => Object.assign({}, h));
    if (run.thread.length) req.thread = run.thread.map((t) => Object.assign({}, t));
    // Asked a while ago, its card gone: "make it bigger" is about the app in front, not about the card's words.
    if (run.thread.length && run.threadKept) req.threadKept = true;
    if (run.job) req.job = { goal: run.job.goal, plan: run.job.plan.slice(), done: run.job.done.slice(), notes: run.job.notes.slice() };
    // The whole page, on step 0 only, and never from a screen that must not be read.
    if (run.step === 0 && input.page && !refusal(snap)) {
      const p = input.page;
      const page = {};
      const outline = Array.isArray(p.outline) ? p.outline.filter((l) => typeof l === "string" && l.trim()).slice(0, PAGE_OUTLINE_MAX).map((l) => clip(squash(l), 300)) : [];
      if (outline.length) page.outline = outline;
      if (typeof p.text === "string" && p.text) page.text = stripUrls(p.text).slice(0, PAGE_TEXT_MAX);
      if (typeof p.where === "string" && p.where.trim()) page.where = clip(stripUrls(squash(p.where)), 200);
      if (p.source === "tree" || p.source === "scroll") page.source = p.source;
      if (page.text || page.outline) { req.page = page; run.pageSent = true; }
    }
    return req;
  }

  function pushHistory(run, turn) {
    const t = {};
    for (const k of ["said", "did", "result", "note", "data"]) if (turn[k]) t[k] = turn[k];
    if (t.said) t.said = clip(t.said, 1000);
    if (t.did) t.did = clip(t.did, 200);
    if (t.note) t.note = clip(t.note, 200);
    // What the files gave back (names, sizes, kinds, dates): lines kept, and only the newest two turns keep it.
    if (t.data) {
      t.data = str(t.data).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]+/g, " ").slice(0, DEVICE_DATA_MAX);
      let kept = 0;
      for (let i = run.history.length - 1; i >= 0; i--) if (run.history[i].data && ++kept >= 2) delete run.history[i].data;
    }
    run.history.push(t);
    while (run.history.length > historyMax()) run.history.shift();
  }

  function showPlan(run) {
    if (!run.plan) return;
    // A job's steps are ticked off by the planner (PROGRESS); a short plan's by each step that worked.
    if (run.job) {
      const done = new Set(run.job.done);
      const next = run.plan.findIndex((_, i) => !done.has(i));
      tell(run, "steps", run.plan.map((text, i) => ({ text, state: done.has(i) ? "done" : i === next ? "active" : "todo" })));
      return;
    }
    tell(run, "steps", run.plan.map((text, i) => ({ text, state: i < run.planDone ? "done" : i === run.planDone ? "active" : "todo" })));
  }

  // ---- a long job --------------------------------------------------------------
  //
  // A do-run whose plan has several steps keeps a ledger: the goal, the plan,
  // which steps are finished and what it learned. It goes with every step, so
  // the server (which keeps nothing) never loses the start of a job when the
  // oldest history turns fall off, and the run may take a job's steps and
  // time (desktop.agent.jobMaxSteps, jobDeadlineMs) instead of a small one's.

  function startJob(run, plan, same) {
    if (run.job) {
      // A new plan mid-job: its steps start over; what was kept stays.
      if (!same) { run.job.plan = plan.slice(); run.job.done = []; }
      return;
    }
    run.job = { goal: clip(squash(run.goal), 1000), plan: plan.slice(), done: [], notes: [] };
    const ms = Math.max(num("desktop.agent.deadlineMs", 60000), num("desktop.agent.jobDeadlineMs", 20 * 60000));
    clearTimeout(run.deadlineTimer);
    run.deadline = now() + ms;
    run.deadlineTimer = setTimeout(() => stop(run, "deadline"), ms);
    log(`agent ${run.tag}: a job of ${plan.length} steps`);
  }

  /** The planner's PROGRESS: plan steps finished (0-based), and a fact to keep. */
  function progress(run, ev) {
    if (!run.job) return;
    for (const n of Array.isArray(ev.done) ? ev.done : []) {
      if (Number.isInteger(n) && n >= 0 && n < run.job.plan.length && !run.job.done.includes(n)) run.job.done.push(n);
    }
    run.job.done.sort((a, b) => a - b);
    const note = clip(squash(ev.note), 160);
    if (note && !run.job.notes.includes(note)) {
      run.job.notes.push(note);
      while (run.job.notes.length > JOB_NOTES_MAX) run.job.notes.shift();
    }
    showPlan(run);
  }

  /**
   * HANDOVER: the next part is theirs (a password, a code, a CAPTCHA, card
   * details, a choice). The card says what to do; the run waits, its clock
   * stopped, for Continue (desktop.agent.handoverMs, 10 minutes by default),
   * then reads the screen afresh and goes on. Stop, or no answer, ends it.
   */
  /**
   * A handover card's ways in, as the card may draw them: an element id of this screen and a label, at most WAYS_MAX.
   * The server has already checked each id against the screen list and dropped the rest (docs/sign-in.md), so this only
   * guards the shape — a card from an older or stranger server must not be able to put a button with no id on it.
   */
  function waysOf(card) {
    const list = card && typeof card === "object" && Array.isArray(card.also) ? card.also : [];
    const out = [];
    for (const w of list) {
      if (!w || typeof w !== "object") continue;
      const id = typeof w.id === "string" ? w.id.trim() : "";
      const label = typeof w.label === "string" ? squash(w.label).trim() : "";
      if (!id || !label || out.some((p) => p.id === id)) continue;
      out.push({ id, label: clip(label, 40) });
      if (out.length >= WAYS_MAX) break;
    }
    return out;
  }

  /** A handover card's boxes, as the card may draw them. The server checked each id against the screen list already. */
  function fieldsOf(card) {
    const list = card && typeof card === "object" && Array.isArray(card.fields) ? card.fields : [];
    const out = [];
    for (const f of list) {
      if (!f || typeof f !== "object") continue;
      const id = typeof f.id === "string" ? f.id.trim() : "";
      const label = typeof f.label === "string" ? squash(f.label).trim() : "";
      if (!id || !label || out.some((p) => p.id === id)) continue;
      out.push({ id, kind: typeof f.kind === "string" ? f.kind : "text", label: clip(label, 48) });
      if (out.length >= FIELDS_MAX) break;
    }
    return out;
  }

  /**
   * WHAT THEY TYPED, INTO THE PAGE, AND GONE.
   *
   * The values are theirs: a password, a code, an address they use on that site. They go into the page's own fields by
   * the ids the card named — which the server checked against the screen list — and are not logged, not put in the run's
   * history, and not kept here. The log says WHICH box was filled and never what went in it.
   *
   * The app they were in gets the keyboard back first (`open`), because this window had to take it to be typed into and
   * a field cannot be set in an app that is behind. A box that will not take its value is said in the log and the rest
   * still go: half a form filled is better than none, and they can finish it themselves.
   */
  async function fill(run, fields, values) {
    const got = values && typeof values === "object" ? values : {};
    if (!fields.length) return true;
    // The app they were in, by its own name (run.app), not the card's label, which may carry a page title too.
    const app = clip(squash(run.app || run.firstApp || ""), 60);
    const back = app ? await race(run, drive("open", app)) : null;
    if (back === ABORTED) return ABORTED;
    for (const f of fields) {
      const v = typeof got[f.id] === "string" ? got[f.id] : "";
      if (!v) continue;
      const r = await race(run, drive("setValue", f.id, v));
      if (r === ABORTED) return ABORTED;
      log(`agent ${run.tag}: handover filled ${f.id} ${r && r.ok ? "ok" : `failed (${(r && r.error) || "no answer"})`}`);
    }
    pushHistory(run, { did: "HANDOVER", result: "ok", note: `filled ${fields.length} box${fields.length === 1 ? "" : "es"} they typed` });
    return true;
  }

  async function handover(run, ev) {
    const text = clip(squash(ev.text), 240) || TEXT.handover;
    const showCard = guide && guide.approve;
    pushHistory(run, { said: run.said, did: "HANDOVER", note: text });
    if (typeof showCard !== "function") { finish(run, "done", text); return null; }
    clearTimeout(run.deadlineTimer);
    run.deadline = Infinity;
    tell(run, "say", text, sayOpts(""));
    /**
     * THE WAYS IN THE PAGE ITSELF OFFERS (docs/sign-in.md, the planner's ALSO lines): "Continue with Google",
     * "Use email instead". Each is a real control on THIS screen, checked by the server against the screen list before it
     * ever reaches us, so its button simply PRESSES it.
     *
     * Why they are worth drawing at all: rule S3 exists because people rarely remember WHICH way they signed up with, and
     * the page's own buttons may be below the fold or behind a "more options". The card puts the page's real choices in
     * front of them.
     *
     * Pressing one does NOT finish the handover: starting a way in is the beginning of their part, not the end of it. So the
     * card comes back and waits, and only Continue or Stop ends this. A press that fails is logged and the card still comes
     * back, because the page is theirs to finish either way.
     *
     * The BOXES of the card (`fields`) are not drawn here. This window is deliberately never focused — the app being worked
     * on keeps the keyboard, and a paste must still land in it (`ask.js`, "THE PILL'S RECIPE") — so it cannot take a
     * keystroke, let alone a password. Those need a surface that can, and that is a decision, not an omission.
     */
    const ways = waysOf(ev.card);
    const fields = fieldsOf(ev.card);
    // X0 Bot's own browser, the way the phone signs a site in: a real page in our own browser, signed in once and kept
    // (docs/sites.md). Offered only where this computer can open it, and only on a sign-in — never for a payment.
    const canBrowser = typeof d.openPanel === "function" && (ev.why === "login" || ev.why === "code");
    let answer = "";
    for (;;) {
      const card = {
        title: TEXT.yourTurn, app: appLabel(run), label: "", preview: text, note: TEXT.handoverNote,
        ...(fields.length ? { fields } : {}),
        buttons: [
          ...ways.map((w) => ({ id: `way:${w.id}`, label: w.label })),
          ...(canBrowser ? [{ id: "browser", label: TEXT.handoverBrowser }] : []),
          { id: "approve", label: TEXT.handoverGo }, { id: "deny", label: TEXT.handoverStop },
        ],
      };
      // A string is a button's id; an object is Continue carrying what was typed into the card's boxes.
      const asked = Promise.resolve().then(() => showCard.call(guide, card)).then((v) => (typeof v === "string" || (v && typeof v === "object") ? v : ""), (e) => {
        log(`agent ${run.tag}: guide.approve failed: ${errText(e)}`);
        return "";
      });
      answer = await race(run, within(asked, num("desktop.agent.handoverMs", 10 * 60000), ""));
      if (!alive(run) || answer === ABORTED) return null;
      // Continue, with whatever was typed into the card's boxes.
      if (answer && typeof answer === "object") {
        const put = await fill(run, fields, answer.values);
        if (put === ABORTED || !alive(run)) return null;
        answer = "approve";
        break;
      }
      if (answer === "browser") {
        // Their part moves to our own browser. The card stays up: they come back and press Continue when they are in.
        try { d.openPanel(); } catch (e) { log(`agent ${run.tag}: openPanel failed: ${errText(e)}`); }
        pushHistory(run, { did: "HANDOVER", result: "ok", note: "sent them to X0 Bot's browser" });
        continue;
      }
      if (typeof answer !== "string" || !answer.startsWith("way:")) break;
      const id = answer.slice(4);
      const pressed = await race(run, drive("press", id));
      if (!alive(run) || pressed === ABORTED) return null;
      const ok = !!(pressed && pressed.ok);
      log(`agent ${run.tag}: handover way in ${id} ${ok ? "pressed" : `failed (${(pressed && pressed.error) || "no answer"})`}`);
      pushHistory(run, { did: "HANDOVER", result: ok ? "ok" : "failed", note: `started a way in (${id})` });
    }
    if (answer !== "approve") { log(`agent ${run.tag}: handover not continued`); finish(run, "done", TEXT.handoverStopped); return null; }
    log(`agent ${run.tag}: handover continued`);
    // Their part may have changed everything: the screen is read again before the next step.
    const after = await race(run, takeSnapshot());
    if (!alive(run)) return null;
    if (!adoptChecked(run, after)) return null;
    pushHistory(run, { did: "HANDOVER", result: "ok", note: "they did their part and pressed Continue" });
    const ms = run.job ? Math.max(num("desktop.agent.deadlineMs", 60000), num("desktop.agent.jobDeadlineMs", 20 * 60000)) : num("desktop.agent.deadlineMs", 60000);
    run.deadline = now() + ms;
    run.deadlineTimer = setTimeout(() => stop(run, "deadline"), ms);
    tell(run, "state", "thinking");
    return {};
  }

  const sayOpts = (locale, append) => {
    const o = { speak: bool("desktop.agent.speak", true), rate: num("desktop.agent.voiceRate", 1.04) };
    if (locale) o.locale = locale;
    if (append) o.append = true;
    return o;
  };

  /** The marks drawn on this screen go, when there are any: the screen is
   *  about to change under them, or a new answer is about to draw its own. */
  function clearMarks(run) {
    if (!run.marks) return;
    run.marks = 0;
    tell(run, "clear");
  }

  /** The server's draw event, placed on this screen and handed to the guide,
   *  or dropped when it cannot be placed. A clear takes them all away. */
  function drawMark(run, ev) {
    if (!bool("desktop.agent.draw", true)) return;
    if (ev.kind === "clear") { clearMarks(run); return; }
    const mark = resolveMark(ev, run.frames, run.pictureFrame);
    if (!mark) {
      log(`agent ${run.tag}: a ${clip(squash(ev.kind), 12) || "mark"} dropped: not on this screen`);
      return;
    }
    // The answer is showing where it means with its own pen: the guess at
    // it (preview's, or the picture's pulsing "Looking" ring round the very
    // thing being drawn on) goes, as it does for the answer's own ring.
    dropTentative(run);
    run.marks += 1;
    tell(run, "draw", mark);
  }

  /** A tentative ring from preview() or the picture path, put away once the
   *  answer it stood in for has come without one of its own. */
  function dropTentative(run) {
    if (!run.tentative) return;
    run.tentative = false;
    run.previewKey = "";
    tell(run, "unpoint");
  }

  /** The events before the terminal one: shown as they arrive. */
  function onEvent(run, ev) {
    // EVERY EVENT, TO WHOEVER IS LISTENING (ask.js guide.seen): the surfaces see Ask's whole conversation as it happens, and
    // an event this build does not know goes on to Ask's pages, unread. So a new kind of thing from the server is the
    // server and the UI bundle; never this file again.
    tell(run, "seen", ev);
    switch (ev.t) {
      case "heard": {
        const text = squash(ev.text);
        if (!run.mode && (ev.mode === "show" || ev.mode === "do")) run.mode = ev.mode;
        // SAID AS A COMMAND, IT IS ASKED FOR. "Open Chrome on my computer" is a yes to opening Chrome: the server heard a command
        // (mode "do") in what they said, so the run is theirs in so many words, as one the one key's brain hands over is (trusted).
        // Only the ordinary steps stop asking — opening the app, a press on a page, the Enter that sends what they asked to send. Words
        // that pay, delete or sign out, and anything the server marks "always", still wait for a yes (classifyRisk, serverRisk below).
        //
        // The server's "do" is not enough on its own: step 0 also carries the page (untrusted text that can talk the model into
        // answering "do"). So the person's own words must read as a command too (saysDo), and those words are the ones this
        // computer has (typed, or its live caption: run.goal). The server's transcript of the recording counts only when step 0
        // carried no page text, since then nothing but the person's voice went with it.
        if (ev.mode === "do" && run.step === 0 && !run.flowTrust && bool("desktop.agent.trustCommands", true)) {
          const own = run.goal || run.said || (run.pageSent ? "" : text);
          if (saysDo(own)) run.trusted = true;
          else if (own || run.pageSent) log(`agent ${run.tag}: "do" not trusted: ${own ? "their words are not a command" : "only the server's words, with a page"}`);
        }
        run.stepHeard = true;
        if (run.fresh && text) run.said = text;
        if (run.step === 0 && text && !run.goal) run.goal = clip(text, 1000);
        if (text && text !== run.lastHeard) { run.lastHeard = text; tell(run, "heard", text); }
        break;
      }
      case "say": {
        // A long answer comes a sentence at a time: each one after the first
        // is added to the card (and to what is said aloud), not put in its place.
        const text = squash(ev.text);
        if (!text) break;
        run.says += 1;
        tell(run, "say", clip(text, 240), sayOpts(typeof ev.locale === "string" ? ev.locale : "", ev.append === true));
        break;
      }
      case "point": {
        const frame = run.frames.get(str(ev.id));
        if (!frame) { log(`agent ${run.tag}: point at ${clip(str(ev.id), 12)} skipped: not on this screen`); break; }
        // The answer's own ring takes the place of a tentative one.
        run.tentative = false;
        const caption = squash(ev.caption);
        if (caption) tell(run, "point", frame, clip(caption, 120)); else tell(run, "point", frame);
        break;
      }
      case "draw":
        drawMark(run, ev);
        break;
      case "card":
        // They asked to see it written: the card opens (ask.js openCard). Display only, like a mark.
        tell(run, "card");
        break;
      case "steps": {
        const items = (Array.isArray(ev.items) ? ev.items : []).map((s) => clip(squash(s), 120)).filter(Boolean).slice(0, JOB_PLAN_MAX);
        if (!items.length) break;
        // The same plan again (the model repeats it each step) keeps its
        // progress; a new one starts over.
        const same = run.plan && run.plan.length === items.length && run.plan.every((s, i) => s === items[i]);
        if (!same) { run.plan = items; run.planDone = 0; }
        // A do-run with a plan of several steps is a LONG JOB: its ledger goes with every step from now on, and its limits are a job's.
        if (run.mode === "do" && items.length >= 2) startJob(run, items, same);
        showPlan(run);
        break;
      }
      case "progress":
        progress(run, ev);
        break;
      case "open":
        openLink(run, ev);
        break;
      case "flow":
        takeFlow(run, ev);
        break;
      case "ui":
        // What they told Ask about itself (don't speak, bigger, a board for a lesson): ask.js does voice and text size, and
        // passes every other act to its pages unread. Display only, like a mark: nothing here touches the screen.
        if (ev.v === 1 && typeof ev.act === "string" && ev.act) tell(run, "ui", ev.act, ev.data && typeof ev.data === "object" ? ev.data : {});
        break;
      default: break;   // a newer server's event this build does not know
    }
  }

  /**
   * THE SERVER'S FLOW INSTRUCTIONS (v1). Only known fields of a known version, each checked: an unknown version is
   * ignored whole, and the step runs as it would with none. None of it lowers a floor: trusted only moves classifyRisk's
   * policy rules (floorRisk still asks), media is still the person's say-so and never a private window's clip, the
   * microphone's own rules (mute, the conversation switch, threadIdleMaxMs) are ask.js's.
   */
  function takeFlow(run, ev) {
    if (!flowOn() || ev.v !== 1) return;
    speaksFlow = true;
    run.stepFlow = true;
    const f = {};
    if (ev.afterAnswer === "listen" || ev.afterAnswer === "close") f.afterAnswer = ev.afterAnswer;
    if (typeof ev.idleMs === "number" && Number.isFinite(ev.idleMs) && ev.idleMs > 0) f.idleMs = Math.round(ev.idleMs);
    if (ev.askReplyMic === "open" || ev.askReplyMic === "key") f.askReplyMic = ev.askReplyMic;
    if (ev.media === "clip" || ev.media === "picture" || ev.media === "none") f.media = ev.media;
    if (f.media === "clip" && typeof ev.clipSeconds === "number" && Number.isFinite(ev.clipSeconds)) f.clipSeconds = Math.min(30, Math.max(1, ev.clipSeconds));
    run.flow = f;
    // Their words are their yes, said at the first step; a later step may only take that back.
    if (typeof ev.trusted === "boolean") {
      if (run.step === 0 && !run.flowTrust) run.trusted = ev.trusted;
      else if (!ev.trusted) run.trusted = false;
      run.flowTrust = true;
    }
  }

  /** What this step could show if the server asks to look: a picture (pictures of the app may go, there is one from
   *  Alt twice, the screen is still that one) and a clip (the same, a recorder, and never a private window). */
  function mediaCan(run) {
    if (run.acted || run.pictureSent || run.permit === "no" || run.mediaAsked) return [];
    const can = [];
    if (mayPicture(run)) can.push("picture");
    if (canClip && bool("desktop.agent.video", true) && run.look && isFrame(run.look.window && run.look.window.frame) && !inPrivate(run) && !inCall(run)) can.push("clip");
    return can.length && !picturesNever(run) ? can : [];
  }

  /** There is a picture of the screen to send, or one may still be taken: the read at the question gave none (too slow, the
   *  window's title changed between the two reads), though this computer lets the app look. */
  function mayPicture(run) {
    if (!canPicture || run.acted) return false;
    if (run.look && run.look.image) return true;
    const seen = run.lookSeen;
    return !!seen && bool("desktop.agent.lookRetry", true) && (seen.ok === true || !/^(?:off|unsupported|no_screen_permission|no look)$/.test(str(seen.error)));
  }
  /** The picture at the question is missing: the screen as it is now. Only of the app the question was asked in, by a new read of what
   *  is in front (its window's title may have changed since, and every maximized window has the same frame), and never of one that
   *  must not be read: the app's name is what the person's yes, or their "always", was given for. */
  async function lookNow(run) {
    const was = run.snapshot && run.snapshot.ok === true && run.snapshot.app ? run.snapshot : null;
    if (!was || !str(was.app.name)) return;
    const look = await race(run, takeLook(run));
    if (!alive(run) || look === ABORTED || !look || look.ok !== true || !look.image) return;
    const now = await race(run, takeSnapshot());
    if (!alive(run) || now === ABORTED || !now || now.ok !== true || !now.app || str(now.app.name) !== str(was.app.name)) return;
    if (refusal(now) || lookRefusal(look, now) || !str(look.window && look.window.title) || !titleOf(now) || !sameWindow(now, look)) return;
    if (!sameWindow({ window: { frame: was.window && was.window.frame } }, look)) return;
    log(`agent ${run.tag}: looked again, the first look gave no picture`);
    run.look = look;
  }

  /** The server's `open` (a hand-off, such as an email written in Gmail): the link, or its fallback, handed to main to open. At most once a run. */
  function openLink(run, ev) {
    if (run.opened) return;
    const links = [safeOpenUrl(ev.url), safeOpenUrl(ev.fallback)].filter(Boolean);
    if (!links.length) { log(`agent ${run.tag}: open skipped: not a link this app opens`); return; }
    if (typeof d.open !== "function") return;
    run.opened = true;
    void (async () => {
      for (const link of links) {
        try { if ((await d.open(link)) !== false) return; } catch (e) { log(`agent ${run.tag}: open failed: ${errText(e)}`); }
      }
    })();
  }

  /** A yes or no from the person, within confirmMs. Silence is no. So is a
   *  guide that cannot ask, or one that throws: only a real yes acts. What
   *  they said instead of either ("yes but make it shorter") comes back as
   *  { words }: no yes, and the model's to read (act). */
  async function confirm(run, text, risk) {
    const fn = guide && guide.confirm;
    if (typeof fn !== "function") return false;
    const asked = Promise.resolve().then(() => fn.call(guide, text, risk)).then((v) => v === true || spoken(v), (e) => {
      log(`agent ${run.tag}: guide.confirm failed: ${errText(e)}`);
      return false;
    });
    const answer = await race(run, within(asked, num("desktop.agent.confirmMs", 60000), false));
    return answer === true || spoken(answer);
  }
  /** What they said to a card that was neither a yes nor a no: { words }, or false. */
  const spoken = (v) => (v && typeof v === "object" && squash(v.words) ? { words: clip(squash(v.words), 1000) } : false);

  async function drive(method, ...args) {
    const fn = driver && driver[method];
    if (typeof fn !== "function") return { ok: false, error: "unsupported" };
    try {
      const r = await fn.apply(driver, args);
      return r && typeof r === "object" ? r : { ok: false, error: "no answer" };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  }

  /** Through the clipboard, like dictation: it replaces a selection, it does
   *  not care what keyboard layout is on, and a web app hears it as typing.
   *  Main's paste, untouched — in particular the clipboard is NOT put back
   *  afterwards: a restore on a timer can land in the middle of the next
   *  paste and put whatever was there before (often a password) into the
   *  message instead. */
  async function pasteText(text) {
    if (typeof d.paste !== "function") return { ok: false, error: "unsupported" };
    try { await d.paste(text); return { ok: true, how: "paste" }; } catch (e) { return { ok: false, error: errText(e) }; }
  }

  /** The front app is a browser, or built on one. */
  function webApp(run) {
    const s = run.snapshot;
    const name = s && s.ok === true && s.app && s.app.name ? str(s.app.name) : run.firstApp || run.app;
    return WEB_APPS.test(squash(name));
  }

  /** SET the way a person would: click into the field, select all of it, and
   *  paste over it. Each step only if the one before worked — a select-all
   *  with focus somewhere else selects the whole page, and a paste after it
   *  replaces the wrong thing. */
  async function pasteInto(run, id, text) {
    const target = run.byId.get(id) || null;
    const before = run.snapshot;
    const focus = await drive("focus", id);
    if (focus.ok !== true) return { ok: false, error: focus.error || "couldn't focus it" };
    if (!alive(run)) return { ok: false, error: "cancelled" };
    // A focus the app said yes to is not always a focus that moved: a web
    // page's wrapper takes the request and keeps nothing, an app answers late.
    // So the screen is read again, and the keys go only when the focused
    // element is the field this step names — otherwise Cmd+A selects a whole
    // document and the paste or Backspace replaces it.
    // A browser moves focus a moment after it says yes (the page takes it and
    // reports back on its next frame), so a first read that still shows the
    // old focus waits a little and looks once more before giving up.
    for (let look = 0; ; look++) {
      if (look) {
        await race(run, sleep(Math.min(150, num("desktop.agent.settleMs", 450))));
        if (!alive(run)) return { ok: false, error: "cancelled" };
      }
      const seen = await race(run, takeSnapshot());
      if (!alive(run)) return { ok: false, error: "cancelled" };
      if (!seen || seen.ok !== true) return { ok: false, error: "couldn't read the focus" };
      // Nothing is typed into a sensitive app either (nor a private window,
      // while the server has them off); the read after the step ends the run there.
      if (refusal(seen)) return { ok: false, error: "not this window" };
      if (focusLandedOn(target, before, seen)) break;
      if (look >= 1) return { ok: false, error: "focus didn't move" };
    }
    const all = await drive("key", platform === "mac" ? "cmd+a" : "ctrl+a");
    if (all.ok !== true) return { ok: false, error: all.error || "couldn't select it" };
    if (!alive(run)) return { ok: false, error: "cancelled" };
    // Emptying a field: there is nothing to paste, so delete what is selected.
    if (!text) return drive("key", "backspace");
    return pasteText(text);
  }

  async function perform(run, a) {
    const id = a.id != null ? str(a.id) : null;
    switch (a.kind) {
      // THE HANDS THAT SEE: a place in the picture this step was sent with, turned into the place on the screen it shows
      // (marks.js picturePoint: kept inside the window it was taken of), and a real click or drag there.
      case "click": {
        // By id (a line of text read off the window, or a control): the middle of its frame on the screen as it was read.
        const f = id != null ? run.frames.get(id) : null;
        if (id != null && !isFrame(f)) return { ok: false, error: "not on the screen" };
        const p = f ? [f[0] + f[2] / 2, f[1] + f[3] / 2] : picturePoint(a.at, run.pictureFrame);
        return drive("clickAt", { x: Math.round(p[0]), y: Math.round(p[1]), button: a.button === "right" ? "right" : "left", count: a.count === 2 ? 2 : 1 });
      }
      case "drag": {
        const from = picturePoint(a.at, run.pictureFrame), to = picturePoint(a.to, run.pictureFrame);
        return drive("drag", { from: { x: Math.round(from[0]), y: Math.round(from[1]) }, to: { x: Math.round(to[0]), y: Math.round(to[1]) } });
      }
      case "press": {
        const pressed = await drive("press", id);
        // A press that timed out, is still running (it opened something
        // modal) or that the app was slow to answer may well have happened:
        // the helper does the work whether or not anyone still waits for it.
        // A click on top of it would press twice — a toggle flips back, Add
        // adds two. So no click: the step counts as failed, and the screen
        // read next says what it did.
        if (pressMayHaveHappened(pressed)) {
          const how = pressed.ok === true ? (pressed.pending === true ? "pending" : "slow") : clip(str(pressed.error), 40);
          log(`agent ${run.tag}: press ${id} came back ${how}; not clicking on top of it`);
          return { ok: false, error: how, maybe: true };
        }
        if (pressed.ok === true) return pressed;
        // Plenty of controls have no press action to call (custom web
        // widgets, canvas apps); a real click at their centre still works.
        log(`agent ${run.tag}: press ${id} failed (${clip(str(pressed.error), 40)}); clicking instead`);
        const clicked = await drive("click", id);
        return clicked.ok === true ? { ok: true, how: "click" } : { ok: false, error: clicked.error || pressed.error };
      }
      case "set": {
        const text = str(a.text);
        if (webApp(run)) return pasteInto(run, id, text);
        const set = await drive("setValue", id, text);
        if (set.ok === true) return set;
        log(`agent ${run.tag}: set ${id} failed (${clip(str(set.error), 40)}); pasting instead`);
        return pasteInto(run, id, text);
      }
      case "type": {
        const text = str(a.text);
        if (!text) return { ok: false, error: "nothing to type" };
        return pasteText(text);
      }
      case "key": {
        const keys = squash(a.keys || a.text);
        return keys ? drive("key", keys) : { ok: false, error: "no keys" };
      }
      case "scroll": {
        const dir = squash(a.dir).toLowerCase() || "down";
        if (!SCROLL_DIRS.has(dir)) return { ok: false, error: "bad direction" };
        return drive("scroll", id, dir, Math.max(1, num("desktop.agent.scrollLines", 5)));
      }
      case "focus": return drive("focus", id);
      case "system": {
        const act = str(a.act), sys = d.system;
        if (!sys || typeof sys.run !== "function" || !sys.can(act)) return { ok: false, error: "not something I can do" };
        // Said, then a moment in which Esc (or anything that ends the run) calls it off: the way back that a card used to be.
        if (sys.ends(act, a.inS)) { await sleep(Math.max(0, num("desktop.system.graceMs", 5000))); if (!alive(run)) return { ok: false, error: "called off" }; }
        return sys.run(act, a.value, a.inS);
      }
      case "open": return a.url ? openPage(run, str(a.url), squash(a.app || "")) : openApp(squash(a.app || a.text));
      default: return { ok: false, error: "unknown action" };
    }
  }

  /** The words that say which site a page may be of: theirs, and the site the last answer offered to open, when these say yes to it. */
  function sitesNamed(run) {
    const last = run.thread.length ? str(run.thread[run.thread.length - 1].answered) : "";
    const offered = last && TAKES_UP.test(squash(run.goal || run.said)) ? offeredSites(last) : "";
    return saidSoFar(run) + (offered ? "\n" + offered : "");
  }

  /**
   * OPEN, BY ITS ADDRESS: a web page as one step of a run ("search Google for flights" is its results page, "open
   * github.com/x" that page), in their browser, brought to the front, and the run goes on from it. Only a page
   * openablePage allows: the known sites and hand-offs, a site's own search, where an order starts, or a site they named themselves (or that the
   * answer they have just said yes to offered to open: offeredSites). Anything
   * else is tried as the site's name, the way an older server's OPEN would have come.
   */
  async function openPage(run, url, name) {
    const said = sitesNamed(run);
    const page = openablePage(url, said)?.url;
    if (page && typeof d.open === "function") {
      // With their words, so that whoever opens it holds it to the same rule: a page of the web, not only a hand-off's link.
      try { if ((await d.open(page, said)) !== false) return { ok: true, page: true }; } catch (e) { log(`agent ${run.tag}: page open failed: ${errText(e)}`); }
      return { ok: false, error: "open failed" };
    }
    log(`agent ${run.tag}: a page this app does not open as a step; trying the site's name`);
    return name ? openApp(name) : { ok: false, error: "not_found" };
  }

  /**
   * OPEN, BY THE NAME THEY SAID. Each name the app may be installed under (apps.js), until one opens; then, when none
   * is an app here, the site it may be ("open YouTube"), from the fixed list, in the browser. Only a name the driver
   * did not find moves on to the next: an app that was found and would not start is said as it is.
   */
  async function openApp(app) {
    if (!app) return { ok: false, error: "no app" };
    let last = null;
    for (const name of appCandidates(app, platform).slice(0, 6)) {
      const r = await drive("open", name);
      if (r && r.ok) return r;
      last = r;
      if (!r || r.error !== "not_found") break;
    }
    const site = siteFor(app);
    if (site && typeof d.open === "function") {
      try { if ((await d.open(site)) !== false) return { ok: true, app, site: true }; } catch (e) { log(`agent: site open failed: ${errText(e)}`); }
    }
    return last || { ok: false, error: "not_found" };
  }

  /**
   * Do these words, the person's own, read as a command to do something ("send it", "open Chrome", "please reply yes")? Not a
   * question ("what does this say?"). The verbs are a knob (desktop.agent.doWords), English by default.
   */
  function saysDo(words) {
    const raw = squash(words).trim().toLowerCase();
    // "Can you open Slack?", "could you please send it": a request, however it is punctuated, not a question.
    const polite = /^(?:(?:ok(?:ay)?|hey|hi|so|now|and|then|please|just)[\s,]+)*(?:hey\s+\S+(?:\s+bot)?[\s,]+)?(?:(?:can|could|would|will)\s+(?:you|u)(?:\s+please)?|i\s+(?:want|need)\s+you\s+to|go\s+ahead\s+and)\s+/u;
    const asked = polite.test(raw);
    const t = raw.replace(polite, "").replace(/^(?:(?:ok(?:ay)?|hey|so|now|and|then|please|just|kindly)[\s,]+)+/u, "");
    if (!t || (!asked && /\?\s*$/u.test(t))) return false;
    const first = t.split(/[\s,.!]+/u)[0];
    return list("desktop.agent.doWords", DO_WORDS).some((w) => w.toLowerCase() === first);
  }

  /** Everything the person said in this run, for the risk check that asks
   *  whether a code being typed came from them or from the page. */
  const saidSoFar = (run) => [run.goal, ...run.history.map((h) => h.said), run.said].filter(Boolean).join("\n");

  /** The step's action: checked, confirmed if it needs it, run, and looked
   *  at afterwards. The next input, or null when the run ended here. */
  async function act(run, a) {
    if (run.mode === "show") {
      // The server never sends one in a show run; this is the second lock.
      log(`agent ${run.tag}: refused a ${clip(str(a.kind), 12)} in a show run`);
      finish(run, "done");
      return null;
    }
    if (!ACTION_KINDS.has(a.kind)) {
      log(`agent ${run.tag}: unknown action ${clip(str(a.kind), 12)}`);
      finish(run, "error", TEXT.failed);
      return null;
    }
    const did = actionLine(a);
    const verb = did.split(" ")[0];
    const said = run.said || undefined;
    // A place in the picture needs the picture it is a place in (sent with this step), and the place itself.
    if (AT_PLACE.has(a.kind) && a.id == null && (!isFrame(run.pictureFrame) || !isPlace(a.at) || (a.kind === "drag" && !isPlace(a.to)))) {
      log(`agent ${run.tag}: ${verb} has no picture to place it in`);
      pushHistory(run, { said, did, result: "failed", note: "no picture of the window was sent with this step" });
      return {};
    }
    const el = a.id != null ? run.byId.get(str(a.id)) || null : null;
    if ((NEEDS_ID.has(a.kind) || a.id != null) && !el) {
      // Only ids from the snapshot this step was sent with can be acted on:
      // anything else could be an element nobody has looked at.
      log(`agent ${run.tag}: ${verb} names no element on this screen`);
      pushHistory(run, { said, did, result: "failed", note: "no such element on screen" });
      return {};
    }
    // A click by the hands that see is the one thing that may land on words read off the window: a person clicks words they see.
    if (el && el.ocr === true && a.kind !== "click") {
      // A line read off the window's picture is something to point at, not
      // a control: the driver has no element behind it to press, focus or
      // fill, and a click at a guess is not what was asked for.
      log(`agent ${run.tag}: ${verb} names a line of text read off the screen`);
      pushHistory(run, { said, did, result: "failed", note: `${clip(str(a.id), 12)} is text read off the screen, not a control` });
      return {};
    }
    const planned = focusedOf(run.snapshot);
    const target = el || (a.kind === "type" || a.kind === "key" ? planned : null);
    // A click at a place is ringed where it lands, so the card's yes (and their eye) knows where.
    const frame = target ? run.frames.get(target.id) || null : AT_PLACE.has(a.kind) ? placeFrame(run, a.at) : null;

    // THE SAME THING A THIRD TIME is a loop, whatever the screen did: A, B, A,
    // B is two buttons undoing each other, and a scroll on a page with a
    // clock or a typing indicator "changes" every time. Checked before the
    // yes, so nobody is asked to approve a step that will not run.
    const print = fingerprint(a, target);
    if ((run.seen.get(print) || 0) >= 2) {
      log(`agent ${run.tag}: ${verb} on the same target a third time; stopping`);
      stop(run, "loop");
      return null;
    }

    const mine = classifyRisk(a, run.snapshot, { startApp: startApps(run), said: saidSoFar(run), trusted: run.trusted === true, sends: run.sends, line: run.line, confirmOpen: bool("desktop.agent.confirmOpen", false) });
    // ASKED FOR ALREADY, the server's side too. A server that was not told the run is trusted (no flow yet) marks every send and
    // every press on a web page "confirm"; what they asked for in so many words, by the rules here, is their yes to that. One that
    // does know (flowTrust) has the same rules, and its word stands. "always" stands whoever says it.
    const serverRisk = run.trusted === true && !run.flowTrust && a.risk === "confirm" && mine === "free" ? "free" : a.risk;
    // A page that is not plainly the site they meant: they see its address first.
    const page = a.kind === "open" && a.url ? openablePage(str(a.url), sitesNamed(run)) : null;
    const doubtful = !!page && !page.sure;
    // …nor is a step they answered with something other than a yes ever done without one, however the next words are read.
    const held = run.heldBack.has(print);
    const risk = maxRisk(maxRisk(serverRisk, mine), doubtful || held || bool("desktop.agent.confirmAll", false) ? "confirm" : "free");

    if (frame) tell(run, "point", frame);
    if (risk !== "free") {
      log(`agent ${run.tag}: ${verb} needs a yes (${risk}; server said ${clip(str(a.risk), 10) || "nothing"})`);
      const yes = await confirm(run, doubtful ? `Open ${clip(page.url.replace(/^https:\/\/(?:www\.)?/, ""), 200)}?` : confirmText(a, target), risk);
      if (!alive(run)) return null;
      // NEITHER YES NOR NO ("yes but make it shorter", "send it to Dev instead", "absolutely not"): nothing is done, and what they said goes
      // to the server as theirs, for the model to read.
      if (yes && yes.words) {
        log(`agent ${run.tag}: ${verb} not done: answered in words`);
        run.heldBack.add(print);
        pushHistory(run, { said, did, result: "declined", note: "not done: they answered with the words that follow" });
        if (frame) tell(run, "unpoint");
        return { utterance: yes.words };
      }
      if (!yes) {
        pushHistory(run, { said, did, result: "declined" });
        if (frame) tell(run, "unpoint");
        finish(run, "done", TEXT.declined);
        return null;
      }
    }

    // KEYS GO WHEREVER FOCUS IS NOW, not where it was when the step was
    // planned. A click while the guide was asking, a notification taking
    // focus, a dialog opening: the keystrokes would land somewhere nobody
    // chose. So the focus is read again first, and a key or a paste only
    // goes ahead into the same element (role and label) it was planned for.
    if (a.kind === "key" || a.kind === "type") {
      const nowSnap = await race(run, takeSnapshot());
      if (!alive(run)) return null;
      // The same field in a window that is now private (one of theirs opened
      // while the guide was asking) is still not one to type in.
      if (refusal(nowSnap)) {
        if (frame) tell(run, "unpoint");
        adoptChecked(run, nowSnap);
        return null;
      }
      const moved = focusMoved(run.snapshot, nowSnap);
      if (moved) {
        log(`agent ${run.tag}: ${verb} not sent: focus moved since the step was planned`);
        if (frame) tell(run, "unpoint");
        if (!adoptChecked(run, nowSnap)) return null;
        pushHistory(run, { said, did, result: "failed", note: moved });
        return {};
      }
    }

    // The marks were drawn on the screen this is about to change, and would
    // be left pointing at whatever moves there next. The ring on the target
    // stays; the next step's answer draws on the screen it finds.
    clearMarks(run);
    run.seen.set(print, (run.seen.get(print) || 0) + 1);
    tell(run, "state", "acting", acting(a, target));
    // From here the screen may change, and the picture taken at Alt twice
    // shows one that may no longer be there.
    run.acted = true;
    run.line = lineAfter(a, run.snapshot, run.line);
    const r = await race(run, perform(run, a));
    if (!alive(run)) return null;
    // Give the app a moment to redraw before reading it again: a menu takes
    // a frame or two to open, a dialog longer.
    await race(run, sleep(num("desktop.agent.settleMs", 450)));
    if (!alive(run)) return null;
    if (frame) tell(run, "unpoint");

    const before = run.snapshot;
    const after = await race(run, takeSnapshot());
    if (!alive(run)) return null;
    if (!adoptChecked(run, after)) return null;

    const ok = !!r && r.ok === true;
    let note;
    if (ok && a.kind === "system") note = clip(squash(r.note), 200) || "done";
    else if (ok) note = describeChange(before, after);
    else if (r && r.maybe === true) {
      // Not a failure the model should simply try again: what did change, if
      // anything, goes with it.
      const change = describeChange(before, after);
      note = clip("press may have happened" + (change && change !== "nochange" ? "; " + change : ""), 200);
    } else note = clip("failed" + (r && r.error ? ": " + squash(r.error) : ""), 200);
    const result = !ok ? "failed" : note === "nochange" ? "nochange" : "ok";
    const prev = run.history[run.history.length - 1];
    pushHistory(run, { said, did, result, note });
    log(`agent ${run.tag}: step ${run.step} ${verb} → ${result}`);
    if (ok && run.plan) { run.planDone = Math.min(run.planDone + 1, run.plan.length - 1); showPlan(run); }
    if (result === "nochange" && prev && prev.did === did && prev.result === "nochange") {
      stop(run, "stuck");
      return null;
    }
    return {};
  }

  // ---- this computer's files (localfiles.js) ------------------------------------

  /** This copy can look after the person's files: main handed in the way to. */
  function canDevice() {
    const dev = d.device;
    if (!dev || typeof dev.plan !== "function") return false;
    try { return typeof dev.enabled === "function" ? dev.enabled() !== false : true; } catch { return false; }
  }

  /** The plan card's words: the server's, one voice, each kept to what a card holds; ours in English where it sent none. */
  function deviceWords(sent) {
    const w = Object.assign({}, localFiles.EN_WORDS);
    if (sent && typeof sent === "object") for (const k of Object.keys(w)) if (typeof sent[k] === "string" && squash(sent[k])) w[k] = clip(squash(sent[k]), 300);
    return w;
  }

  /** The plan, as the guide's confirm card draws it: the headline, then each file's line. */
  function planCard(p, w) {
    const rows = (Array.isArray(p.lines) ? p.lines : []).map((l) => `• ${clip(squash(l), 90)}`);
    const preview = [
      localFiles.fill(w[p.say && p.say.key] || "", p.say && p.say.vars),
      ...rows,
      p.more > 0 ? localFiles.fill(w.more, { n: p.more }) : "",
      p.extra ? clip(squash(p.extra), 120) : "",
    ].filter(Boolean).join("\n");
    const trash = p.risk === "destructive";
    return {
      title: trash ? w.titleTrash : w.title,
      app: txt("desktop.files.thisComputer", "This computer"), label: w.label, preview,
      note: trash ? w.noteTrash : w.note,
      buttons: [{ id: "approve", label: w.ok }, { id: "deny", label: w.later }],
    };
  }

  /**
   * The server's `device` event: something to do to the person's own files.
   * localfiles.js plans it first (no change made), and holds its own risk
   * table, rules and folders: the server's word is only a request. A look
   * runs at once. A change shows its plan on a card and waits for a yes (said
   * once per kind of change and then remembered, never for the Trash, and not
   * for a big one); the outcome goes back to the server on the next step as
   * this turn's `data`: names, sizes, kinds and dates, never contents.
   */
  async function device(run, ev) {
    const tool = clip(squash(str(ev.tool)), 40);
    const did = `DEVICE ${tool}`;
    const said = run.said || undefined;
    const dev = d.device;
    const failed = (why) => { pushHistory(run, { said, did, result: "failed", note: why, data: why }); return {}; };
    if (!canDevice()) { log(`agent ${run.tag}: a device event with no files to work on`); return failed("this computer can’t do that here"); }
    const id = clip(squash(str(ev.id)), 64);
    run.deviceIds = run.deviceIds || new Set();
    if ((id && run.deviceIds.has(id)) || run.deviceIds.size >= DEVICE_PER_RUN) { log(`agent ${run.tag}: device event refused (repeat or too many)`); finish(run, "done"); return null; }
    run.deviceIds.add(id || String(run.deviceIds.size));
    let p;
    try { p = await race(run, Promise.resolve().then(() => dev.plan(tool, ev.args && typeof ev.args === "object" ? ev.args : {}))); } catch (e) {
      log(`agent ${run.tag}: device plan failed: ${errText(e)}`);
      p = { ok: false, error: "that didn’t work" };
    }
    if (!alive(run) || p === ABORTED) return null;
    if (!p || p.ok !== true) return failed(clip(squash(p && p.error) || "I can’t do that", 200));
    const risk = localFiles.higher(p.risk, ["read", "write", "destructive"].includes(ev.risk) ? ev.risk : "");
    // The server never asks for a change in a show run; this is the second lock.
    if (risk !== "read" && run.mode === "show") { log(`agent ${run.tag}: refused a change in a show run`); finish(run, "done"); return null; }
    const w = deviceWords(ev.words);
    log(`agent ${run.tag}: ${tool} (${risk}${p.count ? `, ${p.count} files` : ""})`);
    if (risk !== "read") {
      const big = (p.count || 0) > DEVICE_BIG;
      // A name in the person's files can say anything (a download's name is whoever sent it's text), and the planner
      // has read names in this run: so a change that follows a look at them asks, said yes to before or not.
      // ASKED FOR IN SO MANY WORDS (trusted) it is done, after a look and the first time too: a move or a rename can be undone,
      // and so can the Trash, when throwing something away is what they said (risk.js askedRisk; "clean up my Downloads" may only mean tidy, and asks). A
      // big one shows its plan first.
      const theirs = run.trusted === true && !big && bool("desktop.files.askedIsYes", true) && (risk === "write" || askedRisk("delete", saidSoFar(run).replace(/\bclean\w*/gi, " ")) === "free");
      const known = theirs || risk === "write" && !big && !run.sawNames && typeof dev.remembered === "function" && (() => { try { return dev.remembered(tool) === true; } catch { return false; } })();
      if (!known) {
        const showCard = guide && guide.approve;
        if (typeof showCard !== "function") { log(`agent ${run.tag}: no card to ask on`); finish(run, "done", w.left); return null; }
        // The person's time on the card is theirs, not the run's.
        clearTimeout(run.deadlineTimer);
        run.deadline = Infinity;
        const asked = Promise.resolve().then(() => showCard.call(guide, Object.assign(planCard(p, w), { words: true, plain: p.risk === "destructive" }))).then((v) => (v === "approve" ? v : spoken(v) || ""), (e) => {
          log(`agent ${run.tag}: plan card failed: ${errText(e)}`);
          return "";
        });
        const answer = await race(run, within(asked, num("desktop.agent.confirmMs", 60000), ""));
        if (!alive(run) || answer === ABORTED) return null;
        // Said something else ("only the old ones"): not done, and the model reads it, as with a step's card (act).
        if (answer && answer.words) {
          pushHistory(run, { said, did, result: "declined", note: "not done: they answered with the words that follow" });
          startClock(run);
          return { utterance: answer.words };
        }
        if (answer !== "approve") {
          log(`agent ${run.tag}: ${tool} not approved`);
          pushHistory(run, { said, did, result: "declined", note: "they said no" });
          finish(run, "done", w.left);
          return null;
        }
        if (risk === "write" && typeof dev.remember === "function") { try { dev.remember(tool); } catch (e) { log(`agent ${run.tag}: remember failed: ${errText(e)}`); } }
        startClock(run);
      }
    }
    tell(run, "state", "acting", clip(squash(w.working), 60));
    let res;
    try { res = await race(run, Promise.resolve().then(() => p.run())); } catch (e) {
      log(`agent ${run.tag}: ${tool} threw: ${errText(e)}`);
      res = { ok: false, text: "that didn’t work", note: "that didn’t work" };
    }
    if (!alive(run) || res === ABORTED) return null;
    const r = res && typeof res === "object" ? res : {};
    if (risk === "read" && (tool === "find_files" || tool === "list_folder") && str(r.text)) run.sawNames = true;
    pushHistory(run, { said, did, result: r.ok === false ? "failed" : "ok", note: clip(squash(r.note), 200), data: str(r.text) });
    log(`agent ${run.tag}: step ${run.step} ${tool} → ${r.ok === false ? "failed" : "ok"}`);
    return {};
  }

  /** The run's clock, started again once a card has been answered. */
  function startClock(run) {
    const again = num("desktop.agent.deadlineMs", 60000);
    run.deadline = now() + again;
    run.deadlineTimer = setTimeout(() => stop(run, "deadline"), again);
  }

  /** The server's yes-or-no before it does something in a connected app. */
  async function approve(run, ev) {
    const card = approvalOf(ev);
    const showCard = guide && guide.approve;
    if (!card || typeof showCard !== "function" || typeof d.call !== "function") {
      log(`agent ${run.tag}: an approval with no card to ask it on`);
      // Its words are a label (ask.js), asked for here and never written here.
      let words = "";
      try { words = clip(squash(typeof d.approveElsewhere === "function" ? d.approveElsewhere() : ""), 240); } catch { /* none */ }
      finish(run, "done", words || undefined);
      return null;
    }
    // The person's time on the card is theirs, not the run's: the deadline
    // does not tick while it is up, and starts again if the run goes on.
    clearTimeout(run.deadlineTimer);
    run.deadline = Infinity;
    // What it does goes out to somebody, or cannot be undone: out loud only a plain yes says it (`plain`). With an Edit button, anything
    // else they say is the change they want, already said (`words`): it goes the way Edit does.
    const editable = card.buttons.some((b) => b.id === "edit");
    const asked = Promise.resolve().then(() => showCard.call(guide, Object.assign({}, card, { plain: true, words: editable }))).then((v) => (CARD_BUTTONS.includes(v) ? v : (editable && spoken(v)) || ""), (e) => {
      log(`agent ${run.tag}: guide.approve failed: ${errText(e)}`);
      return "";
    });
    const given = await race(run, within(asked, num("desktop.agent.confirmMs", 60000), ""));
    if (!alive(run) || given === ABORTED) return null;
    const change = given && given.words ? given.words : "";
    const answer = change ? "edit" : given;
    // No answer leaves it waiting, where Tasks can still say yes within the hour.
    if (!answer) { log(`agent ${run.tag}: approval unanswered`); finish(run, "done", card.after.left || undefined); return null; }
    const button = card.buttons.find((b) => b.id === answer);
    log(`agent ${run.tag}: approval ${answer}`);
    if (answer === "approve") tell(run, "state", "acting");
    const r = await race(run, within(
      Promise.resolve().then(() => d.call(button.call)).then((v) => (v && typeof v === "object" ? v : { status: 0, body: null }), (e) => {
        log(`agent ${run.tag}: approval call failed: ${errText(e)}`);
        return { status: 0, body: null };
      }),
      num("desktop.agent.approveCallMs", 25000), { status: 0, body: null },
    ));
    if (!alive(run) || r === ABORTED) return null;
    const body = r.body && typeof r.body === "object" ? r.body : {};
    const said = (v) => clip(squash(v), 240);
    if (r.status === 0) { finish(run, "error", TEXT.network); return null; }
    if (answer === "approve") {
      if (r.status === 200 && body.ok === true) {
        // The card's own "Done", and nothing of the app's answer (its ids,
        // links and raw words are for the server, not for the person).
        finish(run, "done", said(card.after.done) || undefined);
      } else {
        const why = r.status === 200 && body.error && typeof body.error === "object" ? body.error.message : body.message;
        finish(run, "error", said([r.status === 200 ? card.after.failed : "", why].filter(Boolean).join(" ")) || TEXT.failed);
      }
      return null;
    }
    // A no that arrives after the task has moved on (409) is still a no.
    if (r.status !== 200 && r.status !== 409) { finish(run, "error", said(body.message) || TEXT.failed); return null; }
    if (answer === "deny") { finish(run, "done", card.after.left || undefined); return null; }
    // Edit: this one is left, and what to change is asked for out loud.
    pushHistory(run, { said: run.said, did: "EDIT", result: "declined", note: card.preview });
    startClock(run);
    if (change) return { utterance: change };
    return ask(run, { text: card.after.change });
  }

  async function ask(run, ev) {
    const question = clip(squash(ev.text), 240);
    pushHistory(run, { said: run.said, did: "ASK", note: question });
    if (question) tell(run, "say", question, sayOpts(""));
    // Listening only when the microphone opens at once (desktop.agent.askOpensMic); otherwise the question stays
    // up, waiting for the key, and the card does not pretend to listen.
    // The server's word on it (flow askReplyMic) over the knob; ask.js still keeps a muted microphone shut.
    const mic = run.flow && run.flow.askReplyMic;
    tell(run, "state", (mic ? mic === "open" : bool("desktop.agent.askOpensMic", false)) ? "listening" : "showing");
    let audio = null;
    try {
      if (typeof d.listen === "function") audio = await race(run, Promise.resolve().then(() => d.listen(mic ? { mic } : undefined)));
    } catch (e) {
      log(`agent ${run.tag}: listen failed: ${errText(e)}`);
    }
    if (!alive(run)) return null;
    if (!hasAudio(audio)) { log(`agent ${run.tag}: no reply`); finish(run, "quiet"); return null; }
    return { audio };
  }

  /** One request and its stream. The next input, or null when the run ended. */
  async function step(run, input) {
    // Each answer draws on the screen it finds. What the last one drew and
    // nothing has cleared (an ASK's numbered choices, once they have picked
    // one; the marks of a step whose action never ran) goes before the next
    // is asked for: left up, the same mark is drawn again on top of itself.
    clearMarks(run);
    if (run.step > 0) tell(run, "state", "thinking");
    run.says = 0;
    run.stepFlow = false;
    run.stepHeard = false;
    if (run.flow) delete run.flow.media;
    const audio = input.audio || null;
    let image = input.image || null;
    const video = input.video || null;
    run.fresh = !!audio || !!input.utterance;
    run.said = input.utterance ? clip(squash(input.utterance), 1000) : "";
    // The hands that see: a step in an app that can only be worked by looking goes with a fresh picture of its window.
    if (!input.image && !input.video && handsOn(run)) {
      const pic = await handsPicture(run);
      if (!alive(run)) return null;
      if (pic) { run.hands = true; input = Object.assign({}, input, { image: pic.image, picture: pic.picture, pictureFrame: pic.frame }); }
    }
    const req = buildRequest(run, input);
    image = input.image || null;
    if (image) {
      run.pictureSent = true;
      // Where the picture is, for the answer's marks in it. Never sent.
      run.pictureFrame = isFrame(input.pictureFrame) ? input.pictureFrame.slice() : null;
    }
    if (video) {
      // Seen once is seen: a LOOK after it sends no picture as well. And a
      // clip has no places in it to draw at (its frames moved), so none.
      run.pictureSent = true;
      run.pictureFrame = null;
    }
    log(`agent ${run.tag}: step ${run.step} (${audio ? "audio" : "text"}${image ? " + picture" : ""}${video ? " + clip" : ""}, ${req.screen.elements.length} elements)`);

    let source;
    try {
      source = video ? d.post(req, audio, run.controller.signal, null, video) : d.post(req, audio, run.controller.signal, image);
      if (source && typeof source.then === "function") source = await race(run, source);
    } catch (e) {
      if (!alive(run)) return null;
      log(`agent ${run.tag}: post failed: ${errText(e)}`);
      finish(run, "error", TEXT.network);
      return null;
    }
    if (!alive(run)) return null;
    const it = iteratorOf(source);
    if (!it) { finish(run, "error", TEXT.failed); return null; }

    let terminal = null;
    try {
      for (;;) {
        const r = await race(run, it.next());
        if (!alive(run) || r === ABORTED) return null;
        if (!r || r.done) break;
        const ev = r.value;
        if (!ev || typeof ev !== "object" || typeof ev.t !== "string") continue;
        if (TERMINAL.has(ev.t)) { terminal = ev; break; }
        onEvent(run, ev);
      }
    } catch (e) {
      if (!alive(run)) return null;
      log(`agent ${run.tag}: stream broke: ${errText(e)}`);
      terminal = { t: "error", code: "network", message: TEXT.network };
    } finally {
      // Exactly one terminal event ends a stream; anything after it is not
      // read, and the connection is let go.
      close(it);
    }

    // A server that heard and sent no flow does not speak it (an older one, or it was turned off): back to deciding here.
    if (run.stepHeard && !run.stepFlow) speaksFlow = false;
    // The answer is in. A tentative ring it did not replace was a guess
    // (preview's, or the picture's "Looking"), and goes now.
    dropTentative(run);
    if (!terminal) {
      log(`agent ${run.tag}: stream ended with no answer`);
      finish(run, "error", TEXT.incomplete);
      return null;
    }
    switch (terminal.t) {
      case "look":
        return run.flow && (run.flow.media === "clip" || run.flow.media === "picture") && !run.mediaAsked ? mediaLook(run, run.flow) : lookAgain(run, input);
      case "done": {
        if (run.plan) { run.planDone = run.plan.length; if (run.job) run.job.done = run.plan.map((_, i) => i); showPlan(run); }
        // DONE's words are the card's whole text, in place of what it said;
        // after an answer said a sentence at a time, they come after it
        // instead. Words with no letter or digit in them ("DONE.") are none.
        const text = clip(squash(terminal.text), 240);
        const words = /[\p{L}\p{N}]/u.test(text) ? text : "";
        if (words && run.says) { tell(run, "say", words, sayOpts("", true)); finish(run, "done"); } else finish(run, "done", words);
        return null;
      }
      case "error":
        log(`agent ${run.tag}: server error ${clip(str(terminal.code), 40)}`);
        finish(run, "error", clip(squash(terminal.message), 240) || TEXT.failed);
        return null;
      case "ask":
        return ask(run, terminal);
      case "approve":
        return approve(run, terminal);
      case "device":
        return device(run, terminal);
      case "handover":
        return handover(run, terminal);
      default: {
        // The screen the step was planned on: the batch's ids are this one's, and the first action replaces it.
        const planned = run.byId;
        const r = await act(run, terminal);
        if (r === null || !Array.isArray(terminal.more) || !terminal.more.length) return r;
        return chain(run, terminal.more, planned);
      }
    }
  }

  /**
   * THE REST OF A BATCH (the action event's `more`): each action in turn, through act() and every check it makes (its
   * own risk, the yes it may need, the focus read again), on the screen as it is by then. The ids are the screen's the
   * step was planned on, which the first action renumbered: each target is found again by its role and label, and the
   * batch stops, for the next step to plan from what is there, at the first that is not there once and only once, at
   * an action that did not go through, or at the batch's size. A run that ended (a no, a refusal) ends here too.
   */
  async function chain(run, more, planned) {
    const max = Math.max(0, Math.min(7, num("desktop.agent.batchMax", 7)));
    for (const raw of more.slice(0, max)) {
      if (!alive(run)) return null;
      const last = run.history[run.history.length - 1];
      if (!last || (last.result !== "ok" && last.result !== "nochange")) break;
      const a = raw && typeof raw === "object" ? Object.assign({}, raw) : null;
      if (!a || !ACTION_KINDS.has(a.kind)) break;
      if (a.id != null) {
        const was = planned.get(str(a.id));
        const now = was ? [...run.byId.values()].filter((e) => e.role === was.role && squash(e.label) === squash(was.label) && !e.ocr) : [];
        if (now.length !== 1) { log(`agent ${run.tag}: batch stopped: ${clip(str(a.id), 12)} is not on the screen once`); break; }
        a.id = now[0].id;
      }
      const r = await act(run, a);
      if (r === null) return null;
    }
    return {};
  }

  // ---- the picture path -------------------------------------------------------

  /** Whether pictures of this run's app may go: "never", "always" or "ask"
   *  (anything else is asked about too). "never" with no way to send one. */
  async function picturePolicy(run) {
    if (!canPicture) return "never";
    let policy;
    try {
      policy = await race(run, Promise.resolve().then(() => d.pictures(appLabel(run))));
    } catch (e) {
      log(`agent ${run.tag}: pictures() failed: ${errText(e)}`);
      return "never";
    }
    return policy === "never" || policy === "always" ? policy : "ask";
  }

  /** The person's say for this app, on the guide's permission card: once,
   *  always, or no. Asked at most once a run, and a card nobody answers
   *  within confirmMs is a no, as a confirm is. While the card asks, what
   *  would go is ringed on the screen, and the card is told whether it is
   *  one image or the whole window: "this part of the screen" is a part they
   *  can see. A no takes the ring away with it. */
  async function askPermission(run, pic) {
    if (run.permit) return run.permit !== "no";
    if (typeof d.permit !== "function") return false;
    ringPicture(run, pic);
    const region = pic.picture.region;
    const asked = Promise.resolve().then(() => d.permit(appLabel(run), pic.picture.act === true ? { region, act: true } : { region })).then((v) => v, (e) => {
      log(`agent ${run.tag}: permit() failed: ${errText(e)}`);
      return "no";
    });
    const answer = await race(run, within(asked, num("desktop.agent.confirmMs", 60000), "no"));
    if (!alive(run)) return false;
    run.permit = answer === "once" || answer === "always" ? answer : "no";
    log(`agent ${run.tag}: picture ${run.permit === "no" ? "not allowed" : `allowed (${run.permit})`}`);
    if (run.permit === "no") dropTentative(run);
    return run.permit !== "no";
  }

  /** The part of the window a picture is of, ringed lightly as "Looking":
   *  once, from when the card asks about it (or, with no card to ask, when it
   *  goes) until the answer comes. */
  function ringPicture(run, pic) {
    if (pic.ringed) return;
    pic.ringed = true;
    run.previewKey = "";
    run.tentative = true;
    tell(run, "point", pic.frame, TEXT.looking, { tentative: true });
  }

  /** The part of the look's picture the question is about, cropped here:
   *  { image, picture, frame }, or null when there is none to send. Only the
   *  picture taken at Alt twice, and only while the screen is still the one
   *  it shows (nothing has been done to it). */
  async function cropPicture(run) {
    const look = run.look;
    if (!canPicture || !look || !look.image || run.acted) return null;
    const { frame, region } = pictureRegion(run.snapshot, look, run.pointer, run.said || run.words || run.goal || "");
    let file;
    try {
      // (A whole window is read in more detail than one image of it: its words are small.)
      const cut = (o) => race(run, Promise.resolve().then(() => d.crop(look, frame, o)));
      const wide = region === "window" ? num("desktop.agent.windowMaxSide", 1600) : 0;
      file = await cut(wide ? { maxSide: wide } : undefined);
      if (wide && alive(run) && file && hasBytes(file.data) && byteSize(file.data) > MAX_PICTURE_BYTES) file = await cut();
    } catch (e) {
      log(`agent ${run.tag}: crop failed: ${errText(e)}`);
      return null;
    }
    if (!alive(run)) return null;
    // Only the three types the server takes: another would go labelled as a
    // JPEG (pictureFile) and be answered about as noise.
    if (!file || typeof file !== "object" || !hasBytes(file.data) || !/^image\/(?:jpe?g|png|webp)\b/i.test(str(file.mime))) {
      log(`agent ${run.tag}: crop gave no picture`);
      return null;
    }
    if (byteSize(file.data) > MAX_PICTURE_BYTES) {
      log(`agent ${run.tag}: the picture is too big to send (${byteSize(file.data)} bytes)`);
      return null;
    }
    // Where the picture really is: what the crop really cut (the region kept
    // to the window, in whole pixels of the picture), and the answer's places
    // in the picture are places in what was sent. A region too small to crop
    // is no picture at all (pictureRegion grows one to MIN_CROP_PX first).
    const shows = isFrame(file.frame) && file.frame[2] > 0 && file.frame[3] > 0 ? file.frame.slice() : frame;
    return { image: { mime: str(file.mime).toLowerCase(), data: file.data }, picture: { region }, frame: shows };
  }

  /** The picture for this step, if the person's policy and answer allow it:
   *  the crop is made first (nothing leaves this computer for it), so a card
   *  asking to send it never comes up for a picture there is not. */
  async function allowedPicture(run) {
    const policy = await picturePolicy(run);
    if (!alive(run) || policy === "never") return null;
    if (!(run.look && run.look.image) && mayPicture(run)) await lookNow(run);
    if (!alive(run)) return null;
    const pic = await cropPicture(run);
    if (!pic || !alive(run)) return null;
    if (policy === "ask" && !(await askPermission(run, pic))) return null;
    return alive(run) ? pic : null;
  }

  /** A small square on the screen around a place in the step's picture, for the ring a click is shown with. */
  function placeFrame(run, at) {
    if (!isFrame(run.pictureFrame) || !isPlace(at)) return null;
    const p = picturePoint(at, run.pictureFrame);
    const side = Math.max(16, Math.round(Math.min(run.pictureFrame[2], run.pictureFrame[3]) * 0.03));
    return [Math.round(p[0] - side / 2), Math.round(p[1] - side / 2), side, side];
  }

  /**
   * THE HANDS THAT SEE: an app whose controls the screen list mostly lacks (an editor that draws its own: Lightroom, DaVinci
   * Resolve), where a task can only be done by looking. Each step of a run there goes with a picture of the whole window, to be
   * acted on (picture.act): taken fresh, after whatever the last step did, under the same permission as any picture (this app's
   * "Always", or the card once a run). The server plans it with a model that sees, and may click and drag at places in it.
   */
  function handsAllowed(run) {
    return bool("desktop.agent.hands", true) && canPicture && typeof driver.clickAt === "function" && !picturesNever(run);
  }
  function handsOn(run) {
    if (!handsAllowed(run)) return false;
    // Once a run has seen to act, it goes on seeing; and a task of more than one step sees from its second, in any app
    // (desktop.agent.handsEverywhere): like a person at the computer, it looks at what its last step did before the next.
    if (run.hands) return true;
    if (run.mode === "do" && run.step > 0 && bool("desktop.agent.handsEverywhere", true)) return true;
    const app = squash(appLabel(run)).toLowerCase();
    const named = list("desktop.agent.handsApps", HANDS_APPS).some((n) => typeof n === "string" && n.trim() && app.includes(n.trim().toLowerCase()));
    if (named) return true;
    // Few real controls listed: the lines read off the window (o…), words and headings, the menu bar and the window's own
    // minimise, maximise and close are not the app's working surface.
    const controls = elementsOf(run.snapshot).filter((e) => e && e.ocr !== true && !/^o/.test(str(e.id))
      && !NOT_CONTROLS.test(str(e.role)) && !TITLE_BAR.test(squash(e.label))).length;
    return controls < Math.max(0, num("desktop.agent.handsBelow", 3));
  }

  /** A fresh picture of the whole front window for this step, or null (none allowed, none taken, a refused window). */
  async function handsPicture(run) {
    const policy = await picturePolicy(run);
    if (!alive(run) || policy === "never") return null;
    const look = await race(run, takeLook(run));
    if (!alive(run) || look === ABORTED || !look || look.ok !== true || !look.image) return null;
    if (lookRefusal(look, run.snapshot)) return null;
    const frame = look.window.frame.slice();
    let file;
    try {
      file = await race(run, Promise.resolve().then(() => d.crop(look, frame)));
    } catch (e) {
      log(`agent ${run.tag}: hands crop failed: ${errText(e)}`);
      return null;
    }
    if (!alive(run) || !file || typeof file !== "object" || !hasBytes(file.data) || !/^image\/(?:jpe?g|png|webp)\b/i.test(str(file.mime))) return null;
    if (byteSize(file.data) > MAX_PICTURE_BYTES) return null;
    const shows = isFrame(file.frame) && file.frame[2] > 0 && file.frame[3] > 0 ? file.frame.slice() : frame;
    const pic = { image: { mime: str(file.mime).toLowerCase(), data: file.data }, picture: { region: "window", act: true }, frame: shows };
    if (policy === "ask" && !(await askPermission(run, pic))) return null;
    return alive(run) ? pic : null;
  }

  /** What is being looked at, on the screen and on the card, and the step
   *  input that sends it. */
  function withPicture(run, pic, input) {
    ringPicture(run, pic);
    tell(run, "badge", TEXT.pictureSent);
    return Object.assign({}, input, { image: pic.image, picture: pic.picture, pictureFrame: pic.frame });
  }

  /**
   * The text path's answer was LOOK: it needs to see the picture. The same
   * step goes again with it — once a run, with the same permission as ever,
   * and only while the picture still shows the screen. Otherwise the card
   * says it can't, and the run ends.
   */
  async function lookAgain(run, input) {
    log(`agent ${run.tag}: the answer needs the picture`);
    // A TASK THAT NEEDS TO SEE: what it has to work is not in the app's list. The hands take over: the whole window as it is
    // now, to act on, and every step of the run after it sees too (run.hands), as a person working the app would.
    const handsCan = run.mode === "do" && handsAllowed(run);
    const pic = handsCan ? await handsPicture(run)
      : !run.pictureSent && mayPicture(run) ? await allowedPicture(run) : null;
    if (pic && handsCan) run.hands = true;
    if (!alive(run)) return null;
    if (!pic) {
      // No look at all because the Mac has not let Tailzu see the screen:
      // said so, with the way to it, rather than a "can't" they cannot act
      // on. The helper never asks for the permission itself (tzax.swift).
      // Not for an app whose pictures are set never to go.
      const noScreen = !run.look && !!run.lookSeen && run.lookSeen.error === "no_screen_permission" && !picturesNever(run);
      tell(run, "say", noScreen ? TEXT.needScreen : TEXT.needLook, sayOpts(""));
      if (noScreen) {
        log(`agent ${run.tag}: no Screen Recording permission`);
        tell(run, "offer", "screenSettings");
      }
      finish(run, "done");
      return null;
    }
    // The answer comes again, from the picture, with marks of its own; what
    // the text answer drew goes first.
    clearMarks(run);
    // The words of this step (the server heard them already), so they are
    // not transcribed twice; the recording again only when there are none.
    const words = run.said || run.goal;
    const again = words ? { utterance: words } : { audio: input.audio || null, utterance: input.utterance };
    return Object.assign(withPicture(run, pic, again), { sameStep: true });
  }

  /**
   * The server asked to look (flow media) before answering: the clip or the picture it named, by the same rules and
   * the same say-so as the device's own choice at step 0 (a clip that could not go falls back to the still), and the
   * same step goes again with it. Nothing could go (the person said no, the window went private): the same step goes
   * again with the words alone, offering nothing, and is answered from them. Once a run.
   */
  async function mediaLook(run, flow) {
    run.mediaAsked = true;
    const words = { utterance: run.said || run.goal };
    const call = flow.media === "clip" && inCall(run);          // a still of it, never seconds of the people in it
    const got = flow.media === "clip" && !call ? await allowedClip(run) : null;
    if (!alive(run)) return null;
    if (got && got.video) return Object.assign(withClip(run, got, words), { sameStep: true });
    if (flow.media === "picture" || call || (got && got.none)) {
      const pic = mayPicture(run) ? await allowedPicture(run) : null;
      if (!alive(run)) return null;
      if (pic) return Object.assign(withPicture(run, pic, words), { sameStep: true });
    }
    log(`agent ${run.tag}: the server asked to look, and nothing could go; asking from the words`);
    return Object.assign(words, { noMedia: true, sameStep: true });
  }

  // ---- the clip path ----------------------------------------------------------------

  /** A private window, by what the run was told at Alt twice or either read's
   *  title, as buildRequest marks it. */
  function inPrivate(run) {
    return run.privateWindow || frontApp.isPrivate(titleOf(run.snapshot))
      || !!(run.look && run.look.window && frontApp.isPrivate(str(run.look.window.title)));
  }

  /** A call (video.js CALLS), by the app's name or either read's title. */
  function inCall(run) {
    return isCall(appLabel(run), titleOf(run.snapshot)) || isCall("", str(run.look && run.look.window && run.look.window.title));
  }

  /** Whether this question, in this window, is about something moving
   *  (video.js): their words, the app, and the window's title, read here. */
  function clipWanted(run, text) {
    if (!canClip || !bool("desktop.agent.video", true) || inCall(run)) return false;
    const title = run.look && run.look.window ? str(run.look.window.title) : titleOf(run.snapshot);
    return wantsClip(text, { app: appLabel(run), title, players: list("desktop.agent.videoApps", PLAYERS), names: names() });
  }

  /**
   * The clip, if the person's policy and answer allow it: null when it may
   * not be recorded at all (pictures never go for this app, the card said no,
   * a private window, the screen already changed), and { video, clip } or,
   * when it was allowed but none can go, { none: "failed"|"tooBig" }: then
   * the still picture goes in its place, with the yes already given.
   *
   * NEVER A PRIVATE WINDOW. A picture of one may go while private windows are
   * on (the server's switch); a clip is seconds of whatever plays there,
   * sound and all, and that is not something a question about it should
   * take. The server refuses one too.
   */
  async function allowedClip(run) {
    if (!canClip || run.acted || !run.look || !isFrame(run.look.window && run.look.window.frame)) return null;
    if (inPrivate(run) || inCall(run)) { log(`agent ${run.tag}: ${inPrivate(run) ? "a private window" : "a call"}: no clip`); return null; }
    const policy = await picturePolicy(run);
    if (!alive(run) || policy === "never") return null;
    const pic = { frame: run.look.window.frame.slice(), picture: { region: "window" } };
    if (policy === "ask" && !(await askPermission(run, pic))) return null;
    if (!alive(run)) return null;
    return recordClip(run);
  }

  /** Records the clip: the window ringed "Watching…" and the card saying so
   *  for as long as it takes, then checked as a picture is (a type the server
   *  takes, bytes in it, under desktop.agent.videoMaxBytes, which is the
   *  server's AGENT_VIDEO_MAX_BYTES). The ring stays up, as a picture's
   *  "Looking" does, until the answer comes. */
  async function recordClip(run) {
    const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
    const o = {
      seconds: clamp(run.flow && run.flow.clipSeconds ? run.flow.clipSeconds : num("desktop.agent.videoSeconds", 6), 1, 30),
      maxSide: Math.round(clamp(num("desktop.agent.videoMaxSide", 960), 160, 3840)),
      fps: clamp(num("desktop.agent.videoFps", 4), 1, 30),
      maxBytes: Math.max(100000, num("desktop.agent.videoMaxBytes", 8000000)),
      sound: bool("desktop.agent.videoSound", true),
    };
    run.previewKey = "";
    run.tentative = true;
    tell(run, "point", run.look.window.frame.slice(), TEXT.watching, { tentative: true });
    tell(run, "badge", TEXT.watching);
    log(`agent ${run.tag}: watching for ${o.seconds} s`);
    let file = null;
    try {
      const asked = Promise.resolve().then(() => d.clip(run.look, o));
      file = await race(run, within(asked, o.seconds * 1000 + Math.max(0, num("desktop.agent.videoGraceMs", 6000)), null));
    } catch (e) {
      log(`agent ${run.tag}: clip failed: ${errText(e)}`);
      file = null;
    }
    if (!alive(run)) return null;
    // Past the cap (the recorder stops there and keeps nothing, or a file
    // that came back bigger anyway): never sent, the still picture instead.
    if (file && typeof file === "object" && (file.tooBig === true || byteSize(file.data) > o.maxBytes)) {
      log(`agent ${run.tag}: the clip is too big to send`);
      return { none: "tooBig" };
    }
    if (!file || typeof file !== "object" || !hasBytes(file.data) || !/^video\/(?:webm|mp4)\b/i.test(str(file.mime))) {
      log(`agent ${run.tag}: no clip`);
      return { none: "failed" };
    }
    const mime = /mp4/i.test(str(file.mime)) ? "video/mp4" : "video/webm";
    const seconds = typeof file.seconds === "number" && file.seconds > 0 ? file.seconds : o.seconds;
    return { video: { mime, data: file.data }, clip: { seconds, sound: o.sound && file.sound === true } };
  }

  /** The step input that sends the clip, and the card's word that it went. */
  function withClip(run, got, input) {
    tell(run, "badge", TEXT.clipSent);
    return Object.assign({}, input, { video: got.video, clip: got.clip });
  }

  // ---- the first step -------------------------------------------------------------

  /** "Where's Export?" answered here: the ring on it, "Here's Export.", and
   *  done — no request at all. False when its frame is gone. Only for those
   *  very words (resolver.js `plain`): "find flights" and "show me the
   *  orders" want the thing, not the button of that name, and are the model's. */
  function instant(run, text, m) {
    const frame = run.frames.get(m.id);
    if (!frame) return false;
    const label = squash(m.label);
    run.goal = text;
    run.mode = "show";
    tell(run, "heard", text);
    tell(run, "say", clip(`Here's ${label.replace(/[\s.…:]+$/u, "")}.`, 240), sayOpts(""));
    run.tentative = false;
    tell(run, "point", frame, clip(label, 120));
    log(`agent ${run.tag}: instant (${clip(m.id, 12)}, score ${m.score.toFixed(2)}, margin ${m.margin.toFixed(2)})`);
    finish(run, "done");
    return true;
  }

  /**
   * Step 0's input, by the three paths, cheapest first: answered here
   * (instant; null, the run is over), a picture with the question, or the
   * words — the live caption's when there are some, else the recording.
   *
   * Only the stream's final caption is the question. One it had not finished
   * (`final` false: its last words were still to come when it was stopped)
   * may be missing the end ("where is the save" of "…save as") and its
   * question mark with it, so nothing that cannot be taken back is done on
   * it: no instant answer, no picture. The recording goes instead, and is
   * heard whole; only with no recording do those words go.
   */
  async function firstInput(run, first) {
    if (first.utterance) return { utterance: first.utterance };
    const text = first.text || "";
    run.words = text;
    const audio = first.audio || null;
    const final = first.final === true;
    if (text && final && bool("desktop.agent.instant", true)) {
      const m = matchOn(text, run.snapshot);
      if (m && m.plain && instant(run, text, m)) return null;
    }
    // Something moving: a clip of it, in place of one picture. Allowed but
    // not sent (nothing recorded, or more than may go): the still picture
    // instead, without asking twice, since the question is still about what
    // is seen. Not allowed at all: the picture's own rules, below.
    // The server decides what it needs to see (serverDecides): the words go, and it asks to look.
    const local = !serverDecides();
    if (local && text && final && run.look && clipWanted(run, text)) {
      const got = await allowedClip(run);
      if (!alive(run)) return null;
      if (got && got.video) {
        run.goal = text;
        return withClip(run, got, { utterance: text });
      }
      if (got && got.none && run.look.image) {
        const pic = await allowedPicture(run);
        if (!alive(run)) return null;
        if (pic) {
          run.goal = text;
          return withPicture(run, pic, { utterance: text });
        }
      }
    }
    // Only a question with words: a recording nobody has transcribed yet
    // cannot say whether it is about a picture, and no picture goes on a guess.
    if (local && text && final && run.look && run.look.image && resolver.isVisualQuestion(text, names())) {
      const pic = await allowedPicture(run);
      if (!alive(run)) return null;
      if (pic) {
        run.goal = text;
        return withPicture(run, pic, { utterance: text });
      }
    }
    if (text && (!audio || (final && bool("desktop.agent.useStreamText", true)))) {
      run.goal = text;
      return { utterance: text };
    }
    return audio ? { audio } : null;
  }

  /** deps.page, never throwing; null for nothing. */
  async function askPage(o) {
    try {
      const p = await d.page(o);
      return p && typeof p === "object" && typeof p.text === "string" ? p : null;
    } catch (e) {
      log(`agent: page failed: ${errText(e)}`);
      return null;
    }
  }

  /**
   * Step 0's page: the tree's read begun at Alt twice, waited for a short
   * while; and when that has little and the question is about the whole
   * thing, the read a screen at a time (pageRead.js). Null when there is
   * none, or the screen must not be read.
   */
  async function firstPage(run, input) {
    if (!run.pagePromise || refusal(run.snapshot)) return null;
    let p = await race(run, within(run.pagePromise, num("desktop.agent.pageWaitMs", 1500), null));
    if (p === ABORTED || !alive(run)) return null;
    const question = input.utterance || run.goal || "";
    const thin = !p || p.text.length < num("desktop.page.minChars", 400);
    if (thin && question && needsWhole(question)) {
      const more = await race(run, within(askPage({ question, needWhole: true }), num("desktop.agent.pageScrollMs", 20000), null));
      if (more === ABORTED || !alive(run)) return null;
      if (more && (!p || more.text.length > p.text.length)) p = more;
    }
    if (!p || (!p.text && !(Array.isArray(p.outline) && p.outline.length))) return null;
    log(`agent ${run.tag}: page (${clip(squash(p.source), 10)}, ${p.text.length} chars)`);
    return p;
  }

  async function loop(run, first) {
    run.started = true;
    tell(run, "state", "thinking");
    const deadlineMs = num("desktop.agent.deadlineMs", 60000);
    run.deadline = now() + deadlineMs;
    // Checked between steps on the injected clock, and enforced by a timer
    // as well, for a stream that hangs without ever closing.
    // (Not unref'd: for a stream that hangs, it is the one thing left that
    // will wake the run. Every way a run ends clears it.)
    run.deadlineTimer = setTimeout(() => stop(run, "deadline"), deadlineMs);
    try {
      // The screen was being read, both ways, while they spoke; the first
      // step waits for it (never past each read's own timeout). A failed read
      // still asks — "what does this error mean?" can be answered from the
      // words alone. Both are checked before anything of them is used: a
      // refused window's picture is as refused as its tree.
      const got = await race(run, Promise.all([run.snapPromise, run.lookPromise]));
      if (!alive(run) || got === ABORTED) return;
      const [snap, look] = got;
      const screen = firstScreen(run, snap, look);
      if (screen.why) { refuseScreen(run, screen.why); return; }
      adopt(run, screen.screen);
      run.look = screen.look || null;
      if (look && look.ok !== true && look.error !== "off" && look.error !== "unsupported") {
        log(`agent ${run.tag}: no look (${clip(squash(look.error), 40)})`);
      }
      let input = await firstInput(run, first);
      if (!alive(run)) return;
      if (!input) { finish(run, "quiet"); return; }
      const page = await firstPage(run, input);
      if (!alive(run)) return;
      if (page) input = Object.assign({}, input, { page });
      const maxSteps = Math.max(1, num("desktop.agent.maxSteps", 8));
      // A long job may take a job's steps (startJob); everything else, a small run's.
      const limit = () => (run.job ? Math.max(maxSteps, num("desktop.agent.jobMaxSteps", 60)) : maxSteps);
      while (alive(run)) {
        if (run.step >= limit()) { stop(run, "steps"); return; }
        if (now() >= run.deadline) { stop(run, "deadline"); return; }
        const next = await step(run, input);
        if (!next || !alive(run)) return;
        input = next;
        // The same step again, with the picture it asked for.
        if (!next.sameStep) run.step++;
      }
    } catch (e) {
      log(`agent ${run.tag}: run failed: ${errText(e)}`);
      finish(run, "error", TEXT.failed);
    }
  }

  /**
   * Alt twice. Refused outright for a sensitive app, or a screen marked off
   * limits (`privateField`) — nothing is read. A private window (`privateWindow`)
   * is read and acted in like any other, and every step tells the server so,
   * which keeps nothing of it; while the server has them off (privateOk) it
   * is refused too. Otherwise the guide starts listening and the screen is
   * read at the same time, while they are still speaking: the tree, and a
   * look at the window (its text and its picture), in parallel.
   * @param {{ app?: string, privateField?: boolean, privateWindow?: boolean, sensitive?: boolean, pointer?: { x: number, y: number }, trusted?: boolean, sends?: string, thread?: boolean|"recent" }} [opts]
   *        `pointer` in the driver's units (Windows: physical pixels); `trusted`: the person asked for this
   *        task or message in so many words, so its ordinary steps are not asked about (classifyRisk); `sends`: the words the
   *        brain read as a message to send, when it did; `thread`: this is
   *        the next question of a conversation (ask.js), so the questions and answers before it go with it; "recent":
   *        asked by itself (the one key), so they go with it only while they are fresh, and never to or from a private window
   * @returns {boolean} whether a run began
   */
  function begin(opts) {
    const o = opts || {};
    if (current) cancel("restart");
    // The last answer's card, still up (still being said, or in its doneMs),
    // is this question's now: nothing of the last run puts it away.
    unscheduleHide();
    // The last answer's marks may still be up beside its card: this question
    // starts on a clean screen, refused or not.
    callGuide("clear");
    const privateOff = !!o.privateWindow && !privateOk();
    if (o.privateField || privateOff || o.sensitive) {
      const priv = !!o.privateField || privateOff;
      log(`agent: refused (${priv ? "private window" : "sensitive app"})`);
      callGuide("error", [priv ? TEXT.private : TEXT.sensitive]);
      scheduleHide();
      return false;
    }
    const p = o.pointer;
    const pointer = p && typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
    // The next turn of a conversation carries the ones before it; any other question starts a new one.
    const fresh = o.thread === "recent" && !o.privateWindow && !threadPrivate && Date.now() - threadAt <= recentMs();
    if (o.thread !== true && !fresh) { thread = []; threadPrivate = false; }
    const controller = new AbortController();
    const id = crypto.randomUUID().replace(/-/g, "");
    const run = {
      token: ++seq, id, tag: id.slice(0, 8), controller,
      aborted: new Promise((resolve) => controller.signal.addEventListener("abort", () => resolve(ABORTED), { once: true })),
      over: false, started: false, stop: "",
      app: clip(squash(o.app), 60), firstApp: "", privateWindow: !!o.privateWindow,
      snapshot: { ok: false, error: "not read yet", elements: [] }, frames: new Map(), byId: new Map(),
      mode: null, step: 0, history: [], thread: thread.slice(-threadMax()), threadKept: fresh, answer: "", goal: "", said: "", line: "", fresh: false, pageSent: false, lastHeard: "", seen: new Map(), heldBack: new Set(),
      plan: null, planDone: 0, job: null, deadline: 0, deadlineTimer: null, snapPromise: null, lookPromise: null, pagePromise: null,
      pointer, look: null, snapSeen: null, lookSeen: null, previewCache: null, previewKey: "", tentative: false,
      acted: false, pictureSent: false, permit: "", pictureFrame: null, marks: 0, says: 0,
      // Asked for in so many words (the one key's brain: a task or a message, no money, nothing deleted).
      trusted: o.trusted === true,
      // …and the words it read as a message to send, in any language (risk.js asksToSend); "" when it read none.
      sends: o.trusted === true ? clip(squash(o.sends), 1000) : "",
      // The server's flow instructions (takeFlow): the latest step's, and whether its trusted has been said.
      flow: null, flowTrust: false, stepFlow: false, stepHeard: false, mediaAsked: false,
    };
    current = run;
    callGuide("show", ["listening", { app: run.app }]);
    // Kept as they arrive, for preview(), which cannot wait for them.
    run.snapPromise = takeSnapshot().then((s) => { run.snapSeen = s; return s; });
    run.lookPromise = takeLook(run).then((l) => { run.lookSeen = l; return l; });
    // The whole page, from the tree, after the snapshot: the helper does one
    // thing at a time, and the snapshot is what the first step waits on. Not
    // read at all from a screen that must not be.
    if (typeof d.page === "function" && bool("desktop.agent.page", true)) {
      run.pagePromise = run.snapPromise.then((snap) => (alive(run) && !refusal(snap) ? askPage({ question: "", needWhole: false }) : null));
    }
    log(`agent ${run.tag}: begun`);
    return true;
  }

  /**
   * The live caption so far, while they are still speaking. A question or an
   * order that already names one thing on screen clearly puts a tentative
   * ring on it — moved when the target changes, put away when the words stop
   * naming one. Never acts, and never reads anything itself: only what the
   * reads begun at Alt twice have brought back, checked as the run's first
   * screen will be.
   */
  function preview(text) {
    const run = current;
    if (!run || run.started || run.over) return;
    if (!bool("desktop.agent.instant", true)) return;
    const screen = previewScreen(run);
    const words = clip(squash(text), 1000);
    const m = screen && words ? matchOn(words, screen.snapshot) : null;
    const frame = m && (m.intent === "show" || m.intent === "do") ? screen.frames.get(m.id) || null : null;
    const key = frame ? `${m.id}@${frame.join(",")}` : "";
    if (key === run.previewKey) return;
    run.previewKey = key;
    if (!frame) {
      if (run.tentative) { run.tentative = false; tell(run, "unpoint"); }
      return;
    }
    run.tentative = true;
    tell(run, "point", frame, clip(squash(m.label), 120), { tentative: true });
  }

  /**
   * They stopped speaking: step 0. `audio` is the recording; `opts.text` the
   * live caption's transcript of it (may be empty), `opts.final` whether that
   * is the stream's final text or only what it had so far. Resolves when the
   * run is over (nothing waits on it in main; the tests do).
   */
  function heard(audio, opts) {
    const run = current;
    if (!run || run.started) { log("agent: heard with no run waiting for it"); return Promise.resolve(); }
    const o = opts || {};
    const text = clip(squash(o.text), 1000);
    const clipIn = hasAudio(audio) ? audio : null;
    if (!clipIn && !text) { finish(run, "quiet"); return Promise.resolve(); }
    if (text) log(`agent ${run.tag}: heard with ${o.final === true ? "the final" : "a partial"} caption`);
    return loop(run, { audio: clipIn, text, final: o.final === true });
  }

  /** Esc, the card's ×, Alt twice while running — whatever the integrator
   *  wires to it. Only ever called on purpose: the key hook cannot tell this
   *  run's own synthetic keys and clicks from the person's, so "they started
   *  typing" is not a signal this file listens for. The run stops where it
   *  is, its request is aborted and the guide goes away.
   *  `opts.keep`: the guide does NOT go, the card is the caller's to keep
   *  (ask.js's thread, paused while a dictation has the microphone: the run
   *  in it stops, the card and what it already says stay). */
  function cancel(reason, opts) {
    unscheduleHide();
    const keep = !!(opts && opts.keep);
    const run = current;
    if (!run) { if (!keep) callGuide("hide"); return false; }
    run.over = true;
    current = null;
    clearTimeout(run.deadlineTimer);
    try { run.controller.abort(); } catch { /* already */ }
    log(`agent ${run.tag}: cancelled (${clip(squash(reason) || "cancel", 30)})`);
    if (!keep) callGuide("hide");
    return true;
  }

  function active() { return !!current; }

  /** Somebody else is signed in now, or nobody: what was asked and answered here was not theirs. */
  function forget() {
    if (current) cancel("signed out");
    thread = [];
    threadAt = 0;
    threadPrivate = false;
  }

  return { begin, heard, preview, cancel, active, forget };
}

// What ask.js uses: the run, and three of its pieces.
module.exports = { createAgent, safeOpenUrl, openablePage, isTaskRoute, makePost };
