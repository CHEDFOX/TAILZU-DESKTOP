// The canvas, the frame loop that draws everything on it, and the voice's row
// of dots.
"use strict";

// ---- the canvas ------------------------------------------------------------
function resize() {
  dpr = window.devicePixelRatio || 1;
  W = window.innerWidth; H = window.innerHeight;
  fx.width = Math.round(W * dpr); fx.height = Math.round(H * dpr);
  fx.style.width = W + "px"; fx.style.height = H + "px";
  const ww = wave.clientWidth || 312, wh = wave.clientHeight || 30;
  wave.width = Math.round(ww * dpr); wave.height = Math.round(wh * dpr);
  capCard();
  place(true);
  wake();
}
window.addEventListener("resize", resize);

// ---- the voice: bars that follow it ------------------------------------------
// THE CARD HEARS YOU, and shows it the way the pill does: a row of rounded bars, the voice's low end in the middle and
// its higher bands mirrored outwards, each jumping with that band (the recorder's bands, ask.js level) and falling back
// a little slower. While nobody speaks they are small dots, breathing; while it thinks they lie still and a light runs
// along them. The old row of dots wobbled the same whether anyone spoke or not, so it never looked like it was
// listening. Every size is a knob (desktop.guide.wave*).
const WAVE = { h: new Float32Array(64), bands: new Float32Array(32), nb: 0, at: -1e9, last: 0 };
/** What ask.js sends with each level: the bands when it has them, else the one level spread across them. */
function waveHeard(m, t) {
  const b = Array.isArray(m && m.bands) ? m.bands : null;
  if (b && b.length) {
    WAVE.nb = Math.min(WAVE.bands.length, b.length);
    for (let i = 0; i < WAVE.nb; i++) WAVE.bands[i] = clamp(Number(b[i]) || 0);
  } else {
    // An older main process: one level for all of them, a little less in the higher bands, as a voice has it.
    const v = clamp(Number(m && m.v) || 0);
    WAVE.nb = 12;
    for (let i = 0; i < 12; i++) WAVE.bands[i] = v * (1 - i * .045);
  }
  WAVE.at = t;
}
function drawWave(t) {
  if (S.state !== "listening" && S.state !== "thinking") return;
  const ww = wave.width / dpr, wh = wave.height / dpr;
  wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  wctx.clearRect(0, 0, ww, wh);
  const dt = clamp(t - (WAVE.last || t), 0, .1);
  WAVE.last = t;
  const bots = BOTS();
  const barW = Math.max(2, K.num("desktop.guide.waveBarW", 3)), gap = Math.max(1, K.num("desktop.guide.waveGap", 3));
  const n = Math.max(7, Math.min(WAVE.h.length, Math.round(K.num("desktop.guide.waveBars", 31)) | 1, Math.floor((ww + gap) / (barW + gap)) | 1));
  const maxH = Math.max(barW + 2, Math.min(wh - 2, K.num("desktop.guide.waveMaxH", 26)));
  const mid = (n - 1) / 2, x0 = (ww - (n * barW + (n - 1) * gap)) / 2, cy = wh / 2;
  // Nothing heard for a quarter of a second is silence (the recorder sends silence once, then nothing).
  const talking = S.state === "listening" && t - WAVE.at < .25;
  if (!talking) for (let i = 0; i < WAVE.nb; i++) WAVE.bands[i] *= Math.exp(-dt * 10);
  const nb = Math.max(1, WAVE.nb);
  for (let i = 0; i < n; i++) {
    const dd = Math.abs(i - mid);
    // Low in the middle, high outwards; a slight unevenness between neighbours, so a steady tone is not a block.
    const band = WAVE.bands[Math.min(nb - 1, Math.round(dd / (mid + 1) * nb))] * (1 - .1 * ((i * 7) % 3) / 2);
    const env = .55 + .45 * Math.cos(Math.PI * dd / (mid + 1));
    let target = barW, alpha;
    if (S.state === "listening") {
      const breath = reduced ? 0 : .5 + .5 * Math.sin(t * 3 - dd * .55);
      target = barW + (maxH - barW) * clamp(band * env * 1.35) + (talking ? 0 : breath * 2.5);
      alpha = talking ? .55 + .45 * env : .35 + .25 * env;
    } else {
      // Thinking: still dots, a light running along them.
      const head = ((t * .9) % 1.4) * n - n * .2;
      const glow = Math.exp(-Math.pow((i - head) / 2.4, 2));
      target = barW + glow * 2;
      alpha = .2 + .7 * glow;
    }
    // Up fast, down slower: a syllable is seen at once and does not flicker away.
    const k = target > WAVE.h[i] ? 32 : 12;
    WAVE.h[i] += (target - WAVE.h[i]) * (reduced ? 1 : 1 - Math.exp(-dt * k));
    const h = Math.max(barW, WAVE.h[i]);
    wctx.globalAlpha = alpha;
    wctx.fillStyle = S.state === "listening" ? (bots ? "#A9573A" : "#E8A23C") : (bots ? "#0a0a0a" : "#F3E2C6");
    wctx.beginPath();
    roundRect(wctx, x0 + i * (barW + gap), cy - h / 2, barW, h, barW / 2);
    wctx.fill();
  }
  wctx.globalAlpha = 1;
}

