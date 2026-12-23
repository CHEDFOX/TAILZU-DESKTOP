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
// Showing them what has just been marked on the screen (SHOWING THEM, below), asking before he acts, done, or something gone wrong: those moves, held.
"use strict";

const BODY = {
  out: false,          // he is here (from the first show until ask.js says he is home)
  H: 0, V: 0,          // his height and how fast it is changing (a spring: called, he pops up)
  x: 0,                // how far he has walked from the window's middle
  face: 1, faceK: 1,   // which way he faces (1 right), and the turn on its way
  headOut: 0,          // how far his head is craned over (of his height)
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
  arms: [],            // his arm held out and his head craned over, as the last frames drew them, for the window's shape (bodyArmBoxes)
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
  if (S.state === "error") return "oops";
  if (S.state === "confirm" || S.state === "permission") return "asking";
  if (showing(t)) return SHOW.step ? "step" : "show";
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
  show: "rest", step: "walkTalk", oops: "oops", asking: "look", done: "done", travel: "travel", home: "rest",
};
// The moves that walk him along the floor, and how fast (parts of his height a second).
const BODY_WALKS = { walkTalk: .75, pace: .45 };
const moveList = (kind) => String(K.str("desktop.guide.body" + kind[0].toUpperCase() + kind.slice(1), BODY_MOVES[kind] || "rest"))
  .split(/[+,\s]+/).filter((n) => n && window.TailzuBlip.BLIP_GESTURES[n]);
const pick = (list, not) => { const l = list.length > 1 ? list.filter((n) => n !== not) : list; return l[Math.floor(Math.random() * l.length)] || "rest"; };

/**
 * SHOWING THEM what has just been marked on the screen: a ring, a mark of the pen, a stroke of a drawing. The page that draws
 * it says where it is as the pen gets to it (core.js tellBlip, surfaces/board), and he shows it to them, one way or another
 * (desktop.guide.showWays, never the same way twice running while there is another):
 *   reach   his arm stretches right out toward it, a finger at the end of it, and taps at it
 *   crane   his neck goes up and over toward it, and he has a good look
 *   point   he stands as he does, his arm up at it, the finger out
 * While the pen goes on, his arm goes on with it, from mark to mark. A few seconds after the last (desktop.guide.showHoldS)
 * he goes back to what he was doing, and now and then, while it is there, shows it again (desktop.guide.showAgainS).
 */
const SHOW = {
  at: null,            // what is marked: { x, y, w, h } on the screen, DIP
  src: "",             // the page that said so: only it can say that it has gone
  until: 0, next: 0,   // how long he shows it for, and when he does again
  way: "", from: 0,    // how, and since when
  step: false, stepBy: 0,   // on his way back to the middle first, for room on that side; not past this
};
const SHOW_WAYS = ["reach", "crane", "point"];
const holdS = () => Math.max(1, K.num("desktop.guide.showHoldS", 4.2));
/** Something is marked at `r` on the screen (null: nothing any more, says `src`). */
function showMark(r, src) {
  if (!r) { if (src === SHOW.src) dropMark(); return; }
  if (![r.x, r.y, r.w, r.h].every(isNum) || !S.shown || !K.bool("desktop.guide.show", true)) return;
  const t = now() / 1000, was = SHOW.at, mid = (q) => [q.x + q.w / 2, q.y + q.h / 2];
  const same = was && Math.hypot(mid(was)[0] - mid(r)[0], mid(was)[1] - mid(r)[1]) < 60;
  // Shown already and marked again later on, somewhere else: another way of showing it. In one go of the pen, the same.
  if (!(t < SHOW.until) || (!same && t - SHOW.from > holdS())) SHOW.way = "";
  SHOW.at = { x: r.x, y: r.y, w: Math.max(0, r.w), h: Math.max(0, r.h) }; SHOW.src = src;
  SHOW.until = t + holdS();
  SHOW.next = SHOW.until + K.num("desktop.guide.showAgainS", 7) * (1 + Math.random() * .7);
  wake();
}
function dropMark() { SHOW.at = null; SHOW.src = ""; SHOW.until = 0; SHOW.step = false; }
/** Whether he is showing them something now. Not while they talk to him: then he listens. */
function showing(t) {
  if (!SHOW.at) return false;
  // They are answering him: not straight back to it the moment they are done.
  if (S.state === "listening" || S.state === "muted") SHOW.next = Math.max(SHOW.next, t + K.num("desktop.guide.showAgainS", 7));
  if (S.state === "listening" && S.level > .3) { SHOW.until = Math.min(SHOW.until, t); return false; }
  if (t < SHOW.until) return true;
  if (t > SHOW.next && S.state !== "listening" && S.state !== "muted") {
    SHOW.way = ""; SHOW.until = t + holdS() * .7;
    SHOW.next = SHOW.until + K.num("desktop.guide.showAgainS", 7) * (1 + Math.random() * .7);
    return true;
  }
  return false;
}
/** What is marked, on this page. (The window's own place, as it is now: it moves as he walks.) */
const shownAt = () => { const a = SHOW.at, x = window.screenX || 0, y = window.screenY || 0; return { x: a.x - x, y: a.y - y, w: a.w, h: a.h, cx: a.x + a.w / 2 - x, cy: a.y + a.h / 2 - y }; };
/**
 * His arm toward it from where he stands: { a, len }, the angle (shared/blip.js armOut) and how long it may be, of his height.
 * Never past the thing itself, out of this window, down through the floor or up into the card; and never straight up or
 * down, across his own face or legs: `steep`, the thing is where his arm would have to be, and it would point beside it.
 */
