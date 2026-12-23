// THE WHOLE BLIP IN THE CARD'S OWN WINDOW (desktop.guide.body): not a head peeking over an edge but all of him, the
// same Blip as the pill's (shared/blip.js createPerformer and his catalog of moves), standing on the screen's floor with
// the card hanging from his antenna.
//
// He comes from the pill (or from where he rests at the screen's edge): ask.js puts this window's floor where the pill's
// Blip stands and the pill lets go of him only once he is drawn here, the same size and in the same pose; then he grows
// and walks to his spot. Going, he shrinks back and walks home, and the pill has him again.
//
// While a question is up he is never just standing there. Each part of it has its moves (desktop.guide.body<Kind>,
// moves joined by +; a few seconds of each, then another):
//   listening   a hand at his ear, or leaning right in, his antenna lit with their voice
//   thinking    sitting cross-legged and floating like a monk, or pacing with a hand at his chin, or pondering
//   speaking    walking up and down as he talks, or standing explaining with both hands
//   waiting     standing about, and now and then something odd (desktop.guide.bodyQuirks: a moonwalk, a headbang...)
// Pointing at what the answer rings, asking before he acts, done, or something gone wrong: those moves, held.
"use strict";

const BODY = {
  out: false,          // he is here (from the first show until ask.js says he is home)
  H: 0, V: 0,          // his height and how fast it is changing (a spring: called, he pops up)
  x: 0,                // how far he has walked from the window's middle
  face: 1, faceK: 1,   // which way he faces (1 right), and the turn on its way
  kind: "", base: "", baseUntil: 0, quirkAt: 0,
  walkTo: null,        // where along the floor he is walking to (a move that walks)
  travelUntil: 0,      // ask.js is moving the window: he walks with it
  lift: 0, liftV: 0,   // up in the air (dropping in from the screen's edge), and falling
  ball: null,          // his antenna's ball on the page, this frame
  plug: null, plugV: 0, // how far along the card's bottom edge his antenna is plugged in (x on the page), and its speed
  lines: [],           // the antenna's line up to the card, as the last frames drew it, for the window's shape (bodyLineBox)
  lastT: 0,
  hidden: false,       // his window is on its way to where Blip is: nothing of him drawn yet
  neckAt: 0,           // when he next stretches his neck
};
let bodyPerf = null;
function bodyOn() { return CARD_LAYER && K.bool("desktop.guide.body", true) && !!(window.TailzuBlip && window.TailzuBlip.createPerformer); }
function bodyPerformer() {
  if (!bodyPerf) bodyPerf = window.TailzuBlip.createPerformer({ dpr: window.devicePixelRatio || 1, reduced });
  return bodyPerf;
}
const bodyRestH = () => K.num("desktop.guide.bodyRestH", 46);
/** His height for what is going on: the pill's at rest, bigger as soon as he is called, biggest while he listens. */
function bodyTargetH() {
  if (!S.shown) return bodyRestH();
  // The size they asked for ("make the bot bigger", messages.js look), on top of each part's own; never past his window.
  const k = typeof lookBlipK === "function" ? lookBlipK() : 1;
  if (k !== 1) return Math.min(Math.max(24, bodyTargetH1() * k), Math.max(60, H * .55));
  return bodyTargetH1();
}
function bodyTargetH1() {
  if (typeof blipSpeaking !== "undefined" && blipSpeaking) return K.num("desktop.guide.bodySpeakH", 122);
  if (S.state === "listening") return K.num("desktop.guide.bodyListenH", 130);
  if (S.state === "thinking" || S.state === "doing") return K.num("desktop.guide.bodyThinkH", 116);
  return K.num("desktop.guide.bodyCalledH", 112);
}
function bodyKind(t) {
  if (!S.shown) return t < BODY.travelUntil ? "travel" : "home";
  if (t < BODY.travelUntil) return "travel";
  if (S.ring && !S.ring.tentative) return "point";
  if (S.state === "error") return "oops";
  if (S.state === "confirm" || S.state === "permission") return "asking";
  if (typeof blipSpeaking !== "undefined" && blipSpeaking) return "speaking";
  if (S.state === "listening") return "listening";
  if (S.state === "thinking" || S.state === "doing") return "thinking";
  if (S.state === "done") return "done";
  return "waiting";
}
const BODY_MOVES = {
  listening: "listen+listenLean",
  thinking: "monk+pace+ponder",
  speaking: "walkTalk+explain+walkTalk",
  waiting: "rest+look",
  point: "point", oops: "oops", asking: "look", done: "done", travel: "travel", home: "rest",
};
// The moves that walk him along the floor, and how fast (parts of his height a second).
const BODY_WALKS = { walkTalk: .75, pace: .45 };
const moveList = (kind) => String(K.str("desktop.guide.body" + kind[0].toUpperCase() + kind.slice(1), BODY_MOVES[kind] || "rest"))
  .split(/[+,\s]+/).filter((n) => n && window.TailzuBlip.BLIP_GESTURES[n]);
