// A tiny stand-in for uia-agent.ps1, for uiaDriver.test.js on any platform.
// It speaks the same JSON-lines protocol and can misbehave on purpose, so the
// Node driver can be tested against out-of-order answers, timeouts, a helper
// that dies, and lines that are not JSON — none of which a real PowerShell on
// Linux could produce here.
//
//   node fake-uia-helper.js <mode> [stateFile]
//
// Every mode answers `ping` at once, so the driver's warm-up resolves fast.
// The look modes: "slowlook" (a look answered late, everything else at once),
// "walk" (lines read one at a time, a snapshot holding the reader as the real
// walk does), "hanglook" (a look never answered), "biglook" (a 2 MB picture),
// "badlook" (a look that keeps to none of the contract), "nowindow" and
// "noframe". The caret modes (peek-spec §A): every mode answers a caret as the
// real helper does (two rectangles, the app, how and ms); "securecaret" a
// password field (nulls), "badcaret" junk with text in it that must never get
// through, "hangcaret" never, and "slowwarm" answers everything, but its
// warm-up ping only after 700 ms (a helper still loading its assemblies).
// Every mode answers a page as the real helper does; "onehead" writes its one
// heading as an object, not a list of one (Windows PowerShell's way), and
// "badpage" fails with an error that is not one of the helper's words, and
// "echopage" answers with the line it was sent as its text.
const fs = require("fs");
const readline = require("readline");

const mode = process.argv[2] || "normal";
const stateFile = process.argv[3];

// "die" needs to know which spawn it is: the first dies, the second behaves.
let spawnNo = 1;
if (stateFile) {
  let n = 0;
  try { n = parseInt(fs.readFileSync(stateFile, "utf8"), 10) || 0; } catch { n = 0; }
  spawnNo = n + 1;
  try { fs.writeFileSync(stateFile, String(spawnNo)); } catch { /* best effort */ }
}

function write(obj) { process.stdout.write(JSON.stringify(obj) + "\n"); }

function snapshotAnswer(msg) {
  return {
    id: msg.id, ok: true,
    app: { name: "Fake", pid: 42 },
    // The title is the device's alone (agent.js checks it, never sends it).
    window: { frame: [0, 0, 800, 600], title: "Fake window" },
    focused: null, selection: "", scale: "pixels",
    elements: [], truncated: false, ms: 1,
    echoMax: msg.max,   // echoed so a test can tell one snapshot's answer from another's
    echoBudget: msg.budgetMs,   // and so a test can see the walk's budget arrive
  };
}

// A look in the contract's shape (v2 §A). The picture's bytes are not a JPEG,
// only base64 of the right shape; "biglook" makes it as long as a real one of a
// large window, so the answer spans many reads on the driver's side.
function lookAnswer(msg) {
  const data = mode === "biglook" ? "A".repeat(2000000) : "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD";
  return {
    id: msg.id, ok: true,
    window: { frame: [-1820, 50, 800, 600], title: "Fake window" },
    scale: "pixels",
    lines: [
      { text: "Export as PDF", frame: [-1800, 70, 94, 18] },
      { text: "x\u00b2 + 1 = 0", frame: [-1700, 350, 120, 30] },
    ],
    titleFrames: [[-1820, 50, 800, 31]],
    image: { mime: "image/jpeg", data, width: 800, height: 600 },
    ocr: "ok", ms: 4,
    // Echoed so a test can see the options arrive as the driver sent them.
    echo: { budgetMs: msg.budgetMs, maxSide: msg.maxSide, quality: msg.quality, ocr: msg.ocr, image: msg.image },
    echoDeadline: msg.deadline, readAt: Date.now(),
  };
}

// A look answer that keeps to nothing: lines without text or frames, far too
// many and too long, a picture with no data.
function badLookAnswer(msg) {
  const lines = [null, { text: 5, frame: [1, 2, 3, 4] }, { text: "no frame" }, { text: "   ", frame: [1, 2, 3, 4] },
    { text: "short frame", frame: [1, 2, 3] }];
  for (let i = 0; i < 400; i++) lines.push({ text: `line ${i} ` + "w".repeat(200), frame: [0, i * 10, 50, 9], conf: 0.5 });
  return {
    id: msg.id, ok: true,
    window: { frame: [0, 0, 800, 600], title: 42 },
    scale: "points",
    lines,
    // Frames that are none, and more than the eight the helper sends.
    titleFrames: [null, [1, 2, 3], [0, 0, 0, 10], [0, 0, 800, "31"], ...Array.from({ length: 12 }, (_, i) => [0, i, 800, 31])],
    image: { mime: "image/jpeg", data: "", width: 800, height: 600 },
    ms: "soon",
  };
}

// A caret in the contract's shape, or what the caret modes make of it.
function caretAnswer(msg) {
  const good = {
    id: msg.id, ok: true, caret: [1352, 148, 2, 27], field: [1120, 100, 600, 42],
    app: { name: "Fake", pid: 42 }, scale: "pixels", how: "caret+char", ms: 3,
  };
  if (mode === "securecaret") return { ...good, caret: null, field: null, how: "secure" };
  if (mode === "badcaret") {
    return {
      id: msg.id, ok: true, caret: [1, 2, "3", 4], field: [0, 0, 10, 0], app: ["Fake"], scale: "points",
      text: "Dear Priya, the offer is", value: "hunter2", selection: "the offer", title: "Bank - InPrivate",
    };
  }
  return good;
}

