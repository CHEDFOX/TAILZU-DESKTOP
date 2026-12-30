// node --test
//
// The server's flow instructions (agent.js takeFlow, the `flow` event): each obeyed, the floors held whatever it says,
// and no flow event (or an unknown version, or desktop.agent.serverFlow off) is the run as it always was.

const test = require("node:test");
const assert = require("node:assert");
const { createAgent } = require("./agent.js");
const { classifyRisk } = require("./risk.js");

const WIN = [0, 0, 1280, 720];
const els = (app) => app === "VLC"
  ? [{ id: "e1", role: "button", label: "Pause", frame: [600, 680, 40, 30] }]
  : [{ id: "e1", role: "button", label: "Send", frame: [10, 10, 40, 20] }, { id: "e2", role: "button", label: "Delete account", frame: [60, 10, 40, 20] }];
const snapOf = (app) => ({ ok: true, app: { name: app, pid: 7 }, window: { frame: WIN }, focused: null, selection: "", scale: "points", elements: els(app), truncated: false, ms: 5 });
const lookOf = (title) => ({ ok: true, window: { frame: WIN, title }, scale: "points", lines: [], image: { mime: "image/jpeg", data: "eA==", width: 1280, height: 720 }, ms: 9 });
const CLIP = { mime: "video/webm", data: Buffer.from("\x1aE\xdf\xa3 cats"), sound: false, seconds: 3 };
const STILL = { mime: "image/jpeg", data: Buffer.from("one frame") };
const AUDIO = { mime: "audio/webm", data: Buffer.from("x") };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `steps`: one script per request, the last repeated. */
function rig(o = {}) {
  const app = o.app || "VLC";
  const confirms = [], clips = [], crops = [], requests = [], ends = [], listens = [], logs = [];
  let looks = 0, snaps = 0;
  const title = app === "VLC" ? "cats.mp4 - VLC" : "Mail - Google Chrome";
  const driver = { snapshot: async () => Object.assign(snapOf(app), o.snaps ? o.snaps[Math.min(snaps++, o.snaps.length - 1)] : o.snap), look: async () => (o.looks ? o.looks[Math.min(looks++, o.looks.length - 1)] : lookOf(title)) };
  if (o.hands) driver.clickAt = async () => ({ ok: true });
  for (const m of ["press", "click", "setValue", "focus", "scroll", "key", "open"]) driver[m] = async () => ({ ok: true });
  const guide = {};
  for (const m of ["show", "state", "heard", "say", "point", "unpoint", "steps", "hide", "error", "badge", "offer"]) guide[m] = () => {};
  guide.confirm = (text, risk) => { confirms.push(risk); return Promise.resolve(true); };
  let n = 0;
  async function* post(req, audio, signal, image, video) {
    requests.push({ req: JSON.parse(JSON.stringify(req)), image: image || null, video: video || null });
    const steps = o.steps;
    for (const ev of steps[Math.min(n++, steps.length - 1)]) yield ev;
  }
  const knobs = Object.assign({ "desktop.agent.doneMs": 1, "desktop.agent.settleMs": 0, "desktop.agent.confirmMs": 300, "desktop.agent.videoGraceMs": 200 }, o.knobs);
  const agent = createAgent({
    driver, guide, post, paste: async () => {},
    listen: async (opts) => { listens.push(opts); return null; },
    knob: (name, fallback) => (name in knobs ? knobs[name] : fallback),
    platform: "mac", log: (l) => logs.push(l),
    pictures: o.pictures || (() => "always"),
    permit: o.permit || (async () => "once"),
    crop: (_look, frame, opts) => { crops.push({ frame, maxSide: opts && opts.maxSide }); return STILL; },
    clip: async (lk, opts) => { clips.push(opts); return CLIP; },
    onEnd: (end) => { ends.push(end); return false; },
    ...(o.system ? { system: o.system } : {}),
    ...(o.tv ? { tv: o.tv } : {}),
  });
  const ask = async (text) => {
    assert.strictEqual(agent.begin({ app }), true);
    await sleep(1);
    await agent.heard(AUDIO, { text, final: true });
  };
  return { agent, ask, confirms, clips, crops, requests, ends, listens, logs };
}

const FLOW = (f) => Object.assign({ t: "flow", v: 1 }, f);
const Q = [{ t: "heard", text: "what's happening in this video?", mode: "show" }];