function armTo(q, x, y, H, face, cardFoot) {
  const [sx, sy] = window.TailzuBlip.SHOULDER, ox = x + face * sx * H, oy = y + sy * H;
  const to = Math.atan2(Math.max(0, (q.cx - ox) * face), q.cy - oy), a = Math.max(.55, Math.min(Math.PI - .58, to));
  const ux = Math.sin(a), uy = Math.cos(a);
  const near = Math.hypot(q.cx - ox, q.cy - oy) - Math.min(q.w / 2 / Math.max(.05, ux), q.h / 2 / Math.max(.05, Math.abs(uy))) - 12;
  const side = ((face > 0 ? W - ox : ox) - 8) / ux;
  const up = uy < 0 ? (oy - (cardFoot === null ? 8 : cardFoot + 10)) / -uy : (y - 3 - oy) / Math.max(.05, uy);
  return { a, steep: Math.abs(a - to) > .2, len: Math.max(.24, Math.min(near, side, up) / H - window.TailzuBlip.FINGER) };
}
/** How he shows it this time: a way they are given, that there is room for here, and not the last one. */
function pickWay(len) {
  const all = String(K.str("desktop.guide.showWays", SHOW_WAYS.join("+"))).split(/[+,\s]+/).filter((n) => SHOW_WAYS.includes(n));
  // (Held still, he simply stands and points.)
  if (reduced) return "point";
  const fit = all.filter((n) => n !== "reach" || len > .62);
  return pick(fit.length ? fit : ["point"], SHOW.last);
}
/** What he does about it this frame, for his performer (shared/blip.js aim); null when he is not showing anything. */
function showAim(t, x, y, H, rc) {
  if (BODY.kind !== "show" || !SHOW.at) return null;
  const q = shownAt(), face = BODY.face, cardFoot = rc && S.cur ? S.cur.y + S.cur.h : null, arm = armTo(q, x, y, H, face, cardFoot);
  if (!SHOW.way) { SHOW.way = SHOW.last = pickWay(arm.len); SHOW.from = t; }
  // Nearly over his head: his neck goes up to it.
  if (arm.steep) SHOW.way = SHOW.last = "crane";
  const hx = (q.cx - x) * face, hy = q.cy - (y - .7 * H), d = Math.hypot(hx, hy) || 1, ux = Math.max(0, hx / d), uy = hy / d;
  const look = [ux, Math.max(-1, Math.min(1, uy * 1.1))], v = typeof blipSpeaking !== "undefined" && blipSpeaking ? speechLevel() : 0, e = t - SHOW.from;
  if (SHOW.way === "crane") {
    // Over toward it, as far as there is window; up on it too, the more the higher it is (the card over him has its own say).
    // (To the other side: his head comes home first, and then he turns: stepBody.)
    const room = ((face > 0 ? W - x : x) - 8) / H - .3, turning = BODY.face * BODY.faceK < 0;
    return { look, v, head: { x: turning ? 0 : Math.max(0, Math.min(K.num("desktop.guide.showCrane", .46) * Math.max(.35, ux), room)) + (reduced ? 0 : .012 * Math.sin(e * 2.1)), lift: .16 + .5 * Math.max(0, -uy), tilt: .16 + .16 * ux + (reduced ? 0 : .04 * Math.sin(e * 1.7)) } };
  }
  const reach = SHOW.way === "reach", most = reach ? K.num("desktop.guide.showReach", 1.15) : .42;
  // Two small taps at it once his arm is there, and the arm never quite still after.
  const tap = reduced || e < .7 ? 0 : e < 1.7 ? -.07 * Math.abs(Math.sin((e - .7) * Math.PI * 2)) : .008 * Math.sin(e * 2.6);
  return { look, v, arm: { a: arm.a, len: Math.max(.24, Math.min(most, arm.len) + tap * (reach ? 1 : .6)), finger: 1 }, head: { x: reach ? .07 * ux : .02, lift: .03, tilt: (reach ? .13 : .07) * ux } };
}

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
  // On his way to another spot (the mark sent him clear of it): he shows it once he is there.
  if (kind === "travel" && SHOW.at && t < SHOW.until + .1) { SHOW.until = t + holdS(); SHOW.way = ""; }
  // Aside, with no room for his arm on that side: back to the middle first, and then he shows it.
  if (kind === "show" && BODY.kind !== "show" && BODY.kind !== "step" && !reduced) {
    const q = shownAt(), to = q.cx >= companionSpot().x + BODY.x ? 1 : -1;
    if (BODY.x * to > 24 && Math.abs(q.cy - (companionSpot().y - BODY.H * .45)) < Math.abs(q.cx - companionSpot().x) * 1.5) { SHOW.step = true; SHOW.stepBy = t + 2; }
  }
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
  const speed = kind === "step" ? BODY_WALKS[BODY.base] || .75 : BODY_WALKS[BODY.base];
  const room = Math.max(0, Math.min(K.num("desktop.guide.bodyWalkPx", 90), W / 2 - BODY.H * .5 - 8));
  if (kind === "step") {
    const go = Math.min(Math.abs(BODY.x), speed * 1.25 * BODY.H * dt);
    if (BODY.x) BODY.face = -Math.sign(BODY.x);
    BODY.x -= Math.sign(BODY.x) * go;
    SHOW.until = t + holdS();
    if (Math.abs(BODY.x) < 1 || t > SHOW.stepBy) { SHOW.step = false; SHOW.way = ""; }
  } else if (speed && !reduced && room > 10 && kind !== "travel") {
    if (BODY.walkTo === null || Math.abs(BODY.walkTo - BODY.x) < 2) {
      let next = BODY.x;
      for (let i = 0; i < 6 && Math.abs(next - BODY.x) < room * .6; i++) next = (Math.random() * 2 - 1) * room;
      BODY.walkTo = next;
    }
    const d = BODY.walkTo - BODY.x, step = Math.sign(d) * Math.min(Math.abs(d), speed * BODY.H * dt);
    // (Not backwards, while his head is still coming home before he turns.)
    if (!(BODY.headOut > .08 && step * BODY.faceK < 0)) BODY.x += step;
    if (step) BODY.face = Math.sign(step);
  } else if (kind !== "travel" && Math.abs(BODY.x) > room) BODY.x += (Math.sign(BODY.x) * room - BODY.x) * (1 - Math.exp(-dt * 3));
  // Facing: where he walks; standing, toward what he points at, else toward the middle of the window.
  if (kind === "show" && SHOW.at) { const q = shownAt(), d = q.cx - (companionSpot().x + BODY.x);
    // (Showing it already, and it goes on over him, a little to one side and then to the other, as a drawing does: that is
    // not worth turning round for each time.)
    if (Math.abs(d) > (SHOW.way ? Math.max(14, .3 * Math.abs(q.cy - (companionSpot().y - BODY.H * .45))) : 2)) BODY.face = Math.sign(d);
  }
  else if (kind === "step") { /* the way he is going */ }
  else if (!speed && kind !== "travel") BODY.face = BODY.x > 6 ? -1 : 1;
  // Never with his head out to one side: turned over with him, it would whip his antenna, and the card's line, across.
  if (!(BODY.face * BODY.faceK < 0 && BODY.headOut > .08)) BODY.faceK += (BODY.face - BODY.faceK) * (reduced ? 1 : 1 - Math.exp(-dt * 10));
  if (Math.abs(BODY.faceK - BODY.face) < .01) BODY.faceK = BODY.face;
}

