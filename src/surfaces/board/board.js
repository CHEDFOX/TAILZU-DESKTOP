// THE BOARD: an idea taught on the screen. The screen dims under a tint, a board comes up on it, and the lesson is drawn on
// it a step at a time, by hand, as Ask says each step (TAILZU-BACKEND agent/lesson.ts writes it; the relay brings it).
//
// What it is sent, as notes from the relay (any other page of ours may send the same):
//   { open: true, title }     the tint and an empty board
//   { items: [ … ] }           marks drawn on the board, in order: box, circle, underline, highlight, arrow, number, label,
//                              path; every place in BOARD UNITS, 0 to 1000 across and down a square in the middle of the board
//   { clear: true }            the board wiped, for the next drawing
//   { …, after: ms }           not before then, counted from the lesson's first step: the pen keeps pace with the voice
//   { close: true }            the board and the tint go
//   { open: true, glass: true } a drawing they asked for ("draw a star"): no board and no tint, the marks straight on the
//                              screen, over whatever is there (TAILZU-BACKEND agent/sketch.ts)
// A mark may say its own `color` ("#e5484d"), `fill: true`, and `now: true` (there at once, not drawn again).
// A lesson goes by itself when Ask's card does, and from its own ×. A drawing stays: until its ×, a "clear it", the next
// one, or desktop.board.glassMs.
"use strict";
(function () {
  const bridge = window.tailzuSurface;
  if (!bridge) return;
  const K = window.TailzuKnobs;
  bridge.knobs().then((k) => K.setKnobs(k)).catch(() => {});
  bridge.onKnobs((k) => K.setKnobs(k));

  const canvas = document.getElementById("c");
  const g = canvas.getContext("2d");
  let W = 0, H = 0, dpr = 1;
  const now = () => performance.now();
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const reduced = () => K.bool("desktop.guide.reducedMotion", false);
  function size() {
    dpr = window.devicePixelRatio || 1;
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    place();
    wake();
  }
  window.addEventListener("resize", size);

  // ---- the board's place --------------------------------------------------------------------------------------------
  const B = { on: false, at: 0, offAt: 0, title: "", rect: null, sq: null, t0: 0, seq: 0, timers: [], marks: [], close: null, glass: false, till: null };
  // Its window is the left of the screen (desktop.board.area of it): Ask's card and Blip keep the right, untinted.
  let displays = [];
  function fit() {
    const d = displays.find((x) => x.primary) || displays[0];
    if (!d) return;
    const a = K.num("desktop.board.area", 0.68);
    bridge.bounds({ x: d.work.x, y: d.work.y, width: Math.round(d.work.width * a), height: d.work.height });
  }
  // AT REST ON WINDOWS IT IS SMALL, NOT HIDDEN. A window of ours hidden there and shown again hears the pointer move and never
  // hears it press, so from the second drawing on its × did nothing (scripts/boardDraws.js, on a real Windows). One clear
  // pixel that takes no click is kept instead; opened, it has its full size again at once, before the window's own word of it.
  const KEPT = /Windows/i.test(navigator.userAgent);
  let small = false;
  function rest() {
    const d = displays.find((x) => x.primary) || displays[0];
    if (!KEPT || !d || !K.bool("desktop.board.kept", true)) { bridge.show(false); return; }
    small = true;
    bridge.bounds({ x: d.work.x, y: d.work.y, width: 1, height: 1 });
  }
  function grow() {
    if (!small) return;
    small = false;
    fit();
    const d = displays.find((x) => x.primary) || displays[0];
    W = Math.round(d.work.width * K.num("desktop.board.area", 0.68)); H = d.work.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  function place() {
    const x = Math.round(W * K.num("desktop.board.left", 0.06)), y = Math.round(H * K.num("desktop.board.top", 0.07));
    const w = Math.round(W * K.num("desktop.board.width", 0.84)), h = Math.round(H * K.num("desktop.board.height", 0.86));
    B.rect = { x, y, w, h };
    const pad = K.num("desktop.board.pad", 36), head = K.num("desktop.board.titleH", 56);
    const side = Math.max(80, B.glass ? Math.min(w, h) : Math.min(w - 2 * pad, h - 2 * pad - head));
    B.sq = B.glass ? { x: x + (w - side) / 2, y: y + (h - side) / 2, s: side } : { x: x + (w - side) / 2, y: y + head + (h - head - side) / 2, s: side };
    B.close = { x: x + w - 46, y: y + 14, w: 32, h: 32 };
    for (const m of B.marks) m.build();
    placeX();
    shape();
  }
  /** A drawing's ×: beside its top right corner, inside the window, wherever the drawing is. */
  function placeX() {
    if (!B.glass) return;
    let r = -Infinity, t = Infinity;
    for (const m of B.marks) {
      for (const st of m.strokes) for (const [x, y] of st.pts) { r = Math.max(r, x); t = Math.min(t, y); }
      if (m.fill) { r = Math.max(r, m.fill.x + m.fill.w); t = Math.min(t, m.fill.y); }
      if (m.text && m.textAt) { r = Math.max(r, m.textAt[0] + textWidth(m) / 2); t = Math.min(t, m.textAt[1] - m.textSize * .6); }
    }
    if (!Number.isFinite(r)) { B.close = null; return; }
    B.close = { x: Math.max(4, Math.min(W - 36, r + 10)), y: Math.max(4, Math.min(H - 36, t - 26)), w: 32, h: 32 };
  }
  const FONT = (px) => `600 ${Math.round(px)}px Caveat, "Segoe Print", cursive`;
  function textWidth(m) { g.font = FONT(m.textSize); return g.measureText(m.text).width; }
  const ux = (v) => B.sq.x + clamp(Number(v), -50, 1050) / 1000 * B.sq.s;
  const uy = (v) => B.sq.y + clamp(Number(v), -50, 1050) / 1000 * B.sq.s;
  const okNums = (a, n) => Array.isArray(a) && a.length === n && a.every((v) => Number.isFinite(Number(v)));

  // ---- a hand's line --------------------------------------------------------------------------------------------------
  function rand(seed) { let a = seed | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /** Points along a line as a hand draws it: every few px, nudged across the line by slow, seeded waves. */
  function hand(pts, rnd, amp) {
    const out = [];
    let total = 0;
    const seg = [0];
    for (let i = 1; i < pts.length; i++) { total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(total); }
    const n = Math.max(2, Math.ceil(total / 5) + 1);
    const w1 = rnd() * 6, w2 = rnd() * 6, f1 = 2 + rnd() * 3, f2 = 5 + rnd() * 4;
    let j = 1;
    for (let k = 0; k < n; k++) {
      const s = total * k / (n - 1);
      while (j < seg.length - 1 && seg[j] < s) j++;
      const a = pts[j - 1], b = pts[j], L = Math.max(1e-6, seg[j] - seg[j - 1]), u = clamp((s - seg[j - 1]) / L);
      const x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u;
      const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L, p = s / Math.max(1, total);
      const off = amp * (Math.sin(p * f1 * Math.PI + w1) * .7 + Math.sin(p * f2 * Math.PI + w2) * .3);
      out.push([x + nx * off, y + ny * off]);
    }
    return { pts: out, len: total };
  }
  const ellipse = (cx, cy, rx, ry, a0, sweep) => { const p = []; const n = Math.max(24, Math.ceil(sweep * Math.max(rx, ry) / 4)); for (let i = 0; i <= n; i++) { const t = a0 + sweep * i / n; p.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); } return p; };

  /** One of the lesson's marks: its strokes and its words, made in this window's px, again whenever the board moves. */
  function mark(it, seq) {
    const kind = String(it.kind || "");
    const rnd0 = rand(seq * 7919 + 13);
    const m = { kind, strokes: [], fill: null, text: "", textAt: null, textSize: 0, start: 0, dur: 0, len: 0, seq, build: null };
    m.color = typeof it.color === "string" && /^#[0-9a-f]{6}$/i.test(it.color) ? it.color : "";
    m.inside = it.fill === true;
    m.text = typeof it.text === "string" ? it.text.replace(/\s+/g, " ").trim().slice(0, 48) : "";
    m.build = () => {
      const rnd = rand(seq * 7919 + 13), amp = K.num("desktop.board.wobble", 1.4);
      m.strokes = []; m.fill = null; m.textAt = null;
      const frame = okNums(it.frame, 4) ? [ux(it.frame[0]), uy(it.frame[1]), ux(Number(it.frame[0]) + Number(it.frame[2])) - ux(it.frame[0]), uy(Number(it.frame[1]) + Number(it.frame[3])) - uy(it.frame[1])] : null;
      const pt = (p) => (okNums(p, 2) ? [ux(p[0]), uy(p[1])] : okNums(p, 4) ? [ux(Number(p[0]) + Number(p[2]) / 2), uy(Number(p[1]) + Number(p[3]) / 2)] : null);
      const at = pt(it.at);
      m.textSize = Number.isFinite(Number(it.size)) ? clamp(Number(it.size) / 1000 * B.sq.s, 14, B.glass ? 260 : 72) : clamp(.052 * B.sq.s, 18, 44);
      switch (kind) {
        case "path": {
          const pts = (Array.isArray(it.points) ? it.points.slice(0, 64) : []).map(pt);
          if (pts.length < 2 || pts.some((p) => !p)) return false;
          m.strokes.push(hand(it.closed ? pts.concat([pts[0]]) : pts, rnd, amp));
          if (m.text) m.textAt = [pts[0][0], pts[0][1] - m.textSize];
          break;
        }
        case "box": case "highlight": case "underline": {
          if (!frame) return false;
          const [x, y, w, h] = frame;
          if (kind === "box") m.strokes.push(hand([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y + 4]], rnd, amp));
          else if (kind === "underline") m.strokes.push(hand([[x, y + h + 4], [x + w, y + h + 2]], rnd, amp * .6));
          else m.fill = { x, y, w, h };
          if (m.text) m.textAt = [x + w / 2, y - m.textSize * .8];
          break;
        }
        case "circle": {
          if (!frame) return false;
          const [x, y, w, h] = frame;
          m.strokes.push(hand(ellipse(x + w / 2, y + h / 2, w / 2 + 6, h / 2 + 5, -1.8 + rnd() * .2, Math.PI * 2.12), rnd, amp));
          if (m.text) m.textAt = [x + w / 2, y - m.textSize * .8];
          break;
        }
        case "arrow": {
          const a = pt(it.from), b = pt(it.to);
          if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1]) < 8) return false;
          const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L, bow = .12 * L, c = [mx + nx * bow, my + ny * bow];
          const curve = []; for (let i = 0; i <= 24; i++) { const u = i / 24, v = 1 - u; curve.push([v * v * a[0] + 2 * v * u * c[0] + u * u * b[0], v * v * a[1] + 2 * v * u * c[1] + u * u * b[1]]); }
          m.strokes.push(hand(curve, rnd, amp));
          const tx = b[0] - c[0], ty = b[1] - c[1], tl = Math.hypot(tx, ty) || 1, ex = tx / tl, ey = ty / tl, hl = 13, an = .5;
          const barb = (s) => [b[0] - hl * (ex * Math.cos(an) - s * ey * Math.sin(an)), b[1] - hl * (ey * Math.cos(an) + s * ex * Math.sin(an))];
          m.strokes.push(hand([barb(1), b, barb(-1)], rnd, amp * .3));
          if (m.text) m.textAt = [a[0], a[1] - m.textSize * .7];
          break;
        }
        case "number": {
          const n = Math.round(Number(it.n));
          if (!at || !(n >= 1 && n <= 9)) return false;
          m.strokes.push(hand(ellipse(at[0], at[1], 16, 16, -1.6, Math.PI * 2.1), rnd, amp * .5));
          m.textAt = at; m.text = String(n); m.textSize = 22;
          break;
        }
        case "label": {
          if (!at || !m.text) return false;
          m.textAt = at;
          break;
        }
        default: return false;
      }
      m.len = m.strokes.reduce((s, st) => s + st.len, 0) + (m.fill ? m.fill.w : 0);
      m.dur = it.now === true ? 1 : Math.min(1600, 280 + m.len / 1.3 + (m.text ? 120 + m.text.length * 34 : 0));
      void rnd0;
      return true;
    };
    return m.build() ? m : null;
  }

  // ---- what it is told ----------------------------------------------------------------------------------------------
  function command(d) {
    if (!d || typeof d !== "object") return;
    if (d.close === true) { close(); return; }
    if (d.open === true) {
      for (const t of B.timers.splice(0)) clearTimeout(t);
      clearTimeout(B.till);
      B.glass = d.glass === true;
      if (B.glass) B.till = setTimeout(close, Math.max(5000, K.num("desktop.board.glassMs", 600000)));
      B.on = true; B.at = now(); B.offAt = 0; B.t0 = 0; B.marks = []; B.seq += 1;
      B.title = typeof d.title === "string" ? d.title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
      grow();
      place();
      bridge.show(true);
    }
    if (!B.on) return;
    const after = Number(d.after);
    if (Number.isFinite(after) && after >= 0) {
      if (!B.t0) B.t0 = now();
      const wait = B.t0 + Math.min(after, 120000) - now();
      if (wait > 40) { const seq = B.seq; B.timers.push(setTimeout(() => { if (B.on && B.seq === seq) step(d); }, wait)); return; }
    }
    step(d);
  }
  function step(d) {
    if (d.clear === true) { B.marks = []; tellBlip(null); }
    let t = now();
    for (const m of B.marks) t = Math.max(t, m.start + m.dur * .75);
    for (const it of (Array.isArray(d.items) ? d.items : []).slice(0, 40)) {
      const m = mark(it, B.marks.length + 1 + B.seq * 1000);
      if (!m) continue;
      m.start = reduced() ? now() : t;
      t = m.start + m.dur * .75;
      B.marks.push(m);
    }
    while (B.marks.length > K.num("desktop.board.inkMax", 90)) B.marks.shift();
    if (B.glass) { placeX(); shape(); }
    wake();
  }
  function close() {
    for (const t of B.timers.splice(0)) clearTimeout(t);
    clearTimeout(B.till);
    clearTimeout(onAt); onAt = null;
    if (!B.on) return;
    B.on = false; B.offAt = now();
    tellBlip(null);
    shape();
    wake();
  }

  // ---- drawing ------------------------------------------------------------------------------------------------------
  /** Blip shows them what is being drawn, as the pen gets to it (agent/guide/body.js SHOWING THEM); null: nothing any more. */
  function tellBlip(m) {
    let shows = null;
    if (m) {
      const xs = [], ys = [];
      for (const st of m.strokes) for (const [x, y] of st.pts) { xs.push(x); ys.push(y); }
      if (m.fill) { xs.push(m.fill.x, m.fill.x + m.fill.w); ys.push(m.fill.y, m.fill.y + m.fill.h); }
      if (m.textAt && !xs.length) { const w = textWidth(m) / 2; xs.push(m.textAt[0] - w, m.textAt[0] + w); ys.push(m.textAt[1] - m.textSize / 2, m.textAt[1] + m.textSize / 2); }
      if (!xs.length) return;
      const x = Math.min(...xs), y = Math.min(...ys);
      shows = { x: Math.round(window.screenX + x), y: Math.round(window.screenY + y), w: Math.round(Math.max(...xs) - x), h: Math.round(Math.max(...ys) - y) };
    }
    try { bridge.note("guide", { shows }); } catch { /* he looks elsewhere */ }
  }
  let raf = 0;
  function wake() { if (!raf) raf = requestAnimationFrame(frame); }
  function rr(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function frame() {
    raf = 0;
    const t = now();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!B.on && !B.offAt) return;
    const inMs = K.num("desktop.board.inMs", 380), outMs = K.num("desktop.board.outMs", 260);
    const k = B.on ? (reduced() ? 1 : clamp((t - B.at) / inMs)) : clamp(1 - (t - B.offAt) / outMs);
    if (!B.on && k <= 0) { B.offAt = 0; B.marks = []; rest(); return; }
    const e = k * k * (3 - 2 * k);
    // The app's look (bots.app, as Ask's card follows it): white paper and ink; else the slate and its amber.
    const bots = K.bool("bots.app", false);
    const ink = bots ? "#0a0a0a" : K.color("desktop.guide.inkColor", "#E8A23C"), chalk = bots ? "#0a0a0a" : "#F3E2C6";
    g.globalAlpha = e;
    if (!B.glass) paper(bots, ink, e);
    else { g.save(); }
    cross(bots);
    let moving = marks(t, e, k, bots, ink, chalk);
    g.restore();
    g.globalAlpha = 1;
    if (moving || !B.on) wake();
  }

  /** The board itself: the tint, the slate or paper, its squares and its title. Leaves the slide-in's move on the canvas. */
  function paper(bots, ink, e) {
    // The tint, fading out at its right edge into the part of the screen Ask's card has.
    const tint = g.createLinearGradient(W * .82, 0, W, 0);
    tint.addColorStop(0, K.str("desktop.board.tint", "rgba(12,10,9,.62)"));
    tint.addColorStop(1, "rgba(12,10,9,0)");
    g.fillStyle = tint;
    g.fillRect(0, 0, W, H);
    const r = B.rect;
    g.save();
    g.translate(0, (1 - e) * 18);
    rr(r.x, r.y, r.w, r.h, 22);
    g.shadowColor = "rgba(0,0,0,.45)"; g.shadowBlur = 40; g.shadowOffsetY = 18;
    g.fillStyle = bots ? "#ffffff" : K.str("desktop.board.slate", "#1b1f1d"); g.fill();
    g.shadowBlur = 0; g.shadowOffsetY = 0;
    g.strokeStyle = bots ? "#e6e6e6" : "rgba(243,226,198,.12)"; g.lineWidth = 1; g.stroke();
    // Squared paper, faintly: the drawing's scale, felt more than seen.
    const q = B.sq;
    g.strokeStyle = bots ? "rgba(10,10,10,.05)" : "rgba(243,226,198,.05)";
    for (let i = 0; i <= 10; i++) {
      g.beginPath(); g.moveTo(q.x + q.s * i / 10, q.y); g.lineTo(q.x + q.s * i / 10, q.y + q.s); g.stroke();
      g.beginPath(); g.moveTo(q.x, q.y + q.s * i / 10); g.lineTo(q.x + q.s, q.y + q.s * i / 10); g.stroke();
    }
    if (B.title) {
      g.font = `600 ${Math.round(clamp(r.w / 22, 20, 34))}px Caveat, "Segoe Print", cursive`;
      g.fillStyle = ink; g.textBaseline = "middle"; g.textAlign = "left";
      g.fillText(B.title, r.x + 28, r.y + 34);
    }
  }
  /** Its ×; a drawing's has a round of paper under it, to be seen on any screen. */
  function cross(bots) {
    const c = B.close;
    if (!c) return;
    if (B.glass) {
      g.beginPath(); g.arc(c.x + 16, c.y + 16, 13, 0, Math.PI * 2);
      g.fillStyle = bots ? "rgba(255,255,255,.92)" : "rgba(27,31,29,.88)"; g.shadowColor = "rgba(0,0,0,.3)"; g.shadowBlur = 8; g.fill(); g.shadowBlur = 0;
    }
    g.strokeStyle = bots ? "#5c5c5c" : "rgba(243,226,198,.55)"; g.lineWidth = 2; g.lineCap = "round";
    g.beginPath(); g.moveTo(c.x + 10, c.y + 10); g.lineTo(c.x + 22, c.y + 22); g.moveTo(c.x + 22, c.y + 10); g.lineTo(c.x + 10, c.y + 22); g.stroke();
  }
  /** The marks, each drawn as far as it has got; true while any is still being drawn. On the bare screen each stroke has a
   *  light edge under it, so that it reads on a white page and a dark one alike. */
  function marks(t, e, k, bots, ink0, chalk0) {
    let moving = k < 1;
    g.lineCap = "round"; g.lineJoin = "round";
    for (const m of B.marks) {
      if (t < m.start) { moving = true; continue; }
      if (!m.told) { m.told = true; tellBlip(m); }
      const p = reduced() ? 1 : clamp((t - m.start) / m.dur);
      if (p < 1) moving = true;
      const ink = m.color || ink0, chalk = m.color || (B.glass ? ink0 : chalk0);
      const halo = B.glass ? (lightInk(ink) ? "rgba(0,0,0,.6)" : "rgba(255,255,255,.92)") : "";
      const lineP = m.text ? Math.min(1, p / .7) : p;
      const drawn = m.len * (.4 * lineP + .6 * lineP * lineP * (3 - 2 * lineP));
      const width = K.num("desktop.board.inkWidth", 3.2) * (B.glass ? K.num("desktop.board.glassInk", 1.7) : 1);
      const glow = !bots && !B.glass;
      /** The strokes as far as the pen has got, in one ink. */
      const trace = (color, w) => {
        let left = drawn;
        g.strokeStyle = color; g.lineWidth = w;
        for (const st of m.strokes) {
          if (left <= 0) break;
          g.beginPath();
          let acc = 0;
          g.moveTo(st.pts[0][0], st.pts[0][1]);
          for (let i = 1; i < st.pts.length; i++) {
            const d = Math.hypot(st.pts[i][0] - st.pts[i - 1][0], st.pts[i][1] - st.pts[i - 1][1]);
            if (acc + d > left) { const f = (left - acc) / Math.max(1e-6, d); g.lineTo(st.pts[i - 1][0] + (st.pts[i][0] - st.pts[i - 1][0]) * f, st.pts[i - 1][1] + (st.pts[i][1] - st.pts[i - 1][1]) * f); break; }
            acc += d; g.lineTo(st.pts[i][0], st.pts[i][1]);
          }
          g.stroke();
          left -= st.len;
        }
      };
      if (halo) trace(halo, width + 4);
      // Filled in once its outline is there.
      if (m.inside && m.strokes.length && p > .6) {
        g.save(); g.globalAlpha = e * .9 * clamp((p - .6) / .4); g.fillStyle = ink; g.shadowBlur = 0;
        g.beginPath(); m.strokes[0].pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); g.restore();
      }
      if (m.fill) {
        g.save(); g.globalAlpha = e * (bots ? .1 : .28); g.fillStyle = ink;
        g.fillRect(m.fill.x, m.fill.y, m.fill.w * lineP, m.fill.h); g.restore();
      }
      g.shadowColor = glow ? "rgba(232,162,60,.45)" : "transparent"; g.shadowBlur = glow ? 6 : 0;
      trace(ink, width);
      g.shadowBlur = 0;
      if (m.text && m.textAt) {
        const tp = m.strokes.length || m.fill ? clamp((p - .55) / .45) : p;
        if (tp > 0) {
          g.font = `600 ${Math.round(m.textSize)}px Caveat, "Segoe Print", cursive`;
          g.textBaseline = "middle"; g.textAlign = "left";
          const w = g.measureText(m.text).width, x = m.textAt[0] - w / 2, y = m.textAt[1];
          const pad = 4 + m.textSize * .16;   // a slanted hand leans past its own width
          g.save(); g.beginPath(); g.rect(x - pad, y - m.textSize, (w + 2 * pad) * tp, m.textSize * 2); g.clip();
          if (halo) { g.strokeStyle = halo; g.lineWidth = 6; g.strokeText(m.text, x, y + 1); }
          g.fillStyle = m.kind === "number" ? ink : chalk; g.fillText(m.text, x, y + 1); g.restore();
        }
      }
    }
    return moving;
  }
  /** A light colour, that a white edge would not show up. */
  function lightInk(c) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
    return !!m && (.299 * parseInt(m[1], 16) + .587 * parseInt(m[2], 16) + .114 * parseInt(m[3], 16)) > 175;
  }

  // ---- its × takes a click; nothing else does -------------------------------------------------------------------
  function shape() {
    const c = B.close;
    try { bridge.shape(B.on && c ? [{ x: c.x, y: c.y, w: c.w, h: c.h }] : []); } catch { /* no shapes here */ }
  }
  const onX = (e) => { const c = B.close; return B.on && c && e.clientX >= c.x && e.clientX <= c.x + c.w && e.clientY >= c.y && e.clientY <= c.y + c.h; };
  // A press Windows never brings (above): the pointer kept on the × for a moment says the same.
  let onAt = null;
  window.addEventListener("mousemove", (e) => {
    const on = onX(e);
    try { bridge.mouse(on); } catch { /* shapes instead */ }
    if (!on || !KEPT) { clearTimeout(onAt); onAt = null; return; }
    if (onAt === null) { const seq = B.seq; onAt = setTimeout(() => { onAt = null; if (B.on && B.seq === seq) close(); }, Math.max(300, K.num("desktop.board.restOnXMs", 1500))); }
  });
  document.addEventListener("mouseleave", () => { clearTimeout(onAt); onAt = null; });
  window.addEventListener("mousedown", (e) => { if (onX(e)) close(); });

  // ---- what the app and its pages tell it ------------------------------------------------------------------------
  let helloTimer = null;
  function hello() { bridge.request("/v1/surface/board/hello", {}).catch(() => {}); }
  bridge.onMessage((m) => {
    if (!m) return;
    if (m.type === "hello") {
      displays = Array.isArray(m.displays) ? m.displays : [];
      if (small) rest(); else { fit(); size(); }
      hello();
      clearInterval(helloTimer);
      helloTimer = setInterval(hello, 120000);
      return;
    }
    if (m.type === "displays") { displays = Array.isArray(m.displays) ? m.displays : []; if (small) rest(); else { fit(); size(); } return; }
    if (m.type === "event" && m.name === "ask" && m.data && m.data.shown === false) { if (!B.glass) close(); return; }
    if (m.type === "note" && m.data) command(m.data);
  });
  size();
})();
