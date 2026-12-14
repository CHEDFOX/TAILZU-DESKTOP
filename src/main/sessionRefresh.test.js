// node --test
//
// Renewing the sign-in (sessionRefresh.js): one renewal at a time; none while held (quitting, an update going in); a renewal under way
// waited for and saved before the installer starts; a spent token checked against the file before giving up; signed out only when
// Supabase itself says the sign-in is gone, never for a proxy's 403 or a captive portal's page.

const test = require("node:test");
const assert = require("node:assert");
const { createRefresher, refusedForGood } = require("./sessionRefresh.js");

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function rig(answers, o = {}) {
  const st = { session: { access_token: "a1", refresh_token: "r1", expires_at: 0 }, disk: o.disk ?? null, out: 0, sent: [], adopted: [] };
  const queue = [...answers];
  const r = createRefresher({
    fetch: async (_url, init) => {
      st.sent.push(JSON.parse(init.body).refresh_token);
      const a = queue.shift();
      if (typeof a === "function") return a(init);
      if (a instanceof Error) throw a;
      return a;
    },
    url: "https://sb/auth/v1/token?grant_type=refresh_token",
    anonKey: "anon",
    get: () => st.session,
    adopt: (raw) => { st.adopted.push(raw); st.session = raw ? { access_token: raw.access_token, refresh_token: raw.refresh_token, expires_at: raw.expires_at ?? 9e9 } : null; },
    reload: () => st.disk,
    ...(o.newer ? { newer: () => o.newer(st) } : {}),
    ...(o.resume ? { resume: () => o.resume(st) } : {}),
    timeoutMs: o.timeoutMs ?? 1000,
    retryMs: o.retryMs ?? 5,
    stale: () => !!st.session && st.session.expires_at < 1,
    signedOut: () => { st.out += 1; },
    settleMs: o.settleMs ?? 200,
    holdMs: o.holdMs ?? 60_000,
    log: (line) => { (st.log = st.log || []).push(line); },
  });
  return { r, st };
}

test("a renewal keeps the new pair, and two callers make one request", async () => {
  const { r, st } = rig([json(200, { access_token: "a2", refresh_token: "r2" })]);
  await Promise.all([r.refresh(), r.refresh()]);
  assert.deepStrictEqual(st.sent, ["r1"]);
  assert.strictEqual(st.session.refresh_token, "r2");
});

test("only Supabase's own no signs out: a proxy's 403, a portal's 404 page, a 429 or being offline keep the session", async () => {
  for (const a of [json(403, "<html>blocked</html>"), json(407, null), json(404, { message: "Not Found" }), json(429, { error: "too many" }), json(400, "<html>portal</html>"), new Error("offline")]) {
    const { r, st } = rig([a]);
    await r.refresh();
    assert.strictEqual(st.out, 0);
    assert.strictEqual(st.session.refresh_token, "r1");
  }
  const { r, st } = rig([json(400, { error: "invalid_grant", error_code: "refresh_token_not_found", msg: "Invalid Refresh Token: Refresh Token Not Found" })]);
  await r.refresh();
  assert.strictEqual(st.out, 1);
  assert.strictEqual(st.session, null);
});

test("a spent token: the file is read again, and a newer token another copy saved there is taken and used", async () => {
  const spent = json(400, { error_code: "refresh_token_already_used", msg: "Invalid Refresh Token: Already Used" });
  const { r, st } = rig([spent, json(200, { access_token: "a3", refresh_token: "r3" })], { disk: { access_token: "a2", refresh_token: "r2", expires_at: 0 } });
  await r.refresh();
  assert.deepStrictEqual(st.sent, ["r1", "r2"]);
  assert.strictEqual(st.session.refresh_token, "r3");
  assert.strictEqual(st.out, 0);
  // the same spent token on disk too: signed out, without trying it twice
  const q = rig([spent], { disk: { access_token: "a1", refresh_token: "r1" } });
  await q.r.refresh();
  assert.deepStrictEqual(q.st.sent, ["r1"]);
  assert.strictEqual(q.st.out, 1);
});

