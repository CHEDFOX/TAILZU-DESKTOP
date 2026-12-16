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
      bridge.heard({ final: { text: String(r.text), result: Array.isArray(r.result) ? r.result.map((x) => ({ word: String(x.word), conf: Number(x.conf), start: Number(x.start), end: Number(x.end) })) : [] } });
    });
    recognizer.on("partialresult", (m) => {
      const p = m && m.result && typeof m.result.partial === "string" ? m.result.partial : "";
      // Only a change is news: the engine repeats a partial for every chunk of audio.
      if (!p || p === lastPartial) return;
      lastPartial = p;
      bridge.heard({ partial: p });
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
    node.onaudioprocess = (e) => { if (want) { try { recognizer.acceptWaveform(e.inputBuffer); } catch { /* the next chunk */ } } };
    source.connect(node);
    node.connect(ctx.destination);
    audio = { stream, ctx, node, source };
    lastPartial = "";
    status("listening");
    void m;
  }

  function close() {
    if (!audio) return;
    const a = audio;
    audio = null;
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
