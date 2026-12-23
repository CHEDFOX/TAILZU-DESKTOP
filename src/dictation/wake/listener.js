/**
 * THE WAKE LISTENER, IN ITS HIDDEN WINDOW: the microphone, a speech recognizer on this computer, and nothing else.
 *
 * The main process (listenerWin.js) says when to listen and which phrases to listen for (calling.js's grammar). The
 * recognizer is held to those phrases and hears everything else as "[unk]", so what it hands back is a call or nothing:
 * it has no words to write down a conversation with. Those results go to the main process, which decides (calling.js,
 * then wake.js) whether somebody called. No audio is kept, sent or written, here or anywhere.
 *
 * The microphone is open only while the main process says run, and is closed — its light goes out — the moment it says
 * stop (a dictation, Ask, a call, a locked screen, the switch turned off).
 *
 * WHAT WAS SAID IN THE SAME BREATH. "Hey Blip, draw a circle" goes on while Ask is still opening its own microphone, and
 * that was the half that got lost. So the last few seconds (TAIL_S) are kept here, in memory, overwritten as they go, and
 * handed over once, only for a call that started something and only from the call on (onTail): the question's own first
 * words, which go where the rest of the question goes. The microphone closing wipes them.
 */
(function () {
  "use strict";
  const bridge = window.tailzuWake;
  const Vosk = window.Vosk;
  if (!bridge || !Vosk) return;

  let model = null;          // the Vosk model, loaded once and kept while the window lives
  let modelLoading = null;
  let rec = null;            // { recognizer, grammar } for the grammar it was made with
  let audio = null;          // { stream, ctx, node, source } while the microphone is open
  let want = false;          // what the main process last asked for
  let plan = null;           // the last run message: { run, grammar, constraints, sampleRate }
  let lastPartial = "";
  // The last few seconds, for the question that follows a call: { pcm: Int16Array, to } with `to` the wall clock at its end.
  const TAIL_S = 12;
  let tail = [];
  let fed = 0;               // seconds given to this recognizer: the clock its word timings are on
  let lastFrameAt = 0;       // when audio last came (watch below)
  let watch = null;

  const status = (state, error) => { try { bridge.status({ state, error: error ? String(error.message || error) : "" }); } catch { /* window going */ } };

  async function loadModel() {
    if (model) return model;
    if (modelLoading) return modelLoading;
    modelLoading = (async () => {
      status("loading");
      const bytes = await bridge.model();
      if (!bytes || !bytes.byteLength) throw new Error("no model yet");
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/gzip" }));
      try {
        model = await Vosk.createModel(url, -1);
      } finally {
        // The worker has read it by the time the model says it is ready.
        URL.revokeObjectURL(url);
      }
      // The engine keeps the unpacked model in this page's IndexedDB as well, under a name made from the address, which
      // is a new blob: every time. The window's session is in memory only (listenerWin.js), and this frees that copy too.
      try { indexedDB.deleteDatabase("/vosk"); } catch { /* nothing kept */ }
      return model;
    })();
    try { return await modelLoading; } finally { modelLoading = null; }
  }

  function recognizerFor(grammar, sampleRate) {
    const key = JSON.stringify(grammar) + "@" + sampleRate;
    if (rec && rec.key === key) return rec.recognizer;
    if (rec) { try { rec.recognizer.remove(); } catch { /* gone */ } }
    const recognizer = new model.KaldiRecognizer(sampleRate, JSON.stringify(grammar));
    recognizer.setWords(true);
    recognizer.on("result", (m) => {
      const r = m && m.result;
      lastPartial = "";
      if (!r || !r.text) return;
      bridge.heard({ fed, final: { text: String(r.text), result: Array.isArray(r.result) ? r.result.map((x) => ({ word: String(x.word), conf: Number(x.conf), start: Number(x.start), end: Number(x.end) })) : [] } });
    });
    recognizer.on("partialresult", (m) => {
      const p = m && m.result && typeof m.result.partial === "string" ? m.result.partial : "";
      // Only a change is news: the engine repeats a partial for every chunk of audio.
      if (!p || p === lastPartial) return;
      lastPartial = p;
      bridge.heard({ fed, partial: p });
    });
    rec = { key, recognizer };
    return recognizer;
  }

  async function open() {
    if (audio) return;
    const m = await loadModel();
    if (!want || audio) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: Object.assign({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, (plan && plan.constraints) || {}),
      video: false,
    });
    // Turned off while the microphone was being asked for: closed at once.
    if (!want) { stream.getTracks().forEach((t) => t.stop()); return; }
    const ctx = new AudioContext({ sampleRate: (plan && plan.sampleRate) || 16000 });
    const recognizer = recognizerFor(plan.grammar, ctx.sampleRate);
    const source = ctx.createMediaStreamSource(stream);
    // A ScriptProcessor, as the engine is fed AudioBuffers. Its output is silence and goes nowhere audible.
    const node = ctx.createScriptProcessor(4096, 1, 1);
    fed = 0; tail = [];
    node.onaudioprocess = (e) => {
      if (!want) return;
      lastFrameAt = Date.now();
      keep(e.inputBuffer.getChannelData(0), ctx.sampleRate);
      fed += e.inputBuffer.length / ctx.sampleRate;
      try { recognizer.acceptWaveform(e.inputBuffer); } catch { /* the next chunk */ }
    };
    source.connect(node);
    node.connect(ctx.destination);
    audio = { stream, ctx, node, source };
    lastPartial = "";
    lastFrameAt = Date.now();
    // A MICROPHONE THAT WENT AWAY (a headset unplugged, the computer slept) says nothing at all, and the listener used to
    // sit there deaf until the app was started again. Its track ending, another device becoming the default, or no audio
    // for a few seconds: closed, and said so, and the main process opens it again.
    for (const t of stream.getAudioTracks()) t.onended = () => lost(ctx, "the microphone went away");
    clearInterval(watch);
    watch = setInterval(() => {
      if (!audio || audio.ctx !== ctx) return;
      if (ctx.state === "suspended") { try { void ctx.resume(); } catch { /* the check below */ } }
      if (Date.now() - lastFrameAt > 5000) lost(ctx, "the microphone gives no sound");
    }, 1500);
    status("listening");
    void m;
  }

  function lost(ctx, why) {
    if (!audio || audio.ctx !== ctx) return;
    close();
    status("lost", why);
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    let t = null;
    navigator.mediaDevices.addEventListener("devicechange", () => {
      clearTimeout(t);
      t = setTimeout(() => { if (audio) lost(audio.ctx, "the microphones changed"); }, 800);
    });
  }

  /** One chunk into the last few seconds, as 16-bit samples. */
  function keep(f32, rate) {
    const pcm = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) { const v = Math.max(-1, Math.min(1, f32[i])); pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
    tail.push({ pcm, to: Date.now(), fedTo: fed + f32.length / rate, rate });
    while (tail.length > 1 && tail[tail.length - 1].fedTo - tail[0].fedTo > TAIL_S) tail.shift();
  }

  /**
   * The audio from `from` (seconds on the recognizer's clock) to `until` (the wall clock: when the question's own
   * microphone began), joined: { pcm, rate, call } with `call` the seconds of it before `callEnd` (the call itself).
   * A chunk ending past `until` may still be on its way, so it waits a moment for one.
   */
  async function tailFrom(p) {
    const until = Number(p.until) || Date.now();
    for (let i = 0; i < 20 && audio && (!tail.length || tail[tail.length - 1].to < until); i++) await new Promise((r) => setTimeout(r, 30));
    const parts = tail.filter((c) => c.fedTo > p.from);
    if (!parts.length) return null;
    const rate = parts[0].rate, all = [];
    let start = parts[0].fedTo - parts[0].pcm.length / rate;
    parts.forEach((c, i) => {
      const len = c.pcm.length, t0 = c.to - (len / rate) * 1000;
      const a = i === 0 ? Math.max(0, Math.round((p.from - start) * rate)) : 0;
      const b = c.to <= until ? len : Math.max(0, Math.round(((until - t0) / 1000) * rate));
      if (b > a) all.push(c.pcm.subarray(a, Math.min(len, b)));
    });
    start = Math.max(start, p.from);
    const pcm = new Int16Array(all.reduce((n, a) => n + a.length, 0));
    let at = 0;
    for (const a of all) { pcm.set(a, at); at += a.length; }
    return { pcm: pcm.buffer, rate, call: Math.max(0, (Number(p.callEnd) || 0) - start) };
  }
  if (bridge.onTail) {
    bridge.onTail((p) => {
      tailFrom(p).catch(() => null).then((r) => { bridge.tail(Object.assign({ id: p.id }, r || {})); });
    });
  }

  function close() {
    if (!audio) return;
    const a = audio;
    audio = null;
    clearInterval(watch); watch = null;
    tail = [];
    a.stream.getTracks().forEach((t) => { t.onended = null; });
    try { a.node.onaudioprocess = null; a.source.disconnect(); a.node.disconnect(); } catch { /* already */ }
    a.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* already */ } });
    try { void a.ctx.close(); } catch { /* already */ }
    // What was half heard is dropped: the next time it listens, it starts clean.
    if (rec) { try { rec.recognizer.remove(); } catch { /* gone */ } rec = null; }
    lastPartial = "";
    status("idle");
  }

  bridge.onRun((p) => {
    plan = p && typeof p === "object" ? p : { run: false };
    // A new grammar while listening: the next open uses it.
    if (audio && rec && rec.key !== JSON.stringify(plan.grammar || []) + "@" + audio.ctx.sampleRate) close();
    want = !!plan.run && Array.isArray(plan.grammar) && plan.grammar.length > 0;
    if (!want) { close(); return; }
    open().catch((e) => { close(); status("error", e); });
  });

  status("ready");
})();
