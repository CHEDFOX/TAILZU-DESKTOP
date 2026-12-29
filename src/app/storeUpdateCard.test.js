// A Microsoft Store copy's update card (main.js storeUpdate, server desk/screens.ts storeUpdateCard): the window says
// which version the Store has waiting, and the card's button reports what the Store did. Run as the page runs sdui/.
const test = require("node:test");
const assert = require("node:assert");
const { fakePage } = require("./testkit.js");

function page(env, installAnswer) {
  const opened = [], asked = [];
  const p = fakePage({
    bridge: {
      openExternal: (u) => opened.push(u),
      onUpdateProgress: () => {},
      installUpdate: async (u) => { asked.push(u); return installAnswer; },
    },
  });
  p.run(`ENV = ${JSON.stringify(env)}; globalThis.__repaints = 0; repaint = () => { globalThis.__repaints++; }`);
  return Object.assign(p, { opened, asked });
}

test("a Store copy says the version waiting, and that it can ask the Store; an older main process says neither", () => {
  const ready = page({ store: true, storeUpdate: "0.4.1350" }).run("capabilities()");
  assert.ok(ready.components.includes("DeskStore"));
  assert.ok(ready.components.includes("DeskStoreUpdate"));
  assert.strictEqual(ready.storeUpdate, "0.4.1350");
  const none = page({ store: true, storeUpdate: "" }).run("capabilities()");
  assert.ok(none.components.includes("DeskStoreUpdate"));
  assert.ok(!("storeUpdate" in none));
  const older = page({ store: true }).run("capabilities()");
  assert.ok(older.components.includes("DeskStore"));
  assert.ok(!older.components.includes("DeskStoreUpdate"));
  const site = page({ store: false, storeUpdate: "0.4.1350" }).run("capabilities()");
  assert.ok(!site.components.includes("DeskStoreUpdate"));
  assert.ok(!("storeUpdate" in site));
});

const ACTION = {
  kind: "installUpdate", store: true, version: "0.4.1350", url: "ms-windows-store://pdp/?ProductId=9N3GX0XHQ7MX", sha512: "",
  words: { downloading: "Asking the Microsoft Store.", failed: "Failed.", manual: "Press Update there.", canceled: "Not updated." },
};

for (const [reason, line] of [["opened", "Press Update there."], ["canceled", "Not updated."], ["failed", "Failed."]]) {
  test(`the card's button, when the Store answers "${reason}": the line says so and the button is back`, async () => {
    const p = page({ store: true, storeUpdate: "0.4.1350" }, { ok: false, reason });
    p.g.__action = ACTION;
    await p.run("installUpdate(__action)");
    assert.strictEqual(p.asked.length, 1);
    assert.strictEqual(p.asked[0].version, "0.4.1350");
    // The main process opens the Store's page itself (the window may only open web pages).
    assert.deepStrictEqual(p.opened, []);
    assert.strictEqual(p.run("STATE.upd && STATE.upd.line"), line);
    assert.strictEqual(p.run("STATE.upd && STATE.upd.busy"), false);
  });
}

test("the card's button, when the Store put it in: the card stays busy while the app restarts", async () => {
  const p = page({ store: true, storeUpdate: "0.4.1350" }, { ok: true });
  p.g.__action = ACTION;
  await p.run("installUpdate(__action)");
  assert.strictEqual(p.run("STATE.upd.busy"), true);
  assert.strictEqual(p.run("STATE.upd.line"), "Asking the Microsoft Store.");
});
