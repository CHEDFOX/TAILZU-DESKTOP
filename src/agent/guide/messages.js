// Messages from the main process (channel "guide"), the card's buttons, and
// what the pointer may click.
"use strict";

function show(m) {
  // A question ends any peek first (Ask and dictation never overlap: this
  // is only a guard). Blip is gone at once; the card's own Blip comes up
  // with the card.
  if (PK.on) endPeek();
  const first = !S.shown;
  // A new card asks to take clicks afresh (the window may have been let go by main meanwhile, hidden or peeked): the next
  // frame's hit test says whether the pointer is on it.
  PTR.inside = false;
  // Put away completely (not just folding): it starts from nothing, where
  // it is to be. A fold still under way is turned round where it is.
  const fresh = first && lifeAt(now()).over;
  S.shown = true; S.hideAt = 0;
  S.ring = null; S.anchor = m.anchor ? [m.anchor.x, m.anchor.y] : null;
  // Every show is a new question (agent.js begin), and a new card starts
  // over the pill, from wherever the last one is: one asked while the last
  // answer's card was still up, or folding, opened where that answer's
  // ring had sent it. A conversation's next question (`thread`, ask.js) is
  // asked in the card already up: it stays where it is, and keeps the turns
  // before it (turn).
  const more = m.thread === true && !first;
  if (!more) {
    S.slid = false; clearTurns();
    // A new card: Blip picks where he first peeks from (frame.js roamStep).
    S.cardSeq = (S.cardSeq || 0) + 1;
    // A conversation says so itself, right after (mute): until then this is
    // a question's card, with no microphone button and no chat.
    delete card.dataset.convo; $("mute").hidden = true; S.muteKey = "";
  }
  chatFresh();
  $("app").textContent = m.app || "";
  $("heard").textContent = ""; S.heard = "";
  $("say").textContent = "";
  $("badge").textContent = "";
  setSteps([]);
  setOffer(null);
  chip.classList.remove("on"); S.chipBox = null;
  S.risk = "confirm";
  // A new card's marks are its own: the last one's fade.
  fadeMarks();
  setState(m.state || "listening", m.label);
  // The one key is tapped once; Ask's own pair, twice.
  $("askHint").textContent = m.once ? K.txt("desktop.guide.askHintOnce", "or tap {key}", { key: m.key || "Fn" })
    : K.txt("desktop.guide.askHint", "or tap {key} twice", { key: m.key || "Alt" });
  // THE CARD ON DEMAND (ask.js bare): the question is up, heard and spoken, its rings and marks drawn, but the card itself is
  // not, until "card" says to draw it. A conversation's next question keeps the card as it is.
  // The marks layer never draws the card: it is the other window's.
  if (!more) S.bare = m.bare === true || MARKS_LAYER;
  if (S.bare) { card.classList.remove("on"); wake(); return; }
  card.classList.add("on");
  capCard();
  place(fresh);
  if (first) {
    S.lineMix = S.state === "listening" ? 1 : 0;
    startLife(true);
  }
  wake();
}
/** The card, drawn now (ask.js openCard): it grows out of the pill with everything the question has said so far. */
function openCard() {
  if (!S.shown || !S.bare) return;
  S.bare = false;
  card.classList.add("on");
  capCard();
  place(true);
  S.lineMix = S.state === "listening" ? 1 : 0;
  startLife(true);
  fit();
  wake();
}
/** The finished card's one button (ask.js offer): { kind, text }, or none. */
function setOffer(m) {
  const b = $("offerBtn");
  const text = m && m.kind ? String(m.text || "").trim().slice(0, 60) : "";
  b.textContent = text;
  b.title = text;
  b.dataset.kind = text ? String(m.kind) : "";
  $("offer").hidden = !text;
}
function hide() {
  if (!S.shown) return;
  stopSpeaking();
  S.shown = false;
  S.bare = false;
  blip.pose("hidden");
  S.hideAt = now() / 1000;
  // Blip ducks and the marks fade first; then the card folds back into the
  // thread's end and the thread is pulled down into the pill (lifeAt).
  chip.classList.remove("on");
  fadeMarks();
  startLife(false);
  // Let clicks through, and forget the pointer was on the card: the next card that comes up under a pointer that has not
  // moved must ask to take clicks again. Kept "inside", it never asked, and its buttons let every click through to the
  // app below until the pointer left the card and came back (every system: the buttons that "worked a few times only").
  PTR.inside = false;
  bridge.mouse(false);
  wake();
}
const handlers = {
  show,
  hide,
  /**
   * THE SERVER'S UI COMMANDS, as ask.js passes them on (agent "ui"): the card's text size here, in the card's half; a
   * board in the marks layer (board.js). An act this page does not know is nothing: a newer server's, for a newer page.
   */
  // The server's ui acts through the app (ask.js guide.ui): its text size (the card's words, and the card as wide, the app
  // having widened the window), and every act the app passes on as it is (the card, a look). The same acts by the relay
  // come as notes (below); both end in uiAct.
  ui: (m) => {
    if (MARKS_LAYER || !m) return;
    const d = m.data && typeof m.data === "object" ? m.data : {};
    if (m.act === "text") { if (Number.isFinite(Number(d.scale))) { appTextScale(Number(d.scale)); return; } }
    uiAct(String(m.act || ""), d);
  },
  /**
   * A NOTE FROM ANOTHER OF OUR PAGES (the relay, a surface: TAILZU-BACKEND agent/relay.ts). The server's way to this page
   * on any app with surfaces, with no release:
   *   { ui: { act, data } }      what they told Ask about itself: voice { off }, card, text { step }
   *   { voice: { id, state } }   how a sentence the relay is saying in Ask's voice is going (speech.js)
   *   { shows: { x, y, w, h } }  something is being marked there on the screen (DIP), by the marks layer or the board, for Blip
   *                              to show them (body.js SHOWING THEM); null when nothing of that page's is marked any more
   */
  note: (m) => {
    if (MARKS_LAYER || !m || !m.data || typeof m.data !== "object") return;
    const d = m.data;
    if (d.voice && typeof d.voice === "object") { relayVoice(d.voice); return; }
    if (d.shows !== undefined) { if (CARD_LAYER) showMark(d.shows && typeof d.shows === "object" ? d.shows : null, String(m.from || "")); return; }
    const u = d.ui && typeof d.ui === "object" ? d.ui : null;
    if (!u) return;
    uiAct(String(u.act || ""), u.data && typeof u.data === "object" ? u.data : {});
  },

  // Where the pill is, in this window's coordinates, for the card to grow
  // out of and stay tied to; null when no question has it here (a seed of
  // the guide's own instead, or with `seed: false` nothing: the card is
  // placed as it was before it had a pill). ask.js sends it before every
  // show, and again whenever the window moves to another display.
  dock: (m) => {
    const p = m && m.pill;
    // Numbers, and only numbers: Number(null) is 0, and a pill with a
    // missing y read as one at the top of the screen.
    const ok = p && [p.x, p.y, p.w, p.h].every(isNum) && p.w > 0 && p.h > 0;
    const next = { pill: ok ? { x: Number(p.x), y: Number(p.y), w: Number(p.w), h: Number(p.h) } : null, seed: !(m && m.seed === false) };
    const was = S.dock;
    const same = was && was.seed === next.seed && (was.pill === next.pill || (was.pill && next.pill && ["x", "y", "w", "h"].every((k) => was.pill[k] === next.pill[k])));
    S.dock = next;
    if (same) return;
    capCard();
    place(true);
  },
  // The label, when there is one, is what it is doing ("Pressing Export"),
  // in the eyebrow.
  state: (m) => { if (m.risk) S.risk = m.risk; setState(m.state, m.label ? String(m.label).slice(0, 34) : ""); fit(); },
  level: (m) => { S.levelTo = Math.max(0, Math.min(1, Number(m.v) || 0)); waveHeard(m, now() / 1000); },
  // In a conversation their words are a chat bubble, not a quotation.
  heard: (m) => { S.heard = m.text ? String(m.text) : ""; $("heard").textContent = S.heard && !inConvo() ? "“" + S.heard + "”" : S.heard; fit(); },
  // A CONVERSATION'S MICROPHONE (ask.js MUTE): this card is a conversation's
  // (a chat, with the button), muted or listening, and the key that does
  // the same when there is one. Sent after every show of one, and on every
  // change.
  // THE VOICE (ask.js toggleVoice): answers said aloud, or only shown for reading. Sent with every show, and on every change.
  voiceOff: (m) => {
    const b = $("speak"), off = m.off === true;
    S.voiceOff = off;
    b.setAttribute("aria-pressed", off ? "true" : "false");
    const what = off ? K.txt("desktop.guide.voiceOn", "Read answers aloud") : K.txt("desktop.guide.voiceOff", "Read only, no voice");
    b.title = what; b.setAttribute("aria-label", what);
  },
  mute: (m) => {
    card.dataset.convo = "";
    const b = $("mute"), muted = m.muted === true;
    S.muteKey = m.key ? String(m.key).slice(0, 24) : "";
    b.hidden = false;
    b.setAttribute("aria-pressed", muted ? "true" : "false");
    const what = muted ? K.txt("desktop.guide.unmute", "Listen again") : K.txt("desktop.guide.mute", "Mute");
    b.title = S.muteKey ? what + " (" + S.muteKey + ")" : what;
    b.setAttribute("aria-label", what);
    // Their words so far, unquoted now that they are a bubble.
    if (S.heard) $("heard").textContent = S.heard;
    if (S.state === "muted") setState("muted");
    capCard();
    fit();
  },
  // A CONVERSATION'S NEXT TURN (ask.js nextTurn, desktop.agent.thread): what
  // was just asked and answered goes up into the turns above, small, and the
  // card listens for the next question. The card stays where it is, tied to
  // the pill as it was; only its contents change.
  turn: () => {
    if (!S.shown) return;
    keepTurn();
    $("heard").textContent = ""; S.heard = "";
    $("say").textContent = "";
    $("badge").textContent = "";
    setSteps([]);
    setOffer(null);
    S.ring = null; chip.classList.remove("on"); S.chipBox = null;
    S.risk = "confirm";
    setState("listening");
    // The newest is what they are waiting for: back to it, wherever they had scrolled.
    chatFresh();
    place(false);
    fit();
    wake();
  },
  // The words at once; the voice when it is ready (`voice`): the server's
  // audio, or the built-in voice with a locale.
  // `append`: the next sentence of an answer that is still coming.
  // An answer while the picture card is still up means it was settled
  // without a click (no answer in time): the card answers, its buttons go.
  say: (m) => {
    words($("say"), m.text, m.append === true);
    // Ask's voice is fetched as soon as the sentence is here, so it is ready by the time it is its turn (speech.js).
    if (!MARKS_LAYER && !S.voiceOff && m.text && K.bool("desktop.guide.relayVoice", true)) { try { bridge.note("surface:relay", { prefetch: String(m.text) }); } catch { /* no relay */ } }
    if (S.state === "listening" || S.state === "thinking" || S.state === "permission") setState("showing");
    fit();
  },
  // Only for the card that is up. The main process drops a voice whose
  // card has gone; this is the second lock. Either way the main process
  // hears it is over, so the next sentence is not held up.
  // The card layer speaks (it is Blip's mouth); the marks layer never does, and never answers for a voice it did not play.
  voice: (m) => { if (MARKS_LAYER) return; if (S.shown && (m.audio || m.speak)) speak(m); else bridge.spoken(); },
  hush: () => stopSpeaking(),
  card: () => openCard(),
  area: (m) => {
    const i = (m && m.inset) || {};
    const n = (v) => Math.max(0, Number(v) || 0);
    S.inset = { top: n(i.top), right: n(i.right), bottom: n(i.bottom), left: n(i.left) };
    capCard();
    place(true);
  },
  // `tentative`: a guess while they are still talking (it leaves the card
  // listening), or the part of the window a picture is of. The same guess
  // again leaves the ring as it is; an answer's own ring replaces it.
  point: (m) => {
    if (!Array.isArray(m.frame) || m.frame.length !== 4) return;
    const frame = m.frame.map(Number);
    if (!frame.every(Number.isFinite)) return;
    const tentative = m.tentative === true;
    if (tentative && S.ring && S.ring.tentative && S.ring.frame.every((v, i) => Math.abs(v - frame[i]) < 1)) return;
    S.ring = { frame, caption: tentative ? "" : m.caption || "", at: now() / 1000, tentative };
    // (A guess in place of the ring he was showing: that one is gone.)
    if (tentative) tellGone(); else tellBlip(S.ring, ...frame);
    chip.textContent = S.ring.caption;
    if (!tentative && (S.state === "listening" || S.state === "thinking")) setState("showing");
    else blip.pose(poseFor());
    place(false);
    wake();
  },
  badge: (m) => { $("badge").textContent = m.text ? String(m.text).slice(0, 32) : ""; },
  // A button on the finished card, for what stopped the answer: the Mac's
  // Screen Recording settings, after the card says why it could not look.
  offer: (m) => { setOffer(m); fit(); },
  // May a picture go: once, always for this app, or not now. No Always
  // (`always: false`) for an app with no name of its own to remember it by
  // (a browser, whose label is the page's; a Store app seen only as its
  // frame): ask.js would take a click on it as once.
  permission: (m) => {
    const app = String(m.app || "").trim();
    $("permitText").textContent = String(m.text || "");
    $("once").textContent = K.txt("desktop.guide.permitOnce", "Allow once");
    $("always").textContent = app ? K.txt("desktop.guide.permitAlways", "Always for {app}", { app }) : K.txt("desktop.guide.permitAlwaysHere", "Always here");
    $("always").title = $("always").textContent;
    $("always").hidden = m.always === false;
    $("notnow").textContent = K.txt("desktop.guide.permitNo", "Not now");
    setState("permission");
    fit();
  },
  unpoint: () => { S.ring = null; tellGone(); chip.classList.remove("on"); S.chipBox = null; blip.pose(poseFor()); place(false); },
  steps: (m) => { setSteps(m.items); fit(); },
  confirm: (m) => {
    S.risk = m.risk === "always" ? "always" : "confirm";
    // THE SERVER'S CARD (a connected app): its words, drawn as they came.
    // The title is the card's heading, the app and what the words are come
    // above them, what it will and won't do below, and the buttons are the
    // ones the server named, in its order (yes, change it, no).
    const c = m.card && typeof m.card === "object" ? m.card : null;
    S.server = !!c;
    $("ask").toggleAttribute("data-server", S.server);
    if (c) {
      const by = (id) => (Array.isArray(c.buttons) ? c.buttons : []).find((b) => b && b.id === id);
      $("what").textContent = [c.app, c.label].filter(Boolean).join(" · ");
      $("quote").textContent = String(c.preview || "");
      $("note").textContent = String(c.note || "");
      $("note").hidden = !c.note;
      $("yes").textContent = String((by("approve") || {}).label || "");
      $("edit").textContent = String((by("edit") || {}).label || "");
      $("edit").hidden = !by("edit");
      $("no").textContent = String((by("deny") || {}).label || "");
      setWays(Array.isArray(c.buttons) ? c.buttons : []);
      setFields(Array.isArray(c.fields) ? c.fields : []);
      setState("confirm", String(c.title || ""));
      fit();
      return;
    }
    $("note").hidden = true;
    $("edit").hidden = true;
    setWays([]);
    setFields([]);
    const [what, quote] = splitConfirm(m.text);
    $("what").textContent = what;
    $("quote").textContent = quote;
    $("yes").textContent = K.txt("desktop.guide.yes", "Do it");
    $("no").textContent = K.txt("desktop.guide.no", "Not now");
    setState("confirm");
    fit();
  },
  // A mark on the screen (ask.js draw: geometry already in this window's
  // coordinates, a fresh id each), and all of them away.
  draw: (m) => addMark(m),
  clear: () => fadeMarks(),
  // While a dictation records: Blip over the text box at the cursor
  // (`caret`, `field`: [x, y, w, h] or null, in this window's
  // coordinates; `state`: listening, writing, done), the voice for its
  // antenna, and away.
  peek: (m) => peek(m),
  peekLevel: (m) => { const v = Number(m && m.v); PK.levelTo = Number.isFinite(v) ? clamp(v) : 0; PK.heard = now(); },
  unpeek: () => unpeek(),
};
// (A task from the phone is kept off the screen: quiet.js takes its messages first.)
bridge.onGuide((m) => { if (m && handlers[m.type]) { try { if (!quietTakes(m)) handlers[m.type](m); } catch (e) { console.error(e); } } });

