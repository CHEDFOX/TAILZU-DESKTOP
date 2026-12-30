// ONE KEY, AND THE WORDS GO WHERE THEY ARE MEANT (router.js decides; this
// does it, session by session, for main.js).
//
// A dictation's words come back a stretch at a time (a pause writes what was
// said so far). Its first words decide how the rest is handled:
//
//   type   they are writing in a text box: every stretch is pasted the moment
//          it is written, exactly as dictation always was.
//   hold   the words may be for somewhere else: nothing is pasted, and when
//          the person stops, it is decided on all of it.
//
// Who says which: the server's brain (THE BRAIN, below), and router.js's word
// lists only where it cannot be asked, or was late.
//
// What a held session can become:
//   type / rewrite   pasted after all, in order (a selection's rewrite is the
//                    server's, as before)
//   ask              handed to Ask (ask.js askHeard), about the app in front
//   notesStart/Stop  meeting notes started or stopped (main.js's own)
//   bot              a bot's task: the backend's own pick of who answers
//                    (/v1/shell/route, "Ask any bot"'s), then /v1/shell/ask
//   unclear          the backend is asked who answers: a bot, or else Ask
//
// THE ONE-TAP FIX. After a route the pill says what it did and offers one
// other thing ("Typed · Ask instead", "Sent to Nudj · Type it instead").
// Choosing it undoes the first and does the other: what was typed is taken
// back with the app's own undo, a question is put away, and a bot's task or a
// notes command is held for a moment before it goes, so taking it back is
// simply not sending it.
//
// Every effect is a dependency (main.js passes its own), so the flow can be
// run in the tests with fakes:
//   d.on()                   routing is on (the one key: a Mac, Windows or Linux)
//   d.signals()              { names, askOn, notesOn, bots }
//   d.type(sid, chunks, o)   paste these, in order, the usual way → Promise. o.more: the session is still running
//   d.undo(times)            the app in front's own undo, `times` times → Promise
//   d.ask(message, o)        hand the words to Ask → true when it took them. o: { trusted, sends } (ask.js askHeard)
//   d.askCancel()            put Ask's question away
//   d.notes(start)           start (true) or stop (false) meeting notes
//   d.whichBot(message, slug)  { slug, name, confidence } or null (the backend's pick)
//   d.sendBot(message, slug) → { name, text } or null
//   d.botAnswered(reply)     say the bot's answer (a notification)
//   d.decide(input)          optional: the one key's brain (POST /v1/ask/decide) → its decision, or null
//   d.routine(goal)          optional: save a routine from what was said → { text } or null
//   d.needGrant(missing)     optional: ask for the setup card's permissions this ask needs and has not
//                            been given (["read"], ["see"]), at this turn → true once they are on
//   d.addThis                optional: "add this" (addThis.js): { slug, on(), points(words), read(o), send(words, seen, name),
//                            undo(u) }. Words that point at the screen, going to Nudj, carry what they point at: the
//                            selection, else the page in front, read as the route is decided (while it is still the screen
//                            they meant) and sent only if Nudj is the bot. Its answer's Undo is the pill's alternative.
//
// THE BRAIN (d.decide, desktop.route.decide, on unless the server turns it off): it
// says what the words were: write (typed), send, task and answer (Ask, a task or a
// message trusted as asked for), routine, notes, or a bot. In any language: no word
// list decides, nor is asked first. Not back in brainMs, down, or off, and the word
// lists decide as they always did; as they do for our own window and a sensitive
// app's words, which never go to it.
//
// WORDS STILL APPEAR AS THEY COME (look, desktop.route.brainEarly). A long dictation
// comes a stretch at a time; its first is held and the brain asked about it there
// and then, while they go on talking. "write", with a text box in front: what was
// held is pasted, every stretch after it is pasted as it comes, and the stop asks
// nothing. Anything else: held to the stop, and asked again about all of it. Nothing
// is typed on a guess and taken back afterwards: the app's own undo may land in
// another window, or after an Enter. The last three asks go with it,
// so "send it to Dev too" is understood. A private (incognito) window is asked
// about like any other, marked privateWindow so the server keeps nothing of
// it, and its asks are not among the last three either (desktop.agent.privateWindows
// off: it never goes to the brain, as a sensitive app's words do not).
//   d.pill(state, data)      the pill; d.pillRest() puts a label we left back to rest
//   d.knobs                  { num, bool, txt }
//   d.setTimeout, d.clearTimeout, d.log
"use strict";
const router = require("./router.js");