const pick = (list, not) => { const l = list.length > 1 ? list.filter((n) => n !== not) : list; return l[Math.floor(Math.random() * l.length)] || "rest"; };

/** One step of him: his size, what he is doing, where he is walking. */
function stepBody(t, ms, dt) {
  const p = bodyPerformer();
  // His size, on a soft spring (in steps of a 60th at most): from the pill's size up to his own over most of a second,
  // a little past it and back (desktop.guide.bodyGrowK, its stiffness; damped a little under critical).
  const to = bodyTargetH(), gk = Math.max(10, K.num("desktop.guide.bodyGrowK", 60)), gc = 2 * Math.sqrt(gk) * .75;
  if (!BODY.H || reduced) { BODY.H = to; BODY.V = 0; }
  else for (let n = Math.ceil(dt * 60) || 1, h = dt / n, i = 0; i < n; i++) { BODY.V += ((to - BODY.H) * gk - BODY.V * gc) * h; BODY.H += BODY.V * h; }
  // Finer dots as he grows: the pill's at its size (one a 46th of him), 1.6 px at Ask's.
  if (typeof p.cell === "function") p.cell(Math.min(K.num("desktop.guide.bodyCellPx", 1.6), BODY.H / 46));
  // Dropping in from the screen's edge: down, a little bounce, still.
  if (BODY.lift > 0 || BODY.liftV) {
    BODY.liftV -= 2200 * dt; BODY.lift += BODY.liftV * dt;
    if (BODY.lift <= 0) { BODY.lift = 0; BODY.liftV = BODY.liftV < -300 ? -BODY.liftV * .25 : 0; if (!BODY.liftV) p.play("jelly", { now: ms, then: BODY.base || "rest" }); }
  }
  const kind = bodyKind(t);
  const fresh0 = !BODY.kind;
  if (kind !== BODY.kind || t > BODY.baseUntil) {
    const fresh = kind !== BODY.kind;
    BODY.kind = kind;
    const base = pick(moveList(kind), fresh ? "" : BODY.base);
    if (base !== BODY.base || fresh) { BODY.base = base; BODY.walkTo = null; p.play(base, { now: ms }); }
    BODY.baseUntil = t + K.num("desktop.guide.bodyHoldS", 4.5) + Math.random() * K.num("desktop.guide.bodyHoldSpreadS", 3);
    if (fresh) BODY.quirkAt = t + K.num("desktop.guide.bodyQuirkFirstS", 2.5);
  }
  // Waiting, now and then something odd, then back to standing about.
  if (kind === "waiting" && !reduced && t > BODY.quirkAt && p.name === BODY.base) {
    const q = String(K.str("desktop.guide.bodyQuirks", "moonwalk+headbang+jelly+tiptoe+balance+peekaboo+float+sneeze+laugh+dance+stretch+propeller"))
      .split(/[+,\s]+/).filter((n) => n && window.TailzuBlip.BLIP_GESTURES[n] && window.TailzuBlip.GESTURE_LENGTH[n]);
    if (q.length) p.play(pick(q), { now: ms, then: BODY.base });
    BODY.quirkAt = t + K.num("desktop.guide.bodyQuirkEveryS", 4) + Math.random() * K.num("desktop.guide.bodyQuirkSpreadS", 4);
  }
  // NOW AND THEN, HIS NECK: in any part of a question, every so often (desktop.guide.bodyNeckEveryS and its spread), up
  // and up, far too long, a look round from up there, and back down to what he was doing (desktop.guide.bodyNecks: the
  // moves that do it). Not with the card open: it hangs just over his head.
  if (!BODY.neckAt || fresh0) BODY.neckAt = t + K.num("desktop.guide.bodyNeckFirstS", 6) + Math.random() * 4;
  if (!reduced && t > BODY.neckAt && p.name === BODY.base && ["listening", "thinking", "speaking", "waiting"].includes(kind)) {
    if (!card.classList.contains("on")) {
      const q = String(K.str("desktop.guide.bodyNecks", "periscope")).split(/[+,\s]+/)
        .filter((n) => n && window.TailzuBlip.BLIP_GESTURES[n] && window.TailzuBlip.GESTURE_LENGTH[n]);
      if (q.length) { p.play(pick(q), { now: ms, then: BODY.base }); BODY.quirkAt = Math.max(BODY.quirkAt, t + 4); }
    }
    BODY.neckAt = t + K.num("desktop.guide.bodyNeckEveryS", 10) + Math.random() * K.num("desktop.guide.bodyNeckSpreadS", 8);
  }
  // Walking along the floor, while the move is one that walks: to a spot, then another, turning at each.
  const speed = BODY_WALKS[BODY.base];
  const room = Math.max(0, Math.min(K.num("desktop.guide.bodyWalkPx", 90), W / 2 - BODY.H * .5 - 8));
  if (speed && !reduced && room > 10 && kind !== "travel") {
    if (BODY.walkTo === null || Math.abs(BODY.walkTo - BODY.x) < 2) {
      let next = BODY.x;
      for (let i = 0; i < 6 && Math.abs(next - BODY.x) < room * .6; i++) next = (Math.random() * 2 - 1) * room;
      BODY.walkTo = next;
    }
    const d = BODY.walkTo - BODY.x, step = Math.sign(d) * Math.min(Math.abs(d), speed * BODY.H * dt);
    BODY.x += step;
    if (step) BODY.face = Math.sign(step);
  } else if (kind !== "travel" && Math.abs(BODY.x) > room) BODY.x += (Math.sign(BODY.x) * room - BODY.x) * (1 - Math.exp(-dt * 3));
  // Facing: where he walks; standing, toward what he points at, else toward the middle of the window.
  if (kind === "point" && S.ring) BODY.face = S.ring.frame[0] + S.ring.frame[2] / 2 >= companionSpot().x + BODY.x ? 1 : -1;
  else if (!speed && kind !== "travel") BODY.face = BODY.x > 6 ? -1 : 1;
  BODY.faceK += (BODY.face - BODY.faceK) * (reduced ? 1 : 1 - Math.exp(-dt * 10));
  if (Math.abs(BODY.faceK - BODY.face) < .01) BODY.faceK = BODY.face;
}

