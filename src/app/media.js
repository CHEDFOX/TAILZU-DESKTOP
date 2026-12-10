// SEND A FILE AND PLAY A SOUND, in the app window: the Bots app's media
// actions (backend shared/types/sdui.ts section 3d). Loaded after sdui/,
// whose session, state and painting it uses (api's base, bearer, setStatePath,
// stateAt, repaint, run, toast); sdui/actions.js's run() hands it the actions.
//
//   uploadFile   the system's chooser for the kind asked (a picture, a video,
//                any file); a screenshot is the Mac's own (drag over an area,
//                or Space and click a window: main.js app:captureScreen), a
//                picture where there is none; "clipboard" what was pasted into
//                a box (mediaPasted), or else the picture on the clipboard
//                (main.js app:readClipboardImage). Sent to the server's path with
//                the session (multipart, one `file` part) with its progress in
//                state as it goes, and the answer in state at the end.
//   playAudio    one sound at a time: a server path fetched with the session,
//   stopAudio    or an https address; decoded and played here (Web Audio, so
//                the page's media policy is untouched); how far it is goes
//                into state. Kept decoded for the window's life.
//
// Each belongs to the screen it started on: painting another screen stops it
// (sdui/navigation.js paint calls mediaLeave). A tick of progress repaints the screen
// without taking a click in flight or the caret from the field being typed in.
"use strict";

/** The most a file may be: the upload route's own limit (backend media/types.ts CAP_MAX). */
const MEDIA_MAX = 50 * 1024 * 1024;
const MEDIA_ACCEPT = { photo: "image/*", screenshot: "image/*", camera: "image/*", video: "video/*", file: "" };

/** "820 B", "412 KB", "3.4 MB". */
function mediaSize(bytes) {
  const b = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (b < 1024) return Math.round(b) + " B";
  if (b < 1024 * 1024) return Math.round(b / 1024) + " KB";
  const mb = b / 1024 / 1024;
  return (mb < 10 ? mb.toFixed(1).replace(/\.0$/, "") : String(Math.round(mb))) + " MB";
}
/** "0:02", "1:05". */
function mediaClock(seconds) {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}
function mediaPct(done, total) {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0 || done <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}
/** What the screen reads while a file goes. */
function mediaProgress(name, kind, sent, total) {
  const pct = mediaPct(sent, total);
  return { name, kind, pct, percent: pct + "%", size: mediaSize(total) };
}
/** What the screen reads while a sound plays. */
function mediaPlayState(id, at, of) {
  const a = mediaClock(at), o = mediaClock(of);
  return { id, pct: mediaPct(at, of), at: a, of: o, time: of > 0 ? a + " / " + o : a };
}
/**
 * A refused upload in words a person can read: the file routes word what is
 * wrong with a file (too big, a kind not read, a reader not on yet) for a
 * person, so 413, 415, 422, 503 and 504 say what the server said; the rest get
 * this window's own words.
 */
