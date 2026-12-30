// THIS COMPUTER'S KEY: SIGNED IN FOR GOOD, UNTIL THE PERSON SIGNS OUT.
//
// The sign-in is a Supabase session, and Supabase can end one for reasons of its own: a refresh token presented twice (two copies of
// the app, an answer lost on the way, a file behind the token in memory), and whatever else its rules say. sessionRefresh.js closes
// every way this app knew of, and the person was still signed out again and again. So the app no longer depends on that session
// alone: while signed in, it asks the server once for a key of its own (POST /v1/auth/desktop/key), kept sealed beside the
// session (keep.json, sessionFile.js). When Supabase refuses a renewal for good, the key is traded at the server for a fresh one-time
// sign-in to the same account (POST /v1/auth/desktop/resume), redeemed at Supabase's /auth/v1/verify like the phone's link sign-in:
// the person never sees the sign-in page.
//
// The key signs nothing in on its own (the server takes it only at /resume). It ends when the person signs out on this computer
// (forget(): the server removes it), when the account is being deleted or is suspended (the server answers "gone", and it is dropped
// here), and with the account. Nothing here logs a key or a token.

"use strict";

const { createSessionFile } = require("./sessionFile.js");

/** The account an access token is for (its `sub`), or "" when it cannot be read. */
function subOf(accessToken) {
  try {
    const part = String(accessToken || "").split(".")[1];
    if (!part) return "";
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return typeof json.sub === "string" ? json.sub : "";
  } catch { return ""; }
}

const PLATFORM = { darwin: "mac", win32: "windows", linux: "linux" };

/**
 * o: {
 *   fs, file, safeStorage, isReady, platform    as sessionFile.js (file: keep.json beside session.json)
 *   fetch(url, init)                            global fetch, or a fake
 *   baseUrl()                                   the server's address now
 *   supabaseUrl, anonKey                        for /auth/v1/verify
 *   log(line)                                   auth.log: what happened, never a key or a token
 *   now()                                       optional clock (tests)
 *   timeoutMs                                   one request's wait (default 10000)
 *   retryMs                                     the least wait between two tries at making a key, or at a trade that got no answer (default 120000)
 * }
 */
function createKeepKey(o) {
  const file = o.store || createSessionFile({ fs: o.fs, file: o.file, safeStorage: o.safeStorage, isReady: o.isReady, platform: o.platform });
  const log = (line) => { try { if (typeof o.log === "function") o.log(line); } catch { /* a log is no reason to stop */ } };
  const now = o.now || Date.now;
  const timeoutMs = o.timeoutMs || 10000;
  const retryMs = o.retryMs == null ? 120000 : o.retryMs;
  let making = null;
  let madeTriedAt = -Infinity;
  let resuming = null;
  let resumeTriedAt = -Infinity;

  const held = () => {
    const v = file.load();
    return v && typeof v.key === "string" && v.key ? { key: v.key, user: typeof v.user === "string" ? v.user : "" } : null;
  };

  async function call(url, body, headers) {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    let timer = null;
    const late = new Promise((_, reject) => { timer = setTimeout(() => { try { if (ctl) ctl.abort(); } catch { /* gone */ } reject(new Error("timed out")); }, timeoutMs); });
    try {
      const res = await Promise.race([o.fetch(url, {
        method: "POST",
        headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
        body: JSON.stringify(body),
        ...(ctl ? { signal: ctl.signal } : {}),
      }), late]);
      let json = null;
      try { json = await res.json(); } catch { json = null; }
      return { status: res.status, ok: res.ok, json };
    } finally { if (timer) clearTimeout(timer); }
  }

  /** A key for the account signed in now, made once (and again when another account signs in here). Quiet on failure. */
  function ensure(session) {
    if (!session || !session.access_token) return Promise.resolve(false);
    const user = subOf(session.access_token);
    const have = held();
    if (have && user && have.user === user) return Promise.resolve(true);
    if (making) return making;
    if (now() - madeTriedAt < retryMs) return Promise.resolve(false);
    madeTriedAt = now();
    making = (async () => {
      try {
        const r = await call(o.baseUrl().replace(/\/$/, "") + "/v1/auth/desktop/key",
          { name: "Desktop app", platform: PLATFORM[o.platform || process.platform] || "", ...(have ? { replaces: have.key } : {}) },
          { Authorization: "Bearer " + session.access_token });
        if (!r.ok || !r.json || typeof r.json.key !== "string") {
          // An older server (404) or a refusal: the app works as before, and asks again later.
          log(`this computer's key was not made (${r.status})`);
          return false;
        }
        if (!file.save({ key: r.json.key, user })) { log("this computer's key could not be saved"); return false; }
        log(have ? "this computer's key was made again (another account)" : "this computer's key was made");
        madeTriedAt = -Infinity;   // the wait is only after a try that did not work
        return true;
      } catch (e) {
        log(`this computer's key was not made (${String((e && e.message) || e).slice(0, 60)})`);
        return false;
      } finally { making = null; }
    })();
    return making;
  }

  /**
   * A fresh session for the key's account, or null: { session } when signed in again, { gone: true } when the key is no more
   * (dropped here), null when it could not be done now (no key, no answer, the server could not make one; tried again later).
   */
  function resume({ force } = {}) {
    if (resuming) return resuming;
    const have = held();
    if (!have) return Promise.resolve(null);
    if (!force && now() - resumeTriedAt < retryMs) return Promise.resolve(null);
    resumeTriedAt = now();
    resuming = (async () => {
      try {
        const r = await call(o.baseUrl().replace(/\/$/, "") + "/v1/auth/desktop/resume", { key: have.key });
        if (r.status === 401 && r.json && r.json.code === "gone") {
          log("this computer's key is no more (removed, or the account suspended or gone): signed out");
          file.save(null);
          return { gone: true };
        }
        if (!r.ok || !r.json || typeof r.json.tokenHash !== "string") { log(`this computer's key could not be traded now (${r.status})`); return null; }
        const v = await call(o.supabaseUrl + "/auth/v1/verify", { token_hash: r.json.tokenHash, type: r.json.type || "magiclink" }, { apikey: o.anonKey });
        if (!v.ok || !v.json || typeof v.json.access_token !== "string") { log(`the sign-in from this computer's key was not taken (${v.status})`); return null; }
        resumeTriedAt = -Infinity;
        return { session: v.json };
      } catch (e) {
        log(`this computer's key could not be traded now (${String((e && e.message) || e).slice(0, 60)})`);
        return null;
      } finally { resuming = null; }
    })();
    return resuming;
  }

  /** The person signed out on this computer: the key goes, here and on the server. */
  async function forget() {
    const have = held();
    file.save(null);
    madeTriedAt = -Infinity;
    if (!have) return;
    try { await call(o.baseUrl().replace(/\/$/, "") + "/v1/auth/desktop/forget", { key: have.key }); } catch { /* removed here; the server's goes with the account */ }
  }

  return {
    ensure,
    resume,
    forget,
    has: () => !!held(),
    /** A sealed file read before `ready` is read again then (sessionFile.js). */
    locked: () => file.locked(),
  };
}

module.exports = { createKeepKey, subOf };