test("held (quitting, or an update going in): no new renewal; settle waits for the one under way and its token is saved", async () => {
  let finish;
  const slow = () => new Promise((res) => { finish = () => res(json(200, { access_token: "a2", refresh_token: "r2" })); });
  const { r, st } = rig([slow, json(200, { access_token: "a3", refresh_token: "r3" })]);
  const under = r.refresh();
  const settled = r.settle();
  setTimeout(() => finish(), 20);
  await settled;
  await under;
  assert.strictEqual(st.session.refresh_token, "r2", "saved before the installer may start");
  st.session.expires_at = 0;
  await r.refresh();
  assert.deepStrictEqual(st.sent, ["r1"], "nothing new while held");
  r.release();
  await r.refresh().catch(() => {});
  assert.strictEqual(st.sent.length, 2, "renewing again once released");
});

test("settle does not wait for ever for a renewal that never answers, and a hold lets go by itself", async () => {
  const { r } = rig([() => new Promise(() => {})], { settleMs: 30, holdMs: 40 });
  void r.refresh();
  const t0 = Date.now();
  await r.settle();
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(r.held(), true);
  await new Promise((res) => setTimeout(res, 80));
  assert.strictEqual(r.held(), false);
});

test("what counts as Supabase saying the sign-in is gone", () => {
  assert.strictEqual(refusedForGood(400, { error: "invalid_grant" }), true);
  assert.strictEqual(refusedForGood(401, { error_code: "session_not_found" }), true);
  assert.strictEqual(refusedForGood(400, { msg: "Invalid Refresh Token: Already Used" }), true);
  assert.strictEqual(refusedForGood(403, { error: "invalid_grant" }), false);
  assert.strictEqual(refusedForGood(400, null), false);
  assert.strictEqual(refusedForGood(400, { error: "validation_failed", msg: "bad email" }), false);
});

test("why it signed out is written down, in Supabase's own words, and never a token", async () => {
  const { r, st } = rig([json(400, { error_code: "refresh_token_already_used", msg: "Invalid Refresh Token: Already Used r1" })]);
  await r.refresh();
  assert.strictEqual(st.out, 1);
  assert.ok(st.log.some((l) => /^signed out: Supabase refused the renewal for good: 400 refresh_token_already_used/.test(l)), st.log.join(" | "));
  // A long token-like run in Supabase's words is not written down.
  const leaky = rig([json(401, { error: "invalid_grant", error_description: "bad token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9xyz" })]);
  await leaky.r.refresh();
  assert.ok(!leaky.st.log.join(" ").includes("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"));
  assert.ok(!st.log.join(" ").includes("a1"));
  // Not a no: kept, and said so.
  const kept = rig([json(503, {}), json(503, {})]);
  await kept.r.refresh();
  assert.strictEqual(kept.st.out, 0);
  assert.ok(kept.st.log.some((l) => /^renewal not made, kept signed in: 503/.test(l)));
});

test("look first: a newer token another copy saved is taken before renewing, and the spent one in memory is never sent", async () => {
  // Another copy renewed and saved r2 (still stale here): r2 is renewed, r1 never leaves.
  const { r, st } = rig([json(200, { access_token: "a3", refresh_token: "r3" })], { newer: () => ({ access_token: "a2", refresh_token: "r2", expires_at: 0 }) });
  await r.refresh();
  assert.deepStrictEqual(st.sent, ["r2"]);
  assert.strictEqual(st.session.refresh_token, "r3");
  assert.ok(st.log.some((l) => /newer sign-in was on disk; taken before renewing/.test(l)));
  // It renewed a moment ago: its fresh token is taken and nothing is sent at all.
  const fresh = rig([], { newer: () => ({ access_token: "a2", refresh_token: "r2", expires_at: 9e9 }) });
  await fresh.r.refresh();
  assert.deepStrictEqual(fresh.st.sent, []);
  assert.strictEqual(fresh.st.session.refresh_token, "r2");
  // Nothing newer: renewed as before.
  const same = rig([json(200, { access_token: "a2", refresh_token: "r2" })], { newer: () => null });
  await same.r.refresh();
  assert.deepStrictEqual(same.st.sent, ["r1"]);
});