// ---- Blip, peeking from somewhere new -----------------------------------------
// HE DOES NOT SIT IN ONE PLACE. Every so often, at no set time, he goes somewhere else along the card's top edge, one
// of two ways: he sinks until only his antenna shows and it glides along behind the edge like a periscope, or he ducks
// out of sight altogether and is gone a moment. And he comes up again one of three ways: sneaking (his eye over the edge
// first, a look one way and the other, then the rest of him), with a pop and a hop, or plainly. While he is up and
// nothing else has his attention, his eye follows the pointer when it comes near the card.
// Pointing at what the answer is about, or watching a button the card waits on, he goes back to where that is useful
// and stays; reduced motion, he stays put. Knobs: desktop.guide.roam (on), roamMinS / roamMaxS (how long he stays).
const ROAM = { f: 0, from: 0, to: 0, phase: "up", at: 0, next: 0, dur: 0, entry: "plain", card: null, placed: false, home: false };
const rnd = (a, b) => a + Math.random() * (b - a);
const easeInOut = (k) => (k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
function blipH() { return Math.max(24, K.num("desktop.guide.blipHeight", 84)); }
/**
 * BLIP GROWS WHEN HE IS WANTED (the card's own window only). Over the pill with the card closed, Blip is all there is to see,
 * and a listening, a thinking and a speaking Blip of the same size read as the same Blip. So he grows when he is called, and
 * stays grown while he listens (desktop.guide.growListening), works it out (growThinking) and answers out loud
 * (growSpeaking); muted, paused, or with the answer said, he settles back. Eased, never a jump; reduced motion: at once.
 */
// HE GROWS WHILE HE IS WITH YOU (the card's own window): called up he is a little bigger than at rest, bigger still while he
// listens, and in between while he answers or works it out, so each part of a conversation looks like itself even with the
// card closed. On a spring, so being called is a small pop rather than a slide.
/** The whole of him is up in the card's own window (body.js, loaded after this file: a frame can come first). */
function bodyUp() { return typeof bodyOn === "function" && bodyOn() && BODY.out; }
let GROW = 1, GROW_V = 0;
function growTarget() {
  if (!CARD_LAYER || !S.shown) return 1;
  if (typeof blipSpeaking !== "undefined" && blipSpeaking) return K.num("desktop.guide.growSpeaking", 2);
  if (S.state === "listening") return K.num("desktop.guide.growListening", 2.2);
  if (S.state === "thinking" || S.state === "doing") return K.num("desktop.guide.growThinking", 1.9);
  return K.num("desktop.guide.growCalled", 1.9);
}
function stepGrow(dt) {
  const to = Math.max(.6, Math.min(2.2, growTarget()));
  if (reduced || !dt) { GROW = reduced ? to : GROW; GROW_V = 0; }
  else {
    // Damped a little under critical: about a twentieth past the new size, then back.
    // (In steps of a 60th at most: a slow frame would throw the spring.)
    for (let n = Math.ceil(dt * 60), h = dt / n, i = 0; i < n; i++) { GROW_V += ((to - GROW) * 150 - GROW_V * 17) * h; GROW += GROW_V * h; }
    if (Math.abs(GROW - to) < .003 && Math.abs(GROW_V) < .02) { GROW = to; GROW_V = 0; }
  }
  const h = companionBlipH();
  if (h !== blip.__h) { blip.__h = h; blip.size(h); }
}
/**
 * HE DOES THINGS WHILE HE IS WITH YOU (the card's own window): every few seconds one of blip.js ACTS, picked by what is
 * going on (desktop.guide.acts<State>, acts joined by +), never the same one twice running. Not while he points at
 * something or a card asks before it acts, not with motion reduced; desktop.guide.acts off stops them.
 */
const ACT = { next: 0, last: "" };
const ACTS_FOR = {
  listening: "lean+twirl+flutter+doubletake",
  thinking: "periscope+eyeroll+wobble+shiver+twirl",
  speaking: "boing+wobble+wave+doubletake",
  waiting: "duck+periscope+eyeroll+wave+boing+flutter",
};
function stepActs(t) {
  const can = CARD_LAYER && !reduced && S.shown && typeof blip.act === "function" && K.bool("desktop.guide.acts", true)
    && !(S.ring && !S.ring.tentative) && S.state !== "confirm" && S.state !== "permission" && S.state !== "error";
  if (!can) { ACT.next = 0; return; }
  if (!ACT.next) { ACT.next = t + K.num("desktop.guide.actFirstS", 1.4); return; }
  if (t < ACT.next || (blip.acting && blip.acting())) return;
  const kind = typeof blipSpeaking !== "undefined" && blipSpeaking ? "speaking"
    : S.state === "listening" ? "listening" : S.state === "thinking" || S.state === "doing" ? "thinking" : "waiting";
  const key = "desktop.guide.acts" + kind[0].toUpperCase() + kind.slice(1);
  // With the card open, nothing that takes his head up into it (it hangs just above his antenna).
  const tall = card.classList.contains("on") ? String(K.str("desktop.guide.actsTall", "periscope")).split(/[+,\s]+/) : [];
  const pool = String(K.str(key, ACTS_FOR[kind])).split(/[+,\s]+/).filter((n) => n && n !== ACT.last && !tall.includes(n));
  if (pool.length) { const n = pool[Math.floor(Math.random() * pool.length)]; if (blip.act(n)) ACT.last = n; }
  const lo = K.num("desktop.guide.actEveryS", 2.8), hi = Math.max(lo, K.num("desktop.guide.actEveryMaxS", 5.5));
  ACT.next = t + lo + Math.random() * (hi - lo);
}
/** His height now: in the card's own window, grown as he is (GROW); anywhere else, the knob's. */
function companionBlipH() { return CARD_LAYER ? Math.round(blipH() * GROW) : blipH(); }
/** Where he would be if he never roamed: on the left of the top edge, or on the right when the ring he points at is. */
function roamHomeF(rc) {
  const right = S.ring && !S.ring.tentative && (S.ring.frame[0] + S.ring.frame[2] / 2) > rc.left + rc.width * .62;
  return right ? 1 : 0;
}
/** Whether he may roam now: a card up and landed, nothing of his to point at or watch. */
function roamFree() {
  if (reduced || !K.bool("desktop.guide.roam", true) || !S.shown || !LIFE.landed) return false;
  if (S.ring && !S.ring.tentative) return false;
  return S.state === "listening" || S.state === "thinking" || S.state === "showing" || S.state === "doing" || S.state === "done" || S.state === "muted" || S.state === "paused";
}
/** Somewhere along the top edge he can be seen to have moved to: at least a third of it away. */
function roamPick(f) {
  for (let i = 0; i < 8; i++) { const g = Math.random(); if (Math.abs(g - f) > .34) return g; }
  return f > .5 ? .05 : .95;
}
/** The point on the top edge he stands at: `f` of the way along it, clear of the corners. */
function roamPlace(rc) {
  const m = Math.max(34, blipH() * .48);
  return { x: Math.round(rc.left + m + (rc.width - 2 * m) * clamp(ROAM.f)), y: rc.top };
}
/** How he is drawn this frame: how high he may rise, a hop, a tilt (blip.js tweak). */
function roamTweak(t) {
  const e = t - ROAM.at;
  switch (ROAM.phase) {
    case "sink": case "travel": return { rise: .3, tilt: Math.sin(t * 9) * .06 };   // the periscope: his antenna, gliding
    case "duck": case "away": return { rise: 0 };
    case "rise":
      // Just his eye over the edge, his hands holding it, a look one way and the other; then the rest of him.
      if (ROAM.entry === "sneak") return e < .85 ? { rise: .8, tilt: e < .45 ? -.1 : .1 } : { tilt: 0 };
      if (ROAM.entry === "pop") return { hop: e < .32 ? .9 : 0 };
      return {};
    default: return {};
  }
}
/** Where his eye goes while he sneaks up: one way, then the other. */
function roamSneakLook(t, sp) {
  if (ROAM.phase !== "rise" || ROAM.entry !== "sneak") return null;
  const e = t - ROAM.at;
  return e < .85 ? [sp.x + (e < .45 ? -220 : 220), sp.y - 30] : null;
}
function roamStep(t, rc) {
  // A new card: he has not come up anywhere on it yet.
  if (ROAM.card !== S.cardSeq) { ROAM.card = S.cardSeq; ROAM.phase = "up"; ROAM.placed = false; ROAM.f = roamHomeF(rc); ROAM.home = true; }
  const free = roamFree();
  const lo = Math.max(1, K.num("desktop.guide.roamMinS", 3.5)), hi = Math.max(lo, K.num("desktop.guide.roamMaxS", 8.5));
  // The card has landed and he is about to come up for the first time on it: somewhere of his own choosing.
  if (free && !ROAM.placed && !blip.shown()) {
    ROAM.placed = true; ROAM.f = Math.random(); ROAM.home = false;
    ROAM.phase = "rise"; ROAM.at = t; ROAM.entry = Math.random() < .5 ? "sneak" : "pop";
  }
  const e = t - ROAM.at;
  // Something to point at or watch: back home, ducking there if he is elsewhere, and he stays.
  if (!free && !ROAM.home && (ROAM.phase === "up" || ROAM.phase === "rise")) {
    ROAM.from = ROAM.f; ROAM.to = roamHomeF(rc); ROAM.home = true; ROAM.phase = "duck"; ROAM.at = t; ROAM.entry = "plain";
    return;
  }
  if (!free && ROAM.home && ROAM.phase === "up") { ROAM.f = roamHomeF(rc); ROAM.next = t + rnd(lo, hi); return; }
  switch (ROAM.phase) {
    case "up":
      if (free && t >= ROAM.next) {
        ROAM.from = ROAM.f; ROAM.to = roamPick(ROAM.f); ROAM.home = false; ROAM.at = t;
        // The periscope more often than not; a duck out of sight the rest.
        ROAM.phase = Math.random() < .6 ? "sink" : "duck";
      }
      return;
    case "sink":
      // Down to his antenna before he moves: never seen sliding along with his face up.
      if (e > .28) { ROAM.phase = "travel"; ROAM.at = t; ROAM.dur = .45 + .7 * Math.abs(ROAM.to - ROAM.from); }
      return;
    case "travel": {
      const k = clamp(e / ROAM.dur);
      ROAM.f = ROAM.from + (ROAM.to - ROAM.from) * easeInOut(k);
      if (k >= 1) roamUp(t);
      return;
    }
    case "duck":
      if (!blip.shown() || e > .55) { ROAM.f = ROAM.to; ROAM.phase = "away"; ROAM.at = t; ROAM.dur = ROAM.home ? .05 : rnd(.3, 1.4); }
      return;
    case "away":
      if (e >= ROAM.dur) roamUp(t);
      return;
    case "rise":
      if (e > (ROAM.entry === "sneak" ? 1.2 : .5)) { ROAM.phase = "up"; ROAM.at = t; }
      return;
    default: ROAM.phase = "up";
  }
  function roamUp(now) {
    ROAM.phase = "rise"; ROAM.at = now;
    const r = Math.random();
    ROAM.entry = ROAM.home ? "plain" : r < .38 ? "sneak" : r < .76 ? "pop" : "plain";
    // One time in six he is only up for a second before he is off again.
    ROAM.next = now + (ROAM.entry === "sneak" ? 1.2 : .5) + (Math.random() < 1 / 6 ? rnd(.7, 1.3) : rnd(lo, hi));
    if (ROAM.entry === "pop" && typeof blip.nod === "function") blip.nod();
  }
}
/** The pointer, when it is near the card, for his eye to follow; null when it is not. */
function pointerNear(rc) {
  if (typeof PTR === "undefined" || PTR.x < 0) return null;
  const dx = Math.max(rc.left - PTR.x, 0, PTR.x - rc.right), dy = Math.max(rc.top - PTR.y, 0, PTR.y - rc.bottom);
  return Math.hypot(dx, dy) < K.num("desktop.guide.eyeFollowPx", 260) ? [PTR.x, PTR.y] : null;
}

// ---- the frame --------------------------------------------------------------
let raf = 0;
let demoFrame = null;   // the review page's mock pill, drawn on the same clock
function frame() {
  raf = 0;
  const ms = now(), t = ms / 1000;
  const dt = clamp(t - S.lastFrame, 0, .1);
  S.lastFrame = t;
  S.level += (S.levelTo - S.level) * (1 - Math.exp(-dt * 14));
  S.lineMix += ((S.state === "listening" ? 1 : 0) - S.lineMix) * (reduced ? 1 : 1 - Math.exp(-dt * 10));
  // Under ?capture nothing waits for the page to lay itself out: the
  // card's height is read on the frame it changes.
  if (CAPTURE && S.shown && S.box && inner.offsetHeight !== S.box.h) place(false);
  moveCard(dt);
  const o = lifeAt(ms);
  if (!S.shown && o.over && card.classList.contains("on")) gone();
  paintCard(o);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  // Peeking over a text box: Blip and nothing else.
  const peeking = drawPeek(ms, t, dt);
  // The marks layer draws what is on the screen (the pen, the rings) and the peek; the card layer the card, Blip and his
  // antenna. No layer: all of it, as one window always did.
  // A lesson's board (board.js) under the marks drawn on it.
  const boardMoving = !peeking && !CARD_LAYER && typeof drawBoard === "function" ? drawBoard(ms) : false;
  if (!peeking && !CARD_LAYER) drawMarks(ms);
  const rc = !peeking && !MARKS_LAYER && card.classList.contains("on") ? visible(o) : null;
  if (!peeking && !LAYER) drawTether(t, o);
  if (rc) drawRim(o, rc);
  if (!peeking && !CARD_LAYER) { drawRing(t); drawPins(ms); }
  if (rc && !CARD_LAYER) roamStep(t, rc);
  if (CARD_LAYER) { stepGrow(dt); if (!bodyUp()) stepActs(t); }
  blip.pose(poseFor());
  // Where he stands: on the card's top edge (roaming along it), or, in the card's own window, over the pill at its foot,
  // the whole time a question is up, card or no card, holding the card up on his antenna when it is there.
  const companion = CARD_LAYER && (S.shown || blip.shown() || bodyUp());
  if (CARD_LAYER && typeof blip.antenna === "function") {
    blip.antenna({ len: K.num("desktop.guide.antennaLen", 1.35), reach: rc && S.cur ? [attachX(S.cur), S.cur.y + S.cur.h - K.num("desktop.guide.antennaPlugIn", 10)] : null, k: rc ? o.tether : 0 });
  }
  if (rc || companion) {
    const sp = companion ? companionSpot() : roamPlace(rc);
    // LISTENING: sound coming in to his antenna (once he is up), the antenna glowing with the voice, his head leaning in,
    // and a small nod, "uh-huh", each time they pause after saying something.
    const listening = S.state === "listening" && ROAM.phase === "up";
    const lean = listening && !reduced ? { tilt: -0.12 + 0.05 * Math.sin(t * 2.2) } : {};
    // How he listens: desktop.guide.listenStyle, any of glow, waves, ripple, spring, eye and mouth joined by + (blip.js tweak).
    // glow+spring: his antenna lights up and springs with their syllables. The eye's ring and the ripple through his head read
    // as a hole in him at his size, so they are off unless the server asks for them.
    const styles = listening ? String(K.str("desktop.guide.listenStyle", "glow+spring")).toLowerCase().split(/[+,\s]+/) : [];
    const how = {};
    for (const k of ["glow", "waves", "ripple", "spring", "eye", "mouth"]) if (styles.includes(k)) how[k] = 1;
    // Standing with you in the card's own window, his neck stretched up (desktop.guide.standNeck; 1 is the neck he was
    // drawn with): taller, and more of him to see than a head over an edge.
    const stand = companion && S.shown ? { neck: K.num("desktop.guide.standNeck", .9) } : {};
    if (typeof blip.tweak === "function") blip.tweak(Object.assign(lean, stand, companion ? {} : roamTweak(t), how));
    // Speaking, his mouth follows his own voice (speech.js speechLevel), unless the server turns it off.
    if (typeof blip.talk === "function") blip.talk(K.bool("desktop.guide.talkMouth", true) ? speechLevel() : -1);
    if (typeof blip.talkStyle === "function") blip.talkStyle(K.str("desktop.guide.talkStyle", "pixels"));
    // The voice as it comes, not smoothed: his syllables are its jumps.
    if (typeof blip.level === "function") blip.level(S.state === "listening" ? S.levelTo : 0);
    if (listening) {
      if (S.level > .32) ROAM.spoke = t;
      else if (ROAM.spoke && S.level < .1 && t - ROAM.spoke < .6 && t - (ROAM.nodAt || 0) > 1.4) { ROAM.nodAt = t; ROAM.spoke = 0; blip.nod(); }
    }
    const sneak = companion ? null : roamSneakLook(t, sp), near = companion ? null : pointerNear(rc);
    if (S.state === "permission") { const y = $("once").getBoundingClientRect(); blip.lookAt([y.left + y.width / 2, y.top + y.height / 2]); blip.pointAt(null); }
    // A tentative ring is looked at, not pointed at; so is one below the card's top.
    else if (S.ring && !companion) { const c = [S.ring.frame[0] + S.ring.frame[2] / 2, S.ring.frame[1] + S.ring.frame[3] / 2]; blip.lookAt(c); blip.pointAt(S.where === "above" || S.ring.tentative || lowRing(rc) ? null : c); }
    else if (S.state === "confirm" && rc) { const y = $("yes").getBoundingClientRect(); blip.lookAt([y.left + y.width / 2, y.top + y.height / 2]); blip.pointAt(null); }
    else if (sneak) { blip.lookAt(sneak); blip.pointAt(null); }
    else if (near) { blip.lookAt(near); blip.pointAt(null); }
    else if (S.state === "thinking") { blip.lookAt([sp.x - 40, (rc ? rc.top : sp.y) - 160]); blip.pointAt(null); }
    else { blip.lookAt(null); blip.pointAt(null); }
    // It goes as the card starts to fold, not with the last of it: what
    // was still ducking would ride the shrinking card down like crumbs.
    // In the card's own window he is his own: up and down by his rise, whatever the card does.
    // The whole of him instead, in the card's own window (body.js): the peeking figure is still stepped, never drawn.
    if (companion && bodyUp()) { blip.step(t); drawBody(t, ms, dt, rc, o); }
    else {
      ctx.save(); ctx.globalAlpha = companion ? 1 : clamp((Math.min(o.k, o.ky) - .85) / .15) * o.alpha;
      blip.draw(ctx, sp.x, sp.y, t, dpr);
      ctx.restore();
    }
  } else blip.step(t);
  if (!peeking && !LAYER) drawThread(t, rc);
  // The card's voice dots: there is no card while it peeks, and a peek
  // can last minutes.
  if (!peeking && !MARKS_LAYER) drawWave(t);
  const demoMoving = demoFrame ? demoFrame(t, dt) : false;
  hitTest();
  const busy = S.shown || !o.over || marks.length > 0 || blip.shown() || bodyUp() || (S.hideAt && t - S.hideAt < .6) || PK.on || demoMoving || boardMoving;
  if (busy) { if (!CAPTURE) raf = requestAnimationFrame(frame); }
  else ctx.clearRect(0, 0, W, H);
}
function wake() { if (!raf && !CAPTURE) raf = requestAnimationFrame(frame); }
