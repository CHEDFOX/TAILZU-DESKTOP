// The phone's window (phone.html): the steps to a phone, then the phone: its picture, decoded and drawn as it comes, and every click,
// wheel, key and paste on it, sent to the main process (phone.js), which checks each one and passes it to the phone.
// Every word is a label (desktop.phone.*, through knobs.js), so the server words and translates it.
(function () {
  "use strict";
  const api = window.tailzuPhone, K = window.TailzuKnobs, V = window.TailzuPhoneView;
  const $ = (id) => document.getElementById(id);
  const t = (key, words, vars) => K.txt("desktop.phone." + key, words, vars);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const mac = /Mac/.test(navigator.platform);
  let state = null, typing = false;

  // ---- The steps to a phone --------------------------------------------------------------------------------------------------------

  const h1 = (s) => el("h1", "", s), p = (s, cls) => el("p", cls || "", s), h2 = (s) => el("h2", "", s);
  function button(label, name, value, cls) {
    const b = el("button", cls || "", label);
    b.type = "button";
    b.addEventListener("click", () => api.do(name, value));
    return b;
  }
  const acts = (...b) => { const e = el("div", "acts"); e.append(...b); return e; };
  const steps = (...s) => { const e = el("ol"); for (const x of s) e.appendChild(el("li", "", x)); return e; };

  /** The code as a picture, a square of the canvas for each of its own, with the white border a camera needs. */
  function qr(rows) {
    const c = el("canvas"), n = rows.length + 8, g = c.getContext("2d");
    c.id = "qr"; c.width = c.height = n;
    c.setAttribute("role", "img"); c.setAttribute("aria-label", t("qrLabel", "Code to scan with the phone"));
    g.fillStyle = "#fff"; g.fillRect(0, 0, n, n); g.fillStyle = "#000";
    rows.forEach((r, y) => r.forEach((dark, x) => { if (dark) g.fillRect(x + 4, y + 4, 1, 1); }));
    return c;
  }
  function codeForm() {
    const f = el("form"), field = (name, words, hint, most) => {
      const l = el("label", "", words), i = el("input");
      i.name = name; i.placeholder = hint; i.maxLength = most; i.autocomplete = "off"; i.spellcheck = false;
      l.appendChild(i); f.appendChild(l);
    };
    field("address", t("codeAddress", "IP address and port"), "192.168.1.20:37099", 21);
    field("code", t("codeCode", "Wi-Fi pairing code"), "123456", 7);
    const b = el("button", "main", t("codeGo", "Connect"));
    b.type = "submit"; f.appendChild(acts(b));
    f.addEventListener("submit", (e) => { e.preventDefault(); api.do("pairCode", { address: f.address.value, code: f.code.value }); });
    return f;
  }

  const WIFI_BAD = {
    failed: () => t("wifiFailed", "That did not connect. Check that the phone and this computer are on the same Wi-Fi, then try again."),
    bad_address: () => t("wifiAddress", "The address looks like 192.168.1.20:37099. It is on the phone, under the code."),
    bad_code: () => t("wifiCode", "The code is six digits."),
    bad_refused: () => t("wifiRefused", "The phone did not take that code. It changes each time: read it again and retry."),
  };
  function wifi(out) {
    out.push(h2(t("wifiHead", "Without a cable")));
    const bad = WIFI_BAD[state.pairing];
    if (typing) {
      out.push(p(t("codeHow", "On the phone, in Wireless debugging, tap “Pair device with pairing code” and type what it shows.")));
      if (bad) out.push(p(bad(), "bad"));
      if (state.pairing === "asking" || state.pairing === "paired") out.push(p(t("wifiJoining", "Connecting to the phone…")));
      else out.push(codeForm());
      return;
    }
    if (state.qr) {
      out.push(p(t("qrHow", "On the phone, open Settings, Developer options, Wireless debugging, then “Pair device with QR code”, and point it here.")), qr(state.qr));
      const other = el("button", "link", t("codeInstead", "Type a code instead"));
      other.type = "button";
      other.addEventListener("click", () => { typing = true; api.do("pairStop"); });
      out.push(acts(other));
      return;
    }
    if (bad) out.push(p(bad(), "bad"));
    if (state.pairing === "paired" || state.pairing === "code") { out.push(p(state.pairing === "paired" ? t("wifiJoining", "Connecting to the phone…") : t("qrMaking", "Making the code…"))); return; }
    out.push(p(t("wifiNeeds", "For Android 11 or later, on the same Wi-Fi as this computer.")), acts(button(t("wifiGo", "Show a code to scan"), "pair")));
  }

  const FAILED = {
    gone: () => t("failedGone", "The phone went away. Check the cable or the Wi-Fi."),
    start: () => t("failedStart", "The phone would not open here. Unlock it, then try again."),
    permissions: () => t("failedPermissions", "This computer is not allowed to use the phone over USB. On Linux, that takes a udev rule for the phone (the package “android-sdk-platform-tools-common” has them)."),
  };
  const PAGES = {
    none: () => (state.android === "copy"
      ? [h1(t("copyHead", "Android phones work in the copy from x0bot.com")), p(t("copyText", "Apple does not let an app from the Mac App Store start the tool that reaches an Android phone."))]
      : [h1(t("computerHead", "This computer cannot reach an Android phone")), p(t("computerText", "Google does not make its connecting tool for this kind of processor."))]),
    tool: () => [
      h1(t("toolHead", "Use your Android phone from here")),
      p(t("toolText", "See its screen in this window, and use it with this mouse and keyboard. Nothing is installed on the phone.")),
      p(t("toolNeeds", "It connects through Google’s own tool, a {mb} MB download from Google, once.", { mb: state.mb })),
      ...(state.why === "download" ? [p(t("toolFailed", "The download did not finish. Check the internet, then try again."), "bad")] : []),
      acts(button(t("toolGo", "Download and continue"), "get", null, "main"), button(t("toolTerms", "Google’s terms"), "terms", null, "link")),
    ],
    getting: () => {
      const bar = el("div", "bar"), fill = el("i");
      bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-valuenow", String(Math.round(state.progress * 100)));
      fill.style.width = Math.round(state.progress * 100) + "%"; bar.appendChild(fill);
      return [h1(t("gettingHead", "Downloading Google’s tool")), bar];
    },
    wait: () => {
      const out = [h1(t("waitHead", "Connect your Android phone")), h2(t("cableHead", "With a cable")), steps(
        t("step1", "On the phone, open Settings, About phone, and tap “Build number” seven times."),
        t("step2", "Open Settings, System, Developer options, and turn on “USB debugging”."),
        t("step3", "Plug the phone into this computer."),
        t("step4", "On the phone, press Allow."))];
      wifi(out);
      return out;
    },
    allow: () => [h1(t("allowHead", "Look at your phone")), p(t("allowText", "It asks whether to allow this computer. Unlock it and press Allow.")), p(t("allowNone", "Nothing there? Unplug the cable and plug it in again."))],
    pick: () => {
      const list = el("div", "phones");
      for (const x of state.phones) {
        const b = button("", "open", x.serial);
        b.append(document.createTextNode(x.name), el("span", "", x.wifi ? t("overWifi", "Wi-Fi") : t("overCable", "Cable")));
        list.appendChild(b);
      }
      return [h1(state.phones.length > 1 ? t("pickHead", "Which phone?") : t("pickOne", "Your phone is connected")), list];
    },
    connecting: () => [h1(t("connecting", "Opening {phone}…", { phone: state.name }))],
    failed: () => [h1((FAILED[state.why] || FAILED.start)()), acts(button(t("retry", "Try again"), "retry", null, "main"))],
    iphone: () => {
      if (!state.iphone) {
        return [
          h1(t("iphoneHead", "Your iPhone opens in Apple’s iPhone Mirroring")),
          p(t("iphoneText", "It shows the iPhone in a window of its own, for this mouse and keyboard. Ask can work in it too: with it in front, say what you want done.")),
          ...(state.why === "iphone" ? [p(t("iphoneFailed", "iPhone Mirroring did not open. Open it from Applications."), "bad")] : []),
          acts(button(t("iphoneGo", "Open iPhone Mirroring"), "iphone", null, "main")),
          h2(t("iphoneNeedsHead", "What Apple asks for")),
          steps(
            t("iphoneNeeds1", "The iPhone has iOS 18 or later, and the same Apple Account as this Mac."),
            t("iphoneNeeds2", "It is nearby and locked, with Wi-Fi and Bluetooth on for both."),
            t("iphoneNeeds3", "The first time, you approve it on the iPhone.")),
          p(t("iphoneEu", "Apple does not offer it in the European Union.")),
        ];
      }
      return state.iphone === "system"
        ? [h1(t("iphoneSystemHead", "This Mac needs macOS 15 or later")), p(t("iphoneSystemText", "An iPhone opens on a Mac through Apple’s iPhone Mirroring, which came with macOS Sequoia."))]
        : [h1(t("iphoneMacHead", "An iPhone needs a Mac, for now")), p(t("iphoneMacText", "X0 works an iPhone through Apple’s iPhone Mirroring, which is only on a Mac. Android phones work on this computer."))];
    },
  };

  let drawn = "";
  function draw() {
    if (!state) return;
    const live = state.phase === "live" && state.tab === "android";
    $("live").hidden = !live; $("setup").hidden = live;
    document.title = t("title", "Your phone on this computer");
    for (const [id, tab, words] of [["tabAndroid", "android", t("tabAndroid", "Android")], ["tabIphone", "iphone", t("tabIphone", "iPhone")]]) {
      $(id).textContent = words; $(id).setAttribute("aria-selected", String(state.tab === tab));
    }
    if (live) {
      for (const [id, words] of [["back", t("back", "Back")], ["home", t("home", "Home")], ["recents", t("recents", "Recent apps")],
        ["dark", t("dark", "Phone’s own screen off")], ["leave", t("leave", "Disconnect")]]) { $(id).title = words; $(id).setAttribute("aria-label", words); }
      $("dark").setAttribute("aria-pressed", String(state.dark));
      $("sink").setAttribute("aria-label", t("sink", "Type on the phone"));
      $("screen").setAttribute("aria-label", t("screen", "The phone’s screen"));
      $("note").hidden = !state.refused;
      $("note").textContent = state.refused ? t("refused", "The phone shows its screen but does not let this computer touch it. In its Developer options, turn on “USB debugging (Security settings)” too, then disconnect and open it again.") : "";
      lay();
      if (!drawn.startsWith("live")) $("sink").focus();
      drawn = "live";
      return;
    }
    if (state.phase !== "wait") typing = false;
    const page = state.tab === "iphone" ? "iphone" : state.phase;
    // Drawn again only when something in it changed: a list told again must not take the cursor out of a box being typed in.
    const now = JSON.stringify([page, typing, state.phones, state.progress, state.pairing, !!state.qr, state.why, state.name, state.android, state.iphone, words]);
    if (now === drawn) return;
    drawn = now;
    const had = document.activeElement && document.activeElement.name;
    $("card").replaceChildren(...(PAGES[page] || PAGES.wait)());
    if (had) { const i = $("card").querySelector(`[name="${had}"]`); if (i) i.focus(); }
  }

  // ---- The picture -----------------------------------------------------------------------------------------------------------------

  const canvas = $("screen"), stage = $("stage"), sink = $("sink"), pen = canvas.getContext("2d", { alpha: false });
  let size = null, box = null, decoder = null, codec = "", head = null, started = false, next = null, asked = false;

  function lay() {
    if (!size) return;
    const r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return;
    box = V.fit({ width: r.width, height: r.height }, size);
    Object.assign(canvas.style, { left: box.x + "px", top: box.y + "px", width: box.width + "px", height: box.height + "px" });
  }
  function show(frame) {
    // Only the newest is drawn: two that came within one frame of this screen are one.
    if (next) next.close(); else requestAnimationFrame(paint);
    next = frame;
  }
  function paint() {
    const f = next;
    next = null;
    if (!f) return;
    if (canvas.width !== f.displayWidth || canvas.height !== f.displayHeight) { canvas.width = f.displayWidth; canvas.height = f.displayHeight; }
    pen.drawImage(f, 0, 0);
    f.close();
  }
  function open() {
    if (decoder && decoder.state !== "closed") decoder.close();
    started = false;
    decoder = new VideoDecoder({
      output: show,
      // A damaged piece: the picture is asked for again from the start, whole.
      error: (e) => { console.warn("[phone] " + e.message); started = false; decoder = null; if (!asked) { asked = true; setTimeout(() => { asked = false; api.input({ kind: "fresh" }); }, 500); } },
    });
    decoder.configure({ codec, optimizeForLatency: true });
  }
  api.onSize((v) => { size = v; lay(); });
  api.onConfig((c) => { head = c.data; codec = c.codec || codec; if (codec) try { open(); } catch (e) { console.warn("[phone] " + e.message); decoder = null; } });
  api.onFrame((f) => {
    if (!decoder && codec && f.key) try { open(); } catch { return; }
    if (!decoder || (!started && !f.key)) return;
    let data = f.data;
    // The stream's settings go before each whole frame, which is where a decoder can begin.
    if (f.key && head) { data = new Uint8Array(head.length + f.data.length); data.set(head); data.set(f.data, head.length); }
    started = true;
    try { decoder.decode(new EncodedVideoChunk({ type: f.key ? "key" : "delta", timestamp: f.at, data })); } catch (e) { console.warn("[phone] " + e.message); started = false; }
  });

  // ---- The hands -------------------------------------------------------------------------------------------------------------------

  const at = (e) => { const r = stage.getBoundingClientRect(); return V.place({ x: e.clientX - r.left, y: e.clientY - r.top }, box, size); };
  let down = null;   // { id, pinch } while a finger is on it
  function finger(kind, q) {
    const say = (place, second) => api.input({ kind, x: place.x, y: place.y, width: size.width, height: size.height, second });
    say(q, false);
    if (down && down.pinch) say(V.across(q, size), true);
  }
  stage.addEventListener("pointerdown", (e) => {
    if (!size || !box || e.target === $("note")) return;
    e.preventDefault(); sink.focus();
    const q = at(e);
    if (!q.inside || down) return;
    if (e.button === 2) { api.input({ kind: "key", key: "back" }); return; }
    if (e.button === 1) { api.input({ kind: "key", key: "home" }); return; }
    if (e.button !== 0) return;
    stage.setPointerCapture(e.pointerId);
    down = { id: e.pointerId, last: q, pinch: mac ? e.metaKey : e.ctrlKey };
    finger("down", q);
  });
  stage.addEventListener("pointermove", (e) => { if (down && e.pointerId === down.id) { down.last = at(e); finger("move", down.last); } });
  /** Let go wherever it is: a finger left down would hold the phone. */
  const lift = (e) => { if (!down || (e && e.pointerId !== undefined && e.pointerId !== down.id)) return; if (e && e.type === "pointerup") down.last = at(e); finger("up", down.last); down = null; };
  for (const n of ["pointerup", "pointercancel", "lostpointercapture"]) stage.addEventListener(n, lift);
  window.addEventListener("blur", () => lift());
  stage.addEventListener("contextmenu", (e) => e.preventDefault());
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (!size || !box || e.ctrlKey) return;
    const q = at(e), n = V.notches(e);
    if (q.inside && (n.dx || n.dy)) api.input({ kind: "scroll", x: q.x, y: q.y, width: size.width, height: size.height, dx: n.dx, dy: n.dy });
  }, { passive: false });

  // Special keys go as keys; everything else is let into the hidden box and taken out of it as text.
  sink.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const k = V.keyOf(e, mac);
    if (!k || k === "own") return;
    e.preventDefault();
    if (k.copy || k.cut) api.input({ kind: "copy", cut: !!k.cut });
    else api.input({ kind: "key", key: k.key, meta: k.meta });
  });
  const take = () => { const v = sink.value; sink.value = ""; if (v) api.input({ kind: "text", text: v }); };
  sink.addEventListener("input", (e) => { if (!e.isComposing) take(); });
  sink.addEventListener("compositionend", take);
  sink.addEventListener("paste", (e) => { e.preventDefault(); const text = e.clipboardData.getData("text/plain"); if (text) api.input({ kind: "paste", text }); });
  // Brought back to the front, or a button here pressed: the keyboard is the phone's again.
  window.addEventListener("focus", () => { if (!$("live").hidden) sink.focus(); });

  for (const key of ["back", "home", "recents"]) $(key).addEventListener("click", () => { api.input({ kind: "key", key }); sink.focus(); });
  $("dark").addEventListener("click", () => { api.input({ kind: "dark", on: !state.dark }); sink.focus(); });
  $("leave").addEventListener("click", () => api.do("leave"));
  $("tabAndroid").addEventListener("click", () => api.do("tab", "android"));
  $("tabIphone").addEventListener("click", () => api.do("tab", "iphone"));
  new ResizeObserver(lay).observe(stage);

  let words = 0;
  api.onState((s) => { const was = state && state.phase; state = s; if (was === "live" && s.phase !== "live") { size = box = null; codec = ""; head = null; down = null; if (decoder && decoder.state !== "closed") decoder.close(); decoder = null; } draw(); });
  api.onKnobs((k) => { K.setKnobs(k); words++; draw(); });
  api.ready();
})();
