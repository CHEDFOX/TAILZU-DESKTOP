// THE TYPE BOX REMEMBERS (capability DraftKeep): the rules, with nothing of the window in them (draftKeepCore.test.js).
//
// A box the server marks with `keep: { box, path }` keeps what was typed in it and not sent: on this computer (a record per
// account and box, which is what survives a quit) and on the server (GET / PUT `path`), so the person's phone and their other
// computers show the same words. draftKeep.js is the window's half: the record in localStorage, the requests, the timer, focus
// and quit, the live event. Everything that DECIDES is here, behind injected IO, so every rule is tested on its own.
//
// The record per box: { value, at, dirty }. `value` is what the box holds (null when empty), `at` the server's clock of the last
// value this computer got from it or gave to it (0 for never), `dirty` that there is a change the server has not taken yet.
//
// The same box can be written by a plain box (a string) on one device and an @ field (a MentionDraft object) on another, so each
// field reads either shape: a plain box given an object shows its `text`, an @ field given a string takes it as its text with no
// chips. Values are what the server takes: a string, a flat object of string values, or null. Empty (an empty string, an object
// whose `text` is empty) is null, as the server stores it.

const DK_MENTION_KEYS = ["text", "toId", "toName", "bot", "botName", "thingId", "thingTitle"];
const DK_QUIET_MS = 1200;
const DK_MAX_KEYS = 12;

/** A value as the server keeps it: a non-empty string, a flat object of strings with a non-empty `text`, or null. */
function dkNorm(v) {
  if (typeof v === "string") return v ? v : null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  if (typeof v.text !== "string" || !v.text) return null;
  const out = {};
  let n = 0;
  for (const k of Object.keys(v)) {
    if (n >= DK_MAX_KEYS) break;
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (typeof v[k] !== "string") continue;
    out[k] = v[k];
    n++;
  }
  return out;
}

/** The words of either shape. */
function dkText(v) {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && typeof v.text === "string") return v.text;
  return "";
}

/** Either shape as an @ field's draft: a string is its text, with no chips. */
function dkMention(v) {
  const out = {};
  for (const k of DK_MENTION_KEYS) out[k] = "";
  if (typeof v === "string") { out.text = v; return out; }
  if (v && typeof v === "object") for (const k of DK_MENTION_KEYS) if (typeof v[k] === "string") out[k] = v[k];
  return out;
}

/** A value in a field's own shape: "text" (a plain box: a string) or "mention" (an @ field: a draft object). */
function dkShape(v, shape) {
  return shape === "mention" ? dkMention(dkNorm(v)) : dkText(dkNorm(v));
}

const dkEmpty = (v) => dkNorm(v) === null;

/** One string per value, the same for the same words: compared in the field's shape when one is given. */
function dkKey(v, shape) {
  const n = dkNorm(v);
  if (n === null) return "";
  if (shape === "text") return "t" + dkText(n);
  if (shape === "mention") { const m = dkMention(n); return "m" + JSON.stringify(DK_MENTION_KEYS.map((k) => m[k])); }
  return "v" + JSON.stringify(n);
}
const dkSame = (a, b, shape) => dkKey(a, shape) === dkKey(b, shape);

/** A record as read back from storage: always { value, at, dirty }. */
function dkRecord(r) {
  if (!r || typeof r !== "object") return { value: null, at: 0, dirty: false };
  const at = Number(r.at);
  return { value: dkNorm(r.value), at: Number.isFinite(at) && at > 0 ? at : 0, dirty: r.dirty === true };
}

/**
 * The boxes of one run of the window.
 *
 * io: { setTimer(fn, ms), clearTimer(h), get(path) -> Promise<{ value, at }>, put(path, body) -> Promise<{ at }>, read(box) -> record
 * or null, write(box, record), from (this run's own id), quietMs() }. A field: { shape, read() (its value now), write(value) (put a
 * value in it and in the screen's state, in its own shape, without disturbing the caret) }.
 */
class DraftKeeper {
  constructor(io) {
    this.io = io;
    this.boxes = new Map();
  }

  box(box) {
    let s = this.boxes.get(box);
    if (!s) {
      s = { path: "", field: null, timer: null, putting: false, again: false, rejected: null, edits: 0, gets: 0 };
      this.boxes.set(box, s);
    }
    return s;
  }
  rec(box) { return dkRecord(this.io.read(box)); }
  save(box, r) { this.io.write(box, { value: dkNorm(r.value), at: r.at || 0, dirty: r.dirty === true }); }

  /** Where the box is kept on the server, and the field showing it now (null: none on screen). */
  attach(box, path, field) {
    const s = this.box(box);
    if (path) s.path = path;
    s.field = field || null;
  }

  /**
   * Before a box is drawn: what should be in it. Words already there that the record does not hold (the server started the box
   * with words) are a fresh edit of this person's, kept and recorded; else the record's words, in the field's shape, so the box
   * never shows empty first. Undefined: leave it as it is.
   */
  seed(box, cur, shape) {
    const r = this.rec(box);
    if (!dkEmpty(cur) && !dkSame(cur, r.value, shape)) { this.change(box, cur, shape); return undefined; }
    if (r.value !== null && !dkSame(cur, r.value, shape)) return dkShape(r.value, shape);
    return undefined;
  }

