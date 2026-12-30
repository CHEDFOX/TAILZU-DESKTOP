// The TV's window (tv.html): the steps to a TV, then its remote. Every press goes to the main process (tv.js), which checks it and tells
// the TV. The keyboard works it too: arrows, Enter, Backspace or Esc for back, space to play or pause, + and - for the sound, M to mute.
// Every word is a label (desktop.tv.*, through knobs.js), so the server words and translates it.
(function () {
  "use strict";
  const api = window.tailzuTv, K = window.TailzuKnobs;
  const $ = (id) => document.getElementById(id);
  const t = (key, words, vars) => K.txt("desktop.tv." + key, words, vars);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  let state = null, byHand = false, address = "", drawn = "";

  const h1 = (s) => el("h1", "", s), p = (s, cls) => el("p", cls || "", s), h2 = (s) => el("h2", "", s);
  function button(label, does, cls) { const b = el("button", cls || "", label); b.type = "button"; b.addEventListener("click", does); return b; }
  const acts = (...b) => { const e = el("div", "acts"); e.append(...b); return e; };
  const steps = (...s) => { const e = el("ol"); for (const x of s) e.appendChild(el("li", "", x)); return e; };
  const KIND = { google: () => t("kindGoogle", "Google TV"), samsung: () => t("kindSamsung", "Samsung"), lg: () => t("kindLg", "LG") };

  function tvs(rows) {
    const e = el("div", "tvs");
    for (const r of rows) { const b = button("", () => api.do("choose", r.id)); b.append(el("b", "", r.name || KIND[r.kind]()), el("span", "", KIND[r.kind]())); b.firstChild.style.fontWeight = 500; e.appendChild(b); }
    return e;
  }
  function addressForm() {
    const f = el("form"), i = el("input", "mono");
    i.placeholder = "192.168.1.20"; i.maxLength = 15; i.autocomplete = "off"; i.spellcheck = false; i.value = address; i.id = "address"; i.setAttribute("aria-label", t("addressLabel", "The TV’s IP address"));
    i.addEventListener("input", () => { address = i.value; });
    const b = el("button", "main", state.checking ? t("addressChecking", "Looking…") : t("addressGo", "Connect"));
    b.type = "submit"; b.disabled = state.checking;
    f.append(i, acts(b));
    f.addEventListener("submit", (e) => { e.preventDefault(); api.do("address", i.value); });
    return f;
  }
  function list(out) {
    const known = state.tvs.filter((x) => x.known), others = state.tvs.filter((x) => !x.known);
    out.push(h1(t("head", "Your TV")));
    if (known.length) out.push(tvs(known));
    if (others.length) { if (known.length) out.push(h2(t("others", "Others on this network"))); out.push(tvs(others)); }
    if (state.looking) out.push(p(state.tvs.length ? t("lookingMore", "Looking for more…") : t("looking", "Looking for TVs on this network…")));
    if (!state.tvs.length) out.push(steps(t("step1", "Turn the TV on."), t("step2", "Check that it is on the same Wi-Fi as this computer.")), p(t("which", "X0 works Google TV and Android TV, Samsung and LG.")));
    if (byHand) {
      out.push(h2(t("addressHead", "By its address")), p(t("addressHow", "It is in the TV’s network settings.")));
      if (state.bad === "address") out.push(p(t("addressBad", "An address looks like 192.168.1.20."), "bad"));
      if (state.bad === "nothing") out.push(p(t("addressNothing", "No TV X0 can work answered there."), "bad"));
      out.push(addressForm());
    } else out.push(button(t("byHand", "It isn’t here"), () => { byHand = true; draw(true); }, "link"));
  }
  function code(out) {
    out.push(h1(t("codeHead", "Type the code on the TV")), p(t("codeText", "{tv} is showing six letters and numbers.", { tv: state.tv.name })));
    const f = el("form"), i = el("input", "mono");
    i.id = "code"; i.maxLength = 6; i.autocomplete = "off"; i.spellcheck = false; i.setAttribute("aria-label", t("codeLabel", "The code on the TV"));
    const go = () => { if (i.value.trim().length === 6) api.do("code", i.value); };
    i.addEventListener("input", go);
    f.addEventListener("submit", (e) => { e.preventDefault(); go(); });
    if (state.bad) f.appendChild(p(state.bad === "short" ? t("codeShort", "The code has only the numbers 0 to 9 and the letters A to F.") : t("codeWrong", "That is not the code. Read it again."), "bad"));
    f.appendChild(i);
    out.push(f, acts(button(t("cancel", "Cancel"), () => api.do("list"))));
  }
  const WHY = {
    away: () => [t("awayHead", "{tv} isn’t answering", { tv: state.tv.name }), t("awayText", "Turn it on and check that it is on the same Wi-Fi as this computer.")],
    off: () => [t("offHead", "{tv} won’t wake up", { tv: state.tv.name }), t("offText", "Some TVs can’t be turned on over Wi-Fi. Use its own remote this once.")],
    refused: () => [t("refusedHead", "The TV didn’t let X0 in"), t("refusedText", "Try again and choose Allow on the TV. If it never asks, look for X0 Bot in its list of allowed devices.")],
    unpaired: () => [t("unpairedHead", "The TV has forgotten this computer"), t("unpairedText", "Connect again, and it will show a new code.")],
    changed: () => [t("unpairedHead", "The TV has forgotten this computer"), t("unpairedText", "Connect again, and it will show a new code.")],
  };
  function failed(out) {
    const [head, text] = (WHY[state.why] || WHY.away)();
    out.push(h1(head), p(text));
    out.push(acts(button(state.why === "away" || state.why === "off" ? t("retry", "Try again") : t("connect", "Connect"), () => api.do("again"), "main"),
      ...(state.why === "away" ? [button(t("wake", "Turn it on"), () => api.do("power"))] : [])));
    out.push(acts(button(t("otherTv", "Another TV"), () => api.do("list"), "link"), button(t("forget", "Forget this TV"), () => api.do("forget"), "link")));
  }

  function draw(force) {
    if (!state) return;
    const live = state.phase === "remote";
    $("setup").hidden = live; $("remote").hidden = !live;
    if (live) { drawn = ""; return remote(); }
    // A TV more, found while an address or the code is being typed, must not take the letters from under them.
    const now = JSON.stringify([state.phase, state.need, state.why, state.tv, state.bad, state.checking, state.tvs, state.looking, byHand]);
    if (now === drawn && !force) return;
    const wasIn = document.activeElement && document.activeElement.id;
    drawn = now;
    const out = [];
    if (state.phase === "pair" && state.need === "code") code(out);
    else if (state.phase === "pair") out.push(h1(t("allowHead", "Choose Allow on the TV")), p(t("allowText", "{tv} is asking about X0 Bot. Use its remote this once.", { tv: state.tv.name })), acts(button(t("cancel", "Cancel"), () => api.do("list"))));
    else if (state.phase === "connecting") out.push(h1(t("connecting", "Connecting to {tv}…", { tv: state.tv.name })), acts(button(t("cancel", "Cancel"), () => api.do("list"))));
    else if (state.phase === "failed") failed(out);
    else list(out);
    $("card").replaceChildren(...out);
    const to = $("code") || (wasIn === "address" && $("address"));
    if (to) { to.focus(); if (to.id === "address") to.setSelectionRange(address.length, address.length); }
  }

  // ---- The remote ------------------------------------------------------------------------------------------------------------------

  const KEYS = ["up", "down", "left", "right", "ok", "back", "home", "rewind", "playpause", "forward", "volumeup", "volumedown", "mute"];
  const NAMES = {
    up: () => t("up", "Up"), down: () => t("down", "Down"), left: () => t("left", "Left"), right: () => t("right", "Right"), ok: () => t("ok", "OK"), back: () => t("back", "Back"), home: () => t("home", "Home"),
    rewind: () => t("rewind", "Rewind"), playpause: () => t("playpause", "Play or pause"), forward: () => t("forward", "Fast forward"), volumeup: () => t("volumeup", "Louder"), volumedown: () => t("volumedown", "Quieter"), mute: () => t("mute", "Mute"),
  };
  let shownApps = "", clearing = null;
  function say(words) { $("say").textContent = words; clearTimeout(clearing); clearing = setTimeout(() => { $("say").textContent = ""; }, 4000); }
  function remote() {
    const name = $("name");
    name.children[0].textContent = state.tv.name;
    name.children[1].textContent = state.on === false ? t("isOff", "Off") : t("change", "Change TV");
    name.title = t("change", "Change TV");
    $("power").setAttribute("aria-label", state.on === false ? t("turnOn", "Turn on") : t("turnOff", "Turn off")); $("power").title = $("power").getAttribute("aria-label");
    for (const k of KEYS) { const b = $(k); if (k === "ok") b.textContent = NAMES.ok(); b.setAttribute("aria-label", NAMES[k]()); if (k !== "ok") b.title = NAMES[k](); }
    $("mute").setAttribute("aria-pressed", String(!!state.muted));
    $("level").textContent = state.muted ? t("muted", "Muted") : state.volume === null || state.volume === undefined ? t("volume", "Volume") : t("volumeAt", "Volume {n}", { n: state.volume });
    $("text").placeholder = state.typing ? t("textNow", "Type here for the TV") : t("text", "Type on the TV, then Enter");
    const apps = K.list("desktop.tv.shown", ["YouTube", "Netflix", "Prime Video", "JioHotstar"]).filter((a) => typeof a === "string").slice(0, 8), key = apps.join("|");
    if (key !== shownApps) { shownApps = key; $("apps").replaceChildren(...apps.map((a) => button(a, () => api.do("open", a)))); }
  }
  // Held, the button goes on: the arrows and the sound again and again, as on a remote; OK is one long press.
  for (const k of KEYS) {
    let again = null, held = false;
    const b = $(k), stop = () => { clearTimeout(again); clearInterval(again); again = null; };
    b.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      held = false; b.setPointerCapture(e.pointerId);
      if (k === "ok") { again = setTimeout(() => { held = true; api.do("press", { key: k, long: true }); }, 500); return; }
      api.do("press", { key: k }); held = true;
      if (/^(up|down|left|right|volumeup|volumedown)$/.test(k)) again = setTimeout(() => { again = setInterval(() => api.do("press", { key: k }), 130); }, 420);
    });
    b.addEventListener("pointerup", stop); b.addEventListener("pointercancel", stop); b.addEventListener("lostpointercapture", stop);
    // OK, and any of them by the keyboard or a screen reader (which press nothing down).
    b.addEventListener("click", () => { if (!held) api.do("press", { key: k }); held = false; });
  }
  // Clicked with the mouse, a button does not take the keyboard: Enter stays the TV's OK, and space its play, unless they tab to a button.
  $("remote").addEventListener("mousedown", (e) => { if (e.target.closest("button")) { e.preventDefault(); if (document.activeElement !== document.body) document.activeElement.blur(); } });
  $("name").addEventListener("click", () => { byHand = false; api.do("list"); });
  $("power").addEventListener("click", () => api.do("power"));
  $("text").addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") return void $("text").blur();
    if (e.key !== "Enter" || e.isComposing) return;
    const v = $("text").value;
    // Enter on what was typed sends it; Enter on nothing is the TV's own.
    if (v) { api.do("type", v); $("text").value = ""; } else api.do("press", { key: "enter" });
  });
  const BY_KEY = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "ok", Backspace: "back", Escape: "back", " ": "playpause", "+": "volumeup", "=": "volumeup", "-": "volumedown", m: "mute", M: "mute", h: "home", H: "home" };
  window.addEventListener("keydown", (e) => {
    if (!state || state.phase !== "remote" || e.ctrlKey || e.metaKey || e.altKey) return;
    // Enter and space on a button that has the keyboard are that button's.
    if ((e.key === "Enter" || e.key === " ") && document.activeElement && document.activeElement.tagName === "BUTTON" && document.activeElement.matches(":focus-visible")) return;
    const k = Object.hasOwn(BY_KEY, e.key) ? BY_KEY[e.key] : /^[0-9]$/.test(e.key) ? e.key : "";
    if (!k) return;
    e.preventDefault();
    api.do("press", { key: k });
  });

  api.onKnobs((k) => { K.setKnobs(k); draw(true); });
  api.onState((s) => { state = s; if (s.phase !== "list") byHand = false; draw(false); });
  api.onSaid((v) => { if (!v.ok) say(t("noApp", "This TV would not open {app}.", { app: v.app })); });
  api.ready();
})();
