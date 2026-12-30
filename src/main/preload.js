// Bridge between our windows (the hidden recorder, the pill, the captions, the
// app window) and the main process. contextIsolation is on, so renderers only
// see this tiny, explicit API — and the main process checks which window sent
// each message, so a call exposed here to all four is answered for one.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tailzu", {
  // main → recorder
  onStart: (cb) => ipcRenderer.on("start-recording", (_e, cfg) => cb(cfg)),
  // main → recorder: the app this session is going into, once it is known.
  onTarget: (cb) => ipcRenderer.on("recording-target", (_e, p) => cb(p)),
  // main → recorder: the field it is going into (kind, label, the text
  // before the cursor), when the system could say.
  onField: (cb) => ipcRenderer.on("recording-field", (_e, p) => cb(p)),
  // main → recorder: the text on the screen around the field, when read.
  onAround: (cb) => ipcRenderer.on("recording-around", (_e, p) => cb(p)),
  // With the session it is for: the recorder ignores a stop meant for one it
  // has already left (it used to be dropped here, so that check never ran).
  onStop: (cb) => ipcRenderer.on("stop-recording", (_e, p) => cb(p)),
  // recorder → main
  // A finished chunk of a session that is STILL RUNNING. Separate from
  // `result` because the main process must paste it without ending the
  // session — the whole point of flushing on a pause.
  segment: (text) => ipcRenderer.send("dictation-segment", text),
  // Nobody has said anything for a long time. The mic closes itself.
  idle: (p) => ipcRenderer.send("dictation-idle", p),
  result: (text) => ipcRenderer.send("dictation-result", text),
  // A question for the guide, recorded (Ask): the whole clip, and the first
  // real pause in it, which ends it.
  askAudio: (p) => ipcRenderer.send("ask-audio", p),
  askPause: (p) => ipcRenderer.send("ask-pause", p),
  // The live stream's last word on what the question said, which can come
  // after its clip: { session, text, final: true }.
  askText: (p) => ipcRenderer.send("ask-text", p),
  // A question a spoken call opened: what was said between the call and this microphone opening at `until`
  // ({ pcm, rate, call }, or null), from the wake listener.
  askHead: (p) => ipcRenderer.invoke("ask-head", p),
  // A stretch the server could not be reached for, as samples: the words, written on this computer (dictation/offline),
  // or null when they can't be.
  offline: (p) => ipcRenderer.invoke("offline:write", p),
  error: (msg) => ipcRenderer.send("dictation-error", msg),
  partial: (text) => ipcRenderer.send("live-partial", text),
  // How loud the voice is, band by band, while the mic is open — for the pill.
  level: (p) => ipcRenderer.send("dictation-level", p),
  // main → recorder: throw this session away, nothing is written.
  onCancel: (cb) => ipcRenderer.on("cancel-recording", (_e, p) => cb(p)),
  // recorder → main: the account's access token as of now, renewed by the
  // main process (the one holder of the refresh token) when it is spent, or
  // at once with `renew` after the server refused the one sent.
  token: (renew) => ipcRenderer.invoke("recorder:token", !!renew),
  // main → pill: its state, and the voice's level while it listens.
  onPill: (cb) => ipcRenderer.on("pill", (_e, m) => cb(m)),
  // The rest window (dictation/rest/): shown, and whether to duck from the pointer.
  onRest: (cb) => ipcRenderer.on("rest", (_e, m) => cb(m)),
  onLevel: (cb) => ipcRenderer.on("pill-level", (_e, p) => cb(p)),
  // pill → main: the pointer is over it (take clicks) or not (let them
  // through), and what a click on it asks for: start, finish or cancel, or
  // askCancel while a question has it (main puts the question away).
  pillHover: (on) => ipcRenderer.send("pill:hover", !!on),
  pillAction: (a) => ipcRenderer.send("pill:action", String(a || "")),
  // pill → main: talk mode's sentence `id` has been said (pill/voice.js).
  pillSpoken: (id) => ipcRenderer.send("pill:spoken", Number(id) || 0),
  // pill → another of our pages ("guide", "surface:<name>"): a note, plain data, for whatever they agree between them.
  pillNote: (to, data) => ipcRenderer.send("pill:note", String(to || ""), data),
  // pill → main: where Blip stands along the pill's window (px from its middle), as he walks it (pill/bots.js).
  pillSpot: (s) => ipcRenderer.send("pill:spot", { blip: Number(s && s.blip) || 0 }),
  // main → overlay
  onOverlayText: (cb) => ipcRenderer.on("overlay-text", (_e, t) => cb(t)),
  // The server's knobs ({ labels, flags } of the last bootstrap), for a page
  // that loads knobs.js. Pulled once on load, then pushed on every change.
  knobs: () => ipcRenderer.invoke("app:knobs"),
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
});