// A button answers on its press, not its release: the card glides and
// changes height under the pointer, and a release that lands after the
// window has gone back to letting clicks through never reached it, so the
// click was lost. One answer per question: a second press does nothing.
/**
 * THE PAGE'S OWN WAYS IN, as buttons of their own (agent.js's ALSO lines on a sign-in handover).
 *
 * The card's three answers are fixed in the markup, looked up by the ids `approve`, `edit` and `deny`. Anything else the
 * card carries is a way the PAGE offers — "Continue with Google", "Use email instead" — and there may be up to four, so
 * they are built here per card rather than being mapped onto buttons that do not exist. Without this they were simply
 * never drawn.
 *
 * Each sends its own id back, which the main process matches against the buttons it sent (ask.js `cardButtons`), so a
 * press answers as itself and not as the main button.
 */
/**
 * THE BOXES OF A SIGN-IN CARD (docs/sign-in.md's FIELD lines): the page's real fields, named in the person's own
 * language, filled here and set into the page by the main process.
 *
 * A secret and a one-time code are `type="password"` — hidden as typed, as rule S5 says — and nothing is remembered: the
 * values live in the inputs until Continue is pressed, go across once, and the inputs are dropped with the card. No
 * autofill or password manager is asked for (`autocomplete="off"`), because this is not the site's own page and should
 * never look to the browser like it is.
 */