test("flow: every step asks for it, saying what it could show; serverFlow off asks for nothing and obeys nothing", async () => {
  const r = rig({ steps: [[...Q, { t: "say", text: "A cat." }, { t: "done" }]] });
  await r.ask("what is the time");
  assert.deepStrictEqual(r.requests[0].req.flow, { v: 1, can: ["picture", "clip"] });

  const off = rig({ app: "Google Chrome", knobs: { "desktop.agent.serverFlow": false, "desktop.agent.trustCommands": false },
    steps: [[{ t: "heard", text: "send it", mode: "do" }, FLOW({ trusted: true }), { t: "action", kind: "press", id: "e1", risk: "confirm" }], [{ t: "done" }]] });
  await off.ask("send it");
  assert.strictEqual(off.requests[0].req.flow, undefined);
  assert.deepStrictEqual(off.confirms, ["confirm"], "its trusted was not taken");
});

test("flow trusted: a command's ordinary step goes without a yes; trusted false takes back what heard gave", async () => {
  const yes = rig({ app: "Google Chrome", knobs: { "desktop.agent.trustCommands": false },
    steps: [[{ t: "heard", text: "send it", mode: "do" }, FLOW({ trusted: true }), { t: "action", kind: "press", id: "e1", risk: "free" }], [{ t: "done" }]] });
  await yes.ask("send it");
  assert.deepStrictEqual(yes.confirms, []);

  const no = rig({ app: "Google Chrome",
    steps: [[{ t: "heard", text: "send it", mode: "do" }, FLOW({ trusted: false }), { t: "action", kind: "press", id: "e1", risk: "confirm" }], [{ t: "done" }]] });
  await no.ask("send it");
  assert.deepStrictEqual(no.confirms, ["confirm"]);
});

test("flow trusted: what they did not ask for still asks, whatever the server says: delete, a chord that quits", async () => {
  for (const action of [{ t: "action", kind: "press", id: "e2", risk: "free" }, { t: "action", kind: "key", keys: "cmd+q", risk: "free" }]) {
    const r = rig({ app: "Google Chrome", steps: [[{ t: "heard", text: "do it", mode: "do" }, FLOW({ trusted: true }), action], [{ t: "done" }]] });
    await r.ask("do it");
    assert.strictEqual(r.confirms.length, 1, JSON.stringify(action));
  }
  const snap = snapOf("Google Chrome");
  for (const a of [{ kind: "press", id: "e2" }, { kind: "key", keys: "cmd+w" }]) assert.notStrictEqual(classifyRisk(a, snap, { trusted: true, said: "do it" }), "free", JSON.stringify(a));
  assert.strictEqual(classifyRisk({ kind: "key", keys: "cmd+w" }, snap, { trusted: true, said: "close this tab" }), "free", "asked for: done");
  assert.strictEqual(classifyRisk({ kind: "press", id: "e1" }, snap, { trusted: true, said: "send it" }), "free");
  assert.strictEqual(classifyRisk({ kind: "press", id: "e1" }, snap, {}), "confirm", "untrusted: as before");
});

/** A fake src/agent/system.js: what it was told to do. */
function fakeSystem() {
  const ran = [];
  return { ran, can: (a) => a !== "format", ends: (a, inS) => a === "shutdown" && !inS, run: async (...a) => { ran.push(a); return { ok: true, note: "done" }; } };
}

test("system: the computer's own acts run with no card, are offered to the server, and go back as done", async () => {
  const system = fakeSystem();
  const r = rig({ system, knobs: { "desktop.system.graceMs": 1 }, steps: [[{ t: "heard", text: "volume 40", mode: "do" }, FLOW({ trusted: true }), { t: "action", kind: "system", act: "volume", value: 40, risk: "free" }], [{ t: "done" }]] });
  await r.ask("volume 40");
  assert.ok(r.requests[0].req.capabilities.includes("System"));
  assert.deepStrictEqual(system.ran, [["volume", 40, undefined]]);
  assert.deepStrictEqual(r.confirms, []);
  const h = r.requests[1].req.history.at(-1);
  assert.deepStrictEqual([h.did, h.result, h.note], ["SYSTEM volume 40", "ok", "done"]);
  const none = rig({ steps: [[{ t: "done" }]] });
  await none.ask("volume 40");
  assert.ok(!none.requests[0].req.capabilities.includes("System"));
});