// The app window's own bridge, kept separate from the recorder's so neither
// surface can reach the other's calls. Everything here is a request the main
// process validates — the renderer never touches the filesystem or the shell.
contextBridge.exposeInMainWorld("tailzuApp", {
  env: () => ipcRenderer.invoke("app:env"),
  // This computer's own settings (the pill, pausing, start at login, the
  // bound keys), and a request to change one. The main process checks both.
  config: () => ipcRenderer.invoke("app:config"),
  setConfig: (key, value) => ipcRenderer.invoke("app:setConfig", key, value),
  // Those settings again, when the start with the computer changed with nobody pressing its switch in the window (loginStart.js).
  onConfig: (cb) => ipcRenderer.on("app:config", (_e, c) => cb(c)),
  // A key of the person's own for "notes" or "ask" (a chord as shared/keyChoice.js makes it; "" for none). The main process
  // checks it and binds it, and answers { ok, why?, config }.
  setKey: (feature, accel) => ipcRenderer.invoke("app:setKey", String(feature || ""), typeof accel === "string" ? accel : ""),
  // The clipboard's text, for Ask's Paste (the page itself may not read it).
  readClipboard: () => ipcRenderer.invoke("app:readClipboard"),
  // The picture on the clipboard, as a PNG, for a Paste that puts it on a message (media.js).
  readClipboardImage: () => ipcRenderer.invoke("app:readClipboardImage"),
  // Signed in or out: the main process keeps the session and answers with
  // the part the window holds (the access token and its expiry).
  setSession: (v) => ipcRenderer.invoke("app:setSession", v),
  // The token again, renewed by the main process when it is spent. It alone
  // holds the refresh token: two holders of one rotating token sign out.
  session: () => ipcRenderer.invoke("app:session"),
  // Opened signed out while this computer's key may sign it in again (env `resuming`): the session that made, or null.
  resumed: () => ipcRenderer.invoke("app:resumed"),
  // The server said 401 to the token the window holds: the main process renews once and answers with the token to try again with
  // (null only once the account is really gone).
  renewSession: () => ipcRenderer.invoke("app:sessionRenew"),
  openExternal: (url) => ipcRenderer.send("app:openExternal", url),
  // A live page (liveView.js) wanted to leave: { guestId, url }. The window offers it only if the page's node allows.
  onLiveOpen: (cb) => ipcRenderer.on("live:open", (_e, m) => cb(m)),
  // A site signed in on this computer (siteView.js). The session's cookies and storage are read, written and sent by the main
  // process; these answer with { ok, partition }, a count, a yes. open: { site, hosts, at } (before the webview loads).
  siteOpen: (a) => ipcRenderer.invoke("site:open", a),
  siteStorage: (guestId) => ipcRenderer.invoke("site:storage", guestId),
  siteSave: (guestId) => ipcRenderer.invoke("site:save", guestId),
  dictate: () => ipcRenderer.send("app:dictate"),
  // The bot on the screen listens (the main process records: src/dictation/windowVoice.js). cmd: "start" (a double-click:
  // mode "once" or "chat", the screen's pause), "stop" (a tap on him, voiceStop), "again" (a chat's next turn), "cancel"
  // (the window's own Escape); `session`, when given, names the one it is for, so an old one's late word does nothing.
  voice: (cmd, o) => ipcRenderer.send("app:voice", {
    cmd: String(cmd || ""), mode: o && o.mode === "chat" ? "chat" : "once", silenceMs: Number(o && o.silenceMs) || 0, session: Number(o && o.session) || 0,
  }),
  // Whether this screen's bot takes the one key while X0 is in front (null: the key types, as it always did).
  talkTo: (t) => ipcRenderer.send("app:talkTo", t && typeof t === "object" ? { hold: t.hold === true, chat: t.chat === true } : null),
  // What he hears: listen, words, level, heard, end, error (each with its session's number).
  onVoice: (cb) => ipcRenderer.on("app:voice", (_e, m) => cb(m)),
  // Start or stop taking notes, as the notes hotkey does.
  toggleNotes: () => ipcRenderer.send("app:notes"),
  // Stop this note: the one running here, or one the server still has as recording that nothing here holds.
  stopNotes: (id) => ipcRenderer.send("app:notesStop", String(id || "").slice(0, 64)),
  // macOS: open the permission that lets notes hear the computer's sound.
  allowSystemAudio: () => ipcRenderer.send("app:allowSystemAudio"),
  // Ask's one-time setup card: what is allowed on this computer, read by the
  // main process ({ platform, read, see, pictures }), told again whenever it
  // may have changed, and the card's buttons ("openAccessibility",
  // "openScreenRecording", "picturesAll" with on true or false, "relaunch").
  // The main process checks each one and opens only its own fixed pages.
  // Whether this computer lets Tailzu use the microphone (the Bots app's card).
  micStatus: () => ipcRenderer.invoke("app:micStatus"),
  camStatus: () => ipcRenderer.invoke("app:camStatus"),
  seeStatus: () => ipcRenderer.invoke("app:seeStatus"),
  // A screenshot for Attach (the Mac's own picker): { name, bytes }, { cancelled }, or { unavailable, why? }.
  captureScreen: () => ipcRenderer.invoke("app:captureScreen"),
  // Whether this Mac lets Tailzu type into other apps (Accessibility): the arrival card's second step.
  axStatus: () => ipcRenderer.invoke("app:axStatus"),
  askSetup: () => ipcRenderer.invoke("app:askSetup"),
  onAskSetup: (cb) => ipcRenderer.on("ask-setup", (_e, s) => cb(s)),
  // Something the person asked for could not be done for want of one
  // permission ("ax", "see", "mic", "cam"): the window puts its card up, if it
  // is on screen to be read (sdui/permCard.js).
  onPermNeeded: (cb) => ipcRenderer.on("perm-needed", (_e, kind) => cb(String(kind || ""))),
  askSetupAction: (kind, on) => ipcRenderer.send("app:askSetupAction", { kind: String(kind || ""), on: typeof on === "boolean" ? on : null }),
  // A note was organised (its id): the Notes pages can redraw.
  onNotes: (cb) => ipcRenderer.on("app:notes", (_e, id) => cb(id)),
  changed: () => ipcRenderer.send("app:changed"),
  // Every bootstrap the window receives — its labels and flags, which carry
  // `desktop.shell` (the tray's and the notifications' copy) and every knob.
  // The main process fetches its own too; this only ever makes it fresher.
  boot: (v) => ipcRenderer.send("app:boot", v),
  // The knobs the main process holds (its cached bootstrap) come with env();
  // every newer set is pushed here.
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
  // The main process asking the window to show a screen — the paywall, when
  // dictation is refused for being out of words; a link's, as { screenId, params }.
  onNavigate: (cb) => ipcRenderer.on("app:navigate", (_e, screenId) => cb(screenId)),
  // A dictation was written (and pasted where the cursor was).
  onDictated: (cb) => ipcRenderer.on("app:dictated", () => cb()),
  // Apple / Google. The renderer cannot open a window or hold the PKCE
  // secret, so it asks and gets back a session or an error string.
  oauth: (provider) => ipcRenderer.invoke("app:oauth", provider),
  // The update card: install this build in place of the running one. The
  // main process checks the address and the checksum; progress comes back.
  installUpdate: (u) => ipcRenderer.invoke("app:installUpdate", u),
  onUpdateProgress: (cb) => ipcRenderer.on("app:updateProgress", (_e, p) => cb(p)),
  // A Store copy: the version the Store has waiting for the update card, "" when none (main.js storeUpdate onReady).
  onStoreUpdate: (cb) => ipcRenderer.on("app:storeUpdate", (_e, v) => cb(typeof v === "string" ? v : "")),
});

