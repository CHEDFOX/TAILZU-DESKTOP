// Speaking the answer out loud, in the computer's voice or the server's.
"use strict";

let tts = null;   // { ctx, src } while the server's voice plays
// HOW LOUD HE IS RIGHT NOW, for his mouth (frame.js hands it to blip.talk): the server's voice measured as it plays
// (an analyser between it and the speakers), or, in the computer's own voice, which gives no sound to measure, a pulse at
// each word it says with a syllable's rhythm in it. 0 when he is quiet.
let analyser = null, abuf = null, wordAt = -1e9, boundaries = false;
function speechLevel() {
  if (analyser) {
    try {
      analyser.getByteTimeDomainData(abuf);
      let sum = 0;
      for (let i = 0; i < abuf.length; i++) { const v = (abuf[i] - 128) / 128; sum += v * v; }
      return Math.max(0, Math.min(1, Math.sqrt(sum / abuf.length) * 4.2));
    } catch { return 0; }
  }
  if (!blipSpeaking) return 0;
  const t = now();
  // A voice that says where its words are: open at each, closing over 280 ms, a syllable's flutter in it.
  if (boundaries) {
    const since = t - wordAt;
    return since < 0 || since > 600 ? 0 : Math.exp(-since / 280) * (.6 + .4 * Math.abs(Math.sin(since / 1000 * Math.PI * 7)));
  }
  // One that does not: a steady speaking rhythm.
  return .25 + .55 * Math.abs(Math.sin(t / 1000 * Math.PI * 4.6)) * (.6 + .4 * Math.sin(t / 1000 * 1.7));
}
let blipSpeaking = false;
function setSpeaking(on) { blipSpeaking = !!on; blip.speaking(on); }
// Which sentence is being said. The main process sends the next one when
// this page says the last has been heard, so only the one still being said
// may say so: one stopped by a hush or by a newer sentence is told it was
// interrupted a moment later, and that would let the sentence after the
// newer one in at once and cut it off.
let saying = 0;
/**
 * ASK'S OWN VOICE, THROUGH THE RELAY (a surface: surfaces/relay). A sentence for the computer's voice is handed to the relay
 * instead, which says it in Ask's voice, feelings and laughs and all, and says how it is going (relayVoice). Nothing heard
 * from it in desktop.guide.relayAnswerMs (no relay on this computer), or it cannot (the day's voice spent), and the
 * computer's voice says it, as before. `relayed`: { id, n, timer, done, builtIn } for the sentence it has.
 */
let relayed = null, relaySeq = 0;
function relayVoice(v) {
  const r = relayed;
  if (!r || String(v.id) !== r.id) return;
  clearTimeout(r.timer);
  if (v.state === "queued") { r.timer = setTimeout(() => { if (relayed === r) { relayed = null; r.builtIn(); } }, Math.max(1000, K.num("desktop.guide.relayPlayMs", 12000))); return; }
  if (v.state === "playing") { if (r.n === saying) setSpeaking(true); return; }
  relayed = null;
  if (v.state === "failed") r.builtIn(); else r.done();
}
function stopSpeaking() {
  saying++;
  if (relayed) { clearTimeout(relayed.timer); relayed = null; try { bridge.note("surface:relay", { hush: true }); } catch { /* no relay */ } }
  try { window.speechSynthesis && speechSynthesis.cancel(); } catch { /* none */ }
  if (tts) { try { tts.src && tts.src.stop(); } catch { /* ended */ } try { tts.ctx.close(); } catch { /* closed */ } tts = null; }
  analyser = null; boundaries = false;
  setSpeaking(false);
}
function speak(m) {
  stopSpeaking();
  const n = saying;
  let over = false;
  const done = () => { if (over || n !== saying) return; over = true; analyser = null; setSpeaking(false); bridge.spoken(); };
  // The server's voice, when the main process fetched it (/v1/speak, the
  // read-aloud voice chosen in Settings, in whatever language the answer is
  // in), played through Web Audio as the desk plays it: no blob: URL.
  if (m.audio) {
    const ctxA = new AudioContext();
    const mine = tts = { ctx: ctxA, src: null };
    const bytes = m.audio instanceof ArrayBuffer ? m.audio : new Uint8Array(m.audio).buffer;
    ctxA.decodeAudioData(bytes.slice(0)).then((buf) => {
      if (tts !== mine) return;
      const src = ctxA.createBufferSource();
      src.buffer = buf;
      // Through an analyser on the way to the speakers: how loud each moment is, for his mouth.
      try {
        const an = ctxA.createAnalyser();
        an.fftSize = 512;
        src.connect(an); an.connect(ctxA.destination);
        analyser = an; abuf = new Uint8Array(an.fftSize);
      } catch { src.connect(ctxA.destination); }
      src.onended = () => { if (tts === mine) { try { ctxA.close(); } catch { /* closed */ } tts = null; } done(); };
      mine.src = src; src.start();
      setSpeaking(true);
    }).catch(() => { if (tts === mine) { try { ctxA.close(); } catch { /* closed */ } tts = null; } builtIn(); });
    return;
  }
  // Ask's own voice, by the relay, when the server has it on.
  if (m.speak && m.text && K.bool("desktop.guide.relayVoice", true) && typeof bridge.note === "function") {
    const id = "v" + (++relaySeq);
    const r = relayed = { id, n, timer: 0, done, builtIn };
    try { bridge.note("surface:relay", { voice: { id, text: String(m.text) } }); } catch { relayed = null; builtIn(); return; }
    r.timer = setTimeout(() => { if (relayed === r) { relayed = null; builtIn(); } }, Math.max(200, K.num("desktop.guide.relayAnswerMs", 900)));
    return;
  }
  builtIn();
  function builtIn() {
    // The built-in voice, with a real locale; none for that locale, and
    // the answer is only read, never said in the wrong voice. (Audio that
    // would not decode falls back to it, and by then a newer sentence may
    // be the one being said: this one is then not said at all.)
    if (n !== saying) return;
    if (!m.speak || !window.speechSynthesis) return done();
    const u = new SpeechSynthesisUtterance(m.text);
    if (m.locale) {
      const loc = String(m.locale).toLowerCase();
      const v = speechSynthesis.getVoices().find((x) => x.lang && x.lang.toLowerCase().replace("_", "-").startsWith(loc));
      if (!v && !loc.startsWith("en")) return done();
      u.lang = m.locale;
      if (v) u.voice = v;
    }
    u.rate = typeof m.rate === "number" ? m.rate : 1;
    u.onstart = () => { if (n === saying) setSpeaking(true); };
    // Where each word starts, for his mouth (speechLevel), where the voice says.
    u.onboundary = (e) => { if (n !== saying) return; if (!e || !e.name || e.name === "word") { boundaries = true; wordAt = now(); } };
    u.onend = u.onerror = done;
    speechSynthesis.speak(u);
  }
}
