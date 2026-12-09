// THE TYPE BOX REMEMBERS, in the window (capability DraftKeep; the rules are draftKeepCore.js, loaded first).
//
// A TextField or a MentionField whose props carry `keep: { box, path }` keeps its words. Here is what the rules need of the window:
//   the record    per account and box in localStorage ("tz.draft.<account>.<box>"), and in memory for this run; another account
//                 signing in finds none of the last one's, and signing out empties it (chrome.js signOutHere).
//   the server    GET <path> through the window's signed-in request (backend.js api); PUT <path> { value, from } with the same
//                 token, sent with keepalive so one made as the window closes still goes.
//   the paint     land() seeds the screen's state from the records before it is drawn (draftKeepLand), the nodes register the kept
//                 fields they draw (draftKeepNode), and after each paint draftKeepMount says which came onto the screen (asked
//                 for), which stayed (their state compared with the record: a setState, a clearState, a paste is a change) and
//                 which went (what waits is sent).
//   typing        a plain box's input (navigation.js) and the @ field's draft (mention.js mfWrite) call draftKeepTyped.
//   the window    blur, hidden and quit send what waits; focus pushes or asks again; the live event draft:<box> is for the
//                 keeper, never a reload (live.js).
// The words of a draft are never logged.

/** This run's own id: the server's live event carries it back, and our own write is then nothing to fetch. Made once, when first needed. */
let DK_FROM = "";
function dkFrom() {
  if (DK_FROM) return DK_FROM;
  let id = "";
  try {
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      id = Array.from(window.crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch { id = ""; }
  DK_FROM = "w" + (id || Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
  return DK_FROM;
}
const DK_PREFIX = "tz.draft.";

/** The kept fields this paint drew: box → { box, path, statePath, shape }. */
let DK_PENDING = new Map();
/** The kept fields on screen since the last paint. */
let DK_ON = new Map();
/** A screen landed (fetched, or its kept copy shown): every kept field on it has come onto the screen. */
let DK_LANDED = false;
/** This run's records, by account then box. localStorage is the copy that survives; this is the one read. */
let DK_MEM = new Map();

function dkAccount() { return typeof userId === "function" ? userId() : ""; }

function dkStore() { try { return window.localStorage || null; } catch { return null; } }

/** The records of the account signed in. A different account than the last one here: the last one's are taken away first. */
function dkMine() {
  const who = dkAccount();
  if (!who) return null;
  let mine = DK_MEM.get(who);
  if (mine) return mine;
  mine = new Map();
  DK_MEM = new Map([[who, mine]]);
  const store = dkStore();
  if (store) {
    try {
      const was = store.getItem(DK_PREFIX + "who");
      if (was !== who) { dkWipe(store); store.setItem(DK_PREFIX + "who", who); }
    } catch { /* this run only */ }
  }
  return mine;
}

function dkWipe(store) {
  const keys = [];
  for (let i = 0; i < store.length; i++) { const k = store.key(i); if (typeof k === "string" && k.indexOf(DK_PREFIX) === 0) keys.push(k); }
  for (const k of keys) store.removeItem(k);
}

function dkRead(box) {
  const mine = dkMine();
  if (!mine) return null;
  if (mine.has(box)) return mine.get(box);
  let r = null;
  const store = dkStore();
  if (store) { try { const raw = store.getItem(DK_PREFIX + dkAccount() + "." + box); r = raw ? JSON.parse(raw) : null; } catch { r = null; } }
  mine.set(box, r);
  return r;
}

function dkWrite(box, r) {
  const mine = dkMine();
  if (!mine) return;
  mine.set(box, r);
  const store = dkStore();
  if (!store) return;
  try {
    const key = DK_PREFIX + dkAccount() + "." + box;
    if (r.value === null && !r.dirty) store.removeItem(key); else store.setItem(key, JSON.stringify(r));
  } catch { /* kept for this run */ }
}

/** PUT with the window's token, its answer read; a refusal carries its status (a 400 is not tried again with the same words). */
async function dkPut(path, body) {
  if (typeof path !== "string" || path[0] !== "/") throw new Error("not an API path");
  const res = await authedFetch(ENV.baseUrl + path, {
    method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!res.ok) { const e = new Error("draft → " + res.status); e.status = res.status; throw e; }
  try { return await res.json(); } catch { return {}; }
}

const DK = new DraftKeeper({
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h),
  get: (path) => api(path, undefined, "GET"),
  put: (path, body) => dkPut(path, body),
  read: (box) => dkRead(box),
  write: (box, r) => dkWrite(box, r),
  get from() { return dkFrom(); },
  quietMs: () => K.num("desktop.draft.quietMs", DK_QUIET_MS),
});

/** A `keep` prop worth keeping: { box, path }, a short name and an API path. */
function dkKeepOf(keep) {
  if (!keep || typeof keep !== "object") return null;
  const box = typeof keep.box === "string" ? keep.box : "";
  const path = typeof keep.path === "string" ? keep.path : "";
  if (!box || box.length > 80 || !/^[\w.:-]+$/.test(box) || path[0] !== "/") return null;
  return { box, path };
}

/** A kept field being drawn: registered for after the paint; its attribute for a plain box ("" for none). */
function draftKeepNode(keep, statePath, shape) {
  const k = dkKeepOf(keep);
  if (!k || !statePath || !dkAccount()) return "";
  DK_PENDING.set(k.box, { box: k.box, path: k.path, statePath: String(statePath), shape });
  return ' data-keep="' + esc(k.box) + '"';
}

/** Before a paint: nothing drawn yet. */
function draftKeepBegin() { DK_PENDING = new Map(); }

/** The field of a kept box, as the rules see it: its value in the screen's state, and how a value is put in. */
function dkField(f) {
  return {
    shape: f.shape,
    read: () => stateAt(f.statePath),
    write: (v) => {
      if (f.shape === "mention") {
        setStatePath(f.statePath, Object.assign({}, v));
        if (typeof mentionKeepWrite === "function") mentionKeepWrite(f.statePath, v);
        return;
      }
      setStatePath(f.statePath, v);
      // Drawn again on its own turn (never inside the paint that is finishing): the box and whatever reads its words. The same
      // screen, so the field with the focus keeps it and its caret (live.js holdView).
      const sc = CURRENT_SCREEN;
      Promise.resolve().then(() => { if (CURRENT_SCREEN === sc && DK_ON.has(f.box)) repaint(); });
    },
  };
}

/** Every TextField and MentionField with a `keep` in a tree. */
function dkWalk(n, out) {
  if (!n || typeof n !== "object") return out;
  const p = n.props || {};
  if (n.type === "TextField" && p.keep && n.bind && n.bind.value) out.push({ keep: p.keep, statePath: n.bind.value, shape: "text" });
  if (n.type === "MentionField" && p.keep && p.draftPath) out.push({ keep: p.keep, statePath: p.draftPath, shape: "mention" });
  for (const c of n.children || []) dkWalk(c, out);
  if (n.fallback) dkWalk(n.fallback, out);
  return out;
}

/**
 * A screen landed: its state is the server's, which for a kept box is empty. The records go in before it is drawn, so the box
 * never shows empty first and the @ field's "the draft arrived empty" (a send) is not read into a box that is only coming back.
 */
function draftKeepLand(screen) {
  DK_LANDED = true;
  if (!screen || !dkAccount()) return;
  for (const f of dkWalk(screen.root, [])) {
    const k = dkKeepOf(f.keep);
    if (!k) continue;
    DK.attach(k.box, k.path, null);
    const v = DK.seed(k.box, stateAt(f.statePath), f.shape);
    if (v !== undefined) setStatePath(f.statePath, v);
  }
}

/** After a paint: which kept fields came, stayed or went. */
function draftKeepMount(same) {
  const landed = DK_LANDED;
  DK_LANDED = false;
  const was = DK_ON;
  DK_ON = DK_PENDING;
  DK_PENDING = new Map();
  if (DK_ON.size) dkWire();
  for (const [box, f] of DK_ON) {
    DK.attach(box, f.path, dkField(f));
    if (landed || !same || !was.has(box)) DK.appear(box);
    else DK.change(box, stateAt(f.statePath), f.shape);
  }
  for (const box of was.keys()) if (!DK_ON.has(box)) DK.leave(box);
}

/** The words in a kept box changed (typing, a chip, a pick). */
function draftKeepTyped(box) {
  const f = DK_ON.get(box);
  if (f) DK.change(box, stateAt(f.statePath), f.shape);
}

/** Leaving for another screen: what waits goes now. */
function draftKeepFlush() { DK.flushAll(); }

/** The live event draft:<box> (live.js). */
function draftKeepLive(box, data) { DK.live(String(box || ""), data); }

/** Signing out: this account's kept words go, here and in storage. */
function draftKeepClear() {
  DK.clear();
  DK_MEM = new Map();
  DK_ON = new Map();
  const store = dkStore();
  if (store) { try { dkWipe(store); } catch { /* nothing kept */ } }
}

/**
 * The window: losing the focus, hidden or closing sends what waits (the record is written already: that is what survives); the
 * focus back asks again, or pushes a change that did not go. Listened for from the first kept box drawn, never before.
 */
let DK_WIRED = false;
function dkWire() {
  if (DK_WIRED || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  DK_WIRED = true;
  window.addEventListener("blur", () => DK.flushAll());
  window.addEventListener("focus", () => DK.focus());
  window.addEventListener("pagehide", () => DK.flushAll());
  window.addEventListener("beforeunload", () => DK.flushAll());
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") DK.flushAll(); else DK.focus(); });
  }
}

/** Whether a draft arriving in an @ field is the kept one coming back (not a paste): the field then does not take the focus. */
function draftKeepIsKept(keep, value) {
  const k = dkKeepOf(keep);
  if (!k || dkEmpty(value)) return false;
  return dkSame(value, dkRecord(dkRead(k.box)).value, "mention");
}
