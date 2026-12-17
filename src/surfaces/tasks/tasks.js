// A TASK FROM THE PHONE: "Open Spotify on my laptop", said to Xobe, done here (TAILZU-BACKEND src/computer).
//
// The card at the top right of the screen, one task at a time:
//   asked while this computer was on ("fresh")   it counts down and Ask starts it, unless Stop; Go now starts it at once
//   asked while it was off                        it asks: Go, Later (until the next time the computer starts) or Cancel
// A countdown waits while the screen is locked: nothing starts with nobody there. Ask's own rules still hold once it runs
// (anything that pays, deletes or sends still asks for a yes on the screen).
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

  let queue = [];            // tasks to show, oldest first
  let current = null;        // the one on the card: { id, goal, fresh }
  let later = new Set();     // put off until the next time the computer starts (this page's life)
  let count = 0, ticker = null, locked = false, starting = null, displays = [];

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
  function show() {
    clearInterval(ticker); ticker = null;
    current = queue.find((t) => !later.has(t.id)) || null;
    if (!current) { card.classList.remove("on"); setTimeout(() => { if (!current) { card.hidden = true; shape(); bridge.show(false); } }, 240); return; }
    card.hidden = false;
    bridge.show(true);
    requestAnimationFrame(() => { card.classList.add("on"); shape(); });
    $("goal").textContent = current.goal;
    const others = queue.filter((t) => t !== current && !later.has(t.id)).length;
    $("more").textContent = others ? (others === 1 ? K.txt("desktop.tasks.oneMore", "1 more after this") : K.txt("desktop.tasks.more", "{n} more after this", { n: others })) : "";
    if (current.fresh) {
      // Asked just now, with the computer on: it goes by itself, unless they stop it.
      count = Math.max(3, K.num("desktop.tasks.countdown", 10));
      $("go").textContent = K.txt("desktop.tasks.goNow", "Go now");
      $("later").hidden = true; $("stop").hidden = false; $("stop").textContent = K.txt("desktop.tasks.stop", "Stop");
      tick();
      ticker = setInterval(tick, 1000);
    } else {
      // Asked while the computer was off: it asks first.
      $("line").textContent = K.txt("desktop.tasks.waited", "Asked while your computer was off. Do it now?");
      $("go").textContent = K.txt("desktop.tasks.go", "Go");
      $("later").hidden = false; $("later").textContent = K.txt("desktop.tasks.later", "Later");
      $("stop").hidden = false; $("stop").textContent = K.txt("desktop.tasks.cancel", "Cancel");
    }
  }
  function tick() {
    if (!current) return;
    if (locked) { $("line").textContent = K.txt("desktop.tasks.whenBack", "Starting when you're back"); return; }
    if (count <= 0) { clearInterval(ticker); ticker = null; go(); return; }
    $("line").textContent = K.txt("desktop.tasks.startingIn", "Starting in {n}s", { n: count });
    count -= 1;
  }

  async function go() {
    const t = current;
    if (!t || starting) return;
    clearInterval(ticker); ticker = null;
    $("line").textContent = K.txt("desktop.tasks.starting", "Starting…");
    const r = await bridge.request("/v1/surface/tasks/start", { id: t.id }).catch(() => null);
    if (!r || !r.ok || !r.data || !r.data.ok) { drop(t.id); return; }   // taken already (another computer), or gone
    starting = t;
    bridge.act("ask", t.goal);
    // Ask says whether it started (the app's "act" event); a build that cannot say is taken at its word.
    setTimeout(() => { if (starting === t) { starting = null; drop(t.id); } }, 4000);
  }
  function drop(id) { queue = queue.filter((t) => t.id !== id); show(); }

  $("go").addEventListener("click", () => go());
  $("later").addEventListener("click", () => { if (current) { later.add(current.id); show(); } });
  $("stop").addEventListener("click", async () => {
    const t = current;
    if (!t) return;
    drop(t.id);
    await bridge.request("/v1/surface/tasks/cancel", { id: t.id }).catch(() => null);
  });

  // ---- what waits, from the server -------------------------------------------------------------------------------------
  async function load(path) {
    const r = await bridge.request("/v1/surface/tasks/" + path, {}).catch(() => null);
    const list = r && r.ok && r.data && Array.isArray(r.data.tasks) ? r.data.tasks : null;
    if (!list) return;
    const had = current && current.id;
    queue = list.filter((t) => t && typeof t.id === "string" && typeof t.goal === "string")
      .map((t) => ({ id: t.id, goal: t.goal.slice(0, 240), fresh: t.fresh === true }));
    // The one on the card stays on it (a countdown is not started again by a nudge about another task).
    if (!had || !queue.some((t) => t.id === had)) show();
    else { const others = queue.filter((t) => t.id !== had && !later.has(t.id)).length; $("more").textContent = others ? K.txt("desktop.tasks.more", "{n} more after this", { n: others }) : ""; }
  }

  bridge.onMessage((m) => {
    if (!m) return;
    if (m.type === "hello") {
      // Only an app that runs an "ask" with words (askText) can take a task: on an older one it would only open the microphone,
      // so this card stays away there, the server does not count this computer as taking tasks, and they wait for the update.
      const can = m.app && Array.isArray(m.app.can) ? m.app.can : [];
      if (!can.includes("askText")) return;
      displays = Array.isArray(m.displays) ? m.displays : []; fit(); load("hello"); setInterval(() => load("hello"), 120000);
      return;
    }
    if (m.type === "displays") { displays = Array.isArray(m.displays) ? m.displays : []; fit(); return; }
    if (m.type === "note" && m.data && m.data.nudge) { load("pending"); return; }
    if (m.type === "event" && m.name === "machine" && m.data) { locked = m.data.locked === true; if (!locked && current && current.fresh && !ticker) { ticker = setInterval(tick, 1000); } return; }
    if (m.type === "event" && m.name === "act" && m.data && m.data.name === "ask" && starting) {
      const t = starting;
      starting = null;
      if (m.data.ok) { drop(t.id); return; }
      // Ask would not start it here (a locked screen, a private window): it waits for the next try.
      bridge.request("/v1/surface/tasks/failed", { id: t.id, why: String(m.data.why || "refused") }).catch(() => null);
      $("line").textContent = K.txt("desktop.tasks.couldNot", "Couldn't start it here. Try Go again in a moment.");
      if (current) { current.fresh = false; $("go").textContent = K.txt("desktop.tasks.go", "Go"); $("later").hidden = false; $("stop").textContent = K.txt("desktop.tasks.cancel", "Cancel"); }
    }
  });
})();
