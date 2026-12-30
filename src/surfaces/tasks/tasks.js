// A TASK FROM THE PHONE: "Open Spotify on my laptop", said to Xobe, done here (TAILZU-BACKEND src/computer).
//
//   asked while this computer was on ("fresh")   it starts at once: no countdown, nothing to press
//   asked while it was off, or could not start   the card asks: Go, Later (until the next time the computer starts) or Cancel
//
// QUIETLY, unless they asked for Blip here ("show me on my laptop": the task's `blip`), who then comes out for it as he does when
// he is called. Nobody asked Ask anything here otherwise, so he does not come out and nothing is said: the answer goes to the
// chat on the phone. The app runs it as it runs any question ("ask" with words); it is our pages that keep it to themselves, told
// so by this one before it starts: Ask's card (agent/guide/quiet.js, which says how it ended), the relay (no "hmm"), the pill (a
// Blip at rest is left there). The server is told too, and sends no words to be said here. A task that takes more than a moment
// shows this card, small, with what was asked and a Stop, so whoever is at the computer can see why it moves
// (desktop.tasks.working turns it off). What pays, deletes or sends is still asked about on the screen by Ask itself.
//
// SEVERAL COMPUTERS ON ONE ACCOUNT: a task is for the one they picked, and only that one is given it. The server knows them apart by
// their sign-ins; this page tells it what to call this one (its name where the app says it, and what it runs), and a mark kept here, by
// which it is known for the same one when it is signed in again.
//
// One at a time, in the order they were asked, and never over a question somebody is asking Ask here, nor on a locked
// screen: it waits for those to end.
"use strict";
(function () {
  const bridge = window.tailzuSurface;
  if (!bridge) return;
  const K = window.TailzuKnobs;
  // The app's look, as Ask's card follows it (bots.app): its white, ink and type, never a look of this card's own.
  const look = () => document.documentElement.classList.toggle("bots", K.bool("bots.app", false));
  bridge.knobs().then((k) => { K.setKnobs(k); look(); }).catch(() => {});
  bridge.onKnobs((k) => { K.setKnobs(k); look(); });
  const $ = (id) => document.getElementById(id);
  const card = $("card");

  let queue = [];            // what waits, oldest first: { id, goal, fresh, blip }
  let current = null;        // the one the card asks about
  // The one being done: { id, goal, quietly, asked: Ask was given it, began: and took it, shown: its question is up there, kept: Ask's page
  // keeps it off the screen, needs: a card of Ask's is up for it, refused: why it did not start, how and text: its end, as Ask's page told it }.
  let running = null;
  let withBlip = "";         // the last one Blip came out for, until he goes
  const later = new Set();   // put off until the next time the computer starts (this page's life)
  let locked = false, askUp = false, displays = [], computer = {};
  let workingTimer = null, retryTimer = null, startTimer = null, overTimer = null, shows = 0;

  const post = (path, body) => bridge.request("/v1/surface/tasks/" + path, body || {}).catch(() => null);
  const note = (to, data) => { try { bridge.note(to, data); } catch { /* that page is not there */ } };
  /** Our other pages, told that the question about to go up is a task's (or that it is over). */
  function quiet(on) { for (const to of ["guide", "surface:relay", "pill"]) note(to, { quiet: on }); }

  // ---- where it stands -----------------------------------------------------------------------------------------------
  function fit() {
    const d = displays.find((x) => x.primary) || displays[0];
    if (!d) return;
    bridge.bounds({ x: d.work.x + d.work.width - 344 - 12, y: d.work.y + 12, width: 344, height: 240 });
  }
  function shape() {
    if (card.hidden) { try { bridge.shape([]); } catch { /* none */ } return; }
    const r = card.getBoundingClientRect();
    try { bridge.shape([{ x: r.left, y: r.top, w: r.width, h: r.height }]); } catch { /* no shapes here */ }
  }
  card.addEventListener("mouseenter", () => { try { bridge.mouse(true); } catch { /* shapes */ } });
  card.addEventListener("mouseleave", () => { try { bridge.mouse(false); } catch { /* shapes */ } });

  // ---- the card ------------------------------------------------------------------------------------------------------
  function put(goal, line, buttons) {
    $("goal").textContent = goal;
    $("line").textContent = line;
    for (const id of ["go", "later", "stop"]) { $(id).hidden = !buttons[id]; if (buttons[id]) $(id).textContent = buttons[id]; }
    const mine = ++shows;
    card.hidden = false;
    bridge.show(true);
    requestAnimationFrame(() => { if (mine === shows) card.classList.add("on"); shape(); });
  }
  function away() {
    const mine = ++shows;
    card.classList.remove("on");
    setTimeout(() => { if (mine === shows) { card.hidden = true; shape(); bridge.show(false); } }, 240);
  }
  function more() {
    const n = running ? 0 : queue.filter((t) => t !== current && !later.has(t.id)).length;
    $("more").textContent = !n ? "" : n === 1 ? K.txt("desktop.tasks.oneMore", "1 more after this") : K.txt("desktop.tasks.more", "{n} more after this", { n });
  }

  // ---- what happens next -----------------------------------------------------------------------------------------------
  /** The next task: started, if it was asked just now; asked about, if it was not. */
  function next() {
    if (running) return;
    const fresh = queue.find((t) => t.fresh && !later.has(t.id));
    // (Held back while the screen is locked or Ask is in use here; whatever ends that comes back to this.)
    if (fresh && !locked && !askUp) { void start(fresh); return; }
    // Asked while it is locked: the phone is told once that it waits for them.
    if (fresh && locked && !fresh.told) { fresh.told = true; void post("failed", { id: fresh.id, why: "locked" }); }
    current = queue.find((t) => !t.fresh && !later.has(t.id)) || null;
    if (!current) { away(); return; }
    put(current.goal, current.why ? K.txt("desktop.tasks.couldNot", "Couldn't start it here. Try Go again in a moment.") : K.txt("desktop.tasks.waited", "Asked earlier. Do it now?"),
      { go: K.txt("desktop.tasks.go", "Go"), later: K.txt("desktop.tasks.later", "Later"), stop: K.txt("desktop.tasks.cancel", "Cancel") });
    more();
  }
  async function start(t) {
    const mine = running = { id: t.id, goal: t.goal, quietly: !t.blip, asked: false, began: false, shown: false, kept: false, needs: false, refused: "", how: "", text: "", of: t };
    current = null;
    away();
    const r = await post("start", { id: t.id, quiet: mine.quietly });
    if (running !== mine) return;
    if (!r || !r.ok || !r.data || !r.data.ok) { drop(t.id); return; }   // taken already (another computer), or gone
    // Somebody has begun a question here meanwhile: theirs goes first.
    if (askUp) { mine.refused = "busy"; refused(mine); return; }
    if (mine.quietly) quiet(true);
    mine.asked = true;
    bridge.act("ask", t.goal);
    // The app says whether it started ("act"); one that never does is taken at its word.
    clearTimeout(startTimer);
    startTimer = setTimeout(() => { if (running === mine && !mine.began) { if (mine.quietly) quiet(false); drop(t.id); } }, 15000);
  }
  function drop(id) {
    queue = queue.filter((t) => t.id !== id);
    if (running && running.id === id) { running = null; clearTimeout(workingTimer); clearTimeout(startTimer); clearTimeout(overTimer); }
    next();
  }
  /** Being done: the card, once it has taken more than a moment. (Ask's page from before it kept anything back has him out, and its own way to stop.) */
  function working() {
    clearTimeout(workingTimer);
    const mine = running;
    if (!mine || !mine.quietly || !K.bool("desktop.tasks.working", true)) return;
    workingTimer = setTimeout(() => {
      if (running !== mine || mine.needs || !mine.kept) return;
      put(mine.goal, K.txt("desktop.tasks.workingLine", "Working on it"), { stop: K.txt("desktop.tasks.stop", "Stop") });
      more();
    }, Math.max(0, K.num("desktop.tasks.workingAfterMs", 1500)));
  }
  /** Asked again of the server in a while: what is still fresh starts then, what is not is asked about. */
  function retry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { void load("pending"); }, Math.max(1000, K.num("desktop.tasks.retryMs", 4000)));
  }

  $("go").addEventListener("click", () => { if (current && !running) void start(current); });
  $("later").addEventListener("click", () => { if (current) { later.add(current.id); next(); } });
  $("stop").addEventListener("click", () => {
    if (running) { note("guide", { stop: true }); return; }   // its end comes back as any other's
    const t = current;
    if (!t) return;
    void post("cancel", { id: t.id });
    drop(t.id);
  });

  // ---- how it goes, from the app ----------------------------------------------------------------------------------------
  /** Whether it started ({ ok, why }). */
  function began(d) {
    const t = running;
    if (!t || t.began || t.refused) return;
    clearTimeout(startTimer);
    if (d.ok) {
      t.began = true;
      // With Blip out it is Ask's from here, and its "ask" event says when he has gone.
      if (!t.quietly) { withBlip = t.id; askUp = true; drop(t.id); return; }
      queue = queue.filter((x) => x.id !== t.id);
      working();
      return;
    }
    t.refused = String(d.why || "refused");
    // Refused by Ask itself (a private window in front, a bank), it says why on a card of its own, which its page keeps back and tells us.
    if (t.quietly && t.refused === "refused") { over(1500); return; }
    refused(t);
  }
  function refused(t) {
    const why = t.refused;
    if (t.quietly) quiet(false);
    void post("failed", { id: t.id, why, text: t.text });
    running = null;
    clearTimeout(overTimer);
    // In use here, or locked: it goes on by itself in a moment. Anything else is theirs to try again.
    if (why === "locked") { locked = true; t.of.told = true; return; }
    if (why === "busy" || why === "dictating") { retry(); return; }
    for (const x of queue) if (x.id === t.id) { x.fresh = false; x.why = why; }
    next();
  }
  /** What Ask's page says of the quiet one: it is kept off the screen ({ kept }), a card is up for it ({ needs }), it is over ({ ended: { how, text } }). */
  function told(d) {
    const t = running;
    if (!t || !t.asked || !t.quietly) return;
    if (d.kept) { t.kept = true; return; }
    if (d.needs) { t.needs = true; clearTimeout(workingTimer); away(); void post("needs", { id: t.id }); return; }
    if (!d.ended || typeof d.ended !== "object") return;
    t.how = String(d.ended.how || ""); t.text = String(d.ended.text || "").slice(0, 1500);
    // The question is on its way off the screen; the next one waits until it is.
    if (askUp) over(3000); else done(t);
  }
  /** Its question is gone (or never came up): what its page has to say of it comes within `ms`, or it never will. */
  function over(ms) {
    const t = running;
    clearTimeout(overTimer);
    overTimer = setTimeout(() => { if (running === t) done(t); }, ms);
  }
  function done(t) {
    if (t.refused) { refused(t); return; }
    quiet(false);
    ended(t.id, t.how || "closed", t.text);
    drop(t.id);
  }
  /** The server usually knows already (it wrote the answer). What ended here and not there is told a moment later. */
  function ended(id, how, text) { setTimeout(() => { void post("ended", { id, how, text }); }, 3000); }

  // ---- what waits, from the server -------------------------------------------------------------------------------------
  /** What to call this computer: an app from before it said its name leaves the server to go by what it runs. */
  function named(app) {
    const runs = navigator.userAgent;
    const os = /Mac OS X/.test(runs) ? "mac" : /Windows/.test(runs) ? "windows" : /Linux/.test(runs) ? "linux" : "";
    let machine = "";
    try { machine = localStorage.getItem("tasks.machine") || crypto.randomUUID(); localStorage.setItem("tasks.machine", machine); } catch { machine = ""; /* nothing is kept here: its sign-in alone, then */ }
    return { name: typeof app.computer === "string" ? app.computer.slice(0, 64) : "", os, machine };
  }
  async function load(path) {
    const r = await post(path, { computer });
    const list = r && r.ok && r.data && Array.isArray(r.data.tasks) ? r.data.tasks : null;
    if (!list) return;
    const had = new Map(queue.map((t) => [t.id, t]));
    queue = list.filter((t) => t && typeof t.id === "string" && typeof t.goal === "string" && !(running && running.id === t.id))
      .map((t) => { const was = had.get(t.id); return { id: t.id, goal: t.goal.slice(0, 240), fresh: t.fresh === true && !(was && was.why), blip: t.blip === true, why: was ? was.why : "", told: !!was && was.told }; });
    // The card that is asking stays as it is; a new one asked meanwhile starts beside it.
    const asking = current && queue.find((t) => t.id === current.id);
    if (asking && !queue.some((t) => t.fresh)) { current = asking; more(); return; }
    next();
  }

  bridge.onMessage((m) => {
    if (!m) return;
    if (m.type === "note" && m.from === "guide") { if (m.data) told(m.data); return; }
    if (m.type === "hello") {
      // Only an app that runs an "ask" with words (askText) can take a task: on an older one it would only open the microphone,
      // so this card stays away there, the server does not count this computer as taking tasks, and they wait for the update.
      const can = m.app && Array.isArray(m.app.can) ? m.app.can : [];
      if (!can.includes("askText")) return;
      displays = Array.isArray(m.displays) ? m.displays : [];
      computer = named(m.app);
      fit();
      void load("hello");
      // (And an unlock nobody told of is found out here: the app itself never starts one on a locked screen.)
      setInterval(() => { locked = false; void load("hello"); }, 120000);
      return;
    }
    if (m.type === "displays") { displays = Array.isArray(m.displays) ? m.displays : []; fit(); return; }
    if (m.type === "note" && m.data && m.data.nudge) { void load("pending"); return; }
    if (m.type !== "event" || !m.data) return;
    if (m.name === "machine") {
      locked = m.data.locked === true;
      // Back at it: what was asked a moment ago starts, what has waited longer asks first (the server says which it is).
      if (!locked) void load("pending");
      return;
    }
    if (m.name === "ask" && typeof m.data.shown === "boolean") {
      askUp = m.data.shown;
      const t = running;
      if (t && t.asked && t.quietly) {
        // Its own question. Up: told again, for a page made only now, for it. Gone: over, once its page has said how.
        if (askUp && !t.shown) { t.shown = true; note("guide", { quiet: true, up: true }); }
        else if (!askUp && t.shown) { if (t.how) done(t); else over(700); }
        return;
      }
      if (!askUp && withBlip) { ended(withBlip, "closed", ""); withBlip = ""; }
      // Ask is free again: what waited for it is looked at anew, since it may no longer be of a moment ago.
      if (!askUp && !running && queue.length) void load("pending");
      return;
    }
    if (m.name === "act" && m.data.name === "ask" && m.data.from === "surface:tasks") began(m.data);
  });
})();
