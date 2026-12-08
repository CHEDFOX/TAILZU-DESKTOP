// THE SIGN-IN ON DISK: session.json, sealed with the system's own key store when there is one.
//
// The file holds the account's Supabase tokens, the refresh token among them (long-lived). Where Electron's safeStorage can encrypt
// (the macOS Keychain, Windows DPAPI, a Linux keyring), the file is the encrypted bytes and nothing else; anything running as the
// person that reads the file gets ciphertext. Where it cannot (Linux without a keyring, or the "basic_text" store that only hides the
// text), the file is the JSON as before, 0600.
//
// WRITTEN WHOLE OR NOT AT ALL. The new contents go to session.json.tmp first and are then renamed over session.json, which the system
// does in one step. An app killed half way through a write (an update's installer closes it by force) leaves the old file or the new
// one, never half of one: half a file reads as nobody signed in.
//
// AND KNOWN TO HAVE LANDED. On Windows the rename over session.json fails now and then (EPERM, EBUSY, EACCES) while something else
// has the file open for a moment: Defender scanning what was just written, the search indexer, a backup tool. It used to be dropped
// without a word, and that was a way to be signed out: the app went on with the new refresh token in memory while the file kept the
// old one, which Supabase had already spent; the next launch presented it, and a spent token presented again ends the whole sign-in.
// Now the rename is tried again a few times, then the file is written in place, then read back; save() says whether it landed, so
// main.js can say so in auth.log and try again rather than trust a file that is behind.
//
// A file an older build wrote is JSON (its first byte is "{"): it is read as it is, and sealed the next time it is written, which
// main.js does as soon as the app is ready. safeStorage works only after `ready`, so a sealed file read before then is "locked":
// read again once ready.

"use strict";

const OPEN_BRACE = 0x7b;
/** The waits between tries of a rename the system refused for a moment (ms): about a second and a half in all, at most. */
const RENAME_WAITS = [30, 60, 120, 250, 500, 600];
const BUSY = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/** A short wait in a synchronous write (the main process's session is saved in one go, and only rarely waits at all). */
function pause(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { const end = Date.now() + ms; while (Date.now() < end) { /* wait */ } }
}

/**
 * o: {
 *   fs            node's fs (or a fake)
 *   file          the session file's path
 *   safeStorage   Electron's (may be missing: then the plain file)
 *   isReady()     whether the app has emitted `ready` (safeStorage needs it)
 *   platform      process.platform
 * }
 */
function createSessionFile(o) {
  const fs = o.fs;
  const file = o.file;
  const platform = o.platform || process.platform;
  let kind = "none";   // what is on disk: "none", "plain", "sealed"

  /** Can the session be sealed (and a sealed one opened) right now? */
  function canSeal() {
    const ss = o.safeStorage;
    try {
      if (!ss || !o.isReady()) return false;
      if (!ss.isEncryptionAvailable()) return false;
      // On Linux the "basic_text" store encrypts with a fixed password: no better than the 0600 file, and a keyring set up later
      // could not open it. The plain file stays there.
      if (platform === "linux" && typeof ss.getSelectedStorageBackend === "function" && ss.getSelectedStorageBackend() === "basic_text") return false;
      return true;
    } catch { return false; }
  }

  /** The session, or null (none, unreadable, or sealed and not openable yet: see locked()). */
  function load() {
    let raw;
    try { raw = fs.readFileSync(file); } catch { kind = "none"; return null; }
    if (!raw || !raw.length) { kind = "none"; return null; }
    let i = 0;
    while (i < raw.length && (raw[i] === 0x20 || raw[i] === 0x0a || raw[i] === 0x0d || raw[i] === 0x09)) i += 1;
    if (raw[i] === OPEN_BRACE) {
      kind = "plain";
      try { return JSON.parse(raw.toString("utf8")); } catch { return null; }
    }
    kind = "sealed";
    if (!canSeal()) return null;
    // Sealed, the key store is there, and it still will not open: its key changed. Said so (unreadable()), not just null.
    try { return JSON.parse(o.safeStorage.decryptString(Buffer.from(raw))); } catch { kind = "unreadable"; return null; }
  }

  const wait = typeof o.pause === "function" ? o.pause : pause;
  let lastError = "";

  /** Renamed over the old file, tried again while the system says it is busy. */
  function renameOver(tmp) {
    for (let i = 0; ; i += 1) {
      try { fs.renameSync(tmp, file); return; } catch (e) {
        if (!BUSY.has(e && e.code) || i >= RENAME_WAITS.length) throw e;
        wait(RENAME_WAITS[i]);
      }
    }
  }

  /** The bytes now in the file are these. */
  function landed(body) {
    try {
      const now = fs.readFileSync(file);
      return Buffer.compare(Buffer.from(now), Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8")) === 0;
    } catch { return false; }
  }

  /** Keeps the session (sealed when it can be), or removes the file for null. True when the file now holds it (or is gone, for null). */
  function save(v) {
    lastError = "";
    try {
      if (v) {
        const text = JSON.stringify(v, null, 2);
        const sealed = canSeal();
        const body = sealed ? o.safeStorage.encryptString(text) : text;
        fs.mkdirSync(require("path").dirname(file), { recursive: true });
        const tmp = file + ".tmp";
        const fd = fs.openSync(tmp, "w", 0o600);
        try {
          fs.writeSync(fd, body);
          // On the disk before the rename, so a power cut cannot leave a renamed file whose bytes never landed.
          try { fs.fsyncSync(fd); } catch { /* a file system without it */ }
        } finally { fs.closeSync(fd); }
        // `mode` only applies to a file being created; the temporary one is narrowed too, in case one was left by a run that died.
        try { fs.chmodSync(tmp, 0o600); } catch { /* Windows: no modes */ }
        try { renameOver(tmp); } catch (e) {
          // Still refused: written in place. Not in one step, but a file with the new token beats an intact one with a spent token.
          lastError = `rename ${(e && e.code) || "failed"}`;
          fs.writeFileSync(file, body, { mode: 0o600 });
          try { fs.unlinkSync(tmp); } catch { /* left for the next save to replace */ }
        }
        kind = sealed ? "sealed" : "plain";
        if (!landed(body)) { lastError = lastError ? `${lastError}, then not read back` : "not read back"; return false; }
        return true;
      }
      if (fs.existsSync(file)) fs.unlinkSync(file);
      try { fs.unlinkSync(file + ".tmp"); } catch { /* none */ }
      kind = "none";
      return true;
    } catch (e) {
      // A session that will not persist still works for this run; main.js is told, says so in auth.log, and tries again.
      lastError = `${lastError ? lastError + ", then " : ""}${(e && e.code) || String((e && e.message) || e).slice(0, 60)}`;
      return false;
    }
  }

  return {
    load,
    save,
    canSeal,
    /** A sealed file that could not be opened yet (before `ready`). */
    locked: () => kind === "sealed" && !canSeal(),
    /** The file on disk is plain JSON (an older build's, or no key store here). */
    plain: () => kind === "plain",
    /** A sealed file the key store could not open: the system's key for it changed or was lost. */
    unreadable: () => kind === "unreadable",
    /** Why the last save did not land, in a few words ("rename EPERM, then EBUSY"), or "" when it did. Never a token. */
    lastError: () => lastError,
  };
}

module.exports = { createSessionFile };