// The guide's window (guide.html): what to show, and what the person did
// with it. The main process answers these for that window only.
contextBridge.exposeInMainWorld("tailzuGuide", {
  onGuide: (cb) => ipcRenderer.on("guide", (_e, m) => cb(m)),
  // Over the card (take clicks) or not (let them through to the app).
  mouse: (inside) => ipcRenderer.send("guide:mouse", !!inside),
  // Where the card is, in the window's own coordinates ({ x, y, w, h, slack }), or null when there is none: main
  // tests the pointer against it itself, every tick, so the card takes its click under a pointer that never moved.
  cardBox: (b) => ipcRenderer.send("guide:box", b && typeof b === "object"
    ? { x: Number(b.x) || 0, y: Number(b.y) || 0, w: Number(b.w) || 0, h: Number(b.h) || 0, slack: Number(b.slack) || 0 } : null),
  // true or false; on the server's card also "edit" and "deny" (its Not now).
  // true is the card's main answer; "edit" and "deny" are its two named ones; anything else is a BUTTON ID the card was
  // given (agent.js's ways in). An id is let through as a short plain word so the main process can match it against the
  // buttons it sent — without this it was coerced to `true`, and pressing "Continue with Google" read as "Continue".
  confirm: (yes) => ipcRenderer.send("guide:confirm",
    yes === "edit" || yes === "deny" ? yes
      : typeof yes === "string" && /^[a-z][a-z0-9:_-]{0,15}$/.test(yes) ? yes
        // A sign-in card answers with what was typed into it: { id, values }. The values are the person's own words for
        // the page's boxes and are passed straight through — never logged here, and never kept after the main process
        // has set them into the page.
        : yes && typeof yes === "object" && typeof yes.id === "string" && yes.values && typeof yes.values === "object"
          ? { id: yes.id, values: yes.values }
          : !!yes),
  // The picture card's answer: "once", "always" (for this app) or "no".
  permit: (choice) => ipcRenderer.send("guide:permit", String(choice || "")),
  spoken: () => ipcRenderer.send("guide:spoken"),
  dismiss: () => ipcRenderer.send("guide:dismiss"),
  // A conversation's microphone button: muted, or listening again (ask.js toggleMute). It carries nothing.
  mute: () => ipcRenderer.send("guide:mute"),
  toggleVoice: () => ipcRenderer.send("guide:voice"),
  // The finished card's button ("screenSettings"): main opens that page only.
  offer: (kind) => ipcRenderer.send("guide:offer", String(kind || "")),
  // The card's own window (ask.js companion): what is drawn in it, as rectangles in its own coordinates, for the
  // window's shape (at most eight, whole numbers); and a press on Blip, which opens the card. Neither carries anything else.
  // This app's loader serves a page with its query (uiBundle.js plainQuery): Ask's pages may come from a bundle (ask.js
  // loadPage needs it; a bundle names it only when its pages say they can be served so, scripts/ui-bundle.js NOT_NAMED).
  pageQueryOk: () => true,
  companionShape: (rects) => ipcRenderer.send("guide:shape", (Array.isArray(rects) ? rects : []).slice(0, 8)
    .map((r) => ({ x: Math.round(Number(r && r.x) || 0), y: Math.round(Number(r && r.y) || 0), w: Math.round(Number(r && r.w) || 0), h: Math.round(Number(r && r.h) || 0) }))),
  openCard: () => ipcRenderer.send("guide:openCard"),
  // THE WHOLE BLIP'S OWN MOVES (ask.js guide:go, guide:blip): the card window's floor to a point on the screen
  // ({ cx, bottom } in DIP, over ms; answered with a "moved" message), and the pill letting go of Blip ("out") or having
  // him back ("home"). And a note to another of our pages ("pill", "surface:<name>"; plain data). Each carries only
  // what it says.
  companionGo: (to) => ipcRenderer.send("guide:go", {
    cx: Number(to && to.cx), bottom: Number(to && to.bottom), ms: Number(to && to.ms) || 0, tok: Number(to && to.tok) || 0 }),
  companionBlip: (what) => ipcRenderer.send("guide:blip", what === "out" || what === "home" ? what : ""),
  note: (to, data) => ipcRenderer.send("guide:note", String(to || ""), data),
  knobs: () => ipcRenderer.invoke("app:knobs"),
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
});