/** Him, drawn: on the window's floor where he has walked to, and his antenna up into the card when it is there. */
function drawBody(t, ms, dt, rc, o) {
  // Not yet where Blip is (his window on its way there): nothing of him, and the pill still has him.
  if (BODY.hidden) return;
  stepBody(t, ms, dt);
  // "Remove the bot, just talk" (messages.js look): nothing of him drawn while a question is up, only his voice; the pill
  // still lets go of him, so there is no Blip anywhere until the question is over.
  if (S.shown && typeof lookBlipHidden === "function" && lookBlipHidden()) { BODY.ball = null; BODY.plug = null; BODY.lines.length = 0; bodyAfterFrame(t); return; }
  const p = bodyPerformer(), sp = companionSpot();
  const x = sp.x + BODY.x, y = sp.y - BODY.lift, H = BODY.H;
  // The card hangs from his antenna: it stays up and pointing at the card through every move (shared/blip.js hold), and
  // his head stays clear of the card (bodyLiftRoom).
  const hangs = rc && S.cur ? clamp(o.tether) : 0;
  if (typeof p.hold === "function") p.hold(hangs, hangs ? bodyLiftRoom(y, H) : 0);
  const v = S.state === "listening" ? S.levelTo : typeof blipSpeaking !== "undefined" && blipSpeaking ? speechLevel() : 0;
  // A turn squeezes him through nothing, as the walker does; never quite to nothing.
  const fk = Math.abs(BODY.faceK) < .06 ? (BODY.faceK < 0 ? -.06 : .06) : BODY.faceK;
  ctx.save();
  if (fk !== 1) { ctx.translate(x, 0); ctx.scale(fk, 1); ctx.translate(-x, 0); }
  const r = p.draw(ctx, x, y, H, ms, v);
  ctx.restore();
  BODY.ball = r && r.ball ? [x + (r.ball[0] - x) * fk, r.ball[1]] : null;
  stepPlug(dt, hangs > .02);
  let line = false;
  if (rc && S.cur && BODY.ball) {
    // Which way his antenna runs at its ball, turned with him.
    const d = r.dir || [0, -1], dl = Math.hypot(d[0] * fk, d[1]) || 1;
    line = drawBodyReach(BODY.ball, [attachX(S.cur), S.cur.y + S.cur.h - K.num("desktop.guide.antennaPlugIn", 10)], H, o.tether, [d[0] * fk / dl, d[1] / dl]);
  }
  if (!line) lineDrawn(null);
  bodyAfterFrame(t);
}