function setFields(fields) {
  const box = $("fields");
  box.textContent = "";
  const own = fields.filter((f) => f && typeof f.id === "string" && f.id && f.label).slice(0, 6);
  box.hidden = !own.length;
  for (const f of own) {
    const row = document.createElement("label");
    row.className = "f";
    const name = document.createElement("span");
    name.textContent = String(f.label);
    const input = document.createElement("input");
    input.type = f.kind === "secret" || f.kind === "code" ? "password" : f.kind === "email" ? "email" : f.kind === "phone" ? "tel" : "text";
    if (f.kind === "code") { input.inputMode = "numeric"; }
    input.autocomplete = "off";
    input.spellcheck = false;
    input.dataset.id = String(f.id);
    input.maxLength = 200;
    row.append(name, input);
    box.appendChild(row);
  }
  if (own.length) requestAnimationFrame(() => { const first = box.querySelector("input"); if (first) first.focus(); });
}

/** What was typed, by the page's element id. Read once, on Continue; nothing is held between cards. */
function fieldValues() {
  const out = {};
  for (const el of $("fields").querySelectorAll("input")) {
    const id = el.dataset.id;
    if (id && el.value) out[id] = el.value;
  }
  return out;
}

function setWays(buttons) {
  const row = $("ways");
  row.textContent = "";
  const own = buttons.filter((b) => b && typeof b.id === "string" && b.id && b.id !== "approve" && b.id !== "edit" && b.id !== "deny" && b.label).slice(0, 4);
  row.hidden = !own.length;
  for (const b of own) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = String(b.label);
    let pressedAt = -1e9;
    el.addEventListener("click", () => {
      if (performance.now() - pressedAt < 1500 || S.state !== "confirm") return;
      bridge.confirm(String(b.id));
    });
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || S.state !== "confirm") return;
      e.preventDefault();
      pressedAt = performance.now();
      bridge.confirm(String(b.id));
      // The card stays up: starting a way in is the beginning of their part, not the end, and the main process sends the
      // card again. `doing` would hide the answers they still have to give.
    });
    row.appendChild(el);
  }
}

