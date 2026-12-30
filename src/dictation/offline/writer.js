/**
 * THE OFFLINE WRITER, IN ITS HIDDEN WINDOW: a recording goes in, the words in it come out, and nothing leaves this computer.
 *
 * The main process (offline.js) sends a job: 16 kHz samples, and the models to read them with. Each model reads the whole recording by
 * itself, and what each heard goes back as it was heard: a stretch per pause, with when it was said and how sure the engine was. Choosing between them and
 * making sentences is the main process's (tidy.js). The models stay in memory while this window lives, a minute past the last job.
 */
(function () {
  "use strict";
  const bridge = window.tailzuOffline;
  const Vosk = window.Vosk;
  if (!bridge || !Vosk) return;

  const RATE = 16000;
  const CHUNK = RATE / 4;          // a quarter of a second at a time, as a microphone would give it
  const models = new Map();        // id -> the promise of a loaded model

  function modelFor(id) {
    if (models.has(id)) return models.get(id);
    const p = (async () => {
      const bytes = await bridge.model(id);
      if (!bytes || !bytes.byteLength) throw new Error("the model is not here");
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/gzip" }));
      try { return await Vosk.createModel(url, -1); }
      // The engine keeps an unpacked copy in this page's store too. It is left alone here: deleting it waits for the first model's
      // worker to let go, which it never does, and the second model then waits for the deleting. offline.js clears it with the window.
      finally { URL.revokeObjectURL(url); }
    })();
    models.set(id, p);
    p.catch(() => models.delete(id));
    return p;
  }

  /** The whole recording, read by one model: [{ text, conf, start, end }], a stretch per pause, its times in seconds. */
  async function read(id, pcm) {
    const model = await modelFor(id);
    const rec = new model.KaldiRecognizer(RATE);
    rec.setWords(true);
    try {
      return await new Promise((resolve, reject) => {
        const parts = [];
        // Half a second of nothing at the end, so the last word is not cut off by the end of the recording.
        const all = new Float32Array(pcm.length + RATE / 2);
        for (let i = 0; i < pcm.length; i++) all[i] = pcm[i] / 0x8000;
        // The engine answers every chunk once, in order, and then the ask for what is left: that answer is the last.
        let waiting = Math.ceil(all.length / CHUNK) + 1;
        const timer = setTimeout(() => reject(new Error("the engine did not answer")), 20000 + (pcm.length / RATE) * 2000);
        const answered = () => { if (--waiting === 0) { clearTimeout(timer); resolve(parts); } };
        rec.on("partialresult", answered);
        rec.on("result", (m) => {
          const r = (m && m.result) || {};
          const words = Array.isArray(r.result) ? r.result : [];
          const conf = words.length ? words.reduce((n, w) => n + (Number(w.conf) || 0), 0) / words.length : 0;
          const at = (w, k) => Number(w && w[k]) || 0;
          if (r.text) parts.push({ text: String(r.text), conf, start: at(words[0], "start"), end: at(words[words.length - 1], "end") });
          answered();
        });
        rec.on("error", (m) => { clearTimeout(timer); reject(new Error(String((m && m.error) || "the engine failed"))); });
        for (let i = 0; i < all.length; i += CHUNK) rec.acceptWaveformFloat(all.slice(i, i + CHUNK), RATE);
        rec.retrieveFinalResult();
      });
    } finally { try { rec.remove(); } catch { /* gone with the window */ } }
  }

  bridge.onJob(async (job) => {
    let error = "";
    const fail = (err) => { error = String((err && err.message) || err); return null; };
    const pcm = new Int16Array(job.pcm || new ArrayBuffer(0));
    // Loaded one after the other, as the engine keeps them in one store; read side by side, each in a worker of its own. No audio: the
    // models are only being made ready, while the person is still talking.
    const ready = [];
    for (const m of job.models || []) if (await modelFor(m.id).catch(fail)) ready.push(m);
    const readings = pcm.length
      ? (await Promise.all(ready.map((m) => read(m.id, pcm).then((parts) => ({ lang: m.lang, parts }), fail)))).filter(Boolean)
      : [];
    bridge.done({ id: job.id, readings, error });
  });
})();
