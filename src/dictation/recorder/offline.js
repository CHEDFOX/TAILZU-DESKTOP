// WHEN THE SERVER CANNOT BE REACHED: the stretch is written on this computer
// (dictation/offline/), if the person turned that on and its model is here.
//
// The server always goes first, and this is only asked once it has not
// answered (no internet, a server that is down, a connection that went dead).
// The words come back plain, and are pasted like any others. A stretch said
// over selected text is left alone: what they said is most often about the
// selection ("make this shorter"), and pasted, it would take its place.

/** Whether this session may be written here (main.js startRecording). */
function offlineOn() { return cfg.offline === true && typeof window.tailzu.offline === "function"; }

/** How long an upload is waited for. With no other way to write it, as long
 *  as it could need; with this one, no longer than a slow answer takes. */
function uploadPatience(durationMs) {
  const all = K.num("desktop.recorder.uploadTimeoutMs", 60000) + 2 * (durationMs || 0);
  return offlineOn() ? Math.min(all, K.num("desktop.offline.patienceMs", 20000) + (durationMs || 0) / 2) : all;
}

/** A recording as 16 kHz mono 16-bit samples, which the engine reads. */
async function samplesOf(parts, type) {
  const bytes = await new Blob(parts, { type }).arrayBuffer();
  const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
  const pcm = new Int16Array(audio.length);
  const chans = [];
  for (let c = 0; c < audio.numberOfChannels; c++) chans.push(audio.getChannelData(c));
  for (let i = 0; i < pcm.length; i++) {
    let v = 0;
    for (const ch of chans) v += ch[i];
    v = Math.max(-1, Math.min(1, v / chans.length));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return pcm;
}

/** The stretch, written here: what to tell the main process, or null when it
 *  could not be (off, no model yet, the engine failed). */
async function offlineReport(sid, parts, type, isSegment, sentAny) {
  if (!offlineOn()) return null;
  if (selectionFor(sid)) {
    if (isSegment) return () => window.tailzu.segment({ session: sid, text: "", failed: true });
    return () => emitError(sid, K.txt("desktop.offline.selection", "You're offline, so the text you selected was left as it is."), { code: "network" });
  }
  let got = null;
  try {
    const pcm = await samplesOf(parts, type);
    got = await window.tailzu.offline({ session: sid, pcm: pcm.buffer });
  } catch { got = null; }
  if (!got || typeof got.text !== "string") return null;
  return () => {
    const words = got.text.trim();
    // A stop held at the last pause (heldStop.js): these words begin a new
    // sentence, so it goes in before them, or alone when the dictation ends.
    const stop = heldStops.get(sid) || "";
    let text = words, join;
    if (stop && (words || !isSegment)) { heldStops.delete(sid); text = words ? stop + " " + words : stop; join = false; }
    if (text) {
      const before = wrote.get(sid) || "";
      wrote.set(sid, before ? before + (join === false ? "" : " ") + text : text);
      const p = { session: sid, text, join, heard: words, offline: true };
      if (isSegment) window.tailzu.segment(p); else window.tailzu.result(p);
    } else if (!isSegment) {
      if (sentAny) emitResult(sid, "", undefined, undefined, "");
      else emitError(sid, str("noSpeech"));
    }
  };
}