/** Him, drawn: on the window's floor where he has walked to, and his antenna up into the card when it is there. */
function drawBody(t, ms, dt, rc, o) {
  // Not yet where Blip is (his window on its way there): nothing of him, and the pill still has him.
  if (BODY.hidden) return;
  stepBody(t, ms, dt);
  // "Remove the bot, just talk" (messages.js look): nothing of him drawn while a question is up, only his voice; the pill
  // still lets go of him, so there is no Blip anywhere until the question is over.
  if (S.shown && typeof lookBlipHidden === "function" && lookBlipHidden()) { BODY.ball = null; BODY.plug = null; BODY.lines.length = 0; BODY.arms.length = 0; bodyAfterFrame(t); return; }
  const p = bodyPerformer(), sp = companionSpot();
  const x = sp.x + BODY.x, y = sp.y - BODY.lift, H = BODY.H;
  // The card hangs from his antenna: it stays up and pointing at the card through every move (shared/blip.js hold), and
  // his head stays clear of the card (bodyLiftRoom).
  const hangs = rc && S.cur ? clamp(o.tether) : 0;
  if (typeof p.hold === "function") p.hold(hangs, hangs ? bodyLiftRoom(y, H) : 0);
  if (typeof p.aim === "function") p.aim(showAim(t, x, y, H, rc));
  const v = S.state === "listening" ? S.levelTo : typeof blipSpeaking !== "undefined" && blipSpeaking ? speechLevel() : 0;
  // A turn squeezes him through nothing, as the walker does; never quite to nothing.
  const fk = Math.abs(BODY.faceK) < .06 ? (BODY.faceK < 0 ? -.06 : .06) : BODY.faceK;
  ctx.save();
  if (fk !== 1) { ctx.translate(x, 0); ctx.scale(fk, 1); ctx.translate(-x, 0); }
  const r = p.draw(ctx, x, y, H, ms, v);
  ctx.restore();
  BODY.ball = r && r.ball ? [x + (r.ball[0] - x) * fk, r.ball[1]] : null;
  BODY.headOut = r && r.over ? Math.abs(r.over) : 0;
  armsDrawn(r, x, fk, H);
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

/**
 * HIS ARM HELD OUT AND HIS HEAD CRANED OVER, FOR HIS WINDOW'S SHAPE: a few boxes along the arm and one round his head, as they
 * are on the screen (the last frames', as the antenna's line has them: bodyLineBox) and, his arm being quick, where they will
 * be by the time the shape is on the screen. Small ones, along it: a click beside his arm is the app's below.
 */
function armsDrawn(r, x, fk, H) {
  const on = (q) => [x + (q[0] - x) * fk, q[1]], L = BODY.arms, line = r && r.arm ? r.arm.map(on) : null;
  // His head only while it is out of the box he stands in (bodyBox).
  const head = r && r.head && Math.abs(r.head[0] - x) > H * .2 ? on(r.head) : null;
  if (!line && !head && (!L.length || L[L.length - 1].none)) return;
  const boxes = [];
  if (line) for (let i = 1; i < line.length; i++) boxes[i - 1] = boxAbout([line[i - 1], line[i]], H * .075 + 3);
  if (head) boxes[3] = boxAbout([head, BODY.ball || head], H * .24);
  const was = L.length ? L[L.length - 1] : null, on3 = (d) => Math.max(-60, Math.min(60, d * 3));
  if (line && was && was.line) for (let i = 1; i < line.length; i++) {
    const ahead = [line[i - 1], line[i]].map((q, n) => [q[0] + on3(q[0] - was.line[i - 1 + n][0]), q[1] + on3(q[1] - was.line[i - 1 + n][1])]);
    boxes[i - 1] = boxAbout([line[i - 1], line[i], ...ahead], H * .075 + 3);
  }
  L.push({ at: now(), none: !line && !head, boxes, line });
  if (L.length > 60) L.shift();
}
const boxAbout = (pts, by) => { const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]); return [Math.min(...xs) - by, Math.min(...ys) - by, Math.max(...xs) + by, Math.max(...ys) + by]; };
function bodyArmBoxes() {
  const L = BODY.arms, since = now() - LINE_SEEN_MS, out = [];
  while (L.length > 1 && L[1].at < since) L.shift();
  for (let i = 0; i < 4; i++) {
    let b = null;
    for (const f of L) { const q = f.boxes[i]; if (q) b = b ? [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])] : q.slice(); }
    if (b) out.push({ x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] });
  }
  return out;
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
  BODY.plug = null; BODY.lines.length = 0; BODY.arms.length = 0; BODY.headOut = 0; dropMark();
  // The next time he comes out of the pill he is as he stands there, with nothing left over from this one.
  bodyPerf = null;
  wake();
};
const showBeforeBody = handlers.show;
handlers.show = (m) => {
  // A new question: nothing of the last one's is marked any more.
  dropMark();
  // Here already (a conversation's next question, a new one on his way home): the pill is told again that he is. An app
  // from before ask.js blipWith gave him back to the pill at every question, and had to be told, or there were two of him.
  if (bodyOn() && BODY.out && !BODY.hidden) PLAN.drawn = Math.min(PLAN.drawn, 1);
  if (bodyOn() && !BODY.out) arrive();
  // A new question while he was on his way home: he stays, and goes over to his spot again.
  else if (bodyOn() && PLAN.phase === "leaving") { PLAN.gen++; PLAN.phase = "here"; if (PLAN.goWait) { const w = PLAN.goWait; PLAN.goWait = null; w.resolve(false); } walkToSpot(); }
  showBeforeBody(m);
};
