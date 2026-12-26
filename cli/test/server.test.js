"use strict";

// xode server: this machine connected to X0. What it does is run for real, in a folder of its own; X0 is a small server here.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { build, OpError } = require("../src/server/ops");
const { clean, collector } = require("../src/server/output");
const { createService, unit, REMOVED } = require("../src/server/service");
const { createAgent } = require("../src/server/agent");
const { parseArgs } = require("../src/args");
const { acceptWs } = require("../src/net/ws");
const { runCli, tempHome } = require("./runCli");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xode-server-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name, words) => { const f = path.join(dir, name); fs.writeFileSync(f, words); return f; };
const doIt = (op, args) => { const r = spawnSync("/bin/sh", ["-s"], { input: build(op, args).script, encoding: "utf8", env: { ...process.env, HOME: dir }, cwd: dir }); return { code: r.status, out: r.stdout + r.stderr }; };
const until = async (what, ms = 5000) => { const end = Date.now() + ms; for (;;) { const v = await what(); if (v) return v; if (Date.now() > end) throw new Error("it didn't happen in time"); await new Promise((r) => setTimeout(r, 15)); } };

/** X0's side: the code, the server's own answers, and the socket. */
async function x0({ approve = true } = {}) {
  const s = { removed: false, key: `xsv_${"k".repeat(43)}`, conns: [], heard: [], linkBody: null, deletes: 0, refuse: 0, online: true };
  const good = (req) => (req.headers.authorization || "") === `Bearer ${s.key}`;
  const web = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const say = (status, o) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.url === "/v1/auth/link") { s.linkBody = JSON.parse(body); return say(200, { token: "t".repeat(32), secret: "s".repeat(32), code: "ABCD-EFGH", url: "https://x", expiresAt: Date.now() + 300000, ttlMs: 300000, pollMs: 20, deviceUrl: "https://x0bot.com/device" }); }
      if (req.url === "/v1/auth/link/poll") return say(200, approve ? { status: "approved", serverToken: s.key, serverId: "id-1" } : { status: "denied" });
      if (req.url === "/v1/servers/self") {
        if (!good(req)) return say(401, { code: "unauthorized", message: "no" });
        if (s.removed) return say(410, { code: "server_removed", message: "gone" });
        if (req.method === "DELETE") { s.deletes += 1; s.removed = true; return say(200, { ok: true }); }
        return say(200, { id: "id-1", name: "web-1", online: s.online, lookOnly: false });
      }
      return say(404, {});
    });
  });
  web.on("upgrade", (req, socket, head) => {
    if (s.refuse > 0) { s.refuse -= 1; socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n"); return; }
    if (s.removed) { socket.end("HTTP/1.1 410 Gone\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"); return; }
    const c = acceptWs(req, socket, head);
    s.conns.push(c);
    c.on("error", () => {});
    c.on("message", (t) => s.heard.push(JSON.parse(t)));
    c.send(JSON.stringify({ t: "ready", name: "web-1" }));
  });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  s.url = `http://127.0.0.1:${web.address().port}`;
  s.send = (m) => s.conns.at(-1).send(JSON.stringify(m));
  s.of = (t, id) => s.heard.filter((m) => m.t === t && (!id || m.id === id));
  s.close = () => { for (const c of s.conns) { try { c.terminate(); } catch { /* gone */ } } web.closeAllConnections(); return new Promise((r) => web.close(r)); };
  return s;
}
const agentOf = (s, o = {}) => createAgent({ server: s.url, token: s.key, osName: "Test", waits: { first: 10, most: 30 }, env: { ...process.env, HOME: dir }, ...o });

test("the words after xode server", () => {
  assert.deepStrictEqual(parseArgs(["server", "connect", "--name", "web 1", "--look-only"]), { command: "server", sub: "connect", name: "web 1", lookOnly: true, noService: false });
  assert.ok(parseArgs(["server", "status", "--look-only"]).error);
  assert.ok(parseArgs(["server"]).error);
  assert.notStrictEqual(parseArgs(["server is down, look at it"]).command, "server");
});

