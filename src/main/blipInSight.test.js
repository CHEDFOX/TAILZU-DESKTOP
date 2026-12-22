// Blip on the screen after the computer starts (main.js keepBlipInSight, replaceRest): read from main.js itself, as
// signInKept.test.js reads the sign-in's steps.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const MAIN = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");

test("a login start places Blip again as Windows settles, and he is kept in sight for the rest of the run", () => {
  // Placed again a few times after a login start (the taskbar and the screens are still coming).
  assert.match(MAIN, /if \(startedHidden\(\)\) \{\s*for \(const ms of String\(str\("desktop\.pill\.settleMs"/);
  // Looked at now and then: hidden, misplaced or his resting window lost, he is put back.
  assert.match(MAIN, /setInterval\(keepBlipInSight, Math\.max\(5000, sightEvery\)\)/);
  assert.match(MAIN, /function keepBlipInSight\(\) \{[\s\S]*?if \(!pillWin\.isVisible\(\) \|\| misplaced \|\| restLost\) replaceFloating\(\);/);
});

test("a change of the screens places his resting window too, and shows a pill that should be shown", () => {
  const body = MAIN.slice(MAIN.indexOf("function replaceFloating()"), MAIN.indexOf("function replaceFloating()") + 1400);
  assert.match(body, /replaceRest\(\);/);
  assert.match(body, /if \(pillOn\(\) && !pillWin\.isVisible\(\) && !pillWin\.webContents\.isLoading\(\)\) showPill\(pillWin\);/);
  assert.match(MAIN, /function replaceRest\(\) \{[\s\S]*?restSpot\.restBounds\(display\.workArea/);
});