// A SURFACE (main/surfaces.js): a new thing on the screen, a page of the server's UI bundle. What it may do is all here;
// main checks each message for the surface window that sent it.
contextBridge.exposeInMainWorld("tailzuSurface", {
  // Its name, the displays and its settings ("hello"), the app at work ("event"), notes ("note"), displays changing.
  onMessage: (cb) => ipcRenderer.on("surface", (_e, m) => cb(m)),
  show: (on) => ipcRenderer.send("surface:show", !!on),
  // Its window, in DIP: at once, or over ms (up to 8 s).
  bounds: (r, ms) => ipcRenderer.send("surface:bounds", {
    x: Number(r && r.x), y: Number(r && r.y), width: Number(r && r.width), height: Number(r && r.height) }, Number(ms) || 0),
  // What it has drawn, as rectangles in its own coordinates (at most 16): the clicks there are its own.
  shape: (rects) => ipcRenderer.send("surface:shape", (Array.isArray(rects) ? rects : []).slice(0, 16)
    .map((q) => ({ x: Math.round(Number(q && q.x) || 0), y: Math.round(Number(q && q.y) || 0), w: Math.round(Number(q && q.w) || 0), h: Math.round(Number(q && q.h) || 0) }))),
  // Where shapes are not offered (a Mac): the pointer is on something of its own, or not.
  mouse: (inside) => ipcRenderer.send("surface:mouse", !!inside),
  note: (to, data) => ipcRenderer.send("surface:note", String(to || ""), data),
  // One of the app's own actions: "ask", "dictate", "openApp", "openUrl" (https only).
  act: (name, arg) => ipcRenderer.send("surface:act", String(name || ""), arg == null ? null : String(arg)),
  // POST to our API under /v1/surface/ as the signed-in user: { ok, status, data } (the token never comes here).
  request: (p, body) => ipcRenderer.invoke("surface:request", String(p || ""), body),
  knobs: () => ipcRenderer.invoke("app:knobs"),
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
});

