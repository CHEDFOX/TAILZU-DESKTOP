// RENEWING THE SIGN-IN, AND NOT LOSING IT ON THE WAY.
//
// Supabase gives a new refresh token with every renewal and the old one stops working. So a renewal that the server made but this app
// never wrote down leaves a spent token on disk, and the next launch is refused: signed out. That is what an update used to do. The
// installer closes the app by force; after a quiet spell (when updates go in) the access token has run out, so whatever the app did on
// its way out renewed it first; the server rotated the token, the app was gone before it saved the new one.
//
// So:
//   HOLD     while the app quits, and while an update is being put in, no new renewal starts (hold()). One already under way is waited
//            for, up to a few seconds, and its new token saved, before the installer is started (settle()).
//   RE-READ  a renewal refused for a spent token reads the file again first: another copy of this app may have renewed and saved since
//            (an update's old and new copies overlap for a moment). A newer token there is taken and tried once.
//   ONLY A REAL NO SIGNS OUT. Signed out only when Supabase itself says the sign-in is gone (400 or 401 with its own error: invalid
//            grant, a refresh token not found or already used, a session not found). Anything else (a proxy's 403 or 407, a captive
//            portal's page, a 404 from a network in the way, a 429) keeps the session and tries again later, as being offline does.

"use strict";

/** Whether Supabase's answer says the sign-in is gone for good. Pure. */
function refusedForGood(status, body) {
  if (status !== 400 && status !== 401) return false;
  if (!body || typeof body !== "object") return false;
  const code = String(body.error_code || body.code || "");
  const err = String(body.error || "");
  const msg = String(body.msg || body.message || body.error_description || "");
  return /refresh_token_(not_found|already_used)|session_(not_found|expired)|bad_jwt|user_not_found/.test(code)
    || err === "invalid_grant"
    || /refresh token|session.*(not found|expired)/i.test(msg);
}

/**
 * o: {
 *   fetch(url, init)   the GET/POST (global fetch, or a fake)
 *   url                Supabase's token endpoint, ?grant_type=refresh_token
 *   anonKey            the anon key
 *   get()              the session in memory ({ access_token, refresh_token, expires_at } or null)
 *   adopt(raw)         takes a new session (or null): keeps it and saves it
 *   reload()           the session as it is on disk now (or null)
 *   stale()            whether the access token needs renewing
 *   signedOut()        what happens once the sign-in is gone
 *   log(line)          what happened, for auth.log: never a token, only statuses and Supabase's own error words
 *   settleMs           how long settle() waits for a renewal under way (default 8000)
 *   holdMs             how long a hold lasts at most (default 120000)
 * }
 */
function createRefresher(o) {
  const log = (line) => { try { if (typeof o.log === "function") o.log(line); } catch { /* a log is no reason to stop */ } };
  /** Supabase's answer, in a few words and never a token: "400 refresh_token_already_used (Invalid Refresh Token: Already Used)". */
  const why = (r) => {
    const b = r && r.body && typeof r.body === "object" ? r.body : {};
    const code = String(b.error_code || b.code || b.error || "").slice(0, 60);
    const msg = String(b.msg || b.message || b.error_description || "").replace(/[A-Za-z0-9_-]{24,}/g, "…").slice(0, 120);
    return `${r ? r.status : "?"}${code ? " " + code : ""}${msg ? ` (${msg})` : ""}`;
  };
  let refreshing = null;
  let held = false;
  let holdTimer = null;
  const settleMs = o.settleMs || 8000;
  // A hold that outlives its reason (a quit that did not happen, an install that never started) would leave the app unable to renew for
  // the rest of the run: it lets go by itself.
  const holdMs = o.holdMs || 120000;
  function setHeld() {
    held = true;
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { held = false; holdTimer = null; }, holdMs);
    if (holdTimer && typeof holdTimer.unref === "function") holdTimer.unref();
  }

  async function once(token) {
    const res = await o.fetch(o.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: o.anonKey },
      body: JSON.stringify({ refresh_token: token }),
    });
    if (res.ok) return { ok: true, session: await res.json() };
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { ok: false, status: res.status, body };
  }

  async function run() {
    const s = o.get();
    if (!s || !s.refresh_token) return;
    try {
      let r = await once(s.refresh_token);
      if (!r.ok && refusedForGood(r.status, r.body)) {
        log(`renewal refused: ${why(r)}`);
        // Spent here, but perhaps renewed and saved by another copy of this app since: the file is read again.
        const disk = o.reload();
        if (disk && disk.refresh_token && disk.refresh_token !== s.refresh_token) {
          log("a newer sign-in was on disk; trying it");
          o.adopt(disk);
          r = await once(disk.refresh_token);
        }
      }
      if (r.ok) { o.adopt(r.session); return; }
      if (refusedForGood(r.status, r.body)) { log(`signed out: Supabase refused the renewal for good: ${why(r)}`); o.adopt(null); o.signedOut(); return; }
      // Anything else: not a no from Supabase. The session stays, and the next request tries again.
      log(`renewal not made, kept signed in: ${why(r)}`);
    } catch (e) { log(`renewal not sent, kept signed in: ${String((e && e.message) || e).slice(0, 80)}`); }
  }

  return {
    /** Renews when the access token is spent; one renewal at a time; none while held. */
    refresh() {
      if (refreshing) return refreshing;
      if (held || !o.stale()) return Promise.resolve();
      refreshing = run().finally(() => { refreshing = null; });
      return refreshing;
    },
    /** No new renewal from now on (the app is quitting, or an update is going in). */
    hold() { setHeld(); },
    /** Renewing again (the install did not start after all). */
    release() { held = false; if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } },
    /** Holds, and waits for a renewal under way to finish and be saved (at most settleMs). */
    async settle() {
      setHeld();
      if (!refreshing) return;
      await Promise.race([refreshing.catch(() => {}), new Promise((r) => setTimeout(r, settleMs))]);
    },
    /** For the tests. */
    held: () => held,
  };
}

module.exports = { createRefresher, refusedForGood };
