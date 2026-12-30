// The backend: the capability handshake, authorised requests, the bootstrap
// and fetching a screen.

/** A media query's answer, false where the window cannot say. */
function prefers(q) {
  try { return window.matchMedia(q).matches; } catch { return false; }
}

function capabilities() {
  return {
    schemaVersion: SCHEMA_VERSION,
    // The build, from package.json by way of the main process — the page
    // cannot read the file. It used to say "desktop", which told the server
    // which surface this was and nothing about which release.
    appVersion: String((ENV && ENV.appVersion) || ""),
    // The catalog branches on this. Desktop is closest to iOS in what it can
    // draw and shares none of the Android keyboard's constraints, so it takes
    // the iOS tree rather than inventing a third the server has never seen.
    //
    // WIDTH IS A SEPARATE QUESTION, and it is answered by device.width below.
    // Saying "ios" was true about what this can draw and silent about how much
    // room it has, so the server laid a phone column down the middle of a
    // window. It reads the viewport now.
    platform: "ios",
    components: COMPONENTS.concat(ENV && ENV.selfUpdate ? [SELF_UPDATE] : [], ENV && ENV.notes ? [NOTES] : [],
      // The main process's own: the server's notices on this computer, and "add this" with what is on the screen. Declared here as
      // well as in its bootstrap, because this window's bootstrap is the one relayed to it (received, below).
      ENV && ENV.notices ? [NOTICES] : [], ENV && ENV.addThis ? [ADD_THIS] : [],
      ENV && ENV.systemAudioSettings ? [SYSTEM_AUDIO] : [], ENV && ENV.store ? ["DeskStore"] : [],
      // A Store copy whose main process can ask the Store from the update card (it says which version is waiting).
      ENV && ENV.store && typeof ENV.storeUpdate === "string" ? ["DeskStoreUpdate"] : [],
      ENV && ENV.askSetup ? [ASK_SETUP_CARD] : [], [CONNECTORS_CAN], micAskOn() ? [MIC_ASK] : [], camAskOn() ? [CAM_ASK] : [], axAskOn() ? [AX_STATE] : [], seeAskOn() ? [SEE_STATE] : [],
      // A live page (liveView.js, where this window can make a webview) and the outbox (outbox.js), loaded after this file.
      typeof liveViewOn === "function" && liveViewOn() ? ["LiveView"] : [], typeof outboxRun === "function" ? ["Outbox"] : [],
      // A real site signed in or read on this computer, its session kept by the account (siteView.js, siteViewMain.js): drawn, read
      // again while it says wait, and loaded from / saved to the server's session.
      typeof siteViewOn === "function" && siteViewOn() ? ["SiteView", "SiteViewWait", "SiteViewSession"] : [],
      // A type box marked `keep` keeps its words on this computer and on the account, for the person's other devices (draftKeep.js).
      typeof draftKeepNode === "function" ? ["DraftKeep"] : [],
      // What is on a message drawn INSIDE the type box, as on the phone (TAILZU-BACKEND ask.ts boxFiles): a Scroll that runs
      // sideways (scrollX.js), each picture bound to this window's own copy of it (media.js mediaLocalPic, nodes.js Image), its
      // cross over the corner, the file on its way, and files pasted or dropped on the box joining the row. Not `ScrollX`
      // itself: that would switch on sideways rows on screens nobody has looked at in the window.
      typeof scrollXNode === "function" && typeof mediaLocalPic === "function" ? ["BoxFiles"] : [],
      // The "/" field's own send key is the airplane, and it flies on a send (mention.js mfFly). Said so the server stops
      // drawing its airplane over the key, which it does for every window that still has the arrow there (TAILZU-BACKEND
      // ask.ts deskSendFace), and this window's flight shows.
      typeof mfFly === "function" ? ["SendPlane"] : [],
      // A key of the person's own for notes and for Ask (keyChoose.js, the action desktop.key): only with a main process that
      // binds one.
      typeof keyChoose === "function" && window.tailzuApp && typeof window.tailzuApp.setKey === "function" ? ["KeyChoice"] : [],
      // The bot on the screen listens, and the one key talks to him with X0 in front: only with a main process that records for him.
      VOICE_ON() ? ["VoiceLive", "DeskTalkTo"] : []),
    actions: ACTIONS.concat(typeof outboxRun === "function" ? ["outbox"] : []),
    // The version the Store has waiting for this Store copy, when the Store will not put it in by itself: the server
    // draws the update card for it (its button asks the Store). Absent when none is.
    ...(ENV && ENV.store && ENV.storeUpdate ? { storeUpdate: String(ENV.storeUpdate) } : {}),
    // The bots' catalog as this window really has it (sdui/bots.js): its version and format, whether it compiled,
    // and any scene that went wrong or was slowed. No person data.
    ...(typeof btLooksReport === "function" ? { looks: btLooksReport() } : {}),
    // THE BUILDING BLOCKS (sdui/v2/): `vocab: 2` says this build has the screen kernel, and `blocks` names only the
    // ones it really draws, less anything a kill switch turned off. A screen that needs one this window has not got
    // is served its frozen version, or the short "update" screen — never a quietly smaller version of itself.
    ...(typeof v2Handshake === "function" ? v2Handshake() : {}),
    templates: [],
    device: {
      // WHAT THIS IS, as opposed to what it can draw.
      //
      // `platform` above is a drawing question and answers "iOS". This is the
      // other one: there is no keyboard extension to add here, and what this
      // window has to ask the computer for is not what a phone asks for — it
      // gets its own step (the microphone and the camera through the system's
      // prompt, Accessibility and Screen Recording through its settings),
      // which the server serves on this form factor. The server used to answer
      // `onboarding_keyboard` and this file quietly threw the answer away —
      // the renderer overruling the creator. It tells the truth instead and
      // gets the right screen back.
      formFactor: "desktop",
      // Which desktop, from the main process — a window cannot tell on its
      // own, and the gate's buttons depend on it.
      os: (ENV && ENV.os) || "",
      osVersion: (ENV && ENV.osVersion) || "",
      width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio || 1,
      // What the OS is actually set to, not what this window would like.
      colorScheme: prefers("(prefers-color-scheme: light)") ? "light" : "dark",
      locale: navigator.language || "en-US",
      reduceMotion: prefers("(prefers-reduced-motion: reduce)"),
      rtl: false,
    },
  };
}

