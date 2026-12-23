// ONE X0 BOT AT A TIME ON A WINDOWS COMPUTER THAT HAS BOTH COPIES, the site's and the Microsoft Store's.
//
// Each copy keeps its own data folder (main.js), so each has a single-instance lock of its own and both can run: two Blips on the
// screen, and one press of the key written down and pasted twice. That used to take opening both by hand. Now the app starts with
// the computer (loginStart.js), so Windows starts both, or one is there already, unseen, when the person opens the other. So each
// copy, as it starts, looks for the other one:
//
//   STARTED WITH THE COMPUTER, and the other one runs: one of the two goes, whichever was first. The one they use stays: the one
//     that is signed in, then the one opened last, then the Store's. One they have opened, or are using now, is never sent away.
//   OPENED BY THE PERSON: the other one makes way for it, unless its window is on the screen or it is in the middle of something.
//     Then both run, as they always could.
//
// Each listens on a named pipe of its own and asks at the other's: one line there (who is asking), one word back. A pipe goes with
// its process, so a copy that crashed or was removed is simply not there. No answer in time is "not there" too: two Blips are
// better than none. With one copy on the computer nothing is there to ask, and nothing changes.
//
// Every effect is a dependency (main.js passes its own):
//   d.kind           this copy: "site" or "store"
//   d.address(kind)  that copy's pipe, this Windows user's own
//   d.byHand()       this run was opened by the person, or has been since
//   d.card()         { signedIn, openedAt }: whether it is signed in, and when its window was last opened (ms)
//   d.inUse()        what it is in the middle of, its window on the screen included; "" when nothing (may be a Promise)
//   d.leave()        quit, now
//   d.log(line)      optional
"use strict";
const net = require("net");

const NAMES = { site: "the site's copy", store: "the Store's copy" };
/** How long the other copy has to answer (it may be asking its own page what is being typed), and then to be gone. */
const ANSWER_MS = 3000, GONE_MS = 6000;
/** Longer than any line of ours: whatever says more is not a copy of this app. */
const MAX = 2000;

/** Of two copies the computer started, whether `a` is the one to stay. */
function stays(a, b) {
  const marks = (c) => [c.signedIn ? 1 : 0, Number(c.openedAt) || 0, c.kind === "store" ? 1 : 0];
  const x = marks(a), y = marks(b), i = x.findIndex((v, n) => v !== y[n]);
  return i < 0 || x[i] > y[i];
}

function createOneCopy(d0) {
  const d = Object.assign({ log() {}, answerMs: ANSWER_MS, goneMs: GONE_MS }, d0);
  const other = d.kind === "store" ? "site" : "store", its = NAMES[other];
  let starting = true;         // still looking for the other one
  let leaving = false;         // this copy is the one that goes
  let kept = false;            // the other one was told to go: this one stays, whatever it is told meanwhile
  let server = null;
  const asking = new Set();    // the pipe's ends the other copy is at
  const card = () => Object.assign({ kind: d.kind, byHand: !!d.byHand() }, d.card());

  /** To the other copy, which has just started: "mine" (this one stays, go), "yours" (this one goes) or "both". */
  async function answer(c) {
    const used = d.byHand();
    const word = c.byHand
      ? ((starting && used) || await d.inUse() ? "both" : "yours")       // (both opened in the same moment: neither goes)
      : (used || await d.inUse() || stays(card(), c) ? "mine" : "yours");
    if (leaving) return "yours";
    if (word === "mine") kept = true;
    if (word === "yours") leaving = true;
    return word;
  }

  function serve(sock) {
    let text = "";
    asking.add(sock);
    sock.on("close", () => asking.delete(sock));
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    sock.on("data", async function hear(s) {
      text += s;
      const end = text.indexOf("\n");
      if (end < 0 && text.length <= MAX) return;
      sock.off("data", hear);
      let c = null;
      try { c = JSON.parse(text.slice(0, end)); } catch { /* not a copy of this app */ }
      if (!c || c.kind !== other) return sock.destroy();
      let word = "both";
      try { word = await answer(c); } catch (e) { d.log("asked by " + its + ": " + ((e && e.message) || e)); }
      if (word !== "yours") return sock.end(word + "\n");
      d.log(`${its} ${c.byHand ? "was opened" : "is the one in use"}: this one makes way`);
      // Left open until this copy is gone (stop, or its process at an end): the other one goes on then.
      sock.write(word + "\n", () => d.leave());
    });
  }
  const listen = () => new Promise((done) => {
    server = net.createServer(serve);
    server.on("error", (e) => { d.log("the other copy cannot ask here: " + e.message); done(); });
    server.listen(d.address(d.kind), done);
    server.unref();
  });

  /** The other copy's word: "" when it is not running, or does not say. After "yours" it is gone, or has had its time. */
  const ask = () => new Promise((done) => {
    let said = "", timer = null;
    const sock = net.connect(d.address(other));
    const end = () => { clearTimeout(timer); sock.destroy(); done(said); };
    timer = setTimeout(end, d.answerMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(JSON.stringify(card()) + "\n"));
    sock.on("error", end);
    sock.on("close", end);
    let text = "";
    sock.on("data", (s) => {
      text += s;
      if (said || !text.includes("\n")) return;
      said = text.trim();
      if (said !== "yours") return end();
      clearTimeout(timer);
      timer = setTimeout(end, d.goneMs);
    });
  });

  /** As this copy starts (`look` false: it listens, and leaves things as they are). True when it is the one to go, and nothing of
   *  it may come up. Never rejects. */
  async function start(look = true) {
    try {
      await listen();
      const word = look ? await ask() : "";
      if (word === "mine" && !kept && !d.byHand()) { leaving = true; d.log(`${its} is on this computer's screen: one Blip is enough`); }
      if (word === "yours") d.log(`${its} made way`);
      if (word === "both") d.log(`${its} is open too`);
    } catch (e) { d.log("looking for " + its + ": " + ((e && e.message) || e)); }
    starting = false;
    return leaving;
  }
  /** At this copy's end: the last thing it does, so that nothing of it is there when the other one goes on. */
  function stop() {
    for (const s of asking) s.destroy();
    try { if (server) server.close(); } catch { /* it never listened */ }
  }

  return { start, stop };
}

module.exports = { createOneCopy };