// A page in the helper's shape, its options echoed for the tests.
function pageAnswer(msg) {
  if (mode === "badpage") return { id: msg.id, ok: false, error: "Exception calling GetText: the page said hello" };
  const text = mode === "echopage" ? JSON.stringify(msg) : "# Inbox\nLunch on Friday?\n## Older\nInvoice 42";
  const headings = [{ level: 1, text: "Inbox" }, { level: 2, text: "Older" }];
  return {
    id: msg.id, ok: true, app: { name: "Fake", pid: 42 }, window: { title: "Inbox - Fake", frame: [-1820, 50, 800, 600] }, text,
    headings: mode === "onehead" ? headings[0] : headings,
    approxWhere: "Lunch on Friday?", whereOffset: text.indexOf("Lunch"), truncated: false, ms: 5,
  };
}

function answer(msg) {
  if (msg.cmd === "page") return pageAnswer(msg);
  if (msg.cmd === "ping") return { id: msg.id, ok: true, pong: true };
  if (msg.cmd === "caret") return caretAnswer(msg);
  if (msg.cmd === "snapshot") return snapshotAnswer(msg);
  // The app windows by handle, and what front was asked, echoed for the tests.
  if (msg.cmd === "windows") return { id: msg.id, ok: true, windows: [101, 102] };
  if (msg.cmd === "front") return { id: msg.id, ok: true, front: true, asked: { before: msg.before, hint: msg.hint, waitMs: msg.waitMs } };
  if (msg.cmd === "look") {
    if (mode === "badlook") return badLookAnswer(msg);
    if (mode === "nowindow") return { id: msg.id, ok: false, error: "no_window" };
    if (mode === "noframe") return { ...lookAnswer(msg), window: { title: "x" } };
    return lookAnswer(msg);
  }
  return { id: msg.id, ok: true, cmd: msg.cmd };
}

const reorderBuf = [];

// "walk": as uia-agent.ps1 reads its lines, one at a time on one thread. A
// snapshot holds that thread for its walk (500 ms); a look is begun when its
// line is read and answered by a thread of its own 300 ms later.
const walkQueue = [];
let walking = false;
function walkNext() {
  if (walking || !walkQueue.length) return;
  const msg = walkQueue.shift();
  if (msg.cmd === "snapshot") {
    walking = true;
    setTimeout(() => { write(answer(msg)); walking = false; walkNext(); }, 500);
    return;
  }
  if (msg.cmd === "look") {
    const a = answer(msg);
    setTimeout(() => write(a), 300);
  } else {
    write(answer(msg));
  }
  walkNext();
}

// "deaf" dies the slow way: it answers the warm-up ping, then stops reading
// (closes fd 0, so nothing reads the pipe any more) and exits only a little
// later. Every write the driver makes in between hits a pipe nobody reads,
// which is an EPIPE on the driver's side: it must be swallowed, and the exit
// must settle every call still waiting. The ping is read synchronously, before
// process.stdin exists, because Node never closes fd 0 under a stdin stream.
if (mode === "deaf") {
  let first = "";
  const b = Buffer.alloc(1);
  while (!first.endsWith("\n") && fs.readSync(0, b, 0, 1, null) === 1) first += b.toString("utf8");
  let msg = null;
  try { msg = JSON.parse(first); } catch { msg = null; }
  if (msg) write(answer(msg));
  fs.closeSync(0);
  setTimeout(() => process.exit(1), 600);
}

const rl = mode === "deaf" ? null : readline.createInterface({ input: process.stdin });
if (rl) rl.on("line", (line) => {
  line = line.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch { write({ id: null, ok: false, error: "malformed" }); return; }

  // ping always answers immediately, whatever the mode, but "slowwarm"'s.
  if (msg.cmd === "ping") {
    if (mode === "slowwarm") setTimeout(() => write(answer(msg)), 700);
    else write(answer(msg));
    return;
  }

  switch (mode) {
    case "reorder":
      // Collect two real commands, then answer them in reverse order; the
      // driver must still settle each by its id.
      reorderBuf.push(msg);
      if (reorderBuf.length >= 2) {
        const [a, b] = reorderBuf.splice(0, 2);
        write(answer(b));
        write(answer(a));
      }
      break;

    case "timeout":
      // Swallow everything but ping: the request must resolve on the driver's
      // own timeout, not here.
      break;

    case "late":
      // Answer, but only well after a short-timeout request has given up, to
      // prove a late answer is ignored rather than mis-settling anything.
      setTimeout(() => write(answer(msg)), 300);
      break;

    case "garbage":
      // A non-JSON line the driver must skip, then the real answer.
      process.stdout.write("this is not json\n");
      write(answer(msg));
      break;

    case "die":
      if (spawnNo === 1) { process.exit(1); }   // the first helper dies on the first command
      write(answer(msg));
      break;

    case "slowlook":
      // As the real helper does: a look is made on a thread of its own and
      // answered when done, while everything asked after it is answered at
      // once, ahead of it.
      if (msg.cmd === "look") setTimeout(() => write(answer(msg)), 400);
      else write(answer(msg));
      break;

    case "walk":
      walkQueue.push(msg);
      walkNext();
      break;

    case "hanglook":
      // A look that never comes back; everything else answers.
      if (msg.cmd !== "look") write(answer(msg));
      break;

    case "hangcaret":
      // A caret that never comes back; everything else answers.
      if (msg.cmd !== "caret") write(answer(msg));
      break;

    case "normal":
    default:
      write(answer(msg));
      break;
  }
});
