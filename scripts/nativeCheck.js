// CI ONLY: the halves of frontApp.js that only Windows and a Mac can run,
// run where they can be (build.yml). Not shipped.
//
//   node scripts/nativeCheck.js win       the PowerShell answers an app question
//                                         and a field question, one JSON line
//                                         each, in order, and presses paste
//   node scripts/nativeCheck.js mac       the field's AppleScript compiles
//                                         (running it needs Accessibility, which
//                                         a CI Mac lacks); the OCR and Ask
//                                         helpers build and answer, the caret
//                                         question too
//   node scripts/nativeCheck.js winstore  the Store copy's self-update script (and the update
//                                         card's Store request) parses, loads
//                                         the Store's WinRT types and answers in JSON
//   node scripts/nativeCheck.js winstorehelper  the package's two helpers (native/TzStore.cs and
//                                         TzStart.cs, after npm run tzstore) run, load
//                                         Windows' types and answer in JSON
//   node scripts/nativeCheck.js winopen   what Ask opens on Windows comes to the front
//   node scripts/nativeCheck.js winagent  Ask's Windows UIA helper answers a ping
//                                         (its look, OCR, pool and caret all
//                                         ready), a snapshot, a look at the
//                                         window in front and where the caret
//                                         is (shapes only)
const { execFileSync, spawn } = require("child_process");
const os = require("os");
const path = require("path");
const fa = require("../src/context/frontApp.js");

