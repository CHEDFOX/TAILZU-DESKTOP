// The tasks page (tasks.js), as an app runs it: what it tells the server of the computer it is on, which is how a task asked on the
// phone comes to the right one of several (TAILZU-BACKEND src/computer/computers.ts), and that it still starts what it is given.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const RUNS = {
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Electron/33.0 Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Electron/33.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Electron/33.0 Safari/537.36",
};

/** The page, up, in an app that says `app` of itself; `tasks` is what the server has for this computer. */
function page(app, { runs = "windows", tasks = [], kept = new Map() } = {}) {
  const el = () => ({ hidden: true, textContent: "", classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }) });
  const els = new Map(), asked = [], acts = [], every = [];
  let hear = () => {};
  const bridge = new Proxy({
    knobs: async () => ({}), onKnobs() {}, onMessage: (f) => { hear = f; },
    request: async (p, body) => { asked.push([p.split("/").pop(), JSON.parse(JSON.stringify(body))]); return { ok: true, data: /hello|pending/.test(p) ? { tasks } : { ok: true } }; },
    act: (name, arg) => acts.push([name, arg]),
  }, { get: (o, k) => o[k] || (() => {}) });
  const window = { tailzuSurface: bridge, TailzuKnobs: { setKnobs() {}, bool: (_k, f) => f, num: (_k, f) => f, str: (_k, f) => f, txt: (_k, f) => f } };
  const document = { documentElement: el(), getElementById: (id) => { if (!els.has(id)) els.set(id, el()); return els.get(id); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "tasks.js"), "utf8"), {
    window, document, navigator: { userAgent: RUNS[runs] }, crypto: { randomUUID: () => "mark-" + (kept.size + 1) },
    localStorage: { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => { kept.set(k, v); } },
    setTimeout: () => 0, clearTimeout() {}, setInterval: (f) => { every.push(f); return 0; }, clearInterval() {}, requestAnimationFrame() {},
  });
  hear({ type: "hello", name: "tasks", displays: [], app });
  return { asked, acts, again: () => every.forEach((f) => f()), settle: () => new Promise((r) => setImmediate(r)) };
}

test("it says what to call this computer: the name the app gives and what it runs, each time it says hello", () => {
  const p = page({ version: "0.5.0", computer: "Aanya's MacBook Air", can: ["askText"] }, { runs: "mac" });
  assert.deepStrictEqual(p.asked, [["hello", { computer: { name: "Aanya's MacBook Air", os: "mac", machine: "mark-1" } }]]);
  p.again();
  assert.deepStrictEqual(p.asked[1], p.asked[0]);
});

test("an app from before it said its name: what it runs is said, and no name is made up", () => {
  for (const runs of ["windows", "linux"]) assert.deepStrictEqual(page({ version: "0.4.1500", can: ["askText"] }, { runs }).asked, [["hello", { computer: { name: "", os: runs, machine: "mark-1" } }]]);
});

test("its mark is the same after the app starts again, so a new sign-in on it is still this computer", () => {
  const kept = new Map(), app = { can: ["askText"] };
  const mark = () => page(app, { kept }).asked[0][1].computer.machine;
  assert.deepStrictEqual([mark(), mark()], ["mark-1", "mark-1"]);
});

test("an app that cannot run a task says nothing, so this computer is never one to pick", () => {
  assert.deepStrictEqual(page({ version: "0.4.1", can: [] }).asked, []);
});

test("what the server gives this computer starts at once, as it did", async () => {
  const p = page({ version: "0.5.0", computer: "Office PC", can: ["askText"] }, { tasks: [{ id: "a", goal: "Open Spotify", fresh: true }] });
  for (let i = 0; i < 5; i++) await p.settle();
  assert.deepStrictEqual(p.asked.map(([w]) => w), ["hello", "start"]);
  assert.deepStrictEqual(p.acts.map(([n, a]) => [n, a]), [["ask", "Open Spotify"]]);
});
