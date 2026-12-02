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
  blip.pose(poseFor());
  if (rc) {
    const right = S.ring && !S.ring.tentative && (S.ring.frame[0] + S.ring.frame[2] / 2) > rc.left + rc.width * .62;
    const ax = right ? rc.right - 54 : rc.left + 54;
    if (S.state === "permission") { const y = $("once").getBoundingClientRect(); blip.lookAt([y.left + y.width / 2, y.top + y.height / 2]); blip.pointAt(null); }
    // A tentative ring is looked at, not pointed at; so is one below the card's top.
    else if (S.ring) { const c = [S.ring.frame[0] + S.ring.frame[2] / 2, S.ring.frame[1] + S.ring.frame[3] / 2]; blip.lookAt(c); blip.pointAt(S.where === "above" || S.ring.tentative || lowRing(rc) ? null : c); }
    else if (S.state === "confirm") { const y = $("yes").getBoundingClientRect(); blip.lookAt([y.left + y.width / 2, y.top + y.height / 2]); blip.pointAt(null); }
    else if (S.state === "thinking") { blip.lookAt([ax - 40, rc.top - 160]); blip.pointAt(null); }
    else { blip.lookAt(null); blip.pointAt(null); }
    // It goes as the card starts to fold, not with the last of it: what
    // was still ducking would ride the shrinking card down like crumbs.
    ctx.save(); ctx.globalAlpha = clamp((Math.min(o.k, o.ky) - .85) / .15) * o.alpha;
    blip.draw(ctx, ax, rc.top, t, dpr);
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
