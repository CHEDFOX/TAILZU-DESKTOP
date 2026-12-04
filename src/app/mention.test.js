// node --test
//
// MentionField (sdui/mention.js): "@" for a person and "/" for a bot's thing, the draft it writes, Escape and Enter, "@name" typed
// out at send, and the field surviving a live reload (its words, its chips and its focus kept: it is moved, never rebuilt).
const test = require("node:test");
const assert = require("node:assert");
const { fakePage } = require("./testkit.js");

const PEOPLE = [{ id: "u-mom", name: "Mom" }, { id: "u-rohan", name: "Rohan Sharma" }];
const BOTS = [{ slug: "plan", name: "Nudj", color: "#8F6A1F", kind: "plan" }, { slug: "notes", name: "Notes", color: "#5B6B3A", kind: "notes" }];
const field = (extra = {}) => ({
  type: "MentionField",
  props: Object.assign({
    life: "space.compose.s1", placeholder: "Write to everyone, or @ someone", draftPath: "draft", people: PEOPLE, bots: BOTS,
    thingsPath: "/v1/botsapp/bots/work/:bot/mine", autoFocus: true, maxLength: 4000,
    tools: [{ id: "money", label: "Ask for money", action: { kind: "setState", path: "tool", value: "money" } }],
    words: { people: "People in this space", bots: "Share from a bot", empty: "Nothing here yet" },
  }, extra),
  on: { onSubmit: { kind: "setState", path: "submitted", value: "$state.draft" } },
});

function page(o = {}) {
  const fetched = [];
  const p = fakePage({
    fetch: async (url) => {
      fetched.push(url);
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ items: [{ id: "e:1@2026-11-14", title: "Doctor, knee check-up", line: "Fri, 7:40" }] }) };
    },
  });
  p.run("ENV = { baseUrl: 'https://api.test' }; SESSION = null");
  p.view.rect = { left: 0, top: 0, width: 720, height: 800 };
  p.ctx.__sc = { screenId: "bots.spaces", look: "bots", root: { type: "Stack", children: [Object.assign(field(o.props), o.on ? { on: o.on } : {}), ...(o.more || [])] }, state: { draft: { text: "", toId: "", toName: "", bot: "", botName: "", thingId: "", thingTitle: "" } } };
  p.run("STACK = [{ screenId: 'bots.spaces', params: { id: 's1' } }]; STATE = Object.assign({}, __sc.state); repaint(__sc)");
  // Count the repaints from here.
  p.run("var __paints = 0; var __repaint = repaint; repaint = function (s) { __paints++; return __repaint(s); }");
  const input = () => p.view.querySelector(".tz-mf-in");
  const list = () => p.document.body.querySelector(".tz-mf-pop");
  const draft = () => { const d = p.run("STATE.draft"); return d === undefined ? undefined : JSON.parse(JSON.stringify(d)); };
  return { p, fetched, input, list, draft, paints: () => p.run("__paints") };
}