test("looks read what is there and leave secrets alone", () => {
  const f = file("a b's.conf", "one\ntwo\nthree\n");
  assert.match(doIt("read", { path: f, from: 2, lines: 1 }).out, /two/);
  assert.doesNotMatch(doIt("read", { path: f, from: 2, lines: 1 }).out, /three/);
  assert.match(doIt("list", { path: dir }).out, /a b's\.conf/);
  assert.match(doIt("find", { path: dir, text: "three" }).out, /a b's\.conf/);
  assert.match(doIt("logs", { from: "file", name: f, lines: 1 }).out, /three/);
  assert.strictEqual(doIt("health", {}).code, 0);
  assert.strictEqual(doIt("services", {}).code, 0);
  for (const name of [".env", ".env.production", "server.key", "id_ed25519"]) {
    const secret = file(name, "TOP=secret-words\n");
    const link = path.join(dir, `plain-${name.replace(/\W/g, "")}`);
    fs.symlinkSync(secret, link);
    for (const p of [secret, link]) for (const op of ["read", "raw"]) {
      let out; try { out = doIt(op, { path: p }); } catch (e) { assert.ok(e instanceof OpError); continue; }
      assert.notStrictEqual(out.code, 0, `${op} ${p}`);
      assert.doesNotMatch(out.out, /secret-words|VE9QPX/, `${op} ${p}`);
    }
  }
  assert.doesNotMatch(doIt("find", { path: dir, text: "secret-words" }).out, /TOP=/);
});

test("nothing given can become a command, and what makes no sense is refused", () => {
  const mark = path.join(dir, "mark");
  for (const bad of [`x'; touch ${mark}; '`, `$(touch ${mark})`, `\`touch ${mark}\``, `x\ntouch ${mark}`]) {
    for (const [op, args] of [["read", { path: `/${bad}` }], ["find", { path: dir, text: bad }], ["logs", { from: "service", name: bad }], ["control", { kind: "service", name: bad, action: "restart" }], ["run", { command: "true", folder: `/${bad}` }]]) {
      try { doIt(op, args); } catch (e) { assert.ok(e instanceof OpError, e.message); }
      assert.ok(!fs.existsSync(mark), `${op}: ${bad}`);
    }
  }
  for (const [op, args] of [["rm", {}], ["read", { path: "relative" }], ["control", { name: "nginx", action: "delete" }], ["run", { command: "" }], ["run", { command: "x".repeat(5000) }], ["constructor", {}]]) assert.throws(() => build(op, args), OpError, op);
});

test("a write keeps the file as it was, and stops when it changed since it was read", () => {
  const f = file("site.conf", "a\n");
  fs.chmodSync(f, 0o640);
  const sum = /^sum (\S+)/.exec(doIt("raw", { path: f }).out)[1];
  assert.strictEqual(doIt("write", { path: f, content: "b $HOME\n", sum }).code, 0);
  assert.strictEqual(fs.readFileSync(f, "utf8"), "b $HOME\n");
  assert.strictEqual(fs.statSync(f).mode & 0o777, 0o640);
  assert.ok(spawnSync("grep", ["-rlx", "a", path.join(dir, ".x0", "before")]).status === 0, "no copy of the old one");
  assert.strictEqual(doIt("write", { path: f, content: "c\n", sum }).code, 95);
  assert.strictEqual(fs.readFileSync(f, "utf8"), "b $HOME\n");
  assert.strictEqual(doIt("write", { path: f, content: "c\n", sum: "new" }).code, 95);
});

test("a command runs in its folder, and what reads the keyboard finds none", () => {
  assert.strictEqual(doIt("run", { command: "pwd; cat; echo end", folder: dir }).out, `${fs.realpathSync(dir)}\nend\n`);
  assert.strictEqual(doIt("run", { command: "exit 4" }).code, 4);
});

test("what is printed loses its colours, its tricks and its passwords", () => {
  const out = clean("\u001b[31mred\u001b[0m a\u202eb\nDB_PASSWORD=hunter2hunter2\npostgres://me:s3cretpass@db/x\nAuthorization: Bearer abcdef0123456789abcdef\n");
  assert.match(out, /^red ab\n/);
  assert.doesNotMatch(out, /hunter2|s3cretpass|abcdef0123456789/);
  const c = collector({ head: 100, tail: 100 });
  for (let i = 0; i < 500; i++) c.write(`line ${i}\n`);
  c.end();
  assert.match(c.text(), /line 0\n/);
  assert.match(c.text(), /line 499\n$/);
  assert.ok(c.text().length < 600 && c.omitted > 0);
});

test("the agent does each job once, across a lost connection, and stops when it is taken out", async () => {
  const s = await x0();
  s.refuse = 2;
  const agent = agentOf(s);
  const over = agent.run();
  try {
    await until(() => s.of("hello").length === 1);
    const { os: system, lookOnly, jobs } = s.of("hello")[0];
    assert.deepStrictEqual({ system, lookOnly, jobs }, { system: "Test", lookOnly: false, jobs: [] });
    s.send({ t: "do", id: "one", op: "run", args: { command: `echo ran >> ${dir}/count; sleep 0.4; echo fine` } });
    await until(() => fs.existsSync(path.join(dir, "count")));
    s.conns.at(-1).terminate();
    await until(() => s.of("hello").length === 2);
    assert.deepStrictEqual(s.of("hello")[1].jobs, ["one"]);
    s.send({ t: "do", id: "one", op: "run", args: { command: `echo ran >> ${dir}/count` } });
    const d = await until(() => s.of("done", "one")[0]);
    assert.strictEqual(d.code, 0);
    assert.match(d.out, /fine/);
    // Not said to be heard yet: said again on the next connection. Once it is, never again.
    s.conns.at(-1).terminate();
    await until(() => s.of("done", "one").length === 2);
    s.send({ t: "ack", id: "one" });
    s.send({ t: "do", id: "two", op: "rm", args: {} });
    await until(() => s.of("refused", "two")[0]);
    s.send({ t: "do", id: "three", op: "run", args: { command: "sleep 60 & wait" } });
    await new Promise((r) => setTimeout(r, 100));
    s.send({ t: "stop", id: "three" });
    assert.strictEqual((await until(() => s.of("done", "three")[0])).stopped, true);
    assert.strictEqual(fs.readFileSync(path.join(dir, "count"), "utf8"), "ran\n");
    s.send({ t: "removed" });
    assert.strictEqual(await over, "removed");
  } finally { agent.stop(); await s.close(); }
});

test("told to look only here, it refuses every change whatever X0 asks", async () => {
  const s = await x0();
  const agent = agentOf(s, { lookOnly: true });
  const over = agent.run();
  try {
    await until(() => s.of("hello")[0]);
    assert.strictEqual(s.of("hello")[0].lookOnly, true);
    s.send({ t: "do", id: "a", op: "run", args: { command: `touch ${dir}/changed` } });
    s.send({ t: "do", id: "b", op: "list", args: { path: dir } });
    await until(() => s.of("refused", "a")[0] && s.of("done", "b")[0]);
    assert.ok(!fs.existsSync(path.join(dir, "changed")));
    s.removed = true;
    s.conns.at(-1).terminate();
    assert.strictEqual(await over, "removed");
  } finally { agent.stop(); await s.close(); }
});

test("connect, run, status, remove", async () => {
  const s = await x0();
  const home = tempHome();
  const kept = path.join(home.config, "xode", "server.json");
  const env = { XODE_SERVER_ANY_OS: "1" };
  const cli = (...args) => runCli(["server", ...args], { server: s, home, env });
  try {
    const c = await cli("connect", "--no-service", "--name", "web-1").done;
    assert.strictEqual(c.code, 0, c.all);
    assert.match(c.stdout, /open x0bot\.com\/device and enter the code\n {2}ABCD-EFGH/);
    assert.match(c.stdout, /It asks you before every change/);
    assert.deepStrictEqual([s.linkBody.kind, s.linkBody.deviceName], ["server", "web-1"]);
    assert.ok(!c.all.includes(s.key));
    assert.strictEqual(fs.statSync(kept).mode & 0o777, 0o600);
    assert.match((await cli("connect", "--no-service").done).stdout, /already in X0 Bot as web-1/);

    const r = cli("run");
    await until(() => s.of("hello")[0]);
    s.send({ t: "do", id: "x", op: "run", args: { command: "echo $HOME; env | grep -c XODE_ || true" } });
    assert.strictEqual((await until(() => s.of("done", "x")[0])).out, `${home.root}\n0\n`);
    assert.strictEqual((await cli("status").done).code, 0);
    r.child.kill("SIGTERM");
    assert.strictEqual((await r.done).code, 0);

    assert.strictEqual((await cli("remove").done).code, 0);
    assert.strictEqual(s.deletes, 1);
    assert.ok(!fs.existsSync(kept));
    assert.strictEqual((await cli("run").done).code, REMOVED);
  } finally { await s.close(); home.cleanup(); }
});

test("a no in the app connects nothing", async () => {
  const s = await x0({ approve: false });
  const home = tempHome();
  try {
    const c = await runCli(["server", "connect", "--no-service"], { server: s, home, env: { XODE_SERVER_ANY_OS: "1" } }).done;
    assert.strictEqual(c.code, 1);
    assert.match(c.all, /turned down/);
    assert.ok(!fs.existsSync(path.join(home.config, "xode", "server.json")));
  } finally { await s.close(); home.cleanup(); }
});

test("the service: root's is the machine's, anyone else's is their own and outlives their session", () => {
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, ...args].join(" ")); return { status: 0, stdout: "active\n", stderr: "" }; };
  const root = createService({ exec, uid: 0, systemDir: dir, running: () => true });
  assert.deepStrictEqual(root.install({ node: "/usr/bin/node", script: "/opt/x0/xode.js" }), { ok: true, message: "" });
  assert.deepStrictEqual(calls, ["systemctl daemon-reload", "systemctl enable x0-server.service", "systemctl restart x0-server.service"]);
  const words = fs.readFileSync(path.join(dir, "x0-server.service"), "utf8");
  assert.match(words, /ExecStart="\/usr\/bin\/node" "\/opt\/x0\/xode\.js" server run/);
  assert.match(words, new RegExp(`RestartPreventExitStatus=${REMOVED}`));
  assert.strictEqual(root.remove(), true);
  assert.strictEqual(root.installed(), false);
  calls.length = 0;
  const theirs = createService({ exec, uid: 1000, env: { XDG_CONFIG_HOME: dir }, running: () => true });
  theirs.install({ node: "/n", script: "/s" });
  assert.ok(calls.includes("systemctl --user restart x0-server.service") && calls.includes("loginctl enable-linger"));
  assert.match(unit({ node: "/a b/node", script: "/50%/x.js", root: false }), /ExecStart="\/a b\/node" "\/50%%\/x\.js"/);
  assert.strictEqual(createService({ exec, uid: 0, running: () => false }).available(), false);
});