/** How far his head may go up (of his height) before it is in the card, which hangs just over it. */
function bodyLiftRoom(y, H) {
  const clear = y - H - (S.cur.y + S.cur.h);          // from where his antenna's ball is as he stands, up to the card
  return Math.max(0, Math.min(.5, (clear - K.num("desktop.guide.antennaMinPx", 18)) / Math.max(1, H)));
}
/**
 * WHERE THE ANTENNA IS PLUGGED INTO THE CARD: over his antenna's ball, wherever he has walked to, following it on a spring
 * (desktop.guide.antennaFollow, how fast) so the line leans back after him as he goes and stands up again as he stops. The
 * card itself stays where it is, to be read. Tied to one place, the line stretched away aside as he walked and he stood
 * at the far end of it.
 */
function stepPlug(dt, up) {
  if (!BODY.ball || !S.cur) { BODY.plug = null; return; }
  const to = clamp(BODY.ball[0], S.cur.x + 40, S.cur.x + S.cur.w - 40);
  if (!up || BODY.plug === null || reduced) { BODY.plug = to; BODY.plugV = 0; return; }
  // A spring that does not swing past: its exact step, so a slow frame does not throw it.
  const w = Math.max(2, K.num("desktop.guide.antennaFollow", 11)), d = BODY.plug - to, go = (BODY.plugV + w * d) * dt, fade = Math.exp(-w * dt);
  BODY.plug = to + (d + go) * fade; BODY.plugV = (BODY.plugV - w * go) * fade;
}

/** His antenna, on from its ball up into the card: one line, the ball a joint in it, the card plugged onto its end. It
 *  goes on the way the antenna runs into the ball (`dir`) and comes into the card from straight below: no corner. False
 *  while there is none (it has not started up, or is all the way back). */
function drawBodyReach(from, card, H, k, dir) {
  const kk = clamp(k);
  if (kk < .02) return false;
  const to = [from[0] + (card[0] - from[0]) * kk, from[1] + (card[1] - from[1]) * kk];
  const L = Math.hypot(to[0] - from[0], to[1] - from[1]);
  // Always up out of the ball: caught as he is head over heels, the line set off down through his face until he had come round.
  let d = dir || [0, -1];
  if (d[1] > -.35) { const n = Math.hypot(d[0], .35) || 1; d = [d[0] / n, -.35 / n]; }
  const c1 = [from[0] + d[0] * L * .38, from[1] + d[1] * L * .38], c2 = [to[0], to[1] + L * .38];
  lineDrawn([from, c1, c2, to]);
  const bots = BOTS(), ink = "rgba(15,13,11,.94)", pale = "#F3E2C6";
  const line = () => { ctx.beginPath(); ctx.moveTo(from[0], from[1]); ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], to[0], to[1]); ctx.stroke(); };
  ctx.save();
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = ink; ctx.lineWidth = Math.max(2.6, .026 * H); line();
  ctx.strokeStyle = pale; ctx.lineWidth = Math.max(1, .01 * H); line();
  const listening = S.state === "listening";
  if (listening) {
    ctx.globalAlpha = .6 + .4 * clamp(S.level);
    ctx.strokeStyle = bots ? K.color("desktop.guide.botsLive", "#A9573A") : K.color("desktop.guide.tetherLive", "#E8A23C");
    ctx.lineWidth = Math.max(1.3, .014 * H); line(); ctx.globalAlpha = 1;
  }
  // The ball, over where the two meet.
  const br = Math.max(2.2, .026 * H);
  ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(from[0], from[1], br + 1.2, 0, TAU); ctx.fill();
  ctx.fillStyle = listening ? "#E8A23C" : pale; ctx.beginPath(); ctx.arc(from[0], from[1], br, 0, TAU); ctx.fill();
  // On its way up, the end leads with a ball of its own; there, it is under the card.
  if (kk < .98) { ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(to[0], to[1], br + 1.2, 0, TAU); ctx.fill(); ctx.fillStyle = pale; ctx.beginPath(); ctx.arc(to[0], to[1], br, 0, TAU); ctx.fill(); }
  ctx.restore();
  return true;
}