test("a lost answer is sent again at once, inside Supabase's reuse window, and the new pair is kept", async () => {
  const { r, st } = rig([new Error("socket hang up"), json(200, { access_token: "a2", refresh_token: "r2" })]);
  await r.refresh();
  assert.deepStrictEqual(st.sent, ["r1", "r1"]);
  assert.strictEqual(st.session.refresh_token, "r2");
  assert.strictEqual(st.out, 0);
  assert.ok(st.log.some((l) => /renewal got no answer \(socket hang up\); sent again at once/.test(l)));
  // A try that never answers is given up on, and sent again.
  const hang = rig([() => new Promise(() => {}), json(200, { access_token: "a2", refresh_token: "r2" })], { timeoutMs: 30 });
  await hang.r.refresh();
  assert.deepStrictEqual(hang.st.sent, ["r1", "r1"]);
  assert.strictEqual(hang.st.session.refresh_token, "r2");
  // Offline twice: kept, as before, and sent once more only.
  const off = rig([new Error("offline"), new Error("offline")]);
  await off.r.refresh();
  assert.deepStrictEqual(off.st.sent, ["r1", "r1"]);
  assert.strictEqual(off.st.session.refresh_token, "r1");
  assert.strictEqual(off.st.out, 0);
  // A refusal is not sent again.
  const no = rig([json(400, { error: "invalid_grant" })]);
  await no.r.refresh();
  assert.deepStrictEqual(no.st.sent, ["r1"]);
});

test("Supabase's no is not a sign-out while this computer holds its key: the key's fresh sign-in is taken instead", async () => {
  const gone = json(400, { error_code: "refresh_token_already_used", msg: "Invalid Refresh Token: Already Used" });
  const kept = rig([gone], { resume: async () => ({ session: { access_token: "k1", refresh_token: "kr1", expires_at: 9e9 } }) });
  await kept.r.refresh();
  assert.strictEqual(kept.st.out, 0);
  assert.deepStrictEqual(kept.st.session, { access_token: "k1", refresh_token: "kr1", expires_at: 9e9 });
  assert.ok(kept.st.log.some((l) => /signed in again with this computer's key/.test(l)));
  assert.ok(!kept.st.log.join("\n").includes("kr1"), "no token in the log");

  // The key is gone (signed out elsewhere, the account suspended): signed out, and said why.
  const out = rig([gone], { resume: async () => ({ gone: true }) });
  await out.r.refresh();
  assert.strictEqual(out.st.out, 1);
  assert.strictEqual(out.st.session, null);
  assert.ok(out.st.log.some((l) => /key is gone too/.test(l)));

  // The trade could not be made now (offline, a server error): signed out for now, the key kept for the next try (main.js).
  const later = rig([gone], { resume: async () => null });
  await later.r.refresh();
  assert.strictEqual(later.st.out, 1);
  assert.ok(later.st.log.some((l) => /could not be traded now/.test(l)));

  // A trade that throws is the same as none.
  const thrown = rig([gone], { resume: async () => { throw new Error("x"); } });
  await thrown.r.refresh();
  assert.strictEqual(thrown.st.out, 1);

  // Anything short of Supabase's own no never reaches for the key.
  let asked = 0;
  const proxy = rig([json(403, "nope"), json(403, "nope")], { resume: async () => { asked += 1; return null; } });
  await proxy.r.refresh();
  assert.strictEqual(asked, 0);
  assert.strictEqual(proxy.st.out, 0);
});