function mediaRefusal(status, body) {
  let parsed = {};
  try { parsed = JSON.parse(body) || {}; } catch { /* a page, not an answer */ }
  const said = typeof parsed.message === "string" && parsed.message.trim() && parsed.message.length <= 240 ? parsed.message.trim() : "";
  if (status === 401 || status === 403) return K.txt("error.unauthorized", "Your session has expired. Sign in again to continue.");
  if (status === 429) return K.txt("error.rateLimited", "Too many requests. Wait a moment, then try again.");
  if (status === 404 && parsed.code === "media_off") return K.txt("media.filesOff", "Sending files isn't switched on yet.");
  if ([413, 415, 422, 503, 504].indexOf(status) !== -1 && said) return said;
  return K.txt("media.sendFailed", "Couldn't send that file. Try again.");
}
/** "$state.x" in a path or an address, each value made safe for a URL. */
function mediaFill(url) {
  // A string a screen expression made (sdui/v2/data.js) is data, whatever it holds: a person's own words that read
  // like a token must not pull other stored values into the address this fetches.
  if (typeof v2Literal === "function" && v2Literal(url)) return url;
  return String(url || "").replace(/\$state\.[A-Za-z0-9_.]*[A-Za-z0-9_]/g, (m) => {
    const v = stateAt(m.slice(7));
    return v == null ? "" : encodeURIComponent(String(v));
  });
}
/** A server path of this app's (fetched with the session) or an https address; nothing else. */
function mediaSource(url) {
  if (typeof url !== "string" || !url) return null;
  if (url[0] === "/" && url[1] !== "/" && url.indexOf("..") === -1) return { path: url };
  if (/^https:\/\/[^\s/]+(\/|$)/i.test(url)) return { web: url };
  return null;
}
const mediaIsPath = (p) => typeof p === "string" && p[0] === "/" && p[1] !== "/" && p.indexOf("..") === -1;
/**
 * What a file was picked as, for the screen (`up.kind`, `sent.picked`): the pick the action asked for, except that a file
 * pasted or dropped into a box ("clipboard") that is not a picture is a "file". The box's row draws a file on its way as a
 * picture's square for a picture pick and as a tile with its name for anything else (TAILZU-BACKEND ask.ts boxFiles).
 */
function mediaKindOf(pick, file) {
  if (pick !== "clipboard") return pick;
  return /^image\//i.test(String((file && file.type) || "")) ? "clipboard" : "file";
}

/**
 * THIS WINDOW'S OWN COPY OF A PICTURE, as an image source the screen can draw (`{ url }`, a blob: address made from the file
 * itself), as the phone keeps the picture still on the phone (its media.ts `pic`). It needs nothing from the server, so the
 * picture shows even where the server keeps no bytes to link to. Not for anything that is not a picture. The newest few are
 * kept for the window's life (a failed send puts the files back in the box); older ones are let go.
 */
