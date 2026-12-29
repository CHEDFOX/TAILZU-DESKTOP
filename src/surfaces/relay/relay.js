// THE RELAY: the server's messenger on this computer, a surface that is never shown (TAILZU-BACKEND src/agent/relay.ts).
//
// It waits on the server (POST /v1/surface/relay/next, held open until there is something or a while has passed) and hands
// each message to the page it is for: Ask's card ("guide"), the pill, another surface ("surface:<name>": the board), or
// itself. So the server can put anything on the screen, through a page of the bundle, with no release of the app.
//
// AND ASK'S VOICE. The card page hands it each sentence ({ voice: { id, text } }) and it plays that sentence in Ask's own
// voice, feelings and laughs and all (/v1/surface/relay/voice), telling the card when it starts and ends; it is told every
// sentence as soon as the card has it ({ prefetch }), so the audio is usually here before it is wanted. A voice it cannot
// have (the day's allowance spent, the service down) is "failed", and the card says the sentence in the computer's voice.
// While Ask thinks with nothing said, a short "hmm" in that voice.
"use strict";
(function () {
  const bridge = window.tailzuSurface;
  if (!bridge) return;
  // The server's settings (knobs.js, as every page of ours reads them).
  const K = window.TailzuKnobs;
  const num = K.num, bool = K.bool, str = K.str;
  bridge.knobs().then((k) => K.setKnobs(k)).catch(() => {});
  bridge.onKnobs((k) => K.setKnobs(k));

  // ---- the server's messages -----------------------------------------------------------------------------------
  let waiting = false, backoff = 1000, alive = false;
  async function loop() {
    if (waiting) return;
    waiting = true;
    for (;;) {
      let r = null;
      try { r = await bridge.request("/v1/surface/relay/next", {}); } catch { r = null; }
      if (r && r.ok && r.data && Array.isArray(r.data.messages)) {
        backoff = 1000;
        alive = true;
        for (const m of r.data.messages) deliver(m);
        continue;
      }
      // The server unreachable, signed out, or a server from before the relay (404): asked again later, more slowly.
      alive = false;
      await new Promise((res) => setTimeout(res, backoff));
      backoff = Math.min(60000, backoff * 2);
    }
  }
  function deliver(m) {
    if (!m || typeof m.to !== "string") return;
    if (m.to === "relay") { own(m.data); return; }
    try { bridge.note(m.to, m.data); } catch { /* that page is not there */ }
  }
  function own(d) {
    if (d && d.hush) hush();
  }

  // ---- Ask's voice ------------------------------------------------------------------------------------------------
  let ctx = null, playing = null;          // { id, src } while a sentence plays
  const queue = [];                        // sentences asked for, in order: { id, text }
  const clips = new Map();                 // text -> Promise<AudioBuffer|null>, the sentences fetched (and prefetched)
  const audio = () => (ctx && ctx.state !== "closed" ? ctx : (ctx = new AudioContext()));

  function b64ToBuf(b64) {
    const bin = atob(b64), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  function clip(text) {
    if (clips.has(text)) return clips.get(text);
    const p = bridge.request("/v1/surface/relay/voice", { text })
      .then((r) => (r && r.ok && r.data && r.data.ok && r.data.audio ? audio().decodeAudioData(b64ToBuf(r.data.audio)) : null))
      .catch(() => null);
    clips.set(text, p);
    // A few dozen sentences at most: the oldest go.
    while (clips.size > 40) clips.delete(clips.keys().next().value);
    p.then((b) => { if (!b) clips.delete(text); });
    return p;
  }
  function tell(id, state) { try { bridge.note("guide", { voice: { id, state } }); } catch { /* the card is gone */ } }

  async function pump() {
    if (playing || !queue.length) return;
    const next = queue.shift();
    playing = { id: next.id, src: null };
    const mine = playing;
    const buf = await clip(next.text);
    if (playing !== mine) return;
    if (!buf) { playing = null; if (next.id) tell(next.id, "failed"); pump(); return; }
    const src = audio().createBufferSource();
    src.buffer = buf;
    src.connect(audio().destination);
    mine.src = src;
    src.onended = () => { if (playing !== mine) return; playing = null; if (next.id) tell(next.id, "done"); pump(); };
    if (next.id) tell(next.id, "playing");
    src.start();
  }
  function hush() {
    queue.length = 0;
    const p = playing;
    playing = null;
    if (p && p.src) { try { p.src.onended = null; p.src.stop(); } catch { /* ended */ } }
    if (p && p.id) tell(p.id, "done");
    stopHmm();
  }

  // ---- thinking out loud -------------------------------------------------------------------------------------------
  // NOT A STOCK "HMM" BEFORE EVERY ANSWER. It played after 1.4 s of thinking, from three lines, so nearly every answer began with
  // "Hmm… let me see": generic, and the opposite of a conversation. Now only after a real wait (desktop.agent.hmmAfterMs), at most
  // once in desktop.agent.hmmEveryS, from a wider set (desktop.agent.hmms), never the same line twice running.
  let hmmTimer = null, hmmLastAt = 0, hmmLast = "";
  let quiet = false;                       // a task from the phone is being done (surfaces/tasks): nothing is said of it here
  function stopHmm() { clearTimeout(hmmTimer); hmmTimer = null; }
  function hmmLater() {
    stopHmm();
    if (quiet || !alive || !bool("desktop.agent.hmm", true) || !bool("desktop.guide.relayVoice", true)) return;
    if (Date.now() - hmmLastAt < Math.max(0, num("desktop.agent.hmmEveryS", 90)) * 1000) return;
    const lines = String(str("desktop.agent.hmms", "[thoughtful] One sec…|[thoughtful] Right…|[curious] Ooh, good one…|[calm] Just a moment…|[thoughtful] Okay…|[curious] Interesting…|[curious] Ah…"))
      .split("|").map((x) => x.trim()).filter(Boolean);
    const fresh = lines.filter((x) => x !== hmmLast);
    const pool = fresh.length ? fresh : lines;
    if (!pool.length) return;
    const line = pool[Math.floor(Math.random() * pool.length)];
    clip(line);   // fetched now, so it is here when it is wanted
    hmmTimer = setTimeout(() => {
      hmmTimer = null;
      if (playing || queue.length) return;
      hmmLastAt = Date.now(); hmmLast = line;
      queue.push({ id: "", text: line }); pump();
    }, Math.max(0, num("desktop.agent.hmmAfterMs", 3000)));
  }

  // ---- what the app and its pages tell it ------------------------------------------------------------------------
  bridge.onMessage((m) => {
    if (!m) return;
    if (m.type === "hello") {
      bridge.request("/v1/surface/relay/hello", {}).catch(() => {});
      loop();
      return;
    }
    if (m.type === "event" && m.name === "ask" && m.data) {
      // Ask thinking with nothing said: a "hmm" in a moment. Anything else (answering, listening, gone) ends the wait.
      if (m.data.shown === false) { hush(); return; }
      if (m.data.state === "thinking") hmmLater(); else stopHmm();
      return;
    }
    if (m.type === "note" && m.from === "surface:tasks" && m.data && typeof m.data.quiet === "boolean") {
      quiet = m.data.quiet;
      if (quiet) stopHmm();
      return;
    }
    if (m.type === "note" && m.from === "guide" && m.data) {
      const d = m.data;
      if (typeof d.prefetch === "string" && d.prefetch && bool("desktop.guide.relayVoice", true)) { clip(d.prefetch.slice(0, 400)); return; }
      if (d.voice && typeof d.voice.text === "string") {
        stopHmm();
        if (!alive || !bool("desktop.guide.relayVoice", true)) { tell(d.voice.id, "failed"); return; }
        tell(String(d.voice.id || ""), "queued");
        queue.push({ id: String(d.voice.id || ""), text: d.voice.text.slice(0, 400) });
        pump();
        return;
      }
      if (d.hush) hush();
    }
  });
})();
