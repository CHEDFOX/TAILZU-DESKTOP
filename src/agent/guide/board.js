// The board: "explain the Pythagorean theorem", taught on the screen. The screen dims under a tint, a board comes up on
// it, and Ask draws on the board as it explains, step by step, with the pen's own hand (pen.js).
"use strict";

// What the server sends (agent "ui", act "board", passed on by ask.js; messages.js handlers.ui):
//   { open: true, title }    the tint and an empty board, the marks of the screen put away
//   { items: [ … ] }          marks drawn on the board, in order: the pen's kinds (box, circle, underline, highlight,
//                             arrow, number, label, path), every place in BOARD UNITS, 0 to 1000 across and down a
//                             square in the middle of the board, so a triangle drawn with equal sides has them
//   { clear: true }           the board wiped, for the next step's drawing
//   { …, after: ms }          not before then: when that step's sentence should start being said, counted from the
//                             first step (the server's estimate of the sentences before it), so the pen keeps pace
//                             with the voice instead of drawing the whole lesson at once
//   { close: true }           the board and the tint go
// The marks layer only (the screen's half): the card's half never draws it.
const BOARD = { on: false, title: "", at: 0, offAt: 0, rect: null, sq: null, seq: 0, n: 0, t0: 0, timers: [] };

/** Where the board stands: the left of the screen's middle, clear of Blip and the card, who go to the right (ask.js
 *  boardRect has the same numbers). Its square, for board units, is centred in it. */
function boardPlace() {
  const x = Math.round(W * K.num("desktop.board.left", 0.04)), y = Math.round(H * K.num("desktop.board.top", 0.07));
  const w = Math.round(W * K.num("desktop.board.width", 0.58)), h = Math.round(H * K.num("desktop.board.height", 0.86));
  BOARD.rect = { x, y, w, h };
  const pad = K.num("desktop.board.pad", 36), head = K.num("desktop.board.titleH", 56);
  const side = Math.max(80, Math.min(w - 2 * pad, h - 2 * pad - head));
  BOARD.sq = { x: x + (w - side) / 2, y: y + head + (h - head - side) / 2, s: side };
}

const bx = (v) => BOARD.sq.x + (Math.max(-50, Math.min(1050, Number(v))) / 1000) * BOARD.sq.s;
const by = (v) => BOARD.sq.y + (Math.max(-50, Math.min(1050, Number(v))) / 1000) * BOARD.sq.s;
const bpt = (p) => (Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(Number(n))) ? [bx(p[0]), by(p[1])] : null);
const bframe = (f) => {
  if (!Array.isArray(f) || f.length !== 4 || !f.every((n) => Number.isFinite(Number(n)))) return null;
  const x0 = bx(f[0]), y0 = by(f[1]);
  return [x0, y0, bx(Number(f[0]) + Number(f[2])) - x0, by(Number(f[1]) + Number(f[3])) - y0];
};
const bspot = (s) => (Array.isArray(s) && s.length === 4 ? bframe(s) : bpt(s));

/** One of the server's board items as a pen mark, in this window's px. Anything else about it is dropped. */
function boardMark(it) {
  if (!it || typeof it !== "object") return null;
  const m = { id: "b" + BOARD.seq + ":" + (++BOARD.n), kind: String(it.kind || "") };
  if (typeof it.text === "string") m.text = it.text;
  if (it.frame) m.frame = bframe(it.frame);
  if (it.at) m.at = bspot(it.at);
  if (it.from) m.from = bspot(it.from);
  if (it.to) m.to = bspot(it.to);
  if (Array.isArray(it.points)) m.points = it.points.slice(0, 64).map(bpt);
  if (it.closed === true) m.closed = true;
  if (Number.isFinite(Number(it.n))) m.n = Number(it.n);
  // Writing on a board is bigger than a note on a screen: its labels' size, in board units (40 is a line of text).
  if (Number.isFinite(Number(it.size))) m.size = Math.max(14, Math.min(72, Number(it.size) / 1000 * BOARD.sq.s));
  else if (m.kind === "label") m.size = Math.max(18, Math.min(44, 0.052 * BOARD.sq.s));
  m.board = true;
  return m;
}