test("the rules: \"@\" and \"/\" at the start or after a space; the filter; a pick's cut; \"@name\" typed out at send", () => {
  const { p } = page();
  const trig = (t, c, has) => JSON.parse(JSON.stringify(p.run("mentionTrigger(" + JSON.stringify(t) + "," + (c == null ? "null" : c) + "," + !!has + ")")));
  assert.deepStrictEqual(trig("@", 1), { kind: "people", start: 0, query: "" });
  assert.deepStrictEqual(trig("hi @mo", 6), { kind: "people", start: 3, query: "mo" });
  assert.deepStrictEqual(trig("see /", 5), { kind: "bots", start: 4, query: "" });
  assert.strictEqual(trig("mail a@b", 8), null, "not in the middle of a word");
  assert.strictEqual(trig("hi @mo there", 12), null, "a space after it: done");
  assert.strictEqual(trig("@mo", 3, true), null, "a person is picked already");
  assert.deepStrictEqual(trig("@mo /", 5, true), { kind: "bots", start: 4, query: "" }, "\"/\" with a person picked too");
  const names = (q) => JSON.parse(JSON.stringify(p.run("mentionPeople(" + JSON.stringify(PEOPLE) + "," + JSON.stringify(q) + ")"))).map((x) => x.name);
  assert.deepStrictEqual(names(""), ["Mom", "Rohan Sharma"]);
  assert.deepStrictEqual(names("sh"), ["Rohan Sharma"], "any word of the name");
  const bots = (q) => JSON.parse(JSON.stringify(p.run("mentionBots(" + JSON.stringify(BOTS) + "," + JSON.stringify(q) + ")"))).map((x) => x.slug);
  assert.deepStrictEqual(bots(""), ["plan", "notes"]);
  assert.deepStrictEqual(bots("udj"), ["plan"], "a bot's name holding it");
  assert.deepStrictEqual(bots("no"), ["notes"], "or its slug starting with it");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.run("mentionCut('hi @mo there', 3, 6)"))), { text: "hi there", caret: 3 });
  const at = (text, people) => JSON.parse(JSON.stringify(p.run("mentionAtSend(" + JSON.stringify({ text }) + "," + JSON.stringify(people || PEOPLE) + ")")));
  const one = at("@mom see you at 7");
  assert.strictEqual(one.send, true);
  assert.deepStrictEqual([one.draft.toId, one.draft.toName, one.draft.text], ["u-mom", "Mom", "see you at 7"]);
  assert.strictEqual(at("@Mom, see you").draft.toId, "u-mom", "its punctuation off");
  assert.deepStrictEqual(at("@mom hi", PEOPLE.concat([{ id: "u-mom2", name: "Mom Two" }])), { send: false, query: "mom" }, "two Moms: the list, nothing sent");
  assert.deepStrictEqual(at("@zed hi"), { send: true }, "nobody by that name: as it is written");
  assert.deepStrictEqual(at("hello @mom"), { send: true }, "not at the start: just text");
});

test("\"@\" opens the people in the space; a pick makes a chip and writes the draft; typing never repaints", () => {
  const { p, input, list, draft, paints } = page();
  assert.strictEqual(p.document.activeElement, input(), "autoFocus when it appears");
  input().type("@");
  assert.ok(list() && list().classList.contains("on"), "the list is up");
  assert.match(list().textContent, /People in this space/);
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-person").map((r) => r.textContent), ["Mom", "Rohan Sharma"], "their names, no initials");
  input().type("ro");
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-person").map((r) => r.textContent), ["Rohan Sharma"], "filtered by what follows");
  list().querySelector(".tz-mf-person").click();
  assert.strictEqual(list(), null, "closed");
  assert.strictEqual(input().value, "", "\"@ro\" taken out");
  assert.deepStrictEqual(p.view.querySelectorAll(".tz-mf-chip").map((c) => c.textContent), ["@Rohan Sharma×"]);
  input().type("see you at 7");
  assert.deepStrictEqual(draft(), { text: "see you at 7", toId: "u-rohan", toName: "Rohan Sharma", bot: "", botName: "", thingId: "", thingTitle: "" });
  input().type(" @");
  assert.strictEqual(list(), null, "one person only");
  assert.strictEqual(paints(), 0, "not one repaint while typing and picking");
});

test("\"/\" opens the bots and the screen's tools; a bot's things come from thingsPath; a pick makes a thing chip", async () => {
  const { p, fetched, input, list, draft } = page();
  input().type("/");
  assert.match(list().textContent, /Share from a bot/);
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-bot").map((r) => r.textContent), ["Nudj", "Notes"]);
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-tool").map((r) => r.textContent), ["Ask for money"]);
  input().type("no");
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-bot").map((r) => r.textContent), ["Notes"], "filtered by what follows");
  input().setSelectionRange(1, 3);
  input().type("");
  assert.strictEqual(list().querySelectorAll(".tz-mf-bot").length, 2, "all of them again");
  list().querySelector(".tz-mf-bot").click();
  await p.settle();
  assert.deepStrictEqual(fetched, ["https://api.test/v1/botsapp/bots/work/plan/mine"], "the person's own things in that bot");
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-thing").map((r) => r.textContent), ["Doctor, knee check-upFri, 7:40"]);
  list().querySelector(".tz-mf-thing").click();
  assert.strictEqual(input().value, "");
  assert.deepStrictEqual(p.view.querySelectorAll(".tz-mf-chip").map((c) => c.textContent), ["Doctor, knee check-up · Nudj×"]);
  assert.deepStrictEqual(draft(), { text: "", toId: "", toName: "", bot: "plan", botName: "Nudj", thingId: "e:1@2026-11-14", thingTitle: "Doctor, knee check-up" });
  // A tool closes the list and runs its action.
  input().type("/");
  list().querySelector(".tz-mf-tool").click();
  assert.strictEqual(list(), null);
  assert.strictEqual(p.run("STATE.tool"), "money");
  // Backspace in the empty field takes the last chip.
  input().key("Backspace");
  assert.strictEqual(p.view.querySelectorAll(".tz-mf-chip").length, 0);
  assert.strictEqual(draft().thingId, "");
});