// A BUTTON ANSWERS ON ITS PRESS, OR ITS CLICK. The press is quickest, and a card that changes under the pointer after it
// cannot take the answer back; the click is there for a press that never arrived (a Mac spends the first press on a
// window that is not the active one on making it so, whatever it is told) and for the keyboard (Enter, Space). Once
// either has answered, the other does nothing.
const press = (id, fn) => {
  const el = $(id);
  let pressedAt = -1e9;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    pressedAt = performance.now();
    fn();
  });
  el.addEventListener("click", (e) => {
    if (performance.now() - pressedAt < 1500) return;
    e.preventDefault();
    fn();
  });
};
press("yes", () => {
  if (S.state !== "confirm") return;
  // A card with boxes answers with what was typed into them; any other answers as it always did.
  const box = $("fields");
  bridge.confirm(box.hidden ? true : { id: "approve", values: fieldValues() });
  setState("doing");
  fit();
});
// On the server's card Not now and Edit are answers of their own (the agent
// calls the route each names); on any other it is a plain no.
press("no", () => { if (S.state !== "confirm") return; bridge.confirm(S.server ? "deny" : false); setState("doing"); fit(); });
press("edit", () => { if (S.state !== "confirm") return; bridge.confirm("edit"); setState("doing"); fit(); });
// Whichever it is, the answer is on its way next: with the picture, or
// from the words alone.
for (const [id, choice] of [["once", "once"], ["always", "always"], ["notnow", "no"]]) {
  press(id, () => { if (S.state !== "permission") return; bridge.permit(choice); setState("thinking"); fit(); });
}
press("close", () => bridge.dismiss());
// Muted or listening: main decides, and says which (mute).
press("mute", () => { if (bridge.mute) bridge.mute(); });
// Said aloud or only shown: main decides, and says which (voice).
press("speak", () => { if (bridge.toggleVoice) bridge.toggleVoice(); });
press("offerBtn", () => {
  const kind = $("offerBtn").dataset.kind;
  if (kind && bridge.offer) bridge.offer(kind);
});