const MEDIA_PICS = [];
function mediaLocalPic(file) {
  if (!file || !/^image\//i.test(String(file.type || ""))) return null;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  let url;
  try { url = URL.createObjectURL(file); } catch { return null; }
  MEDIA_PICS.push(url);
  while (MEDIA_PICS.length > K.num("desktop.media.keptPictures", 32)) {
    try { URL.revokeObjectURL(MEDIA_PICS.shift()); } catch { /* already gone */ }
  }
  return { url };
}

/** A file's name without a folder or a trick in it. */
function mediaName(name, fallback) {
  const base = String(name == null ? "" : name).split(/[/\\]/).pop() || "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, "").replace(/^[.\s]+/, "").trim().slice(0, 120);
  return clean || fallback;
}

// ---------------------------------------------------------------------------
// Painting while something moves
// ---------------------------------------------------------------------------

let MEDIA_POINTER = false;
let MEDIA_WANTS_PAINT = false;
window.addEventListener("pointerdown", () => { MEDIA_POINTER = true; }, true);
window.addEventListener("pointerup", () => { MEDIA_POINTER = false; if (MEDIA_WANTS_PAINT) mediaPaint(); }, true);

/**
 * Repaint for a tick of progress. Not under a pressed pointer (the element
 * being clicked would be replaced between press and release, and the click
 * lost: it waits for the release), and the field being typed in keeps its
 * caret.
 */
function mediaPaint() {
  if (MEDIA_POINTER) { MEDIA_WANTS_PAINT = true; return; }
  MEDIA_WANTS_PAINT = false;
  const a = document.activeElement;
  const path = a && a.getAttribute ? a.getAttribute("data-bind") : null;
  const sel = path && typeof a.selectionStart === "number" ? [a.selectionStart, a.selectionEnd] : null;
  repaint();
  if (!path) return;
  const el = Array.from(document.querySelectorAll("[data-bind]")).find((x) => x.getAttribute("data-bind") === path);
  if (!el) return;
  try { el.focus(); if (sel) el.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ }
}

const mediaTop = () => STACK[STACK.length - 1] || null;
const mediaSet = (path, value) => { if (path) setStatePath(path, value); };

// ---------------------------------------------------------------------------
// Send a file
// ---------------------------------------------------------------------------

/** The system's chooser; null when nothing was chosen. */
function mediaChoose(kind) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = MEDIA_ACCEPT[kind] || "";
    input.style.display = "none";
    let done = false;
    const finish = (f) => { if (done) return; done = true; try { input.remove(); } catch {} resolve(f || null); };
    input.addEventListener("change", () => finish(input.files && input.files[0]));
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

/** A screenshot: the Mac's own picker where there is one, else a picture from this computer. */
async function mediaScreenshot() {
  const cap = window.tailzuApp && typeof window.tailzuApp.captureScreen === "function" ? await window.tailzuApp.captureScreen() : null;
  if (cap && cap.bytes) return new File([cap.bytes], mediaName(cap.name, "Screenshot.png"), { type: "image/png" });
  if (cap && cap.cancelled) return null;
  if (cap && cap.why === "screen") toast(K.txt("desktop.media.shotOff", "Screen Recording is off for X0 Bot, so pick a picture instead."));
  return mediaChoose("screenshot");
}

// ---------------------------------------------------------------------------
// A picture pasted into a box (PasteFiles; backend docs/copy-paste.md)
// ---------------------------------------------------------------------------

let MEDIA_PASTED = null;    // the file a paste handed over, for the uploadFile (pick "clipboard") the box's on.onPasteFiles runs

/** The files a paste carries: a picture copied from a page or an app, files copied in Finder or Explorer. None for words. */
function mediaPasteFiles(dt) {
  if (!dt) return [];
  const keep = (list) => list.filter((f) => f && f.size > 0);
  let files = [];
  try { files = keep(Array.from(dt.files || [])); } catch { files = []; }
  if (files.length) return files;
  try { return keep(Array.from(dt.items || []).filter((it) => it.kind === "file").map((it) => it.getAsFile())); } catch { return []; }
}

/**
 * A PASTE INTO A BOX THAT TAKES FILES (a field's on.onPasteFiles): the files it carries go on the message, one upload
 * each, as a picked photo does; true when it took them. Words stay words — a paste that carries words of its own (a
 * cell from a sheet, a paragraph from a document, which come with a picture of themselves) is left to the box, and only
 * one whose words are nothing, or just the copied files' names (Finder's), is taken as the files. Decided at once, so
 * the box's own paste is stopped before any of it is sent.
 */
async function mediaPasted(e, action) {
  const dt = e && e.clipboardData;
  const files = mediaPasteFiles(dt);
  if (!files.length || !action) return false;
  let words = "";
  try { words = String(dt.getData("text/plain") || ""); } catch { words = ""; }
  const names = new Set(files.map((f) => String(f.name || "").trim()));
  if (words.split(/[\r\n]+/).some((w) => w.trim() && !names.has(w.trim()))) return false;
  e.preventDefault();
  await mediaTakeFiles(files, action);
  return true;
}

/** Each file through the box's own action (an uploadFile with pick "clipboard"), one after another, as a paste or a drop. */
async function mediaTakeFiles(files, action) {
  for (const f of files.slice(0, Math.max(1, K.num("desktop.paste.mostFiles", 8)))) {
    MEDIA_PASTED = f;
    try { await run(action); } finally { MEDIA_PASTED = null; }
  }
}

// ---------------------------------------------------------------------------
// Files dropped on a type box (shareIn.js asks)
// ---------------------------------------------------------------------------

/**
 * THE TYPE BOX UNDER A DROP, when it takes files (its field carries on.onPasteFiles: data-pf, or an @ field's own): the
 * box (the field's nearest framed ancestor, else the field) and the action a paste of files would run, or null. Files
 * dropped there go on the message exactly as pasted ones do; dropped anywhere else they are a share (shareIn.js).
 */
function mediaDropBox(x, y) {
  const fields = Array.from(document.querySelectorAll("[data-pf], .tz-mf-in"));
  for (const f of fields) {
    const action = f.__tzPaste || null;
    if (!action) continue;
    const box = mediaBoxOf(f);
    const r = box.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const slack = 8;
    if (x >= r.left - slack && x <= r.right + slack && y >= r.top - slack && y <= r.bottom + slack) return { box, action };
  }
  return null;
}

/** A field's type box: its nearest ancestor drawn with a border (the kit's inputBox), a few levels up at most. */
function mediaBoxOf(field) {
  let el = field.parentElement;
  for (let i = 0; el && i < 8; i++, el = el.parentElement) {
    if (el.id === "view") break;
    const cs = getComputedStyle(el);
    if (parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderBottomWidth) > 0) return el;
  }
  return field;
}