test("Escape closes the list, then lets go of the field; Enter sends the draft, and a cleared draft empties the field", async () => {
  const { p, input, list, draft } = page();
  input().type("@");
  const esc = input().key("Escape");
  assert.strictEqual(esc, false, "taken: the thought does not also close");
  assert.strictEqual(list(), null);
  assert.strictEqual(p.document.activeElement, input(), "the field still has the focus");
  input().key("Escape");
  assert.notStrictEqual(p.document.activeElement, input(), "the second Escape lets go");
  input().focus();
  // What was typed stays (the "@" too): it is cleared by hand here.
  assert.strictEqual(input().value, "@");
  input().value = ""; input().setSelectionRange(0, 0);
  input().type("dinner at 8?");
  input().key("Enter");
  await p.settle();
  assert.strictEqual(p.run("STATE.submitted.text"), "dinner at 8?");
  // The server's sent(): clearState draft (and a repaint): the field empties itself.
  p.run("STATE.draft = undefined; __repaint()");
  assert.strictEqual(input().value, "");
  assert.strictEqual(p.view.querySelectorAll(".tz-mf-chip").length, 0);
  assert.strictEqual(draft(), undefined, "nothing written back into it");
});

test("\"@mom\" typed out with no chip: one Mom becomes the chip before it sends; two open the list and nothing is sent", async () => {
  const { p, input, list } = page();
  input().type("@mom see you at 7");
  // The list closed itself at the space after "@mom" (what follows is not a name any more).
  input().key("Enter");
  await p.settle();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.run("STATE.submitted"))).toId, "u-mom");
  assert.strictEqual(p.run("STATE.submitted.text"), "see you at 7");
  const two = page({ props: { people: PEOPLE.concat([{ id: "u-mom2", name: "Mom Two" }]) } });
  two.input().type("@mom see you");
  two.input().key("Enter");
  await two.p.settle();
  assert.strictEqual(two.p.run("STATE.submitted"), undefined, "nothing sent");
  assert.ok(two.list(), "the people list, open on the word");
  assert.deepStrictEqual(two.list().querySelectorAll(".tz-mf-person").map((r) => r.textContent), ["Mom", "Mom Two"]);
  assert.strictEqual(list(), null, "the first field's list went once it sent");
});

test("a live reload while it holds words, a chip and the focus keeps all three: the same element, moved into the new paint", () => {
  const { p, input, list } = page();
  input().type("@");
  list().querySelector(".tz-mf-person").click();
  input().type("pick up the dahi");
  input().setSelectionRange(4, 4);
  const el = input();
  // A quiet reload: the server's tree again, the local draft kept (live.js mergeLiveState), the view painted again.
  p.run("__repaint(__sc)");
  assert.strictEqual(input(), el, "not rebuilt");
  assert.strictEqual(input().value, "pick up the dahi");
  assert.strictEqual(p.document.activeElement, el, "the focus is back");
  assert.strictEqual(el.selectionStart, 4, "and the caret");
  assert.deepStrictEqual(p.view.querySelectorAll(".tz-mf-chip").map((c) => c.textContent), ["@Mom×"]);
  // A write's fetch of the same screen brings the server's empty draft: the words stay.
  p.run("STATE = Object.assign({}, __sc.state); mentionCarry(); __repaint(__sc)");
  assert.strictEqual(input().value, "pick up the dahi");
  assert.strictEqual(p.run("STATE.draft.toId"), "u-mom");
});

