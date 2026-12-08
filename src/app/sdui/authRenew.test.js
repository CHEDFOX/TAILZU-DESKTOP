// node --test
//
// The window's 401 (auth.js authedFetch): a token the server refused is renewed once by the main process and the request sent
// again; the same token is never sent twice; the sign-in is shown only when the main process says the account is gone.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "auth.js"), "utf8");

function rig(o) {
  const sent = [];
  let renders = 0;
  const answers = [...o.answers];
  const ctx = vm.createContext({
    window: { tailzuApp: o.app },
    K: { txt: (_k, d) => d, num: (_k, d) => d },
    SUPABASE_URL: "https://sb", SUPABASE_ANON_KEY: "anon",
    console: { warn() {} },
    fetch: async (url, init) => { sent.push({ url, auth: (init.headers || {}).Authorization || "" }); return { status: answers.shift() }; },
    render: () => { renders += 1; },
  });
  vm.runInContext("var SESSION = " + JSON.stringify(o.session) + ";\n" + SRC, ctx);
  return { ctx, sent, renders: () => renders, session: () => vm.runInContext("SESSION", ctx) };
}
const future = () => Math.floor(Date.now() / 1000) + 3600;

test("a 401 is renewed once by the main process and the request sent again with the new token", async () => {
  const r = rig({ session: { access_token: "a1", expires_at: future() }, answers: [401, 200], app: { renewSession: async () => ({ access_token: "a2", expires_at: future() }) } });
  const res = await r.ctx.authedFetch("https://api/v1/app/screen", { method: "POST", headers: { "Content-Type": "application/json" } });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(r.sent.map((s) => s.auth), ["Bearer a1", "Bearer a2"]);
  assert.strictEqual(r.renders(), 0, "no sign-in shown");
});

test("the same token back (an older main process, or a refusal for another reason) is not sent twice", async () => {
  const r = rig({ session: { access_token: "a1", expires_at: future() }, answers: [401], app: { session: async () => ({ access_token: "a1", expires_at: future() }) } });
  const res = await r.ctx.authedFetch("https://api/x", {});
  assert.strictEqual(res.status, 401);
  assert.strictEqual(r.sent.length, 1);
  assert.strictEqual(r.renders(), 0);
});

test("the sign-in is shown only when the main process says the account is gone", async () => {
  const r = rig({ session: { access_token: "a1", expires_at: future() }, answers: [401], app: { renewSession: async () => null } });
  await r.ctx.authedFetch("https://api/x", {});
  assert.strictEqual(r.renders(), 1);
  assert.strictEqual(r.session(), null);
  // Signed out already: nothing to renew, nothing sent twice.
  const out = rig({ session: null, answers: [401], app: { renewSession: async () => { throw new Error("not asked"); } } });
  await out.ctx.authedFetch("https://api/x", {});
  assert.strictEqual(out.sent.length, 1);
  assert.strictEqual(out.sent[0].auth, "");
});