/** Files dropped on a type box that takes them: onto the message, as a paste. */
function mediaDropped(files, action) {
  return mediaTakeFiles(Array.from(files || []).filter((f) => f && f.size > 0), action);
}

/**
 * The file an uploadFile with pick "clipboard" sends: the one a paste handed over; asked for without one (the insert
 * card's Paste), the picture on the clipboard, read by the main process (the page may not read the clipboard itself).
 * Null when there is none, so the action's onCancel runs (Paste then falls back to the clipboard's words).
 */
async function mediaFromClipboard() {
  const f = MEDIA_PASTED;
  MEDIA_PASTED = null;
  if (f) return f;
  const read = window.tailzuApp && typeof window.tailzuApp.readClipboardImage === "function" ? await window.tailzuApp.readClipboardImage() : null;
  if (!read || !read.bytes || !read.bytes.byteLength) return null;
  return new File([read.bytes], mediaName(read.name, "Pasted picture.png"), { type: "image/png" });
}

let MEDIA_SENDING = null;   // { entry, xhr, stopped }

async function mediaUpload(a) {
  const failed = K.txt("media.sendFailed", "Couldn't send that file. Try again.");
  const entry = mediaTop();
  let file;
  try {
    file = a.pick === "clipboard" ? await mediaFromClipboard()
      : a.pick === "screenshot" ? await mediaScreenshot() : await mediaChoose(a.pick);
  } catch {
    return run(a.onError, K.txt("media.pickFailed", "Couldn't open your files. Try again."));
  }
  if (!file) return run(a.onCancel);
  // The cap: the action's, else the server's (media.maxBytes), and never over the upload route's own.
  const cap = Math.min(K.num("media.maxBytes", 52428800), MEDIA_MAX) || MEDIA_MAX;
  const max = Math.min(Number(a.maxBytes) || cap, cap);
  if (file.size > max) return run(a.onError, K.txt("media.tooBig", "That file is over {mb} MB, the most X0 Bot takes.").replace("{mb}", String(Math.round(max / 1024 / 1024))));
  const path = a.path || "/v1/files";
  if (!mediaIsPath(path)) return run(a.onError, failed);
  if (MEDIA_SENDING) { MEDIA_SENDING.stopped = true; try { MEDIA_SENDING.xhr.abort(); } catch {} }
  const name = mediaName(file.name, "file");
  const kind = mediaKindOf(a.pick, file);
  const me = { entry, xhr: new XMLHttpRequest(), stopped: false };
  MEDIA_SENDING = me;
  const show = (sent, total) => { if (!me.stopped && a.progressTo) { mediaSet(a.progressTo, mediaProgress(name, kind, sent, total)); mediaPaint(); } };
  show(0, file.size);
  let last = 0;
  const tok = await bearer();
  if (me.stopped) return;
  const xhr = me.xhr;
  const settled = new Promise((resolve) => {
    xhr.onload = () => resolve({ status: xhr.status, body: String(xhr.responseText || "") });
    xhr.onerror = () => resolve({ status: 0, body: "" });
    xhr.onabort = () => resolve(null);
    xhr.ontimeout = () => resolve({ status: 0, body: "" });
  });
  xhr.upload.onprogress = (e) => {
    const now = Date.now();
    const done = e.lengthComputable && e.loaded >= e.total;
    if (!done && now - last < K.num("desktop.media.progressMs", 150)) return;
    last = now;
    show(e.loaded, e.lengthComputable ? e.total : file.size);
  };
  xhr.open("POST", ENV.baseUrl + path);
  if (tok) xhr.setRequestHeader("Authorization", "Bearer " + tok);
  const form = new FormData();
  form.append("file", file, name);
  xhr.send(form);
  const res = await settled;
  if (MEDIA_SENDING === me) MEDIA_SENDING = null;
  if (me.stopped || !res) return;
  mediaSet(a.progressTo, undefined);
  if (res.status === 0) {
    mediaPaint();
    return run(a.onError, K.txt("error.network", "Couldn't reach X0 Bot. Check your connection and try again."));
  }
  if (res.status < 200 || res.status >= 300) {
    mediaPaint();
    return run(a.onError, mediaRefusal(res.status, res.body));
  }
  let answer;
  try { answer = JSON.parse(res.body); } catch { mediaPaint(); return run(a.onError, failed); }
  const bytes = Number(answer && answer.file && answer.file.bytes) || file.size;
  // The answer as the server gave it, with the name it was chosen with and its size in words, for the screen. `pic` is this
  // window's own copy of a picture (mediaLocalPic), else the server's signed link if it sent one; `picked`, what it was
  // picked as. The same shape the phone writes, so a screen that binds a picture to `sent.pic` draws it on either.
  const pic = mediaLocalPic(file) || (answer && answer.pic) || undefined;
  mediaSet(a.assignTo, Object.assign({}, answer, { name, size: mediaSize(bytes), pic, picked: kind }));
  mediaPaint();
  return run(a.onSuccess);
}