async function api(path, body, method) {
  // A path, never an address: "…x0bot.com" + ".evil.com/x" is another host,
  // and the account's token would go with it.
  if (typeof path !== "string" || path[0] !== "/") throw new Error("not an API path: " + path);
  // The token goes with it, renewed and the request sent again once if the server says 401 (auth.js authedFetch).
  const res = await authedFetch(ENV.baseUrl + path, {
    method: method || "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 429 && text.indexOf("quota_exceeded") !== -1) {
      const e = worded(K.txt("error.quota", "You've used this month's free words."), text); e.quota = true; throw e;
    }
    const e = worded(statusText(res.status), path + " → " + res.status);
    e.status = res.status;
    // A refusal the server explains ({ code, message }: "They're already invited.", "You asked already. Try again next week."),
    // kept so the screen's own failure can say it (actions.js puts it at state lastError). Never a 5xx's: those stay vague.
    if (res.status < 500) {
      let b = null;
      try { b = JSON.parse(text); } catch { b = null; }
      if (b && typeof b.message === "string" && b.message && b.message.length <= 300) e.server = { code: typeof b.code === "string" ? b.code : "", message: b.message };
    }
    throw e;
  }
  const ct = res.headers.get("content-type") || "";
  return ct.indexOf("application/json") !== -1 ? res.json() : res.text();
}

/** How many times this install has launched — counted by the main process,
 *  once per launch, so the window and the tray report the same number. */
const launchCount = () => Number(ENV && ENV.launchCount) || 1;

/**
 * EVERY BOOTSTRAP THIS WINDOW RECEIVES points the knobs at itself and goes on
 * to the main process — all of it, labels and flags, not only the tray's
 * `desktop.shell` block. The main process fetches its own as well; this only
 * ever makes its copy fresher.
 */
function received(boot) {
  if (boot && typeof boot === "object") {
    K.setKnobs(boot);
    try { window.tailzuApp.boot({ labels: boot.labels || {}, flags: boot.flags || {} }); } catch { /* tray only */ }
    // The faces the server supplies, beside the bundled ones (remoteFonts.js, loaded after this file).
    if (typeof deskLoadFonts === "function") deskLoadFonts(boot.fonts);
    // The bots' looks and moments: the server's catalog, when its version moved.
    btLooksSync(boot.flags && boot.flags["bots.looks"]);
    paintFirst();
  }
  return boot;
}

const bootstrap = () =>
  api("/v1/app/bootstrap", { capabilities: capabilities(), launchCount: launchCount() }).then(received);

/**
 * The same bootstrap, asked WITHOUT a credential.
 *
 * The gate is the one screen drawn before there is an account, so it was the
 * one screen whose words could not come from the server — leaving the sign-in
 * copy, and the theme it renders in, frozen in whatever installer you happen to
 * be running. The route takes auth as optional, so the window can simply ask as
 * a stranger and get back the theme and the chrome, with none of the user's
 * anything attached (there is no user to attach).
 *
 * Deliberately NOT sending the static fallback token. It resolves to a
 * synthetic account, and a launch that never signs in should not be billed a
 * bootstrap against somebody — even a somebody nobody is.
 */
async function bootstrapAnon() {
  const res = await fetch(ENV.baseUrl + "/v1/app/bootstrap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capabilities: capabilities(), launchCount: launchCount() }),
  });
  if (!res.ok) throw new Error("bootstrap → " + res.status);
  return received(await res.json());
}
const fetchScreen = (screenId, params) =>
  api("/v1/app/screen", {
    screenId, params, capabilities: capabilities(),
    tzOffsetMinutes: -new Date().getTimezoneOffset(),
  });