/**
 * THE ANTENNA'S LINE, FOR HIS WINDOW'S SHAPE (messages.js companionParts): the box round all of it as it is on the screen, with
 * room to spare. Null with no line. Windows shows nothing outside the shape, and what is on the screen is a frame or two behind
 * what was drawn: cut to a strip in one place, the line was sliced off beside it wherever he walked.
 * A line is on the screen until the next frame has taken its place there (LINE_SEEN_MS after that one was drawn), so the last one
 * drawn is there however long ago that was. The shape is sent between frames too (messages.js), and on a computer that is slow with
 * them, a line forgotten by its age was cut out of the window with nothing drawn in its place: the antenna broke in the middle.
 */
const LINE_SEEN_MS = 100, LINE_ROOM = 12;
/** What this frame drew of it: its four points, or null for no line. */
function lineDrawn(p) {
  const L = BODY.lines;
  if (!p && (!L.length || !L[L.length - 1].p)) return;
  L.push({ at: now(), p });
  if (L.length > 60) L.shift();
}
function bodyLineBox() {
  const L = BODY.lines, since = now() - LINE_SEEN_MS;
  while (L.length > 1 && L[1].at < since) L.shift();
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const { p } of L) for (const [x, y] of p || []) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
  // (A curve of this kind is never outside the four points it is drawn from.)
  return l <= r ? { x: l - LINE_ROOM, y: t - LINE_ROOM, w: r - l + 2 * LINE_ROOM, h: b - t + 2 * LINE_ROOM } : null;
}

/** Where he is, for his window's shape and a press on him: his box as he stands (or walks) now. */
function bodyBox() {
  const sp = companionSpot(), H = BODY.H || bodyTargetH();
  // His head up on a long neck: all of it is him, to press on.
  const tall = bodyPerf && /^(periscope|float)$/.test(bodyPerf.name) ? 1.25 : 0;
  const up = sp.y - BODY.lift - H * (1.18 + tall), top = BODY.ball ? Math.min(up, BODY.ball[1] - H * .08) : up;
  return { x: sp.x + BODY.x - H * .62, y: top, w: H * 1.24, h: sp.y + COMPANION_FOOT - top };
}
/** Where the card hangs from: his antenna's ball as he stands at full size (not where a move takes it this frame). */
function bodyTie() {
  const sp = companionSpot(), H = bodyTargetH();
  return { x: sp.x - .065 * H - 4, y: sp.y - H * .97 - 4, w: 8, h: 8, tie: true };
}