function createRouting(d) {
  const { num, bool, txt } = d.knobs;
  const later = d.setTimeout || setTimeout;
  const cancelTimer = d.clearTimeout || clearTimeout;
  const log = d.log || (() => {});
  const sessions = new Map();   // sid → { ours, field, mode, chunks, heard, typed, off?, privateWindow? }
  let offer = null;             // the route the pill is offering the alternative to
  let labelTimer = null;
  const recent = [];            // the last three asks: { said, did, to? }, for the brain's follow-ups
  let seq = 0;                  // dictations started: an answer that lands after a newer one began says nothing on the pill

  const on = () => { try { return d.on() === true; } catch { return false; } };
  const signals = () => { try { return d.signals() || {}; } catch { return {}; } };
  const input = (s, heard) => Object.assign({}, signals(), { heard, field: s.field, ours: s.ours }, s.blind ? { blind: true } : {});
  const words = (c) => String((c && (c.heard || c.text)) || "").trim();
  const heardOf = (s) => s.heard.filter(Boolean).join(" ").trim();

  function session(sid) { return sessions.get(sid) || null; }

  /** The brain decides this session: it is on, it can be asked, and nothing here is off limits. A window that could not be told may be a
   *  bank's: its words go to no model, and the lists decide. */
  function brainFor(s) {
    return !!s && s.app !== undefined && typeof d.decide === "function" && bool("desktop.route.decide", true) && !s.ours && !s.off;
  }

  /** A dictation began. Any alternative still offered is over: the next
   *  thing they said is what they meant. A bot's task or a notes command
   *  waiting out its moment goes now. */
  function start(sid, o) {
    commit();
    seq++;
    // blind: this computer cannot read a text box (Linux): the field stays unknown, whatever a read says.
    sessions.set(sid, { ours: !!(o && o.ours), blind: !!(o && o.blind), field: undefined, mode: null, chunks: [], heard: [], typed: 0, pasted: [] });
    for (const k of sessions.keys()) if (sessions.size > 16 && k !== sid) sessions.delete(k);
  }

  /** The app in front: { label, private, sensitive }. A money app never goes
   *  to the brain: its words are routed here, on the lists. Nor does a private
   *  window while the server has them off; otherwise it goes, marked so. */
  function target(sid, info) {
    const s = session(sid);
    if (!s || !info) return;
    s.app = typeof info.label === "string" ? info.label.slice(0, 80) : "";
    s.title = typeof info.title === "string" ? info.title.slice(0, 200) : "";
    if (info.private) s.privateWindow = true;
    if (info.sensitive || (info.private && !bool("desktop.agent.privateWindows", true))) s.off = true;
  }

  /** The field read answered: null (no text box), or { selection? }. */
  function field(sid, f) {
    const s = session(sid);
    if (s && !s.blind && s.field === undefined) s.field = f && typeof f === "object" ? { selection: typeof f.selection === "string" ? f.selection : "" } : null;
  }

  /** A stretch of a running session: "type" (paste it) or "hold". */
  function chunk(sid, c) {
    const s = session(sid);
    if (!on() || !s) return "type";
    if (c && c.offline) s.offline = true;
    if (c && c.heard) s.heard.push(String(c.heard));
    else if (c && c.text) s.heard.push(String(c.text));
    if (s.mode === null) {
      if (!words(c)) return "type";        // nothing said yet: nothing to decide on
      s.mode = brainFor(s) ? "hold" : router.firstLook(input(s, heardOf(s)));
      if (s.mode === "hold" && brainFor(s) && bool("desktop.route.brainEarly", true)) void look(sid, s);
    }
    if (s.mode === "hold") { s.chunks.push(c); return "hold"; }
    typed(s, c);
    return "type";
  }
  /**
   * The brain, asked about the first stretch of a session that is still running (WORDS STILL APPEAR, above). Only "write"
   * changes anything, and only where typing is plainly right: a text box in front, or one that could not be read; never over a
   * selection, where the words may be about it. No answer in time: the lists' own first look, as before.
   */
  async function look(sid, s) {
    const dec = await decided(s, heardOf(s));
    // Stopped, or thrown away, while it was asked: the stop decides on all of it.
    if (session(sid) !== s || s.mode !== "hold" || !brainFor(s)) return;
    const writes = dec ? dec.do === "write" : router.firstLook(input(s, heardOf(s))) === "type";
    if (!writes || s.field === null || (s.field && s.field.selection)) return;
    s.mode = "type";
    s.wrote = dec;
    const held = s.chunks.splice(0).filter((c) => c && c.text);
    for (const c of held) typed(s, c);
    log("route: writing, by the first stretch");
    if (held.length) void Promise.resolve(d.type(sid, held, { more: true })).catch(() => { /* the next paste is its own */ });
  }
  /** Pasted by main as it came: counted (for the undo), and kept (for typing it again). */
  function typed(s, c) {
    if (!c || !c.text) return;
    s.typed++;
    s.pasted.push({ text: c.text, join: c.join });
  }

  /**
   * The session's last stretch. "type": main pastes it as it always has and
   * shows the pill as before; "labelled": the same, but the pill shows what
   * was done (a close call) instead; "routed": this took the words, main
   * pastes nothing.
   */
  function end(sid, c, current) {
    const s = session(sid);
    if (!on() || !s) return "type";
    sessions.delete(sid);
    // Written with no internet (dictation/offline): there is no one to ask and nobody to send it to, so the words are typed,
    // whatever they say. Kept back until now, they all go in, in order.
    if (s.offline || (c && c.offline)) {
      if (s.mode !== "hold") return "type";
      void perform({ to: "type", why: "offline", close: false }, sid, s.chunks.concat(c && c.text ? [c] : []), current, s);
      return "routed";
    }
    if (c && c.heard) s.heard.push(String(c.heard));
    else if (c && c.text) s.heard.push(String(c.text));
    const all = heardOf(s);
    // One stretch, all of it at the stop: the same first look as a pause gets.
    if (s.mode === null) {
      if (!all) return "type";
      s.mode = brainFor(s) ? "hold" : router.firstLook(input(s, all));
    }
    if (s.mode === "type") {
      typed(s, c);
      if (!current || !all) return "type";
      if (s.wrote && !s.privateWindow) remember(all, s.wrote);
      // Typed as it came. Said so only when it was a close call, with the
      // other thing beside it.
      const r = s.wrote ? fromDecision(s.wrote, router.route(input(s, all)), s) : router.route(input(s, all));
      const other = s.wrote ? (r.close ? r.alt : null) : r.to === "ask" || r.to === "unclear" ? "ask" : r.to === "bot" ? "bot" : r.close ? r.alt : null;
      if (!other || (other === "ask" && !signals().askOn)) return "type";
      // Nothing typed, nothing to take back; too much, and the app's undo is not to be trusted with it.
      if (!s.typed || s.typed > Math.max(1, num("desktop.route.undoMaxPastes", 3))) return "type";
      return label({ kind: "typed", sid, route: r, alt: other, typed: s.typed, message: r.message, chunks: s.pasted }) ? "labelled" : "type";
    }
    const chunks = s.chunks.concat(c && (c.text || c.heard) ? [c] : []);
    if (brainFor(s)) void decideThen(s, sid, chunks, all, current);
    else void perform(router.route(input(s, all)), sid, chunks, current, s);
    return "routed";
  }

  // ---- the brain ----------------------------------------------------------------------

  /** The brain's decision on these words, or null when it had none in time. The same words are asked about once: a stop with nothing
   *  said since the first stretch waits for the answer already on its way (look). */
  function decided(s, all) {
    if (s.asked && s.asked.words === all) return s.asked.answer;
    const sig = signals();
    const answer = within(Promise.resolve().then(() => d.decide({
      words: all, app: s.app || undefined, title: s.title || undefined,
      field: s.field === undefined ? undefined : s.field, notesOn: !!sig.notesOn, last: recent.slice(),
      ...(s.privateWindow ? { privateWindow: true } : {}),
    })), Math.max(300, num("desktop.route.brainMs", 2500)))
      .then((dec) => (dec && typeof dec === "object" && typeof dec.do === "string" ? dec : null), (e) => {
        log("route: the brain could not say: " + ((e && e.message) || e));
        return null;
      });
    s.asked = { words: all, answer };
    return answer;
  }

  /** Ask the brain, then do what it said; the lists' own route when it cannot say in time. */
  async function decideThen(s, sid, chunks, all, current) {
    if (current) d.pill("writing");
    const dec = await decided(s, all);
    const local = router.route(input(s, all));
    const r = dec ? fromDecision(dec, local, s) : local;
    // Not remembered from a private window, here or on the server.
    if (!s.privateWindow) remember(all, dec);
    return perform(r, sid, chunks, current, s);
  }

  /** The brain's decision as a route this file knows how to do. */
  function fromDecision(dec, local, s) {
    const why = `brain:${dec.do}:${dec.by || "?"}`;
    const goal = String(dec.goal || "").trim() || local.message;
    const missing = Array.isArray(dec.missing) ? dec.missing.filter((g) => g === "read" || g === "see") : [];
    const askOn = !!signals().askOn;
    // Asked for in so many words, and nothing in it moves money or deletes.
    const trusted = (dec.do === "task" || dec.do === "send") && (dec.risk === "none" || dec.risk === "send");
    switch (dec.do) {
      case "write":
        if (s.field && s.field.selection) return Object.assign({}, local, { to: "rewrite", why });
        return { to: "type", message: local.message, alt: askOn ? "ask" : null, close: Number(dec.sure) < 0.7, why };
      case "answer": case "task": case "send":
        if (!askOn) return Object.assign({}, local, { why: why + ":no-ask" });
        return { to: "ask", message: goal, alt: "type", close: false, why, trusted, sends: trusted && dec.do === "send", missing, kind: dec.do, risk: dec.risk || "none" };
      case "routine":
        if (typeof d.routine !== "function") return Object.assign({}, local, { why: why + ":no-routines" });
        return { to: "routine", message: goal, alt: "type", close: false, why };
      case "notes":
        return { to: dec.notes === "stop" ? "notesStop" : "notesStart", message: local.message, alt: "type", close: false, why };
      case "bot": {
        // The brain may say whether the words point at the screen (dec.seen); without it, the words themselves decide (addThis.js).
        const seen = typeof dec.seen === "boolean" ? { seen: dec.seen } : {};
        if (dec.bot && dec.bot.slug) return Object.assign({ to: "bot", message: goal, slug: dec.bot.slug, named: true, botName: dec.bot.name, alt: "type", close: false, why }, seen);
        // No bot named (a reminder, a to-do, an event for the day: their bots keep X0 Bot's own calendar and to-dos): the server says which.
        return Object.assign({ to: "bot", message: goal, named: false, alt: "type", close: false, why }, seen);
      }
      default:
        return local;
    }
  }

  /** The last three asks, for the next one's follow-ups. */
  function remember(said, dec) {
    if (!dec || typeof dec.do !== "string") return;
    recent.push(Object.assign({ said: String(said).slice(0, 400), did: dec.do }, dec.to ? { to: String(dec.to).slice(0, 80) } : {}));
    while (recent.length > 3) recent.shift();
  }

  function within(p, ms) {
    let t = null;
    return Promise.race([p, new Promise((resolve) => { t = later(() => resolve(null), ms); })]).finally(() => cancelTimer(t));
  }

  // ---- doing it ---------------------------------------------------------------------

  /** Paste the held words after all. */
  function typeAll(sid, chunks, message) {
    const written = chunks.filter((c) => c && c.text);
    return d.type(sid, written.length ? written : message ? [{ text: message }] : []);
  }

  /** `current`: the session is still the one in front. One answered after the
   *  next dictation began (`quiet`) is done all the same, but the pill is that
   *  dictation's: nothing is said on it, and there is no moment to take it back.
   *  `s`: the session (its app, its selection), for "add this". */
  async function perform(r, sid, chunks, current, s) {
    const quiet = !current;
    log(`route: ${r.to} (${r.why})`);
    if (r.to === "type" || r.to === "rewrite") {
      const n = chunks.filter((c) => c && c.text).length;
      await typeAll(sid, chunks, "");
      if (r.close && r.alt && !quiet && n && n <= Math.max(1, num("desktop.route.undoMaxPastes", 3))) {
        label({ kind: "typed", sid, route: r, alt: r.alt, typed: n, message: r.message, chunks: chunks.filter((c) => c && c.text) });
      } else if (!quiet) d.pill("rest");
      return;
    }
    if (r.to === "ask") return toAsk(r, sid, chunks, quiet);
    if (r.to === "routine") return toRoutine(r, sid, chunks, quiet);
    if (r.to === "notesStart" || r.to === "notesStop") return toNotes(r, sid, chunks, quiet);
    if (r.to === "bot" || r.to === "unclear") return toBot(r, sid, chunks, quiet, s);
    await typeAll(sid, chunks, "");
    if (!quiet) d.pill("rest");
  }

  // ---- "add this" (addThis.js) -------------------------------------------------------------

  /**
   * What "this" is, as a promise, when the words point at the screen and "add this" is on; null otherwise. Read now, while the
   * screen is still the one they meant, and sent only if the bot turns out to be Nudj: read for nothing, it is dropped, never
   * sent. Never in our own window, a sensitive app or a private window: there the words go alone.
   */
  function seenFor(r, s) {
    const a = d.addThis;
    if (!a || !s || s.ours || s.off || s.privateWindow || !a.on()) return null;
    const points = typeof r.seen === "boolean" ? r.seen : a.points(r.message || "");
    if (!points) return null;
    // Started here and now, before the bot is even asked.
    try {
      return Promise.resolve(a.read({ words: r.message, selection: (s.field && s.field.selection) || "", app: s.app || "", title: s.title || "" }))
        .catch(() => null);
    } catch { return Promise.resolve(null); }
  }

  /** Nudj's answer: said (a notification; a click opens what it names), and its Undo offered on the pill while the pill is
   *  still ours (no newer dictation, no newer label). */
  function addedThis(a, at, mine, quiet) {
    try { d.botAnswered(a); } catch { /* said nothing */ }
    if (quiet || !a.undo || at !== seq || (offer !== null && offer !== mine)) return;
    label({ kind: "added", sid: null, route: {}, alt: "undo", undo: a.undo, bot: a.name, chunks: [] });
  }

  async function toAsk(r, sid, chunks, quiet) {
    // The label first: Ask's card then grows from a seed of its own instead
    // of taking the pill from under it (main.js pillAsk asks holdsPill).
    label({ kind: "asked", sid, route: r, alt: "type", message: r.message, chunks, quiet });
    const mine = offer;
    // A permission this ask needs and the setup card has not given: asked for
    // now, at the turn that needs it, and never one already given.
    if (Array.isArray(r.missing) && r.missing.length && typeof d.needGrant === "function") {
      try { await d.needGrant(r.missing, { kind: r.kind || "answer" }); } catch { /* Ask says what it cannot do itself */ }
      if (offer !== mine) return;
    }
    let took = false;
    try { took = !!(await d.ask(r.message, r.trusted ? { trusted: true, ...(r.sends ? { sends: true } : {}) } : undefined)); } catch { took = false; }
    // Refused (a bank, a private window with them off, not signed in): its card says why.
    if (!took && offer === mine && mine) { offer = null; cancelTimer(labelTimer); d.pillRest(); }
  }

  function toNotes(r, sid, chunks, quiet) {
    const start = r.to === "notesStart";
    // Held a moment, so "Type it instead" is simply not doing it.
    label({
      kind: "notes", sid, route: r, alt: "type", message: r.message, chunks, quiet,
      pending: () => d.notes(start), graceMs: num("desktop.route.notesGraceMs", 2000),
      done: start ? txt("desktop.route.notesOn", "Taking notes") : txt("desktop.route.notesOff", "Notes stopped"),
    });
  }

  function toRoutine(r, sid, chunks, quiet) {
    // Held a moment like a bot's task, so "Type it instead" is simply not saving it.
    label({
      kind: "routine", sid, route: r, alt: "type", message: r.message, chunks, quiet,
      graceMs: num("desktop.route.botGraceMs", 3500),
      pending: () => {
        // "Saved" only once it is: the label waits for the answer (found end to end: it said saved, then couldn't).
        Promise.resolve().then(() => d.routine(r.message)).then((saved) => {
          if (saved && saved.text) {
            if (bool("desktop.route.labels", true)) d.pill("routed", { label: txt("desktop.route.routineSaved", "Routine saved"), alt: "", kind: "done" });
            try { d.botAnswered({ name: txt("desktop.route.routineName", "Routines"), text: saved.text }); } catch { /* said nothing */ }
          } else d.pill("error", { label: txt("desktop.route.routineFailed", "Couldn't save that routine") });
        }, () => d.pill("error", { label: txt("desktop.route.routineFailed", "Couldn't save that routine") }));
      },
    });
  }

  async function toBot(r, sid, chunks, quiet, s) {
    // "Add this": what is on the screen, read now (seenFor), while whichever bot it is for is asked.
    const seen = seenFor(r, s);
    // Which bot: the backend's own pick ("Ask any bot"), told the one they
    // named, if they named one. Unsure, or nobody fits: Ask, then typing.
    let who = null;
    try { who = await d.whichBot(r.message, r.named && r.slug ? r.slug : undefined); } catch { who = null; }
    const sure = who && who.slug && who.slug !== "tailzu" && !(r.to === "unclear" && Number(who.confidence) < num("desktop.route.botConfidence", 0.5));
    if (!sure) {
      if (signals().askOn) return toAsk(Object.assign({}, r, { to: "ask" }), sid, chunks, quiet);
      await typeAll(sid, chunks, r.message);
      if (!quiet) d.pill("rest");
      return;
    }
    const name = who.name || who.slug;
    // Nudj, with what they pointed at: its one box first; nothing read, or the box can't say, and the words go as before.
    const toBox = seen && who.slug === d.addThis.slug ? seen : null;
    const at = seq;
    let mine = null;
    const viaShell = () => {
      Promise.resolve().then(() => d.sendBot(r.message, who.slug)).then((reply) => {
        if (reply) { try { d.botAnswered(Object.assign({ name }, reply)); } catch { /* said nothing */ } }
        else d.pill("error", { label: txt("desktop.route.botFailed", "Couldn't reach your bots") });
      }, () => d.pill("error", { label: txt("desktop.route.botFailed", "Couldn't reach your bots") }));
    };
    label({
      kind: "bot", sid, route: r, alt: "type", message: r.message, chunks, bot: name, quiet,
      graceMs: num("desktop.route.botGraceMs", 3500),
      pending: () => {
        if (!toBox) { viaShell(); return; }
        toBox.then((v) => (v ? d.addThis.send(r.message, v, name) : null)).catch(() => null).then((added) => {
          if (added) addedThis(added, at, mine, quiet);
          else viaShell();
        });
      },
      done: txt("desktop.route.sent", "Sent to {bot}", { bot: name }),
    });
    mine = offer;
  }

  // ---- the pill's label and its alternative --------------------------------------------

  function labelText(o) {
    switch (o.kind) {
      case "typed": return o.route.to === "rewrite" ? txt("desktop.route.rewrote", "Rewrote it") : txt("desktop.route.typed", "Typed");
      case "asked":
        if (o.route.kind === "task") return txt("desktop.route.doing", "On it");
        if (o.route.kind === "send") return txt("desktop.route.sending", "Sending");
        return txt("desktop.route.asked", "Asked X0");
      case "routine": return txt("desktop.route.routine", "Saving a routine");
      case "notes": return o.route.to === "notesStart" ? txt("desktop.route.notesOn", "Taking notes") : txt("desktop.route.notesOff", "Notes stopped");
      case "bot": return txt("desktop.route.sent", "Sent to {bot}", { bot: o.bot });
      case "added": return txt("desktop.route.added", "Added to {bot}", { bot: o.bot });
      case "undone": return txt("desktop.route.undone", "Taken out");
      default: return "";
    }
  }
  /** What Blip does with the label (pill/bots.js ROUTED_GESTURE): typed or rewritten, done; sent, a flip; a task, he
   *  runs; a question, he looks; notes, he listens; a routine, his little dance. */
  function gestureOf(o) {
    switch (o.kind) {
      case "typed": return "done";
      case "asked": return o.route && o.route.kind === "task" ? "work" : o.route && o.route.kind === "send" ? "send" : "look";
      case "notes": return "listen";
      case "bot": return "send";
      case "routine": return "routine";
      default: return "done";
    }
  }
  function altText(a) {
    if (a === "ask") return txt("desktop.route.altAsk", "Ask instead");
    if (a === "bot") return txt("desktop.route.altBot", "Send to a bot");
    if (a === "type") return txt("desktop.route.altType", "Type it instead");
    if (a === "undo") return txt("desktop.route.altUndo", "Undo");
    return "";
  }

  /** Show what was done, with its alternative, for a while. A pending action
   *  (a bot's task, a notes command) goes when its moment is up, or at once
   *  when the next dictation starts; until then the alternative cancels it. */
  function label(o) {
    commit();
    // Not the session in front any more: done now, said nothing.
    if (o.quiet) { go(o); return false; }
    if (!bool("desktop.route.labels", true) && !o.pending) return false;
    offer = Object.assign({ at: Date.now() }, o);
    const shown = offer;
    if (bool("desktop.route.labels", true)) d.pill("routed", { label: labelText(o), alt: altText(o.alt), kind: gestureOf(o) });
    const ms = Math.max(1000, num("desktop.route.labelMs", 5000));
    cancelTimer(labelTimer);
    if (o.pending) {
      shown.timer = later(() => {
        if (offer !== shown) return;
        go(shown);
        // Done now: the label stays a moment longer, with nothing to take back.
        if (bool("desktop.route.labels", true) && shown.done) d.pill("routed", { label: shown.done, alt: "", kind: "done" });
      }, Math.max(0, Math.min(ms, Number(o.graceMs) || 0)));
    }
    labelTimer = later(() => {
      if (offer !== shown) return;
      commit();
      offer = null;
      d.pillRest();
    }, ms);
    return true;
  }

  /** A held action, done (once). */
  function go(o) {
    if (!o || !o.pending || o.went) return;
    o.went = true;
    cancelTimer(o.timer);
    try { o.pending(); } catch (e) { log("route: " + ((e && e.message) || e)); }
  }
  /** Whatever is waiting goes now; the alternative is no longer offered. */
  function commit() {
    const o = offer;
    if (!o) return;
    offer = null;
    cancelTimer(labelTimer);
    go(o);
  }

  /** The pill's alternative was chosen: undo what was done, do the other. */
  async function alternative() {
    const o = offer;
    if (!o) return false;
    // Already gone out: there is nothing left to take back.
    if (o.pending && o.went) return false;
    offer = null;
    cancelTimer(labelTimer);
    cancelTimer(o.timer);
    log(`route: alternative to ${o.kind}: ${o.alt}`);
    d.pill("rest");
    // Added from the screen: taken out again, through the box's own Undo.
    if (o.kind === "added") {
      let ok = false;
      try { ok = !!(await d.addThis.undo(o.undo)); } catch { ok = false; }
      if (ok) label({ kind: "undone", sid: null, route: {}, chunks: [] });
      else d.pill("error", { label: txt("desktop.route.undoFailed", "Couldn't take it out") });
      return true;
    }
    if (o.kind === "typed") {
      // What was typed comes out with the app's own undo, once per paste.
      try { await d.undo(o.typed); } catch { /* the app had no undo; the other thing still happens */ }
      if (o.alt === "ask") return toAsk(Object.assign({}, o.route, { to: "ask" }), o.sid, o.chunks);
      if (o.alt === "bot") return toBot(Object.assign({}, o.route, { to: "bot" }), o.sid, o.chunks);
      return true;
    }
    if (o.kind === "asked") { try { d.askCancel(); } catch { /* already gone */ } }
    // asked, a bot's task held, a notes command held: typed instead.
    await typeAll(o.sid, o.chunks, o.message);
    return true;
  }

  /** The pill is showing our label (Ask leaves it be until it is gone). */
  function holdsPill() { return !!offer && bool("desktop.route.labels", true); }

  /** A session thrown away (✕, an error): forget it. */
  function forget(sid) { sessions.delete(sid); }

  return { start, target, field, chunk, end, alternative, holdsPill, forget };
}

/**
 * The command that takes back the last `times` pastes in the app in front,
 * with its own undo (⌘Z, Ctrl+Z): [file, args] for execFile. The same way
 * main.js pastes (System Events, SendKeys, xdotool).
 */
function undoCommand(platform, times) {
  const n = Math.max(1, Math.min(10, Math.floor(Number(times) || 1)));
  if (platform === "darwin") {
    return ["osascript", ["-e", 'tell application "System Events"', "-e", `repeat ${n} times`, "-e", 'keystroke "z" using command down',
      "-e", "delay 0.05", "-e", "end repeat", "-e", "end tell"]];
  }
  if (platform === "win32") {
    return ["powershell", ["-NoProfile", "-WindowStyle", "Hidden", "-Command",
      `Add-Type -AssemblyName System.Windows.Forms; 1..${n} | ForEach-Object { [System.Windows.Forms.SendKeys]::SendWait('^z'); Start-Sleep -Milliseconds 50 }`]];
  }
  return ["xdotool", ["key", "--clearmodifiers", "--repeat", String(n), "--delay", "50", "ctrl+z"]];
}

module.exports = { createRouting, undoCommand };