  /** A kept box came onto the screen (a landing, a refresh, a mount): fill it, then push what waits or ask the server. */
  appear(box) {
    const s = this.box(box);
    if (s.field) {
      const v = this.seed(box, s.field.read(), s.field.shape);
      if (v !== undefined) s.field.write(v);
    }
    if (this.rec(box).dirty) this.flush(box); else this.fetch(box);
  }

  /** The words changed (typing, a paste, a chip, a send clearing the box). */
  change(box, value, shape) {
    const s = this.box(box);
    const r = this.rec(box);
    // The same words as kept: nothing (an adopt from the server lands here, and must not echo back).
    if (dkSame(value, r.value, shape)) return;
    s.edits++;
    // A plain box writing into a record an @ field made keeps nothing of the chips: what it shows is all it has.
    const next = dkNorm(shape === "mention" ? dkMention(value) : value);
    this.save(box, { value: next, at: r.at, dirty: true });
    if (s.timer) { this.io.clearTimer(s.timer); s.timer = null; }
    // Emptied (most often a send): at once, so the other devices empty too.
    if (next === null) { this.flush(box); return; }
    const ms = Number(this.io.quietMs ? this.io.quietMs() : DK_QUIET_MS);
    s.timer = this.io.setTimer(() => { s.timer = null; this.flush(box); }, Number.isFinite(ms) && ms >= 0 ? ms : DK_QUIET_MS);
  }

  /** Send the waiting change now. One PUT at a time per box; one asked for while another is out goes when it is back. */
  flush(box) {
    const s = this.box(box);
    if (s.timer) { this.io.clearTimer(s.timer); s.timer = null; }
    const r = this.rec(box);
    if (!r.dirty || !s.path) return Promise.resolve();
    if (s.putting) { s.again = true; return Promise.resolve(); }
    const key = dkKey(r.value);
    // The server refused these very words (400): not sent again until they change.
    if (s.rejected !== null && s.rejected === key) return Promise.resolve();
    s.putting = true;
    s.again = false;
    const sent = r.value;
    const done = () => {
      s.putting = false;
      if (s.again && !s.timer) { s.again = false; void this.flush(box); }
    };
    let p;
    try { p = Promise.resolve(this.io.put(s.path, { value: sent, from: this.io.from })); } catch (e) { p = Promise.reject(e); }
    return p.then((ans) => {
      const at = Number(ans && ans.at);
      const now = this.rec(box);
      const atNow = Number.isFinite(at) && at > now.at ? at : now.at;
      s.rejected = null;
      // Still what the box holds: taken. Typed on since: still waiting (its PUT is already on the timer), only the clock moves.
      if (dkKey(now.value) === key) this.save(box, { value: now.value, at: atNow, dirty: false });
      else this.save(box, { value: now.value, at: atNow, dirty: true });
      done();
    }, (err) => {
      if (err && err.status === 400) s.rejected = key;
      done();
    });
  }

  /** Ask the server for the box. Its answer is taken only if nothing was typed since it was asked and it is newer. */
  fetch(box) {
    const s = this.box(box);
    if (!s.path) return Promise.resolve();
    const edits = s.edits;
    const ask = ++s.gets;
    let p;
    try { p = Promise.resolve(this.io.get(s.path)); } catch (e) { p = Promise.reject(e); }
    return p.then((ans) => {
      // Typed in since this was asked, or a newer ask is out: this answer is old news.
      if (s.edits !== edits || s.gets !== ask) return;
      const r = this.rec(box);
      if (r.dirty) { void this.flush(box); return; }
      const at = Number(ans && ans.at);
      if (!(Number.isFinite(at) && at > r.at)) return;
      this.adopt(box, ans.value, at);
    }, () => undefined);
  }

  /** The server's words, taken: the record first (so the field's own change that follows is the same words and sends nothing). */
  adopt(box, value, at) {
    const s = this.box(box);
    this.save(box, { value: dkNorm(value), at, dirty: false });
    if (s.field) s.field.write(dkShape(value, s.field.shape));
  }

  /** The field went away (another screen): what waits goes now. */
  leave(box) {
    const s = this.box(box);
    s.field = null;
    if (s.timer) void this.flush(box);
  }

  /** The window lost the focus, was hidden, or the app quits: every waiting change goes now. */
  flushAll() {
    for (const [box, s] of this.boxes) if (s.timer) void this.flush(box);
  }

  /** The window has the focus again: each box on screen pushes what waits (a PUT that failed, too), or asks the server. */
  focus() {
    for (const [box, s] of this.boxes) {
      if (!s.field) continue;
      if (this.rec(box).dirty) void this.flush(box); else void this.fetch(box);
    }
  }

  /**
   * The live event `draft:<box>` ({ from, at }; never the words). Our own write coming back is nothing; another device's is asked
   * for when the box is on screen, has nothing waiting, and the event is newer than what this computer has.
   */
  live(box, data) {
    if (!data || typeof data !== "object") return;
    if (data.from === this.io.from) return;
    const s = this.boxes.get(box);
    if (!s || !s.field) return;
    const r = this.rec(box);
    if (r.dirty) return;
    const at = Number(data.at);
    if (Number.isFinite(at) && at > r.at) void this.fetch(box);
  }

  /** Signing out: nothing of this account's is kept in memory either. */
  clear() {
    for (const s of this.boxes.values()) if (s.timer) this.io.clearTimer(s.timer);
    this.boxes.clear();
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { DraftKeeper, dkNorm, dkText, dkMention, dkShape, dkKey, dkSame, dkEmpty, dkRecord, DK_QUIET_MS };
}