function boardCommand(d) {
  if (!d || typeof d !== "object") return;
  if (d.close === true) {
    for (const t of BOARD.timers.splice(0)) clearTimeout(t);
    if (BOARD.on) { BOARD.on = false; BOARD.offAt = now(); fadeMarks(); }
    wake();
    return;
  }
  if (d.open === true) {
    // The screen's own marks go: the board is what is being talked about now.
    fadeMarks();
    for (const t of BOARD.timers.splice(0)) clearTimeout(t);
    BOARD.on = true; BOARD.at = now(); BOARD.offAt = 0; BOARD.seq += 1; BOARD.t0 = 0;
    BOARD.title = typeof d.title === "string" ? d.title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    boardPlace();
  }
  if (!BOARD.on) return;
  const after = Number(d.after);
  if (Number.isFinite(after) && after >= 0) {
    // The first step starts the clock, as its sentence starts being said; each later one waits for its own.
    if (!BOARD.t0) BOARD.t0 = now();
    const wait = BOARD.t0 + Math.min(after, 120000) - now();
    if (wait > 40) {
      const seq = BOARD.seq;
      BOARD.timers.push(setTimeout(() => { if (BOARD.on && BOARD.seq === seq) boardStep(d); }, wait));
      return;
    }
  }
  boardStep(d);
}

/** One step's change to the board: wiped, then drawn on. */
function boardStep(d) {
  if (d.clear === true) fadeMarks();
  if (Array.isArray(d.items)) for (const it of d.items.slice(0, 40)) { const m = boardMark(it); if (m) addMark(m); }
  wake();
}

/** The tint and the board, under the marks. True while it is still coming up or going away (the frame keeps going). */
function drawBoard(ms) {
  if (!BOARD.on && !BOARD.offAt) return false;
  if (!BOARD.rect) boardPlace();
  const inMs = K.num("desktop.board.inMs", 380), outMs = K.num("desktop.board.outMs", 260);
  const k = BOARD.on ? (reduced ? 1 : clamp((ms - BOARD.at) / inMs)) : clamp(1 - (ms - BOARD.offAt) / outMs);
  if (!BOARD.on && k <= 0) { BOARD.offAt = 0; return false; }
  const e = k * k * (3 - 2 * k);
  const bots = BOTS();
  ctx.save();
  // The tint over the whole screen: what is under it is still there, quieter.
  ctx.globalAlpha = e;
  ctx.fillStyle = bots ? K.color("desktop.board.tintLight", "rgba(250,250,250,.72)") : K.color("desktop.board.tint", "rgba(12,10,9,.62)");
  ctx.fillRect(0, 0, W, H);
  // The board: a dark slate (or white paper), rising a little as it comes.
  const r = BOARD.rect, lift = (1 - e) * 18;
  const g = ctx;
  g.translate(0, lift);
  g.beginPath();
  const rad = 22;
  g.moveTo(r.x + rad, r.y); g.arcTo(r.x + r.w, r.y, r.x + r.w, r.y + r.h, rad); g.arcTo(r.x + r.w, r.y + r.h, r.x, r.y + r.h, rad);
  g.arcTo(r.x, r.y + r.h, r.x, r.y, rad); g.arcTo(r.x, r.y, r.x + r.w, r.y, rad); g.closePath();
  g.shadowColor = "rgba(0,0,0,.45)"; g.shadowBlur = 40; g.shadowOffsetY = 18;
  g.fillStyle = bots ? K.color("desktop.board.paper", "#ffffff") : K.color("desktop.board.slate", "#1b1f1d");
  g.fill();
  g.shadowBlur = 0; g.shadowOffsetY = 0;
  g.lineWidth = 1; g.strokeStyle = bots ? "#e6e6e6" : "rgba(243,226,198,.12)"; g.stroke();
  // A faint grid on the square, as squared paper: the drawing's scale, felt more than seen.
  const q = BOARD.sq;
  g.save();
  g.beginPath(); g.rect(r.x + 1, r.y + 1, r.w - 2, r.h - 2); g.clip();
  g.strokeStyle = bots ? "rgba(0,0,0,.05)" : "rgba(243,226,198,.05)";
  for (let i = 0; i <= 10; i++) {
    g.beginPath(); g.moveTo(q.x + q.s * i / 10, q.y); g.lineTo(q.x + q.s * i / 10, q.y + q.s); g.stroke();
    g.beginPath(); g.moveTo(q.x, q.y + q.s * i / 10); g.lineTo(q.x + q.s, q.y + q.s * i / 10); g.stroke();
  }
  g.restore();
  // Its title, written across the top.
  if (BOARD.title) {
    g.font = `600 ${Math.round(Math.max(20, Math.min(34, r.w / 22)))}px Caveat, "Segoe Print", cursive`;
    g.fillStyle = bots ? "#0a0a0a" : K.color("desktop.guide.inkColor", "#E8A23C");
    g.textBaseline = "middle";
    g.fillText(BOARD.title, r.x + 28, r.y + 34);
  }
  ctx.restore();
  return k < 1;
}
