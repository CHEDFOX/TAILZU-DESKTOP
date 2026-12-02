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
// HE DOES NOT SIT IN ONE PLACE. Now and then he ducks behind the card, is gone a moment, and comes up somewhere else:
// further along its top edge, or round one of its sides, leaning out sideways; sometimes only for a second before he
// is off again. Never on a timetable. Pointing at what the answer is about, or watching the button the card waits on,
// he stays where that is useful; reduced motion, he stays put. Knobs: desktop.guide.roam (on), roamMinS / roamMaxS
// (how long he stays up), roamSides (how often a side, 0..1).
const ROAM = { spot: null, phase: "up", at: 0, next: 0, away: 0, card: null };
/** A place for him: the top edge at `f` of the way along it, or a side at `f` of the way down it. */
const roamTop = (f) => ({ side: "top", f });
/** Where he would be if he never roamed: the top edge, on the left, or on the right when the ring he points at is. */
function roamHome(rc) {
  const right = S.ring && !S.ring.tentative && (S.ring.frame[0] + S.ring.frame[2] / 2) > rc.left + rc.width * .62;
  return { side: "top", f: right ? 1 : 0, home: true };
}
/** Whether he may roam now: a card up and landed, nothing of his to point at or watch. */
function roamFree() {
  if (reduced || !K.bool("desktop.guide.roam", true) || !S.shown || !LIFE.landed) return false;
  if (S.ring && !S.ring.tentative) return false;
  return S.state === "listening" || S.state === "thinking" || S.state === "showing" || S.state === "doing" || S.state === "done" || S.state === "muted" || S.state === "paused";
}
/** A new place, not the one he is at: mostly the top edge, now and then a side with room beside it. */
function roamPick(rc) {
  const bh = blipH(), was = ROAM.spot || roamHome(rc);
  const sides = [];
  if (rc.height > bh * .9) {
    if (rc.left > bh * .5) sides.push("left");
    if (rc.right < W - bh * .5) sides.push("right");
  }
  for (let i = 0; i < 6; i++) {
    let sp;
    if (sides.length && Math.random() < clamp(K.num("desktop.guide.roamSides", 0.3))) sp = { side: sides[Math.floor(Math.random() * sides.length)], f: .2 + Math.random() * .6 };
    else sp = roamTop(Math.random());
    // Somewhere he can be seen to have moved to.
    if (sp.side !== was.side || Math.abs(sp.f - was.f) > .35) return sp;
  }
  return roamTop(was.f > .5 ? .1 : .9);
}
function blipH() { return Math.max(24, K.num("desktop.guide.blipHeight", 84)); }
/** The spot as a point on the card's edge and the way he faces: 0 up, leaning left (negative) or right out of a side. */
function roamPlace(rc) {
  const sp = ROAM.spot || roamHome(rc), bh = blipH();
  if (sp.side === "left" || sp.side === "right") {
    // UPRIGHT, BEHIND THE CARD, LEANING OUT past its side, as someone looks round a door: his shoulders (the edge he
    // is drawn standing on) a little inside the card, so the card hides them and all of him below, and his head tilted
    // out past the edge. Turned a quarter instead, he read as lying on his side.
    const left = sp.side === "left", lean = K.num("desktop.guide.roamLean", 0.78);
    const inset = bh * K.num("desktop.guide.roamInset", 0.04);
    const top = rc.top + bh * .62, bottom = rc.bottom - bh * .12;
    const y = top + Math.max(0, bottom - top) * sp.f;
    return { x: Math.round(left ? rc.left + inset : rc.right - inset), y: Math.round(y), angle: left ? -lean : lean };
  }
  // Along the top, clear of the corners: at f 0 where he always stood (54 in from the left at his old size).
  const m = Math.max(34, bh * .48), x = rc.left + m + (rc.width - 2 * m) * clamp(sp.f);
  return { x: Math.round(x), y: rc.top, angle: 0 };
}
/** A point on the screen in his own frame, turned with him. */
function roamLocal(sp, p) {
  if (!sp.angle) return p;
  const dx = p[0] - sp.x, dy = p[1] - sp.y, c = Math.cos(-sp.angle), s = Math.sin(-sp.angle);
  return [dx * c - dy * s, dx * s + dy * c];
}
/** He is ducked behind the card on his way somewhere else (card.js poseFor). */
function roamHidden() { return ROAM.phase !== "up"; }
const rnd = (a, b) => a + Math.random() * (b - a);
function roamStep(t, rc) {
  // A new card: he has not come up anywhere yet.
  if (ROAM.card !== S.cardSeq) { ROAM.card = S.cardSeq; ROAM.phase = "up"; ROAM.spot = null; ROAM.placed = false; }
  const free = roamFree();
  const lo = Math.max(1, K.num("desktop.guide.roamMinS", 3.5)), hi = Math.max(lo, K.num("desktop.guide.roamMaxS", 8.5));
  // The card has landed and he is about to come up for the first time: somewhere of his own choosing, not always the
  // same corner.
  if (free && !ROAM.placed && !blip.shown()) { ROAM.placed = true; ROAM.spot = roamPick(rc); ROAM.next = t + rnd(lo * .7, hi * .7); }
  if (!free) {
    // Something to point at or watch: back home, by way of a duck if he is elsewhere.
    if (ROAM.spot && !ROAM.spot.home && ROAM.phase === "up") { ROAM.phase = "down"; ROAM.at = t; ROAM.goHome = true; }
    if (ROAM.phase === "up") { ROAM.spot = null; ROAM.next = t + rnd(lo, hi); return; }
  }
  if (ROAM.phase === "up") {
    if (free && t >= ROAM.next) { ROAM.phase = "down"; ROAM.at = t; ROAM.goHome = false; }
    return;
  }
  if (ROAM.phase === "down") {
    // Down behind the card before he moves: never seen sliding along it.
    if (!blip.shown() || t - ROAM.at > .6) {
      ROAM.spot = ROAM.goHome || !free ? null : roamPick(rc);
      ROAM.phase = "away"; ROAM.at = t;
      ROAM.away = ROAM.goHome ? .05 : rnd(.3, 1.6);
    }
    return;
  }
  // Away: a moment with no Blip, then up again; one time in six only for a second before he is off again.
  if (t - ROAM.at >= ROAM.away) {
    ROAM.phase = "up";
    ROAM.next = t + (Math.random() < 1 / 6 ? rnd(.7, 1.3) : rnd(lo, hi));
  }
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
  if (!peeking) drawMarks(ms);
  const rc = !peeking && card.classList.contains("on") ? visible(o) : null;
  if (!peeking) drawTether(t, o);
  if (rc) drawRim(o, rc);
  if (!peeking) { drawRing(t); drawPins(ms); }
  if (rc) roamStep(t, rc);
  blip.pose(poseFor());
  if (rc) {
    const sp = roamPlace(rc);
    // Where he looks and points, in his own frame: round a side he is turned a quarter, and so is what he looks at.
    const look = (p) => (p ? roamLocal(sp, p) : null);
    if (S.state === "permission") { const y = $("once").getBoundingClientRect(); blip.lookAt(look([y.left + y.width / 2, y.top + y.height / 2])); blip.pointAt(null); }
    // A tentative ring is looked at, not pointed at; so is one below the card's top.
    else if (S.ring) { const c = [S.ring.frame[0] + S.ring.frame[2] / 2, S.ring.frame[1] + S.ring.frame[3] / 2]; blip.lookAt(look(c)); blip.pointAt(sp.angle || S.where === "above" || S.ring.tentative || lowRing(rc) ? null : c); }
    else if (S.state === "confirm") { const y = $("yes").getBoundingClientRect(); blip.lookAt(look([y.left + y.width / 2, y.top + y.height / 2])); blip.pointAt(null); }
    else if (S.state === "thinking" && !sp.angle) { blip.lookAt([sp.x - 40, rc.top - 160]); blip.pointAt(null); }
    else { blip.lookAt(null); blip.pointAt(null); }
    // It goes as the card starts to fold, not with the last of it: what
    // was still ducking would ride the shrinking card down like crumbs.
    ctx.save(); ctx.globalAlpha = clamp((Math.min(o.k, o.ky) - .85) / .15) * o.alpha;
    // Leaning out of a side: no arms (no edge for his hands to hold there, and his far hand would hang in the air beside
    // the card), and nothing of him below the top of his neck.
    if (typeof blip.arms === "function") blip.arms(!sp.angle);
    if (sp.angle) { ctx.beginPath(); ctx.rect(0, 0, W, sp.y + blipH() * K.num("desktop.guide.roamNeck", 0.14)); ctx.clip(); ctx.translate(sp.x, sp.y); ctx.rotate(sp.angle); blip.draw(ctx, 0, 0, t, dpr); }
    else blip.draw(ctx, sp.x, sp.y, t, dpr);
    ctx.restore();
  } else blip.step(t);
  if (!peeking) drawThread(t, rc);
  // The card's voice dots: there is no card while it peeks, and a peek
  // can last minutes.
  if (!peeking) drawWave(t);
  const demoMoving = demoFrame ? demoFrame(t, dt) : false;
  hitTest();
  const busy = S.shown || !o.over || marks.length > 0 || blip.shown() || (S.hideAt && t - S.hideAt < .6) || PK.on || demoMoving;
  if (busy) { if (!CAPTURE) raf = requestAnimationFrame(frame); }
  else ctx.clearRect(0, 0, W, H);
}
function wake() { if (!raf && !CAPTURE) raf = requestAnimationFrame(frame); }