// TAKING CLICKS. The window lets clicks through to the app below except over
// the card. mouseenter and mouseleave fire only when the pointer moves, so a
// card that glided or bloomed under a still pointer never took its click,
// and one that shrank mid-press lost it. Instead the pointer is checked
// against the card on every frame, from where it was last seen: the
// window's own (forwarded) moves, and main's report of the pointer while
// the window is up (the "cursor" message), which needs no move at all.
const PTR = { x: -1, y: -1, inside: false };
// A card waiting on an answer (its buttons up) takes clicks a little before the pointer reaches it, so the switch from
// letting clicks through is done by the time the pointer is on a button; any other card only when the pointer is on it.
const ANSWERING = new Set(["confirm", "permission"]);
// THE CARD'S BOX, told to main whenever it changes, so main can take clicks for it with no move of the pointer at all
// (ask.js cardBox): the only way in before was a move, here or reported, and a card that came up under a still pointer
// let its click through to the app below. Checked a few times a second; sent only when it is different.
let boxSent = "";
function sendBox() {
  if (LAYER) return;
  if (!bridge.cardBox) return;
  const r = card.getBoundingClientRect();
  const up = S.shown && card.classList.contains("on") && r.width > 0 && r.height > 0;
  const b = up ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), slack: ANSWERING.has(S.state) ? 28 : 4 } : null;
  const key = JSON.stringify(b);
  if (key === boxSent) return;
  boxSent = key;
  bridge.cardBox(b);
}
setInterval(sendBox, 60);
function hitTest() {
  // The marks layer takes no click, ever; the card layer is its own window, whose clicks are its own (companionHits).
  if (MARKS_LAYER) { if (PTR.inside) { PTR.inside = false; bridge.mouse(false); } return; }
  if (CARD_LAYER) { companionHits(); return; }
  sendBox();
  const r = card.getBoundingClientRect();
  const slack = ANSWERING.has(S.state) ? 28 : 4;
  const inside = S.shown && card.classList.contains("on") && r.width > 0 &&
    PTR.x >= r.left - slack && PTR.x <= r.right + slack && PTR.y >= r.top - slack && PTR.y <= r.bottom + slack;
  if (inside !== PTR.inside) { PTR.inside = inside; bridge.mouse(inside); }
}
document.addEventListener("mousemove", (e) => { PTR.x = e.clientX; PTR.y = e.clientY; hitTest(); }, { passive: true });

