// A TASK FROM THE PHONE: "Open Spotify on my laptop", said to Xobe, done here (TAILZU-BACKEND src/computer).
//
//   asked while this computer was on ("fresh")   it starts at once: no countdown, nothing to press
//   asked while it was off, or could not start   the card asks: Go, Later (until the next time the computer starts) or Cancel
//
// QUIETLY, unless they asked for Blip here ("show me on my laptop": the task's `blip`), who then comes out for it as he does when
// he is called. Nobody asked Ask anything here otherwise, so he does not come out and nothing is said: the answer goes to the
// chat on the phone (the app's "askQuiet"). A task that takes more than a moment shows this card, small, with what was asked and a Stop,
// so whoever is at the computer can see why it moves (desktop.tasks.working turns it off). What pays, deletes or sends is
// still asked about on the screen by Ask itself.
//
// One at a time, in the order they were asked, and never over a question somebody is asking Ask here, nor on a locked
// screen: it waits for those to end. An app from before "askQuiet" does them as Ask does its own, card and voice.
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

  let canQuiet = false;      // this app does them with nothing on the screen ("askQuiet")
  let queue = [];            // what waits, oldest first: { id, goal, fresh, blip }
  let current = null;        // the one the card asks about
  let running = null;        // the one being done: { id, goal, began, quietly }
  let withBlip = "";         // the last one Blip came out for, until he goes
  const later = new Set();   // put off until the next time the computer starts (this page's life)
  let locked = false, askUp = false, displays = [];
  let workingTimer = null, retryTimer = null, startTimer = null, shows = 0;

  const post = (path, body) => bridge.request("/v1/surface/tasks/" + path, body || {}).catch(() => null);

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
    const mine = running = { id: t.id, goal: t.goal, began: false, quietly: canQuiet && !t.blip, of: t };
    current = null;
    away();
    const r = await post("start", { id: t.id });
    if (running !== mine) return;
    if (!r || !r.ok || !r.data || !r.data.ok) { drop(t.id); return; }   // taken already (another computer), or gone
    bridge.act(mine.quietly ? "askQuiet" : "ask", t.goal);
    // The app says whether it started ("act"); one that never does is taken at its word.
    clearTimeout(startTimer);
    startTimer = setTimeout(() => { if (running === mine && !mine.began) drop(t.id); }, 15000);
  }
  function drop(id) {
    queue = queue.filter((t) => t.id !== id);
    if (running && running.id === id) { running = null; clearTimeout(workingTimer); clearTimeout(startTimer); }
    next();
  }
  /** Being done: the card, once it has taken more than a moment. */
  function working() {
    clearTimeout(workingTimer);
    const mine = running;
    if (!mine || !mine.quietly || !K.bool("desktop.tasks.working", true)) return;
    workingTimer = setTimeout(() => {
      if (running !== mine || askUp) return;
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
    if (running) { bridge.act("askStop"); return; }   // its end comes back as any other's ("quiet")
    const t = current;
    if (!t) return;
    void post("cancel", { id: t.id });
    drop(t.id);
  });

  // ---- how it goes, from the app ----------------------------------------------------------------------------------------
  /** Whether it started ({ ok, why }). */
  function began(d) {
    const t = running;
    if (!t || t.began) return;
    clearTimeout(startTimer);
    if (d.ok) {
      t.began = true;
      // With Blip out it is Ask's from here, and its "ask" event says when he has gone.
      if (!t.quietly) { withBlip = t.id; askUp = true; drop(t.id); return; }
      queue = queue.filter((x) => x.id !== t.id);
      working();
      return;
    }
    const why = String(d.why || "refused");
    void post("failed", { id: t.id, why });
    running = null;
    // In use here, or locked: it goes on by itself in a moment. Anything else is theirs to try again.
    if (why === "locked") { locked = true; t.of.told = true; return; }
    if (why === "busy" || why === "dictating") { retry(); return; }
    for (const x of queue) if (x.id === t.id) { x.fresh = false; x.why = why; }
    next();
  }
  /** The quiet run: a card of Ask's up for it here ({ needs }), or over ({ on: false, how, text }). */
  function quiet(d) {
    const t = running;
    if (!t) return;
    if (d.needs) { clearTimeout(workingTimer); away(); void post("needs", { id: t.id }); return; }
    if (d.on !== false) return;
    ended(t.id, String(d.how || ""), String(d.text || "").slice(0, 1500));
    drop(t.id);
  }
  /** The server usually knows already (it wrote the answer). What ended here and not there is told a moment later. */
  function ended(id, how, text) { setTimeout(() => { void post("ended", { id, how, text }); }, 3000); }

  // ---- what waits, from the server -------------------------------------------------------------------------------------
  async function load(path) {
    const r = await post(path);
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
    if (m.type === "hello") {
      // Only an app that runs an "ask" with words (askText) can take a task: on an older one it would only open the microphone,
      // so this card stays away there, the server does not count this computer as taking tasks, and they wait for the update.
      const can = m.app && Array.isArray(m.app.can) ? m.app.can : [];
      if (!can.includes("askText")) return;
      canQuiet = can.includes("askQuiet");
      displays = Array.isArray(m.displays) ? m.displays : [];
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
      if (!askUp && withBlip) { ended(withBlip, "closed", ""); withBlip = ""; }
      // Ask is free again: what waited for it is looked at anew, since it may no longer be of a moment ago.
      if (!askUp) { if (running) working(); else if (queue.length) void load("pending"); }
      return;
    }
    if (m.name === "act" && (m.data.name === "ask" || m.data.name === "askQuiet")) { began(m.data); return; }
    if (m.name === "quiet") quiet(m.data);
  });
})();