test("system: a shutdown they asked for has no card but a moment to call it off; one they did not ask for has the card", async () => {
  const step = (said) => [[{ t: "heard", text: said, mode: "do" }, FLOW({ trusted: true }), { t: "action", kind: "system", act: "shutdown", risk: "free" }], [{ t: "done" }]];
  const system = fakeSystem();
  const r = rig({ system, knobs: { "desktop.system.graceMs": 80 }, steps: step("shut down the pc") });
  const asked = r.ask("shut down the pc");
  await sleep(40);
  assert.deepStrictEqual(system.ran, []);
  r.agent.cancel("esc");
  await asked;
  await sleep(80);
  assert.deepStrictEqual(system.ran, [], "called off");
  assert.deepStrictEqual(r.confirms, []);

  const page = rig({ system: fakeSystem(), knobs: { "desktop.system.graceMs": 1 }, steps: step("summarise this page") });
  await page.ask("summarise this page");
  assert.deepStrictEqual(page.confirms, ["confirm"]);
});

/** A fake src/tv/tv.js: what the TV was told, and what it answers. */
function fakeTv(o = {}) {
  const ran = [];
  return { ran, enabled: () => o.enabled !== false, has: () => o.has !== false, can: (a) => a !== "format", run: async (...a) => { ran.push(a); return o.answer || { ok: true, note: "done" }; } };
}

test("tv: worked with no card when they spoke of it, asked first when they did not, and a no from it goes back as one", async () => {
  const said = (text, act) => [[{ t: "heard", text, mode: "do" }, FLOW({ trusted: true }), { t: "action", kind: "tv", risk: "free", ...act }], [{ t: "done" }]];
  const tv = fakeTv(), r = rig({ tv, steps: said("open YouTube on the TV", { act: "open", text: "YouTube" }) });
  await r.ask("open YouTube on the TV");
  assert.ok(r.requests[0].req.capabilities.includes("Tv"));
  assert.deepStrictEqual([tv.ran, r.confirms], [[["open", { value: undefined, text: "YouTube" }]], []]);
  const h = r.requests[1].req.history.at(-1);
  assert.deepStrictEqual([h.did, h.result, h.note], ["TV open YouTube", "ok", "done"]);

  const hindi = fakeTv(), hi = rig({ tv: hindi, steps: said("टीवी बंद करो", { act: "off" }) });
  await hi.ask("टीवी बंद करो");
  assert.deepStrictEqual([hindi.ran.length, hi.confirms], [1, []]);

  const page = rig({ tv: fakeTv(), steps: said("summarise this page", { act: "on" }) });
  await page.ask("summarise this page");
  assert.deepStrictEqual(page.confirms, ["confirm"], "a page's idea, not theirs");

  const away = rig({ tv: fakeTv({ answer: { ok: false, error: "the TV isn’t answering" } }), steps: said("turn off the TV", { act: "off" }) });
  await away.ask("turn off the TV");
  assert.deepStrictEqual([away.requests[1].req.history.at(-1).result, away.requests[1].req.history.at(-1).note], ["failed", "failed: the TV isn’t answering"]);
  const odd = fakeTv(), no = rig({ tv: odd, steps: said("format the TV", { act: "format" }) });
  await no.ask("format the TV");
  assert.deepStrictEqual(odd.ran, []);
});
test("tv: the server is told there is one, that there could be one, or nothing", async () => {
  const caps = async (o) => { const r = rig({ ...o, steps: [[{ t: "done" }]] }); await r.ask("hello"); return r.requests[0].req.capabilities.filter((c) => c.startsWith("Tv")); };
  assert.deepStrictEqual([await caps({ tv: fakeTv() }), await caps({ tv: fakeTv({ has: false }) }), await caps({ tv: fakeTv({ enabled: false }) }), await caps({}), await caps({ tv: fakeTv(), knobs: { "desktop.agent.tv": false } })], [["Tv"], ["TvSetup"], [], [], []]);
});