/**
 * THE CARD'S OWN WINDOW TAKES ITS OWN CLICKS. What is drawn in it (Blip, his antenna, the card) is told to main as the
 * window's shape: on Windows and Linux the system then gives every click inside those parts to this window and every
 * other one to the app below, with no tracking of the pointer at all (ask.js companionShape). Where shapes are not
 * offered (a Mac), main lets clicks through elsewhere and this says when the pointer is on one of the parts.
 */
let shapeSent = "";
const rectOf = (x, y, w, h) => ({ x: Math.floor(x), y: Math.floor(y), w: Math.ceil(w), h: Math.ceil(h) });
/** A part that moves as he does, out to the next 8 px: the window is cut anew as he comes to a new step of it, not on
 *  every frame he moves in. */
const stepped = (b) => { const s = 8, x = Math.floor(b.x / s) * s, y = Math.floor(b.y / s) * s; return { x, y, w: Math.ceil((b.x + b.w) / s) * s - x, h: Math.ceil((b.y + b.h) / s) * s - y }; };
function companionParts() {
  const parts = [];
  const bh = companionBlipH();
  const cardR = card.classList.contains("on") && S.shown ? card.getBoundingClientRect() : null;
  if (bodyUp() && S.shown && typeof lookBlipHidden === "function" && lookBlipHidden()) {
    // Not drawn ("just talk"): nothing of him to see or press.
  } else if (bodyUp()) {
    // The whole of him (body.js), wherever he has walked to; with the card over him, no higher than his head and his
    // antenna's ball are now.
    const b = bodyBox(), head = BODY.ball ? BODY.ball[1] - BODY.H * .08 : Infinity;
    const top = cardR && cardR.height > 0 ? Math.max(b.y, Math.min(b.y + b.h * .4, cardR.bottom + 52, head)) : b.y;
    parts.push(stepped({ x: b.x, y: top, w: b.w, h: b.y + b.h - top }));
  } else if (S.shown || blip.shown()) {
    const sp = companionSpot();
    // Him, head, hands and antenna, with room for his gestures; never up into the card's shadow (grown, he reached it,
    // and the shape showed a grey box of it under the card).
    const up = bh * (.5 + .55 * Math.max(1, K.num("desktop.guide.antennaLen", 1.35)) + .42 * K.num("desktop.guide.standNeck", .9));
    const top = cardR && cardR.height > 0 ? Math.max(sp.y - up, Math.min(sp.y - bh * .6, cardR.bottom + 52)) : sp.y - up;
    parts.push(rectOf(sp.x - bh * .8, top, bh * 1.6, sp.y + COMPANION_FOOT - top));
  }
  // The whole Blip's card is still there to be seen while it folds away, and his antenna with it. Taken out of the shape at
  // once, the card was gone between two frames and a stub of the antenna was left over his head. (It takes no clicks by
  // then where the page says what does, companionHits. The speck before it: the second part is read as the card's height,
  // ask.js, and this one is shrinking.)
  const folding = !S.shown && bodyUp();
  if (card.classList.contains("on") && (S.shown || folding)) {
    const r = card.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      if (folding) parts.push(rectOf(r.left, r.bottom, 1, 1));
      parts.push(rectOf(r.left - 6, r.top - 6, r.width + 12, r.height + 12));
      // The antenna between him and the card, all of it: the whole Blip's wherever he has walked to (body.js), the peeking
      // one's in its one place.
      if (bodyUp()) { const l = bodyLineBox(); if (l) parts.push(stepped(l)); }
      else if (S.cur) { const ax = attachX(S.cur); parts.push(rectOf(ax - 14, r.bottom, 28, Math.max(0, companionSpot().y - r.bottom))); }
    }
  }
  // His arm out to what he shows them, and his head craned over to it (body.js). Last, and no more than ask.js takes; `past`:
  // only seen, a click there is not for him. (Never the second part, which is read as the card's height.)
  const arms = bodyUp() ? bodyArmBoxes() : [];
  if (arms.length && parts.length === 1) parts.push(rectOf(parts[0].x, parts[0].y, 1, 1));
  if (parts.length) for (const b of arms.slice(0, 8 - parts.length)) parts.push(Object.assign(stepped(b), { past: true }));
  return parts;
}
function companionHits() {
  const parts = companionParts();
  const key = JSON.stringify(parts);
  if (key !== shapeSent && bridge.companionShape) { shapeSent = key; bridge.companionShape(parts); }
  // Folding away, only Blip himself is still something to press.
  const inside = (S.shown ? parts : parts.slice(0, 1)).some((p) => !p.past && PTR.x >= p.x && PTR.x <= p.x + p.w && PTR.y >= p.y && PTR.y <= p.y + p.h);
  if (inside !== PTR.inside) { PTR.inside = inside; bridge.mouse(inside); }
}
if (CARD_LAYER) setInterval(companionHits, 60);
/** BLIP IS THE BUTTON: a press on him opens the card (or, with it open, leaves it as it is). */
function onBlip(x, y) {
  if (!CARD_LAYER) return false;
  if (bodyUp()) { const b = bodyBox(); return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; }
  if (!(S.shown || blip.shown())) return false;
  const sp = companionSpot(), bh = companionBlipH();
  const up = bh * (.5 + .55 * Math.max(1, K.num("desktop.guide.antennaLen", 1.35)) + .42 * K.num("desktop.guide.standNeck", .9));
  return x >= sp.x - bh * .8 && x <= sp.x + bh * .8 && y >= sp.y - up && y <= sp.y + COMPANION_FOOT;
}
if (CARD_LAYER) {
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !onBlip(e.clientX, e.clientY)) return;
    // Not over the card itself (its buttons are its own), only over him.
    if (card.classList.contains("on") && card.contains(document.elementFromPoint(e.clientX, e.clientY))) return;
    e.preventDefault();
    if (bridge.openCard) bridge.openCard();
  });
  // He is a button: the hand over him while the card is closed, so it can be seen that a press opens it.
  document.addEventListener("pointermove", (e) => {
    const press = !card.classList.contains("on") && onBlip(e.clientX, e.clientY) ? "pointer" : "";
    if (document.body.style.cursor !== press) document.body.style.cursor = press;
  });
}
handlers.cursor = (m) => {
  const x = Number(m && m.x), y = Number(m && m.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  PTR.x = x; PTR.y = y; hitTest();
};

if (bridge.knobs) bridge.knobs().then((k) => { K.setKnobs(k); look(); }).catch(() => {});
if (bridge.onKnobs) bridge.onKnobs((k) => { K.setKnobs(k); look(); });
look();
// The faces the canvas writes in, asked for now: a label drawn before its
// face has loaded would be measured in another.
const faces = document.fonts ? Promise.all([labelFont(19), '600 12px "Instrument Sans"'].map((f) => document.fonts.load(f).catch(() => null))) : Promise.resolve();
resize();

/**
 * THE CARD'S TEXT SIZE: every size on the card from one number (guide.html --ts). `wide`: the card grows with it (an app
 * that widens its window to match); otherwise only the words do (--tw stays 1).
 */
function textScale(s, wide) {
  if (!Number.isFinite(s) || s < 0.75 || s > 2) return;
  S.textScale = s;
  document.documentElement.style.setProperty("--ts", String(s));
  document.documentElement.style.setProperty("--tw", String(wide ? s : 1));
  if (typeof fit === "function") { try { fit(); } catch { /* laid out on the next frame */ } }
}
// The size they last asked for, on an app that keeps it on this page.
try { const v = Number(localStorage.getItem("ask.textScale")); if (v && v !== 1) textScale(v, false); } catch { /* no store */ }

/**
 * WHAT THE SERVER SAID ABOUT ASK ITSELF, however it came (the app's ui act, or the relay's note):
 *   voice { off }   the card's speaker button, pressed for them
 *   card            the card opens
 *   text { step }   the words a step bigger or smaller (by the relay: this page's own sizes; by the app, the app widens)
 *   look { ... }    HOWEVER THEY WANT IT TO LOOK (TAILZU-BACKEND agent/look.ts): read from their own words by the server and
 *                   kept here, so it stays as they asked from one question to the next.
 */
function uiAct(act, data) {
  if (act === "voice") {
    const off = data.off === true;
    if (S.voiceOff !== off) { S.voiceOff = off; bridge.toggleVoice(); if (off) stopSpeaking(); }
    if (off && !card.classList.contains("on")) bridge.openCard();
    return;
  }
  if (act === "card") { bridge.openCard(); return; }
  if (act === "look") { setLook(data); return; }
  if (act === "text") {
    // A step up or down the ladder, kept on this page's own store: this app cannot widen the card's window, so only the
    // words grow, and the card keeps its width.
    const ladder = [0.9, 1, 1.15, 1.3, 1.5, 1.75];
    const step = Number(data.step);
    const i = ladder.indexOf(S.textScale || 1);
    const next = step === 0 || !Number.isFinite(step) ? 1 : ladder[Math.max(0, Math.min(ladder.length - 1, (i < 0 ? 1 : i) + (step > 0 ? 1 : -1)))];
    textScale(next, false);
    try { localStorage.setItem("ask.textScale", String(next)); } catch { /* this run only */ }
  }
}

/**
 * THE LOOK THEY ASKED FOR, kept on this page's own store:
 *   card.width     wider or narrower is the app's window, a text step at a time (agent/look.ts sends the steps after this):
 *                  the words are held at the size they were (LOOK.words) while the card grows round them
 *   card.textOnly  the words alone (look-text): no steps, no app name, no buttons that are not needed
 *   card.align     left or centred words;  card.theme  light or dark;  card.compact  tighter
 *   card.side      where Blip and the card stand (body.js pickSpot)
 *   blip.size      times his usual size, or a step;  blip.hidden  no Blip on the screen, only his voice (body.js)
 *   reset          all of it back as it was
 */
const LOOK = { card: {}, blip: {}, words: null, win: null, holdUntil: 0 };
try {
  const v = JSON.parse(localStorage.getItem("ask.look") || "null");
  if (v && typeof v === "object") { LOOK.card = v.card || {}; LOOK.blip = v.blip || {}; LOOK.words = Number(v.words) || null; LOOK.win = Number(v.win) || null; }
} catch { /* no store */ }
const BLIP_STEPS = { smaller: .75, bigger: 1.3 };
function setLook(d) {
  if (d.reset === true) { LOOK.card = {}; LOOK.blip = {}; LOOK.words = null; LOOK.win = null; }
  const c = d.card && typeof d.card === "object" ? d.card : {};
  if (/^(narrower|normal|wider|widest)$/.test(c.width)) {
    // The words stay as they are while the app widens the window round them; "normal" lets them follow the window again.
    LOOK.card.width = c.width;
    LOOK.words = c.width === "normal" ? null : (LOOK.words || S.textScale || 1);
    LOOK.holdUntil = now() + 3000;
  }
  if (typeof c.textOnly === "boolean") LOOK.card.textOnly = c.textOnly;
  if (c.align === "left" || c.align === "center") LOOK.card.align = c.align;
  if (c.theme === "light" || c.theme === "dark") LOOK.card.theme = c.theme;
  if (typeof c.compact === "boolean") LOOK.card.compact = c.compact;
  if (/^(left|right|middle|auto)$/.test(c.side)) LOOK.card.side = c.side === "auto" ? undefined : c.side;
  const b = d.blip && typeof d.blip === "object" ? d.blip : {};
  if (typeof b.size === "number" && Number.isFinite(b.size)) LOOK.blip.k = Math.min(2.5, Math.max(.4, b.size));
  else if (b.size === "normal") LOOK.blip.k = 1;
  else if (BLIP_STEPS[b.size]) LOOK.blip.k = Math.min(2.5, Math.max(.4, (LOOK.blip.k || 1) * BLIP_STEPS[b.size]));
  if (typeof b.hidden === "boolean") LOOK.blip.hidden = b.hidden;
  saveLook();
  applyLook();
}
function saveLook() {
  try { localStorage.setItem("ask.look", JSON.stringify({ card: LOOK.card, blip: LOOK.blip, words: LOOK.words, win: LOOK.win })); } catch { /* this run only */ }
}
/** The look on the page: a class for each of the card's, his size and whether he is there read by body.js. */
function applyLook() {
  const r = document.documentElement.classList, c = LOOK.card;
  r.toggle("look-text", c.textOnly === true);
  r.toggle("look-center", c.align === "center");
  r.toggle("look-left", c.align === "left");
  r.toggle("look-dark", c.theme === "dark");
  r.toggle("look-light", c.theme === "light");
  r.toggle("look-compact", c.compact === true);
  if (LOOK.words) document.documentElement.style.setProperty("--ts", String(LOOK.words));
  else if (S.textScale) document.documentElement.style.setProperty("--ts", String(S.textScale));
  if (typeof fit === "function") { try { fit(); } catch { /* laid out on the next frame */ } }
}
/** Blip's size as they asked for it (body.js), and whether he is drawn at all. */
const lookBlipK = () => (Number.isFinite(LOOK.blip.k) ? LOOK.blip.k : 1);
const lookBlipHidden = () => LOOK.blip.hidden === true;
const lookSide = () => LOOK.card.side || "";
/**
 * The app's own text size (it widened the window to match). A step that a width asked for keeps the words where they were;
 * one they asked for themselves ("bigger text") lets the words follow again.
 */
function appTextScale(s) {
  if (!Number.isFinite(s)) return;
  if (LOOK.words && now() <= LOOK.holdUntil) {
    // The width's own steps: the window it makes is the one the words are held in.
    LOOK.win = s;
    saveLook();
  } else if (LOOK.words && Number.isFinite(LOOK.win) && s !== LOOK.win) {
    // A size they asked for in words since (not the window the width made, which a new window is told again at its start):
    // the words follow the window again, and the card's width is the text's.
    LOOK.words = null; LOOK.win = null; LOOK.card.width = undefined;
    saveLook();
  }
  textScale(s, true);
  if (LOOK.words) document.documentElement.style.setProperty("--ts", String(LOOK.words));
}
applyLook();
