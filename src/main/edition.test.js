"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { edition, MAC_STORE_UPDATES_LINK } = require("./edition.js");

test("the website's copy: nothing is taken away", () => {
  const e = edition({});
  assert.deepStrictEqual(e, { macStore: false, winStore: false, store: false, runner: true, fetchedTools: true, fetchedPages: true, screenshotTool: true, filesEverywhere: true, usualFolders: null });
});

test("the Microsoft Store's copy: a store, and nothing else changes", () => {
  const e = edition({ windowsStore: true });
  assert.strictEqual(e.store, true);
  assert.strictEqual(e.macStore, false);
  assert.strictEqual(e.runner, true);
  assert.strictEqual(e.fetchedTools, true);
  assert.strictEqual(e.fetchedPages, true);
  assert.strictEqual(e.filesEverywhere, true);
  assert.strictEqual(e.usualFolders, null);
});

test("the Mac App Store's copy: no runner, no fetched pages, no screenshot tool, Downloads only", () => {
  const e = edition({ mas: true });
  assert.strictEqual(e.macStore, true);
  assert.strictEqual(e.store, true);
  assert.strictEqual(e.runner, false);
  assert.strictEqual(e.fetchedTools, false);
  assert.strictEqual(e.fetchedPages, false);
  assert.strictEqual(e.screenshotTool, false);
  assert.strictEqual(e.filesEverywhere, false);
  assert.deepStrictEqual(e.usualFolders, ["downloads"]);
});

test("this process is the website's copy under the tests, and the store's link is Apple's", () => {
  assert.strictEqual(edition().macStore, false);
  assert.match(MAC_STORE_UPDATES_LINK, /^macappstore:\/\//);
});
