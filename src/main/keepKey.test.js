// node --test
//
// This computer's key (keepKey.js): made once while signed in, made again for another account, traded for a fresh sign-in when
// Supabase ends one, dropped when the server says it is gone, forgotten (here and on the server) when the person signs out.

const test = require("node:test");
const assert = require("node:assert");
const { createKeepKey, subOf } = require("./keepKey.js");

const jwt = (sub) => "h." + Buffer.from(JSON.stringify({ sub })).toString("base64url") + ".s";
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function rig(answers, o = {}) {
  const st = { disk: o.disk ?? null, calls: [], log: [], clock: 1000 };
  const queue = [...answers];
  const k = createKeepKey({
    store: { load: () => st.disk, save: (v) => { st.disk = v; return true; }, locked: () => false },
    fetch: async (url, init) => {
      st.calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
      const a = queue.shift();
      if (a instanceof Error) throw a;
      return a || json(500, {});
    },
    baseUrl: () => "https://api.example/",
    supabaseUrl: "https://sb",
    anonKey: "anon",
    platform: "win32",
    log: (l) => st.log.push(l),
    now: () => st.clock,
    retryMs: 60_000,
  });
  return { k, st };
}

test("subOf reads the account from an access token, and nothing from nonsense", () => {
  assert.strictEqual(subOf(jwt("user-1")), "user-1");
  assert.strictEqual(subOf("nope"), "");
  assert.strictEqual(subOf(null), "");
});

test("a key is made once for the account signed in, with its session, and made again (replacing the old) for another account", async () => {
  const { k, st } = rig([json(200, { key: "xdk_one", id: "1" }), json(200, { key: "xdk_two", id: "2" })]);
  assert.strictEqual(await k.ensure({ access_token: jwt("u1") }), true);
  assert.deepStrictEqual(st.disk, { key: "xdk_one", user: "u1" });
  assert.strictEqual(st.calls[0].url, "https://api.example/v1/auth/desktop/key");
  assert.strictEqual(st.calls[0].headers.Authorization, "Bearer " + jwt("u1"));
  assert.deepStrictEqual(st.calls[0].body, { name: "Desktop app", platform: "windows" });
  // The same account: nothing asked.
  assert.strictEqual(await k.ensure({ access_token: jwt("u1") }), true);
  assert.strictEqual(st.calls.length, 1);
  // Another account: a new key, replacing the old one.
  assert.strictEqual(await k.ensure({ access_token: jwt("u2") }), true);
  assert.deepStrictEqual(st.calls[1].body, { name: "Desktop app", platform: "windows", replaces: "xdk_one" });
  assert.deepStrictEqual(st.disk, { key: "xdk_two", user: "u2" });
  assert.ok(!st.log.join("\n").includes("xdk_"), "no key in the log");
});

test("a key that could not be made (an older server, offline) is asked for again only after a while, and two callers make one request", async () => {
  const { k, st } = rig([json(404, {}), new Error("offline"), json(200, { key: "xdk_k", id: "1" })]);
  assert.strictEqual(await k.ensure({ access_token: jwt("u1") }), false);
  assert.strictEqual(await k.ensure({ access_token: jwt("u1") }), false);
  assert.strictEqual(st.calls.length, 1);
  st.clock += 60_000;
  assert.strictEqual(await k.ensure({ access_token: jwt("u1") }), false);
  st.clock += 60_000;
  const [a, b] = await Promise.all([k.ensure({ access_token: jwt("u1") }), k.ensure({ access_token: jwt("u1") })]);
  assert.deepStrictEqual([a, b], [true, true]);
  assert.strictEqual(st.calls.length, 3);
  assert.strictEqual(await k.ensure(null), false);
});

test("traded for a fresh sign-in: the server's one-time sign-in redeemed at Supabase's verify", async () => {
  const session = { access_token: "a2", refresh_token: "r2", expires_in: 3600 };
  const { k, st } = rig([json(200, { tokenHash: "th", type: "magiclink" }), json(200, session)], { disk: { key: "xdk_k", user: "u1" } });
  assert.deepStrictEqual(await k.resume(), { session });
  assert.deepStrictEqual(st.calls.map((c) => c.url), ["https://api.example/v1/auth/desktop/resume", "https://sb/auth/v1/verify"]);
  assert.deepStrictEqual(st.calls[0].body, { key: "xdk_k" });
  assert.deepStrictEqual(st.calls[1].body, { token_hash: "th", type: "magiclink" });
  assert.strictEqual(st.calls[1].headers.apikey, "anon");
  assert.ok(k.has(), "the key stays");
  assert.ok(!st.log.join("\n").includes("r2"));
});

test("a key the server says is gone is dropped; one that could not be traded now is kept and tried again after a while", async () => {
  const gone = rig([json(401, { code: "gone" })], { disk: { key: "xdk_k", user: "u1" } });
  assert.deepStrictEqual(await gone.k.resume(), { gone: true });
  assert.strictEqual(gone.k.has(), false);
  assert.strictEqual(await gone.k.resume(), null, "no key, nothing asked");
  assert.strictEqual(gone.st.calls.length, 1);

  const later = rig([json(503, { code: "failed" }), json(200, { tokenHash: "th" }), json(400, {}), json(200, { tokenHash: "th" }), json(200, { access_token: "a" })], { disk: { key: "xdk_k", user: "u1" } });
  assert.strictEqual(await later.k.resume(), null);
  assert.strictEqual(await later.k.resume(), null, "not again at once");
  assert.strictEqual(later.st.calls.length, 1);
  later.st.clock += 60_000;
  assert.strictEqual(await later.k.resume(), null, "Supabase did not take the sign-in");
  assert.ok(later.k.has());
  assert.deepStrictEqual(await later.k.resume({ force: true }), { session: { access_token: "a" } });
});

test("signing out forgets the key here and on the server; with no key, nothing is sent", async () => {
  const { k, st } = rig([json(200, { ok: true })], { disk: { key: "xdk_k", user: "u1" } });
  await k.forget();
  assert.strictEqual(k.has(), false);
  assert.deepStrictEqual(st.calls.map((c) => [c.url, c.body]), [["https://api.example/v1/auth/desktop/forget", { key: "xdk_k" }]]);
  await k.forget();
  assert.strictEqual(st.calls.length, 1);
  // Offline at sign-out: forgotten here all the same.
  const off = rig([new Error("offline")], { disk: { key: "xdk_k", user: "u1" } });
  await off.k.forget();
  assert.strictEqual(off.k.has(), false);
});