// ---------------------------------------------------------------------------------------------------------------------
// pick "bot": "/" NAMES THE BOT THE MESSAGE GOES TO (Talk's bar, docs/talk-door.md), and nothing is fetched. The default
// — "/" then a bot opens that bot's things to share — is the case above and is unchanged.

test("pick \"bot\": a bot from \"/\" becomes the chip, nothing is fetched, and the draft names it with no thing", () => {
  const { p, input, list, draft, fetched } = page({ props: { pick: "bot", placeholder: "Say what you need…" } });
  input().type("/");
  assert.ok(list() && list().classList.contains("on"));
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-bot").map((r) => r.textContent), ["Nudj", "Notes"]);
  input().type("nu");
  assert.deepStrictEqual(list().querySelectorAll(".tz-mf-bot").map((r) => r.textContent), ["Nudj"], "filtered by what follows");
  list().querySelector(".tz-mf-bot").click();
  assert.strictEqual(list(), null, "closed at once: there is nothing more to pick");
  assert.deepStrictEqual(fetched, [], "NO things call: Talk's \"/\" ends at the bot");
  assert.strictEqual(input().value, "", "the \"/nu\" is taken out of the words");
  assert.deepStrictEqual(p.view.querySelectorAll(".tz-mf-chip").map((c) => c.textContent), ["Nudj×"], "the bot's name alone");
  input().type("what's on tomorrow");
  assert.deepStrictEqual(draft(), { text: "what's on tomorrow", toId: "", toName: "", bot: "plan", botName: "Nudj", thingId: "", thingTitle: "" });
});

test("pick \"bot\": the bot's chip comes off with its ×, and the person's chip lives beside it", () => {
  const { p, input, draft, list } = page({ props: { pick: "bot" } });
  input().type("/nu");
  list().querySelector(".tz-mf-bot").click();
  input().type("@mo");
  list().querySelector(".tz-mf-person").click();
  input().type("ask about the advance");
  const d = draft();
  assert.deepStrictEqual([d.bot, d.toId, d.thingId], ["plan", "u-mom", ""], "a bot and a person, and no thing");
  // The bot's × takes only the bot off.
  const chips = p.view.querySelectorAll(".tz-mf-chip");
  chips[chips.length - 1].querySelector(".tz-mf-x").click();
  assert.strictEqual(draft().bot, "");
  assert.strictEqual(draft().toId, "u-mom", "the person stays");
});

test("a command from \"/\" types \"/name \" into the words, under the bots, and keeps nothing on the side", () => {
  const { p, input, list, draft } = page({ props: { pick: "bot", commands: [{ name: "new", line: "Start a new thread" }] } });
  input().type("/");
  const cmds = list().querySelectorAll(".tz-mf-tool");
  assert.ok(cmds.length >= 1, "the command is a row under the bots");
  assert.match(cmds[0].textContent, /\/new/);
  cmds[0].click();
  assert.strictEqual(list(), null);
  assert.strictEqual(input().value, "/new ", "what is sent is exactly what could have been typed");
  assert.strictEqual(draft().bot, "", "a command is not a bot");
  assert.strictEqual(p.document.activeElement, input(), "the caret is back in the box");
});

test("a screen can show a literal \"@\": \"\\\\@\" is the character and is never looked up as a key", () => {
  const { p } = page();
  // Without this every server string starting with "@" was read as a catalog key, and a miss BLANKED it — so Talk's
  // own "@" mark, an email address and "@Mom" all drew as nothing (sdui/theme.js label; the phone does the same).
  assert.strictEqual(p.run("label('\\\\@')"), "@");
  assert.strictEqual(p.run("label('\\\\@Mom')"), "@Mom");
  assert.strictEqual(p.run("label('@nope')"), "nope", "the lookup itself is untouched");
});