// ---- HIS CHOREOGRAPHY ----------------------------------------------------------------------------------------------
// All of it is this page's, so the server can change it (main/uiBundle.js) without a release. The app only does what a
// page cannot (ask.js): moves this window (bridge.companionGo, answered with "moved"), has the pill let go of him or take
// him back (bridge.companionBlip), and tells this page what there is ("where": this window, the work area, where Blip is
// now, the spots he could stand in and what each would cover). In an app without those (an older build, the review page)
// he simply stands where the window is, and the app hands him over as it always did.
const PLAN = { where: null, gen: 0, phase: "", drawn: 0, goTok: 0, goWait: null };
const canMove = () => typeof bridge.companionGo === "function" && typeof bridge.companionBlip === "function";
const floorOf = (w) => (w && isNum(w.x) && isNum(w.width) ? { cx: w.x + w.width / 2, bottom: w.y + w.height } : null);
/** Where Blip is now, as a floor for this window: the pill's Blip's, or the floor under him at the screen's edge (drop). */
function blipNowSpot(f) {
  const at = f && f.pillBlip, a = f && f.work;
  if (!at || !a) return null;
  const half = (f.colW || 380) / 2, m = isNum(f.margin) ? f.margin : 12;
  const cx = Math.max(a.x + half, Math.min(a.x + a.width - half, at.x));
  if (at.edge) {
    const bottom = a.y + a.height - m;
    return { cx: Math.min(cx, a.x + a.width - half - m), bottom, drop: Math.max(60, Math.min(400, bottom - at.y)) };
  }
  return { cx, bottom: at.y + 2 };
}
/** Where he stands: of the spots on the floor, the one that covers least; where he is, unless another is clearly better. */
function pickSpot(f) {
  let spots = (f && Array.isArray(f.spots) ? f.spots : []).filter((q) => q && isNum(q.cx) && isNum(q.bottom) && isNum(q.cost));
  if (!spots.length) return null;
  // Where they asked him to stand ("put it on the left", messages.js look): only the spots on that side, when there are any.
  const side = typeof lookSide === "function" ? lookSide() : "", a = f && f.work;
  if (side && a && isNum(a.x) && isNum(a.width)) {
    const third = a.width / 3;
    const on = spots.filter((q) => (side === "left" ? q.cx < a.x + third : side === "right" ? q.cx > a.x + 2 * third : q.cx >= a.x + third && q.cx <= a.x + 2 * third));
    if (on.length) spots = on;
  }
  const floor = Math.max(...spots.map((q) => q.bottom));
  const on = spots.filter((q) => Math.abs(q.bottom - floor) < 2);
  let best = on[0];
  for (const q of on) if (q.cost < best.cost) best = q;
  const here = floorOf(f.win), cur = here && on.find((q) => Math.abs(q.cx - here.cx) < 3);
  if (cur && best.cost > cur.cost * K.num("desktop.guide.spotKeep", .7) - 400) return cur;
  return best;
}
/** How long a walk takes (desktop.guide.walkPxS): none when there is nowhere to go or motion is held still. */
function walkMs(from, to) {
  if (!from || !to || reduced) return 0;
  const d = Math.hypot(to.cx - from.cx, to.bottom - from.bottom);
  return d < 3 ? 0 : Math.max(250, Math.min(5000, d / Math.max(40, K.num("desktop.guide.walkPxS", 230)) * 1000));
}
/** This window's floor over to `to`: walked (his legs with it) over `ms`, or a jump (0). True once it is there. */
function goTo(to, ms) {
  return new Promise((resolve) => {
    if (!canMove() || !to) { resolve(false); return; }
    const tok = ++PLAN.goTok;
    if (PLAN.goWait) PLAN.goWait.resolve(false);
    PLAN.goWait = { tok, resolve };
    const here = floorOf(PLAN.where && PLAN.where.win);
    if (ms > 0) {
      BODY.travelUntil = now() / 1000 + ms / 1000;
      if (here && Math.abs(to.cx - here.cx) > 2) BODY.face = to.cx > here.cx ? 1 : -1;
    }
    bridge.companionGo({ cx: to.cx, bottom: to.bottom, ms, tok });
    setTimeout(() => { if (PLAN.goWait && PLAN.goWait.tok === tok) { PLAN.goWait = null; resolve(false); } }, ms + 1500);
  });
}
function walkToSpot() {
  const f = PLAN.where, to = pickSpot(f), from = floorOf(f && f.win);
  if (!to || !from || PLAN.goWait || (Math.abs(to.cx - from.cx) < 3 && Math.abs(to.bottom - from.bottom) < 3)) return;
  const gen = PLAN.gen;
  PLAN.phase = "walking";
  goTo(to, walkMs(from, to)).then(() => { if (gen === PLAN.gen && PLAN.phase === "walking") PLAN.phase = "here"; });
}
handlers.where = (m) => {
  PLAN.where = m;
  // Told again mid-question (the screen changed; the answer ringed something): over to a better spot, if he is standing.
  if (BODY.out && S.shown && PLAN.phase === "here") walkToSpot();
  wake();
};
handlers.moved = (m) => {
  PLAN.where = Object.assign({}, PLAN.where || {}, m, { type: "where" });
  const w = PLAN.goWait;
  if (w && (!m.tok || m.tok === w.tok)) { PLAN.goWait = null; w.resolve(true); }
};
/** Called: this window's floor to where Blip is now, him drawn there as the pill had him, the pill told it can let go;
 *  a moment where he was, growing; then over to his spot. */