// ---------------------------------------------------------------------------
// Play a sound
// ---------------------------------------------------------------------------

let MEDIA_AC = null;          // one AudioContext for the window
let MEDIA_PLAYING = null;     // { entry, id, statePath, node, t0, dur, timer }
let MEDIA_PENDING = null;     // { entry, statePath, dropped }: fetched, not playing yet
const MEDIA_SOUNDS = new Map(); // address → decoded sound, for the window's life

function mediaStop() {
  const w = MEDIA_PENDING;
  MEDIA_PENDING = null;
  let changed = false;
  if (w) { w.dropped = true; if (w.statePath) { mediaSet(w.statePath, undefined); changed = true; } }
  const p = MEDIA_PLAYING;
  if (p) {
    MEDIA_PLAYING = null;
    clearInterval(p.timer);
    try { p.node.onended = null; p.node.stop(); } catch { /* already over */ }
    try { p.node.disconnect(); } catch { /* gone */ }
    if (p.statePath) { mediaSet(p.statePath, undefined); changed = true; }
  }
  return changed;
}

async function mediaSound(url, src) {
  const had = MEDIA_SOUNDS.get(url);
  if (had) return had;
  // The API's own sounds go with the account's token (renewed once on a 401); a sound from the web goes with none.
  const withToken = typeof authedFetch === "function" ? authedFetch : async (u, init) => {
    const tok = await bearer();
    return fetch(u, Object.assign({}, init, { headers: tok ? { Authorization: "Bearer " + tok } : {} }));
  };
  const res = src.path ? await withToken(ENV.baseUrl + src.path, { headers: {} }) : await fetch(src.web, { headers: {} });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let said = "";
    try { said = String(JSON.parse(text).message || ""); } catch { /* not JSON */ }
    const e = new Error("sound refused: " + res.status);
    e.words = res.status === 503 && said ? said : "";
    throw e;
  }
  const bytes = await res.arrayBuffer();
  if (!MEDIA_AC) MEDIA_AC = new AudioContext();
  const buf = await MEDIA_AC.decodeAudioData(bytes);
  MEDIA_SOUNDS.set(url, buf);
  if (MEDIA_SOUNDS.size > 40) MEDIA_SOUNDS.delete(MEDIA_SOUNDS.keys().next().value);
  return buf;
}