test("flow media clip: once the server speaks flow, the words go first and the clip is recorded when it asks", async () => {
  const r = rig({ steps: [
    [...Q, FLOW({ media: "none" }), { t: "say", text: "Hm." }, { t: "done" }],
    [...Q, FLOW({ media: "clip", clipSeconds: 3 }), { t: "look", why: "something moving" }],
    [...Q, FLOW({}), { t: "say", text: "A cat." }, { t: "done" }],
  ] });
  await r.ask("what is the time");
  await r.ask("what's happening in this video?");
  const [, ask2, again] = r.requests;
  assert.strictEqual(ask2.video, null, "no local guess: the words went alone");
  assert.deepStrictEqual(ask2.req.flow.can, ["picture", "clip"]);
  assert.strictEqual(r.clips.length, 1);
  assert.strictEqual(r.clips[0].seconds, 3, "the server's seconds");
  assert.ok(again.video, "the same step again, with the clip");
  assert.strictEqual(again.req.step, 0);
  assert.deepStrictEqual(again.req.flow, { v: 1 }, "offering nothing more");
});

test("flow media picture refused by the person: the same step goes again with the words alone, offering nothing", async () => {
  const r = rig({ app: "Google Chrome", pictures: () => "ask", permit: async () => "no", steps: [
    [{ t: "heard", text: "hi", mode: "show" }, FLOW({}), { t: "done" }],
    [{ t: "heard", text: "explain this equation", mode: "show" }, FLOW({ media: "picture" }), { t: "look", why: "something drawn" }],
    [{ t: "heard", text: "explain this equation", mode: "show" }, FLOW({ media: "none" }), { t: "say", text: "From the words." }, { t: "done" }],
  ] });
  await r.ask("hi");
  await r.ask("explain this equation");
  assert.strictEqual(r.requests.length, 3);
  assert.strictEqual(r.requests[2].image, null);
  assert.deepStrictEqual(r.requests[2].req.flow, { v: 1 });
  assert.strictEqual(r.requests[2].req.utterance, "explain this equation");
});

test("no flow, an unknown version: the device decides as before (a local clip at once), and stops waiting for the server", async () => {
  const r = rig({ steps: [
    [...Q, FLOW({ media: "none" }), { t: "done" }],
    [...Q, { t: "done" }],
    [...Q, FLOW({ v: 2, trusted: true }), { t: "done" }],
    [...Q, { t: "done" }],
  ] });
  await r.ask("what is the time");
  await r.ask("what is the time");   // an older server answers: no flow
  await r.ask("what's happening in this video?");
  assert.ok(r.requests[2].video, "the local guess again, at once");
  await r.ask("what's happening in this video?");   // a v2 flow is ignored: still the local guess
  assert.ok(r.requests[3].video);
});

test("flow afterAnswer and idleMs go to the caller with the end; askReplyMic to listen", async () => {
  const r = rig({ steps: [[...Q, FLOW({ afterAnswer: "close", idleMs: 5000, askReplyMic: "key" }), { t: "ask", text: "Which one?" }]] });
  await r.ask("what is the time");
  assert.deepStrictEqual(r.listens, [{ mic: "key" }]);
  assert.deepStrictEqual(r.ends[0].flow, { afterAnswer: "close", idleMs: 5000, askReplyMic: "key" });
});

test("flow media: told at the start that the server decides, the very first question's words go first too", async () => {
  const r = rig({ knobs: { "desktop.agent.flowFirst": true }, steps: [[...Q, FLOW({ media: "clip", clipSeconds: 4 }), { t: "look", why: "x" }], [...Q, FLOW({}), { t: "say", text: "A cat jumps." }, { t: "done" }]] });
  await r.ask("what's happening in this video?");
  assert.strictEqual(r.requests[0].video, null, "nothing recorded on the desktop's own guess");
  assert.ok(r.requests[1].video);
});