async function arrive() {
  const gen = ++PLAN.gen;
  BODY.out = true; BODY.H = bodyRestH(); BODY.V = 0; BODY.x = 0; BODY.face = 1; BODY.faceK = 1; BODY.kind = ""; BODY.lift = 0; BODY.liftV = 0; BODY.neckAt = 0;
  PLAN.drawn = 0; PLAN.phase = "arriving";
  bodyPerformer().play("rest", { now: now() });
  const start = canMove() ? blipNowSpot(PLAN.where) : null;
  BODY.hidden = !!start;
  if (start) await goTo(start, 0);
  if (gen !== PLAN.gen) return;
  BODY.hidden = false;
  if (start && start.drop && !reduced) { BODY.lift = start.drop; BODY.liftV = 0; }
  wake();
  setTimeout(() => { if (gen === PLAN.gen && S.shown) { PLAN.phase = "here"; walkToSpot(); } }, Math.max(0, K.num("desktop.guide.bodyCallMs", 900)));
}
/** Going (the card folded away): he shrinks, walks back to where the pill has him, and is handed back there. */
async function leave() {
  const gen = ++PLAN.gen;
  PLAN.phase = "leaving";
  if (!canMove()) { setTimeout(() => { if (gen === PLAN.gen && !S.shown) handlers.home(); }, 400); return; }
  const until = now() + 1500;
  while (Math.abs(BODY.H - bodyRestH()) > 2 && now() < until) await new Promise((r) => setTimeout(r, 50));
  if (gen !== PLAN.gen) return;
  const home = blipNowSpot(PLAN.where), from = floorOf(PLAN.where && PLAN.where.win);
  if (home && !home.drop) await goTo(home, walkMs(from, home));
  if (gen !== PLAN.gen || S.shown) return;
  bridge.companionBlip("home");
  setTimeout(() => { if (gen === PLAN.gen && !S.shown) handlers.home(); }, 60);
}
/** Each frame, after he is drawn: the pill lets go once he has been on screen a frame; the card gone, he leaves. */
function bodyAfterFrame(t) {
  if (BODY.out && !BODY.hidden && PLAN.drawn < 3) { PLAN.drawn++; if (PLAN.drawn === 2 && canMove()) bridge.companionBlip("out"); }
  if (BODY.out && !S.shown && S.hideAt && PLAN.phase !== "leaving" && t - S.hideAt > K.num("desktop.guide.foldMs", 620) / 1000) leave();
}
// He is home: the pill has him; nothing more of him here (the app may say so too, when it gave up waiting).
handlers.home = () => {
  PLAN.gen++; PLAN.phase = ""; BODY.out = false; BODY.hidden = false; BODY.neckAt = 0; BODY.kind = ""; BODY.base = ""; BODY.x = 0; BODY.H = 0; BODY.ball = null;
  BODY.plug = null; BODY.lines.length = 0;
  wake();
};
const showBeforeBody = handlers.show;
handlers.show = (m) => {
  // Here already (a conversation's next question, a new one on his way home): the pill is told again that he is. An app
  // from before ask.js blipWith gave him back to the pill at every question, and had to be told, or there were two of him.
  if (bodyOn() && BODY.out && !BODY.hidden) PLAN.drawn = Math.min(PLAN.drawn, 1);
  if (bodyOn() && !BODY.out) arrive();
  // A new question while he was on his way home: he stays, and goes over to his spot again.
  else if (bodyOn() && PLAN.phase === "leaving") { PLAN.gen++; PLAN.phase = "here"; if (PLAN.goWait) { const w = PLAN.goWait; PLAN.goWait = null; w.resolve(false); } walkToSpot(); }
  showBeforeBody(m);
};