async function mediaPlay(a) {
  mediaStop();
  const failed = K.txt("media.playFailed", "Couldn't play that. Try again.");
  const id = String(a.id || a.url || "");
  const url = mediaFill(a.url);
  const src = mediaSource(url);
  if (!src) return run(a.onError, failed);
  const claim = { entry: mediaTop(), statePath: a.statePath, dropped: false };
  MEDIA_PENDING = claim;
  // Shown at once, so the press is answered while the sound is fetched.
  if (a.statePath) { mediaSet(a.statePath, mediaPlayState(id, 0, 0)); mediaPaint(); }
  try {
    const buf = await mediaSound(url, src);
    if (claim.dropped) return;
    MEDIA_PENDING = null;
    if (MEDIA_AC.state === "suspended") await MEDIA_AC.resume();
    const node = MEDIA_AC.createBufferSource();
    node.buffer = buf;
    node.connect(MEDIA_AC.destination);
    const me = { entry: claim.entry, id, statePath: a.statePath, node, t0: MEDIA_AC.currentTime, dur: buf.duration, timer: 0 };
    MEDIA_PLAYING = me;
    node.onended = () => {
      if (MEDIA_PLAYING !== me) return;
      if (mediaStop()) mediaPaint();
      void run(a.onEnd);
    };
    me.timer = setInterval(() => {
      if (MEDIA_PLAYING !== me || !a.statePath) return;
      mediaSet(a.statePath, mediaPlayState(id, Math.min(me.dur, MEDIA_AC.currentTime - me.t0), me.dur));
      mediaPaint();
    }, K.num("desktop.media.playTickMs", 250));
    node.start();
  } catch (e) {
    if (claim.dropped) return;
    if (MEDIA_PENDING === claim) MEDIA_PENDING = null;
    if (a.statePath) { mediaSet(a.statePath, undefined); mediaPaint(); }
    return run(a.onError, (e && e.words) || failed);
  }
}

// ---------------------------------------------------------------------------
// The hand-off from sdui/
// ---------------------------------------------------------------------------

/** run()'s media actions. */
function mediaRun(action) {
  switch (action.kind) {
    case "uploadFile": return mediaUpload(action);
    case "playAudio": return mediaPlay(action);
    case "stopAudio": if (mediaStop()) mediaPaint(); return undefined;
    default: return undefined;
  }
}

/** A screen is being painted: what belongs to another screen stops. */
function mediaLeave(entry) {
  if ((MEDIA_PLAYING && MEDIA_PLAYING.entry !== entry) || (MEDIA_PENDING && MEDIA_PENDING.entry !== entry)) mediaStop();
  if (MEDIA_SENDING && MEDIA_SENDING.entry !== entry) {
    MEDIA_SENDING.stopped = true;
    try { MEDIA_SENDING.xhr.abort(); } catch {}
    MEDIA_SENDING = null;
  }
}

// Declared to the server (sdui/backend.js capabilities() reads these lists when it asks).
// TextSelect: a chat's words are drawn selectable. PasteFiles: a box takes a pasted picture or file (mediaPasted), and
// uploadFile knows pick "clipboard". Not CopyImage: a picture is copied with the window's own right-click Copy Image
// (main.js), and the window has no long press for the server's copyImage to hang on.
COMPONENTS.push("FileUpload", "AudioPlay", "TextSelect", "PasteFiles");
ACTIONS.push("uploadFile", "playAudio", "stopAudio");