// The note-taker's hidden window (notes.html). The main process answers these
// for that window only.
contextBridge.exposeInMainWorld("tailzuNotes", {
  onStart: (cb) => ipcRenderer.on("notes:start", (_e, cfg) => cb(cfg)),
  onStop: (cb) => ipcRenderer.on("notes:stop", () => cb()),
  // macOS: the computer's sound, as 16 kHz 16-bit PCM from the helper.
  onPcm: (cb) => ipcRenderer.on("notes:pcm", (_e, bytes) => cb(bytes)),
  // macOS refused the computer's sound mid-note ({ systemAudio: "denied" }).
  onSystem: (cb) => ipcRenderer.on("notes:system", (_e, p) => cb(p)),
  token: (renew) => ipcRenderer.invoke("notes:token", !!renew),
  status: (p) => ipcRenderer.send("notes:status", p),
  done: (p) => ipcRenderer.send("notes:done", p),
});

// Ask's hidden window for a clip of the window in front (agent/watch/watch.html). The main process answers these for that
// window only (clipper.js), and takes its answer only for the clip it asked for.
contextBridge.exposeInMainWorld("tailzuWatch", {
  onRecord: (cb) => ipcRenderer.on("watch:record", (_e, cfg) => cb(cfg)),
  onStop: (cb) => ipcRenderer.on("watch:stop", (_e, p) => cb(p)),
  // macOS: the computer's sound, as 16 kHz 16-bit PCM from the helper.
  onPcm: (cb) => ipcRenderer.on("watch:pcm", (_e, bytes) => cb(bytes)),
  done: (p) => ipcRenderer.send("watch:done", p),
});