const which = process.argv[2];
if (which === "mac") {
  execFileSync("osacompile", ["-o", path.join(os.tmpdir(), "tz-field.scpt"), "-e", fa.macFieldScript(1000)], { stdio: "inherit" });
  execFileSync("osacompile", ["-o", path.join(os.tmpdir(), "tz-around.scpt"), "-e", fa.macSurroundingsScript()], { stdio: "inherit" });
  console.log("the field and surroundings AppleScript both compile");
  // Build the Vision OCR helper exactly as the app ships it (universal,
  // both arches, lipo'd) so a cross-compile problem surfaces here, cheaply,
  // not inside the dmg build; then read a known image with it.
  execFileSync("npm", ["run", "tzocr"], { stdio: "inherit", cwd: path.join(__dirname, "..") });
  const bin = path.join(__dirname, "..", "build", "tzocr");
  const text = execFileSync(bin, [path.join(__dirname, "..", "native", "ocr-test.png")], { encoding: "utf8" });
  console.log("tzocr read:", JSON.stringify(text.replace(/\n/g, " | ")));
  if (!/TZOCR/.test(text) || !/Friday/.test(text)) { console.error("Vision OCR did not read the test image"); process.exit(1); }
  console.log("the Vision OCR helper reads the test image");
  // Ask's accessibility helper (native/tzax.swift, axDriver.js), built the
  // same universal way, then spoken to in its line protocol: it must answer a
  // ping, say whether it is trusted (a CI Mac is not, so only the shape is
  // checked), answer a garbled line instead of dying, answer a snapshot one
  // way or the other, answer a look, say where the caret is (or why it
  // cannot), read the whole page (or say why not), and exit when its stdin
  // closes. A look and a caret run beside the other commands, so answers are
  // matched by id, not order.
  execFileSync("npm", ["run", "tzax"], { stdio: "inherit", cwd: path.join(__dirname, "..") });
  const ax = require("child_process").spawnSync(path.join(__dirname, "..", "build", "tzax"), [], {
    input: ['{"id":1,"cmd":"ping"}', '{"id":2,"cmd":"trusted"}', "not json", '{"id":3,"cmd":"snapshot","max":20}',
      '{"id":4,"cmd":"look","maxSide":640,"budgetMs":4500,"timeoutMs":6000}', '{"id":6,"cmd":"caret","timeoutMs":1000}',
      '{"id":7,"cmd":"page","chars":4000,"budgetMs":1500,"timeoutMs":3000}', '{"id":5,"cmd":"ping"}'].join("\n") + "\n",
    encoding: "utf8", timeout: 30000, maxBuffer: 64 << 20,
  });
  const said = String(ax.stdout || "").trim().split("\n").filter(Boolean);
  console.log("tzax said:", said.map((l) => l.replace(/"data":"[^"]{40}[^"]*"/, '"data":"…"')).join(" | ").slice(0, 900));
  if (ax.error || ax.status !== 0) { console.error("tzax did not exit cleanly:", ax.error || ax.status, ax.signal || ""); process.exit(1); }
  let answers;
  try { answers = said.map((l) => JSON.parse(l)); } catch { console.error("tzax wrote a line that is not JSON"); process.exit(1); }
  const byId = new Map(answers.map((a) => [a && a.id, a]));
  const [ping, trust, bad, snap, look, again, caret, page] = [1, 2, null, 3, 4, 5, 6, 7].map((id) => byId.get(id));
  if (answers.length !== 8
    || !ping || ping.ok !== true || ping.pong !== true
    || !trust || trust.ok !== true || typeof trust.trusted !== "boolean"
    || !bad || bad.ok !== false
    || !snap || typeof snap.ok !== "boolean" || (snap.ok ? !Array.isArray(snap.elements) : typeof snap.error !== "string")
    || !again || again.ok !== true || again.pong !== true) {
    console.error("tzax's answers are not the shapes axDriver.js reads");
    process.exit(1);
  }
  // The look: a CI Mac has no Screen Recording (no_screen_permission), or no
  // window in front; with both it takes a real picture, which must then be
  // the shape axDriver.js reads. Never a timeout: that is a capture that hung
  // (the look was given most of its six seconds, room for a cold runner's
  // first ScreenCaptureKit call; the runner is trusted, so it may get that far).
  // Nor capture_failed: past those two, that is the capture itself broken
  // (ScreenCaptureKit, or the window-list call macOS 13 makes).
  const LOOK_REFUSALS = ["no_screen_permission", "no_app", "no_window"];
  const isFrame = (f) => Array.isArray(f) && f.length === 4 && f.every(Number.isFinite);
  if (!look || typeof look.ok !== "boolean"
    || (!look.ok && !LOOK_REFUSALS.includes(look.error))
    || (look.ok && (!look.window || !isFrame(look.window.frame) || typeof look.window.title !== "string" || look.scale !== "points"
      || !Array.isArray(look.lines) || look.lines.length > 300
      || look.lines.some((l) => typeof l.text !== "string" || !isFrame(l.frame) || typeof l.conf !== "number")
      // Where the title bar is, frames only (agent.js cuts the picture below them).
      || !Array.isArray(look.titleFrames) || look.titleFrames.length > 8 || !look.titleFrames.every(isFrame)
      || !(look.image === null || (look.image.mime === "image/jpeg" && typeof look.image.data === "string"
        && Buffer.from(look.image.data, "base64").subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))
        && Math.max(look.image.width, look.image.height) <= 640))))) {
    console.error("tzax's look is not the shape axDriver.js reads:", JSON.stringify(look && { ...look, image: look.image && "…" }).slice(0, 400));
    process.exit(1);
  }
  // The caret (peek-spec §A): ok with two rectangles or nulls and the app,
  // never any text; or, on a runner without Accessibility, not_trusted, and
  // with it, nothing focused or an app too busy to say. Never a timeout: that
  // is a read that hung, past the second it was given.
  const CARET_REFUSALS = ["not_trusted", "no_focus", "app_busy"];
  const isBox = (f) => f === null || (isFrame(f) && f[2] >= 0 && f[3] > 0);
  const CARET_FIELDS = ["id", "ok", "caret", "field", "app", "scale", "how", "ms"];
  if (!caret || typeof caret.ok !== "boolean"
    || (!caret.ok && (!CARET_REFUSALS.includes(caret.error) || Object.keys(caret).some((k) => !["id", "ok", "error"].includes(k))))
    || (caret.ok && (!isBox(caret.caret) || !isBox(caret.field) || caret.scale !== "points"
      || !caret.app || typeof caret.app.name !== "string" || !Number.isInteger(caret.app.pid)
      || Object.keys(caret).some((k) => !CARET_FIELDS.includes(k))
      || !["range", "after", "before", "none", "secure"].includes(caret.how)))) {
    console.error("tzax's caret is not the shape axDriver.js reads:", JSON.stringify(caret).slice(0, 300));
    process.exit(1);
  }
  // The whole page: ok with its text, headings and where the person is; or,
  // without Accessibility, not_trusted, and with it, no app or window in
  // front, or an app too busy to say. Never a timeout: the walk keeps to its
  // budget, well inside the call's time.
  const PAGE_REFUSALS = ["not_trusted", "no_app", "no_window", "app_busy"];
  if (!page || typeof page.ok !== "boolean"
    || (!page.ok && !PAGE_REFUSALS.includes(page.error))
    || (page.ok && (typeof page.text !== "string" || page.text.length > 4000 || !Array.isArray(page.headings)
      || page.headings.some((h) => !Number.isInteger(h.level) || h.level < 1 || h.level > 6 || typeof h.text !== "string")
      || typeof page.approxWhere !== "string" || !Number.isInteger(page.whereOffset) || typeof page.truncated !== "boolean"
      || !page.window || typeof page.window.title !== "string" || typeof page.ms !== "number"))) {
    console.error("tzax's page is not the shape axDriver.js reads:", JSON.stringify(page).slice(0, 300));
    process.exit(1);
  }
  console.log(`the accessibility helper answers (trusted: ${trust.trusted}; snapshot: ${snap.ok ? snap.elements.length + " elements" : snap.error}; `
    + `look: ${look.ok ? look.lines.length + " lines, " + (look.image ? look.image.width + "x" + look.image.height + " picture" : "no picture") + " in " + look.ms + " ms" : look.error}; `
    + `caret: ${caret.ok ? JSON.stringify({ caret: caret.caret, field: caret.field, how: caret.how }) + " in " + caret.ms + " ms" : caret.error}; `
    + `page: ${page.ok ? page.text.length + " characters, " + page.headings.length + " headings in " + page.ms + " ms" : page.error})`);
  // The one key's Fn watcher (native/tzkey.swift, oneKey.js), built the same
  // universal way. A CI Mac may not let it listen: it says "ready", or exits 3
  // at once; either way it must exit when its stdin closes.
  execFileSync("npm", ["run", "tzkey"], { stdio: "inherit", cwd: path.join(__dirname, "..") });
  const key = require("child_process").spawnSync(path.join(__dirname, "..", "build", "tzkey"), [], { input: "", encoding: "utf8", timeout: 15000 });
  if (key.error || !(key.status === 0 || key.status === 3)) { console.error("tzkey did not answer as oneKey.js reads it:", key.error || key.status, key.signal || ""); process.exit(1); }
  if (key.status === 0 && !/^ready$/m.test(key.stdout || "")) { console.error("tzkey listened without saying ready:", JSON.stringify(key.stdout)); process.exit(1); }
  console.log(`the Fn watcher builds and answers (${key.status === 0 ? "ready" : "not allowed to listen here"})`);
} else if (which === "win") {
  const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", Buffer.from(fa.PS, "utf16le").toString("base64")], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  let out = "";
  ps.stdout.setEncoding("utf8");
  ps.stdout.on("data", (d) => { out += d; });
  const timer = setTimeout(() => { console.error("no answer in 90 s:", out); process.exit(1); }, 90000);
  ps.on("exit", () => {
    clearTimeout(timer);
    const lines = out.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length !== 6) { console.error("expected six answers, got:", JSON.stringify(out)); process.exit(1); }
    const [app, field, around, ocr, paste, undo] = lines.map((l) => JSON.parse(l));
    console.log("app:", JSON.stringify(app));
    console.log("field:", JSON.stringify(field), "→", JSON.stringify(fa.windowsField(field, 500)));
    console.log("around:", (around.parts || []).length, "parts →", JSON.stringify(fa.windowsSurroundings(around, 300)).slice(0, 200));
    console.log("ocr:", JSON.stringify((ocr.text || "").replace(/\r?\n/g, " | ")));
    if (!("app" in app) || !("ok" in field) || !("ok" in around) || !("ok" in ocr)) { console.error("answers are not the shapes frontApp.js reads"); process.exit(1); }
    if (!ocr.ok || !/TZOCR/.test(ocr.text || "") || !/Friday/.test(ocr.text || "")) { console.error("Windows OCR did not read the test image"); process.exit(1); }
    console.log("Windows.Media.Ocr reads the test image");
    // Pressed in whatever is in front of a CI desktop: what is checked is that it is taken and answered (frontApp.windowsKey).
    if (typeof paste.ok !== "boolean" || typeof undo.ok !== "boolean") { console.error("Ctrl+V and Ctrl+Z were not answered:", JSON.stringify([paste, undo])); process.exit(1); }
    console.log(`Ctrl+V and Ctrl+Z through the same helper: ${paste.ok && undo.ok ? "pressed" : "answered, not pressed on this desktop"}`);
  });
  const img = path.join(__dirname, "..", "native", "ocr-test.png");
  ps.stdin.write("q\nf500\ns1000\no" + img + "\nkv1\nkz2\n");
  ps.stdin.end();
} else if (which === "winstore") {
  // The Microsoft Store copy's self-update (src/main/storeUpdate.js), as far as a CI runner can take it: the runner's
  // node is no packaged app, so the Store itself cannot be asked. What is checked is everything before that: the
  // script and the relaunch helper it builds parse, the Store's WinRT types load, the bridge to their async calls is
  // found, and the answer comes back as one JSON line saying why it stopped (no package identity, here).
  const su = require("../src/main/storeUpdate.js");
  const ps = (text) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", Buffer.from(text, "utf16le").toString("base64")], { encoding: "utf8", timeout: 120000 });
  const parseErrors = (code) => {
    const b64 = Buffer.from(code, "utf8").toString("base64");
    const out = ps(`$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')); $e = $null; $null = [System.Management.Automation.Language.Parser]::ParseInput($t, [ref]$null, [ref]$e); $e.Count; foreach ($x in $e) { $x.ToString() }`);
    return out.trim();
  };
  const script = su.scriptFor("check", { hwnd: 0, timeoutMs: 30000 });
  const helper = su.helperTemplate().replace(/__PID__/g, "1234").replace(/__FAMILY__/g, "X0Bot_abc").replace(/__VERSION__/g, "0.4.1.0").replace(/__EXE__/g, "X0 Bot").replace(/__APP__/g, "Tailzu");
  if (!helper) { console.error("the relaunch helper was not found in the script"); process.exit(1); }
  for (const [name, code] of [["store-update script", su.scriptFor("install", { hwnd: 1, appPid: 1, relaunch: true })],
    ["update card's Store request", su.scriptFor("request", { hwnd: 1, appPid: 1, relaunch: true })], ["relaunch helper", helper]]) {
    const r = parseErrors(code);
    if (r.split(/\r?\n/)[0] !== "0") { console.error(`the ${name} does not parse:\n${r}`); process.exit(1); }
    console.log(`the ${name} parses`);
  }
  const answer = su.readAnswer(ps(script));
  console.log("the check answered:", JSON.stringify(answer));
  if (!answer || answer.action !== "check") { console.error("no JSON answer from the store-update script"); process.exit(1); }
  if (answer.bridge !== true) { console.error("the bridge to WinRT's async calls was not found"); process.exit(1); }
  if (answer.ok !== false || !answer.error) { console.error("outside a package the check should fail with a reason"); process.exit(1); }
  console.log("the store-update script runs, loads the Store's types and says why it stopped");
} else if (which === "winstorehelper") {
  // The same steps from inside the package (native/TzStore.cs, built by npm run tzstore): the one the app runs when it
  // carries it, because Windows' own PowerShell has no package identity and the Store refused it every time. A CI runner
  // is no package either, so what is checked is what comes before the Store: it runs, finds the bridge to WinRT's async
  // calls and the Store's types, and answers one JSON line saying why it stopped (no package identity, here), as the
  // app's reader (storeUpdate.js readAnswer) takes it. A step it does not know is a reason too, never a crash.
  const su = require("../src/main/storeUpdate.js");
  const exe = path.join(__dirname, "..", "build", "TzStore.exe");
  const run = (...a) => su.readAnswer(execFileSync(exe, a, { encoding: "utf8", timeout: 120000 }));
  const answer = run("check", "0", "30000", "0", "Tailzu", "X0 Bot", "0");
  console.log("TzStore check answered:", JSON.stringify(answer));
  if (!answer || answer.action !== "check") { console.error("no JSON answer from TzStore.exe"); process.exit(1); }
  if (answer.bridge !== true) { console.error("TzStore.exe did not find the bridge to WinRT's async calls"); process.exit(1); }
  if (answer.ok !== false || !answer.error) { console.error("outside a package the check should fail with a reason"); process.exit(1); }
  if (!/identity/i.test(answer.error) && answer.hresult !== "0x80073D54") console.log("(stopped for another reason than identity: " + answer.error + ")");
  const odd = run("nonsense");
  if (!odd || odd.ok !== false || !/no such step/.test(odd.error || "")) { console.error("an unknown step should be a reason, not a crash"); process.exit(1); }
  console.log("TzStore.exe runs, loads the Store's types and says why it stopped");
  // The other one (native/TzStart.cs): what the package's startup task is set to. No package here, so again a reason.
  const start = su.readAnswer(execFileSync(path.join(__dirname, "..", "build", "TzStart.exe"), ["state"], { encoding: "utf8", timeout: 60000 }));
  console.log("TzStart state answered:", JSON.stringify(start));
  if (!start || start.action !== "state" || start.ok !== false || !start.error) { console.error("no reason from TzStart.exe outside a package"); process.exit(1); }
  if (/could not load|TypeLoad|not find/i.test(start.error) || start.hresult === "0x80131522") { console.error("TzStart.exe did not find Windows' StartupTask"); process.exit(1); }
  console.log("TzStart.exe runs, loads Windows' types and says why it stopped");
} else if (which === "winagent") {
  // Ask's Windows accessibility/action helper (native/uia-agent.ps1,
  // uiaDriver.js), run for real on the Windows runner: it must answer a ping,
  // a snapshot and a look, one JSON line each, and exit when its stdin
  // closes. The ping must say the look's C#, the OCR and its thread pool all
  // loaded: each fails quietly otherwise, and every PC would answer looks
  // with no picture or no lines. A CI runner has a desktop with some window
  // in front, so the snapshot may come back ok with elements or ok:false with
  // a reason, and the look ok with that window's picture and lines, or
  // no_window when nothing is in front; only the shapes are required, never
  // specific elements or text. The caret likewise: ok with two rectangles or
  // nulls and the app, or no_window, from the real C# (UI Automation's COM
  // TextPattern2, the system caret) on threads of its own. The look and the
  // caret are answered by workers of their own, after the snapshot as often
  // as not, and the helper ends when its stdin closes without waiting for
  // them, so stdin is closed only once all five have answered. The page is
  // ok with its text and a list of headings (never a bare object), or
  // no_window when nothing is in front.
  const ud = require("../src/agent/driver/uiaDriver.js");
  const cmd = ud.defaultCommand();
  const agent = spawn(cmd.cmd, cmd.args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  agent.on("error", (e) => { console.error("uia-agent did not start:", e.message); process.exit(1); });
  agent.stdin.on("error", () => { /* it died; "close" says so */ });
  const said = [];
  const byId = new Map();
  let notJson = false;
  let ended = false;
  let buf = "";
  agent.stdout.setEncoding("utf8");
  agent.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      said.push(line);
      try { const a = JSON.parse(line); byId.set(a && a.id, a); } catch { notJson = true; }
    }
    if (!ended && [1, 2, 3, 4, 5, 6, 7].every((n) => byId.has(n))) { ended = true; agent.stdin.end(); }
  });
  const timer = setTimeout(() => { console.error("no answers in 90 s:", said.join(" | ").slice(0, 600)); agent.kill(); process.exit(1); }, 90000);
  // "close", not "exit": by then everything it wrote has been read.
  agent.on("close", (code, signal) => {
    clearTimeout(timer);
    console.log("uia-agent said:", said.map((l) => l.replace(/"data":"[^"]{40}[^"]*"/, '"data":"…"')).join(" | ").slice(0, 900));
    if (code !== 0) { console.error("uia-agent did not exit cleanly:", code, signal || ""); process.exit(1); }
    if (notJson) { console.error("uia-agent wrote a line that is not JSON"); process.exit(1); }
    const [ping, snap, look, caret, page, clickAt, drag] = [1, 2, 3, 4, 5, 6, 7].map((id) => byId.get(id));
    // The hands that see: their C# (OnScreen, Button) compiled and answers, and a place off every screen is never clicked.
    if (!clickAt || clickAt.ok !== false || clickAt.error !== "off_screen" || !drag || drag.ok !== false || drag.error !== "off_screen") {
      console.error("uia-agent's clickAt/drag did not refuse a place off the screen:", JSON.stringify({ clickAt, drag }));
      process.exit(1);
    }
    if (said.length !== 7
      || !ping || ping.ok !== true || ping.pong !== true
      || !snap || typeof snap.ok !== "boolean"
      || (snap.ok ? (snap.scale !== "pixels" || !Array.isArray(snap.elements)) : typeof snap.error !== "string")) {
      console.error("uia-agent's answers are not the shapes uiaDriver.js reads");
      process.exit(1);
    }
    if (ping.look !== true || ping.ocr !== true || ping.pool !== true) {
      console.error("uia-agent cannot look: its ping says", JSON.stringify({ look: ping.look, ocr: ping.ocr, pool: ping.pool }));
      process.exit(1);
    }
    // The caret's C# compiled, or every caret would answer no_caret.
    if (ping.caret !== true) { console.error("uia-agent cannot read the caret: its ping says", JSON.stringify({ caret: ping.caret })); process.exit(1); }
    const isFrame = (f) => Array.isArray(f) && f.length === 4 && f.every(Number.isFinite);
    if (!look || typeof look.ok !== "boolean"
      || (!look.ok && look.error !== "no_window")
      || (look.ok && (!look.window || !isFrame(look.window.frame) || !(look.window.frame[2] > 0 && look.window.frame[3] > 0)
        || typeof look.window.title !== "string" || look.scale !== "pixels"
        || !Array.isArray(look.lines) || look.lines.length > 300
        || look.lines.some((l) => typeof l.text !== "string" || !l.text || l.text.length > 120 || !isFrame(l.frame))
        // Where the title is drawn, frames only: the TzShot.Reply field the
        // device cuts the picture by, from the real C# and worker.
        || !Array.isArray(look.titleFrames) || look.titleFrames.length > 8 || !look.titleFrames.every(isFrame)
        || !(look.ocr === "ok" || look.ocr === "partial") || typeof look.ms !== "number"
        || !look.image || look.image.mime !== "image/jpeg" || typeof look.image.data !== "string"
        || !Buffer.from(look.image.data, "base64").subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))
        || !(Math.max(look.image.width, look.image.height) <= 640)))) {
      console.error("uia-agent's look is not the shape uiaDriver.js reads:", JSON.stringify(look && { ...look, image: look.image && "…" }).slice(0, 400));
      process.exit(1);
    }
    // The caret (peek-spec §A): its fields and no others, so no text can ride
    // along; how it was found is one of the C#'s own words.
    const isBox = (f) => f === null || (isFrame(f) && f[2] >= 0 && f[3] > 0);
    const CARET_FIELDS = ["id", "ok", "caret", "field", "app", "scale", "how", "ms"];
    if (!caret || typeof caret.ok !== "boolean"
      || (!caret.ok && (caret.error !== "no_window" || Object.keys(caret).some((k) => !["id", "ok", "error"].includes(k))))
      || (caret.ok && (!isBox(caret.caret) || !isBox(caret.field) || caret.scale !== "pixels"
        || !caret.app || typeof caret.app.name !== "string" || !Number.isInteger(caret.app.pid)
        || Object.keys(caret).some((k) => !CARET_FIELDS.includes(k))
        || !/^(caret|selection|system|none|secure)(\+(char|before))?$/.test(caret.how) || typeof caret.ms !== "number"))) {
      console.error("uia-agent's caret is not the shape uiaDriver.js reads:", JSON.stringify(caret).slice(0, 300));
      process.exit(1);
    }
    if (!page || typeof page.ok !== "boolean"
      || (!page.ok && page.error !== "no_window")
      || (page.ok && (typeof page.text !== "string" || page.text.length > 4000 || !Array.isArray(page.headings)
        || page.headings.some((h) => !Number.isInteger(h.level) || h.level < 1 || h.level > 6 || typeof h.text !== "string")
        || typeof page.approxWhere !== "string" || !Number.isInteger(page.whereOffset) || typeof page.truncated !== "boolean"
        || !page.window || typeof page.window.title !== "string" || typeof page.ms !== "number"))) {
      console.error("uia-agent's page is not the shape uiaDriver.js reads:", JSON.stringify(page).slice(0, 300));
      process.exit(1);
    }
    console.log(`the UIA agent answers (snapshot: ${snap.ok ? snap.elements.length + " elements, app " + JSON.stringify(snap.app && snap.app.name) : snap.error}; `
      + `look: ${look.ok ? look.lines.length + " lines, a " + look.image.width + "x" + look.image.height + " picture in " + look.ms + " ms" : look.error}; `
      + `caret: ${caret.ok ? JSON.stringify({ caret: caret.caret, field: caret.field, how: caret.how }) + " in " + caret.ms + " ms" : caret.error}; `
      + `page: ${page.ok ? page.text.length + " characters, " + page.headings.length + " headings in " + page.ms + " ms" : page.error})`);
  });
  agent.stdin.write(['{"id":1,"cmd":"ping"}', '{"id":2,"cmd":"snapshot","max":20}',
    '{"id":3,"cmd":"look","maxSide":640,"budgetMs":4000}', '{"id":4,"cmd":"caret","budgetMs":3000}',
    '{"id":5,"cmd":"page","chars":4000,"budgetMs":3000}', '{"id":6,"cmd":"clickAt","x":-99999,"y":-99999,"button":"left","count":1}',
    '{"id":7,"cmd":"drag","x":-99999,"y":-99999,"x2":-99990,"y2":-99999}'].join("\n") + "\n");
} else if (which === "winopen") {
  // What Ask opens comes to the FRONT, not into the taskbar (uia-agent.ps1 TzBringForward), run for real on the
  // Windows runner's desktop: the helper opens Notepad by name; Notepad started by someone else, minimised, is brought
  // forward by "front" with the windows from before; and "windows" answers a list of handles. Each must end with the
  // window in front (front: true), or this fails.
  const ud = require("../src/agent/driver/uiaDriver.js");
  const cmd = ud.defaultCommand();
  const agent = spawn(cmd.cmd, cmd.args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  agent.on("error", (e) => { console.error("uia-agent did not start:", e.message); process.exit(1); });
  const waiting = new Map();
  let buf = "";
  agent.stdout.setEncoding("utf8");
  agent.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      let a = null;
      try { a = JSON.parse(line); } catch { continue; }
      const w = a && waiting.get(a.id);
      if (w) { waiting.delete(a.id); w(a); }
    }
  });
  let seq = 0;
  const ask = (msg, ms = 20000) => new Promise((resolve) => {
    const id = ++seq;
    const t = setTimeout(() => { waiting.delete(id); resolve({ ok: false, error: "timeout" }); }, ms);
    waiting.set(id, (a) => { clearTimeout(t); resolve(a); });
    agent.stdin.write(JSON.stringify(Object.assign({ id }, msg)) + "\n");
  });
  const fail = (why) => { console.error(why); try { execFileSync("taskkill", ["/IM", "notepad.exe", "/F"], { stdio: "ignore" }); } catch { /* none left */ } agent.kill(); process.exit(1); };
  (async () => {
    const ping = await ask({ cmd: "ping" }, 60000);
    if (!ping.ok) fail("uia-agent did not answer its ping: " + JSON.stringify(ping));
    const w = await ask({ cmd: "windows" });
    if (!w.ok || !Array.isArray(w.windows)) fail("windows is not a list: " + JSON.stringify(w));
    console.log(`windows: ${w.windows.length} app windows on the desktop`);
    const opened = await ask({ cmd: "open", app: "Notepad" });
    console.log("open Notepad:", JSON.stringify(opened));
    if (!opened.ok || opened.front !== true) fail("Notepad opened by name did not come to the front");
    // Someone else's Notepad, minimised: brought forward and restored.
    const before = await ask({ cmd: "windows" });
    execFileSync("powershell.exe", ["-NoProfile", "-Command", "Start-Process notepad.exe -WindowStyle Minimized"]);
    const front = await ask({ cmd: "front", before: before.windows, hint: "notepad", waitMs: 5000 });
    console.log("front after a minimised Notepad:", JSON.stringify(front));
    if (!front.ok || front.front !== true) fail("a minimised Notepad was not brought to the front");
    try { execFileSync("taskkill", ["/IM", "notepad.exe", "/F"], { stdio: "ignore" }); } catch { /* gone already */ }
    agent.stdin.end();
    console.log("what Ask opens comes to the front");
  })();
} else {
  console.error("usage: node scripts/nativeCheck.js win|mac|winagent|winstore|winopen");
  process.exit(2);
}