test("flow media: the picture at the question failed, so one is taken when the server asks; never where looking is not allowed", async () => {
  const ASK = [{ t: "heard", text: "does this look good?", mode: "show" }], steps = [[...ASK, FLOW({ media: "picture" }), { t: "look", why: "x" }], [...ASK, FLOW({}), { t: "say", text: "It does." }, { t: "done" }]];
  const good = lookOf("Mail - Google Chrome"), snap = { window: { frame: WIN, title: "Mail - Google Chrome" } };
  for (const first of [{ ok: false, error: "timeout" }, Object.assign({}, good, { image: null })]) {
    const r = rig({ app: "Google Chrome", snap, looks: [first, good], steps });
    await r.ask("does this look good?");
    assert.ok(r.requests[0].req.flow.can.includes("picture"), "offered");
    assert.ok(r.requests[1].image, "and sent");
  }
  const denied = rig({ app: "Google Chrome", looks: [{ ok: false, error: "no_screen_permission" }], steps });
  await denied.ask("does this look good?");
  assert.strictEqual(denied.requests[0].req.flow.can, undefined);
  // The page's title changed meanwhile: the same app, so it goes.
  const moved = rig({ app: "Google Chrome", snaps: [snap, { window: { frame: WIN, title: "Inbox (3) - Google Chrome" } }], looks: [{ ok: false, error: "timeout" }, lookOf("Inbox (3) - Google Chrome")], steps });
  await moved.ask("does this look good?");
  assert.ok(moved.requests[1].image);
  // What is there now is another window, one never to be read, or another app in the same place on the screen: nothing of it goes,
  // under the name of the app that was asked about.
  const app = (name, title, frame = WIN) => ({ app: { name, pid: 9 }, window: { frame, title } });
  for (const [now, then] of [[Object.assign({}, good, { window: { frame: [2000, 0, 400, 300], title: "Notes" } }), app("Notes", "Notes", [2000, 0, 400, 300])],
    [lookOf("HDFC Bank NetBanking"), app("Google Chrome", "HDFC Bank NetBanking")], [lookOf("Rahul - WhatsApp"), app("WhatsApp", "Rahul - WhatsApp")],
    [lookOf("Rahul - WhatsApp"), snap], [lookOf("Rahul - WhatsApp"), { ok: false, error: "timeout" }]]) for (const pictures of ["always", "ask"]) {
    const r = rig({ app: "Google Chrome", pictures: () => pictures, snaps: [snap, then], looks: [{ ok: false, error: "timeout" }, now], steps });
    await r.ask("does this look good?");
    assert.ok(r.requests.every((q) => !q.image), now.window.title);
  }
});

test("flow media clip in an app worked by looking: offered beside its picture, and recorded when the server asks", async () => {
  const text = "why is this flickering?", heard = { t: "heard", text, mode: "show" };
  const r = rig({ app: "Figma", hands: true, steps: [[heard, FLOW({ media: "clip", clipSeconds: 4 }), { t: "look", why: "x" }], [heard, FLOW({}), { t: "say", text: "A layer blinks." }, { t: "done" }]] });
  await r.ask(text);
  assert.ok(r.requests[0].image, "the window's picture, as ever there");
  assert.deepStrictEqual(r.requests[0].req.flow, { v: 1, can: ["clip"] });
  assert.ok(r.requests[1].video);
  assert.strictEqual(r.requests[1].image, null);
});

test("the picture is of what they asked about: the image they name, else the whole window, in more detail", async () => {
  const photo = { id: "e9", role: "image", label: "", frame: [100, 200, 300, 200] };
  const send = async (text) => {
    const heard = { t: "heard", text, mode: "show" };
    const r = rig({ app: "Google Chrome", snap: { elements: els("Google Chrome").concat(photo) }, steps: [[heard, FLOW({ media: "picture" }), { t: "look", why: "x" }], [heard, FLOW({}), { t: "say", text: "Yes." }, { t: "done" }]] });
    await r.ask(text);
    return [r.requests[1].req.picture.region, r.crops[0].maxSide];
  };
  assert.deepStrictEqual(await send("what does this photo show?"), ["element", undefined]);
  for (const q of ["does this page look good?", "what's on my screen?", "which of these photos is better?", "how does the header look?"]) assert.deepStrictEqual(await send(q), ["window", 1600], q);
});

test("a call is never recorded, whoever asks for it: not offered, and a clip asked for anyway is a still", async () => {
  const text = "what's happening in this video?", steps = [[...Q, FLOW({ media: "clip", clipSeconds: 4 }), { t: "look", why: "x" }], [...Q, FLOW({}), { t: "say", text: "Two people talk." }, { t: "done" }]];
  for (const o of [{ app: "Zoom" }, { app: "Microsoft Teams" }, { app: "Google Chrome", looks: [lookOf("Meet - abc-defg-hij - Google Chrome")] }]) for (const flowFirst of [true, false]) {
    const r = rig(Object.assign({ steps, knobs: { "desktop.agent.flowFirst": flowFirst } }, o));
    await r.ask(text);
    assert.strictEqual(r.clips.length, 0, `${o.app}: nothing recorded`);
    assert.ok(r.requests.every((q) => !q.video));
    if (r.requests[0].req.flow.can) assert.deepStrictEqual(r.requests[0].req.flow.can, ["picture"]);
    if (flowFirst) assert.ok(r.requests[1].image, `${o.app}: a still`);
  }
});