test("the draft written from OUTSIDE the field shows up in it (the insert card's Paste)", () => {
  const { p, input, draft } = page({ props: { pick: "bot" } });
  input().type("half a thought");
  // Something that is not the field puts words in the box — the clipboard, through the insert card (ask.ts).
  p.run("STATE.draft = { text: 'pasted from the clipboard', toId: '', toName: '', bot: '', botName: '', thingId: '', thingTitle: '' }; repaint(__sc)");
  assert.strictEqual(input().value, "pasted from the clipboard", "the field adopted it");
  assert.strictEqual(draft().text, "pasted from the clipboard");
  // And the field's OWN words are still its own: typing after it is not adopted back over.
  input().type(" and more");
  assert.strictEqual(draft().text, "pasted from the clipboard and more");
});

test("\"@\" with nobody to show: the screen's + and \"add people\" in place of the words; a pick takes the \"@wo\" out and runs it", () => {
  const add = { label: "add people", action: { kind: "setState", path: "addingPerson", value: true } };
  const { p, input, list } = page({ props: { people: [], addPeople: add } });
  input().type("hi @");
  assert.strictEqual(list().querySelectorAll(".tz-mf-empty").length, 0, "not the words");
  const row = list().querySelector(".tz-mf-add");
  assert.ok(row && row.querySelector(".tz-mf-plus"), "a small +");
  assert.strictEqual(row.textContent, "add people", "and the tiny words");
  input().type("zo");
  row.click();
  assert.strictEqual(list(), null, "closed");
  assert.strictEqual(input().value, "hi ", "\"@zo\" taken out, the words before it kept");
  assert.strictEqual(p.run("STATE.addingPerson"), true, "the screen's action ran (Xobe's card)");
  // Somebody there who is not by that name: the + too. People to show: their rows, and no +.
  const two = page({ props: { addPeople: add } });
  two.input().type("@zz");
  assert.ok(two.list().querySelector(".tz-mf-add"), "nobody by that name: the +");
  two.input().setSelectionRange(1, 3);
  two.input().type("");
  assert.strictEqual(two.list().querySelector(".tz-mf-add"), null, "people to pick: no +");
  // A screen that sends none: the words, as always.
  const old = page({ props: { people: [] } });
  old.input().type("@");
  assert.strictEqual(old.list().querySelector(".tz-mf-empty").textContent, "Nothing here yet");
});

test("the window says it draws Xobe's bar: MentionCommands and MentionAdd", () => {
  const { p } = page();
  const caps = p.run("capabilities().components");
  assert.ok(caps.includes("MentionCommands") && caps.includes("MentionAdd"));
});

test("a picture pasted into the box goes to its on.onPasteFiles (media.js mediaPasted); a plain field's too, after every paint", () => {
  const add = { kind: "uploadFile", pick: "clipboard", path: "/v1/files" };
  const { p, input } = page({
    on: { onSubmit: { kind: "setState", path: "submitted", value: "$state.draft" }, onPasteFiles: add },
    more: [{ type: "TextField", bind: { value: "note" }, props: { placeholder: "Note" }, on: { onPasteFiles: { kind: "uploadFile", pick: "clipboard", path: "/v1/other" } } }],
  });
  p.run("globalThis.__pasted = []; globalThis.mediaPasted = function (e, a) { __pasted.push(a.path); e.preventDefault(); return Promise.resolve(true); }");
  const ev = (t) => ({ type: t, bubbles: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  const e1 = ev("paste");
  input().dispatchEvent(e1);
  assert.ok(e1.defaultPrevented);
  // A repaint keeps the @ field (it is moved, not rebuilt): its paste is not wired twice.
  p.run("repaint(__sc)");
  input().dispatchEvent(ev("paste"));
  const plain = p.view.querySelectorAll("input").find((el) => el.getAttribute("data-pf"));
  assert.ok(plain, "the plain field says it takes one");
  plain.dispatchEvent(ev("paste"));
  assert.deepStrictEqual(JSON.parse(p.run("JSON.stringify(__pasted)")), ["/v1/files", "/v1/files", "/v1/other"]);
});

test("a box with no on.onPasteFiles leaves a paste to itself", () => {
  const { p, input } = page();
  p.run("globalThis.__pasted = []; globalThis.mediaPasted = function (e, a) { __pasted.push(a); return Promise.resolve(true); }");
  const e = { type: "paste", bubbles: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  input().dispatchEvent(e);
  assert.strictEqual(e.defaultPrevented, false);
  assert.strictEqual(p.run("__pasted.length"), 0);
});