// Tailzu Code on this computer (runner/runner.html): its switch, its projects and what it ran. The main process answers these for that
// window only, and checks each one.
contextBridge.exposeInMainWorld("tailzuRunner", {
  state: () => ipcRenderer.invoke("runner:state"),
  set: (key, value) => ipcRenderer.invoke("runner:set", String(key || ""), !!value),
  project: (id, name, action) => ipcRenderer.invoke("runner:project", String(id || ""), String(name || ""), String(action || "")),
  checkDocker: () => ipcRenderer.invoke("runner:checkDocker"),
  stop: () => ipcRenderer.send("runner:stop"),
  openAudit: () => ipcRenderer.send("runner:openAudit"),
  onUpdate: (cb) => ipcRenderer.on("runner:update", (_e, s) => cb(s)),
  // The server's knobs, for the window's words (knobs.js): pulled once on load, then pushed on every change.
  knobs: () => ipcRenderer.invoke("runner:knobs"),
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
});

// The phone's window (phone/phone.html): its steps, the phone's picture as it comes, and what is done on it. The main process answers these
// for that window only, and checks each one (phone/phone.js).
contextBridge.exposeInMainWorld("tailzuPhone", {
  ready: () => ipcRenderer.send("phone:ready"),
  do: (name, value) => ipcRenderer.send("phone:do", String(name || ""), value),
  input: (m) => ipcRenderer.send("phone:input", m),
  onState: (cb) => ipcRenderer.on("phone:state", (_e, s) => cb(s)),
  onSize: (cb) => ipcRenderer.on("phone:size", (_e, v) => cb(v)),
  onConfig: (cb) => ipcRenderer.on("phone:config", (_e, v) => cb(v)),
  onFrame: (cb) => ipcRenderer.on("phone:frame", (_e, v) => cb(v)),
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
});

// The TV's window (tv/tv.html): its steps and the remote's presses. The main process answers these for that window only, and checks each
// one (tv/tv.js).
contextBridge.exposeInMainWorld("tailzuTv", {
  ready: () => ipcRenderer.send("tv:ready"),
  do: (name, value) => ipcRenderer.send("tv:do", String(name || ""), value),
  onState: (cb) => ipcRenderer.on("tv:state", (_e, s) => cb(s)),
  onSaid: (cb) => ipcRenderer.on("tv:said", (_e, v) => cb(v)),
  onKnobs: (cb) => ipcRenderer.on("knobs", (_e, k) => cb(k)),
});

// The offline writer's hidden window (dictation/offline/writer.html). The main process answers these for that window only
// (offline/offline.js): recordings and models go in, words come back, and nothing goes anywhere else.
contextBridge.exposeInMainWorld("tailzuOffline", {
  onJob: (cb) => ipcRenderer.on("offline:job", (_e, p) => cb(p)),
  model: (id) => ipcRenderer.invoke("offline:model", String(id || "")),
  done: (v) => ipcRenderer.send("offline:done", v),
});

// The wake listener's hidden window (dictation/wake/listener.html). The main process answers these for that window only
// (listenerWin.js): what it hears is a phrase from its grammar or "[unk]", never words, and goes nowhere but there.
contextBridge.exposeInMainWorld("tailzuWake", {
  onRun: (cb) => ipcRenderer.on("listener:run", (_e, p) => cb(p)),
  model: () => ipcRenderer.invoke("listener:model"),
  heard: (v) => ipcRenderer.send("listener:heard", v),
  status: (v) => ipcRenderer.send("listener:status", v),
  // main asks for what was said right after a call (listenerWin.js tail), and the answer.
  onTail: (cb) => ipcRenderer.on("listener:tail", (_e, p) => cb(p)),
  tail: (v) => ipcRenderer.send("listener:tail", v),
});
