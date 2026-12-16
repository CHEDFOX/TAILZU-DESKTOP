// THE MICROSOFT STORE COPY UPDATES ITSELF.
//
// The site's own build replaces itself (silentUpdate.js). A Store install cannot: its folder is the Store's, and the
// site's installer over it would leave two copies. So it was left to the Store, which in practice meant never for a
// tray app: the Store's own background updates wait for an app that is running to be closed, and this one is closed
// only by a restart. Every Store install stayed on the build it was installed with.
//
// Windows lets a Store app put its own updates in, silently (Windows.Services.Store.StoreContext, Windows 10 1803+),
// when the person has "Update apps automatically" on in the Store and is not on a metered network:
//
//   1. CHECK  GetAppAndOptionalStorePackageUpdatesAsync. When the server names a build newer than this one (the Store
//             certifies each a couple of hours after the site has it), then every `retryMinutes` until the Store has it,
//             and every `periodicHours` regardless. Microsoft allows one check every 30 minutes and ten a day: this keeps
//             under both, counted across restarts.
//   2. FETCH  TrySilentDownloadStorePackageUpdatesAsync: downloaded in the background, nothing installed.
//   3. WAIT   for a quiet moment, the silent updater's own (idle long enough, nothing of ours running), or the app
//             quitting.
//   4. PUT IN TrySilentDownloadAndInstallStorePackageUpdatesAsync. Installing closes the app; a small helper started
//             outside the package (so the install does not close it too) waits for the new version and opens the app
//             again, as the site's build comes back after its own update.
//
// WHEN THE STORE WILL NOT DO IT SILENTLY (its automatic updates are off, or the network is metered) the check still
// says an update is waiting and which version: that is `ready()`, and the window shows the update card for it (the
// server draws it, told by the window). Its button is `request()`: RequestDownloadAndInstallStorePackageUpdatesAsync,
// the Store's own small window over ours to confirm, download and install, and the same helper brings the app back.
// When the Store cannot be asked from here, main.js opens the Store on X0 Bot's page instead, at its Update button.
//
// The calls are made by TzStore.exe (native/TzStore.cs), shipped INSIDE the package. The Store answers only a process with
// the package's identity, and Windows gives it to a child process only when its program is in the package: Windows' own
// PowerShell, which made these calls before (the script below, still used where the helper is missing), has none, and
// every check was refused ("The process has no package identity", 0x80073D54). No Store copy updated itself until the
// helper. What it answers is JSON on one line, as the PowerShell's was; anything else, or nothing, is a failure, and every
// failure leaves the app as it is: nothing is installed, and the next attempt is the next check. What happens is
// written to store-update.log in the app's data folder, so a Store copy that does not update can say why.
//
// Nothing here touches Electron: main.js hands in the PowerShell runner, the clock, idle and busy, and the quit, so
// the whole flow is played in storeUpdate.test.js.

const DEFAULTS = Object.freeze({
  enabled: true,
  retryMinutes: 45,
  periodicHours: 6,
  maxChecksPerDay: 8,
  idleMinutes: 0,
  pollMs: 60_000,
});
/** Microsoft's own floor between two checks. */
const MIN_GAP_MS = 30 * 60_000;
const DAY_MS = 24 * 3_600_000;

/** -1, 0 or 1, by dotted number: "0.4.1350" is newer than "0.4.999". */
function compareVersions(a, b) {
  const pa = String(a || "").split("."), pb = String(b || "").split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = parseInt(pa[i] || "0", 10) || 0, y = parseInt(pb[i] || "0", 10) || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

// ---- the PowerShell ---------------------------------------------------------------------------------------------

/**
 * The script for one step: "check", "download", "install" or "request" (the card's: the Store's own window). Built here and run with -EncodedCommand, as the UI
 * Automation helper is (uiaDriver.js): command text is not subject to an execution policy that refuses unsigned
 * scripts. Only numbers and fixed words are put into it.
 */
function scriptFor(action, o = {}) {
  if (!["check", "download", "install", "request"].includes(action)) throw new Error("no such step: " + action);
  const int = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);
  const word = (v) => String(v || "").replace(/[^A-Za-z0-9 ._-]/g, "").slice(0, 64);
  return `$Action = '${action}'
$Hwnd = [long]${int(o.hwnd)}
$TimeoutMs = ${Math.max(10_000, int(o.timeoutMs) || 600_000)}
$AppPid = ${int(o.appPid)}
$AppId = '${word(o.appId) || "Tailzu"}'
$ExeName = '${word(o.exeName)}'
$Relaunch = $${o.relaunch ? "true" : "false"}
${PS_BODY}`;
}

const PS_BODY = String.raw`
$ErrorActionPreference = 'Stop'
$out = [ordered]@{ ok = $false; action = $Action }
function Set-Failure($e) {
  while ($e.InnerException) { $e = $e.InnerException }
  $out.error = [string]$e.Message
  $out.hresult = ('0x{0:X8}' -f $e.HResult)
}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Services.Store.StoreContext, Windows.Services.Store, ContentType = WindowsRuntime]
  $null = [Windows.Services.Store.StorePackageUpdate, Windows.Services.Store, ContentType = WindowsRuntime]
  $null = [Windows.Services.Store.StorePackageUpdateResult, Windows.Services.Store, ContentType = WindowsRuntime]
  $null = [Windows.Services.Store.StorePackageUpdateStatus, Windows.Services.Store, ContentType = WindowsRuntime]
  $null = [Windows.ApplicationModel.Package, Windows.ApplicationModel, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 }
  $asOp = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -match '^IAsyncOperation.1$' } | Select-Object -First 1
  $asProg = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -match '^IAsyncOperationWithProgress.2$' } | Select-Object -First 1
  # Whether the bridge to Windows' async calls was found: without it nothing below can wait for the Store.
  $out.bridge = [bool]($asOp -and $asProg)
  function Wait-Op($op, [Type]$result) {
    $t = $asOp.MakeGenericMethod($result).Invoke($null, @($op))
    if (-not $t.Wait($TimeoutMs)) { throw 'timed out' }
    return $t.Result
  }
  function Wait-Progress($op, [Type]$result, [Type]$progress) {
    $t = $asProg.MakeGenericMethod($result, $progress).Invoke($null, @($op))
    if (-not $t.Wait($TimeoutMs)) { throw 'timed out' }
    return $t.Result
  }

  $id = [Windows.ApplicationModel.Package]::Current.Id
  $out.family = [string]$id.FamilyName
  $out.version = '{0}.{1}.{2}.{3}' -f $id.Version.Major, $id.Version.Minor, $id.Version.Build, $id.Version.Revision

  $ctx = [Windows.Services.Store.StoreContext]::GetDefault()
  # A desktop app tells the Store which window owns anything it shows (IInitializeWithWindow). The silent calls show
  # nothing, but the check refuses without an owner in some packaged desktop apps (0x80070578).
  if ($Hwnd -ne 0) {
    try {
      $src = @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("3E68D4BD-7135-4D10-8018-9FB6D9F33FA1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ITzInitializeWithWindow { void Initialize(IntPtr hwnd); }
public static class TzStoreWindow { public static void Init(object o, long h) { ((ITzInitializeWithWindow)o).Initialize(new IntPtr(h)); } }
'@
      Add-Type -Language CSharp -TypeDefinition $src
      [TzStoreWindow]::Init($ctx, $Hwnd)
    } catch { $out.window = [string]$_.Exception.Message }
  }

  $listType = [System.Collections.Generic.IReadOnlyList[Windows.Services.Store.StorePackageUpdate]]
  $updates = Wait-Op ($ctx.GetAppAndOptionalStorePackageUpdatesAsync()) $listType
  $out.updates = @($updates).Count
  $out.canSilent = [bool]$ctx.CanSilentlyDownloadStorePackageUpdates
  # The version waiting, as the app's own three numbers (the package's fourth is always 0): the card names it.
  if ($out.updates -gt 0) {
    try { $nv = @($updates)[0].Package.Id.Version; $out.next = '{0}.{1}.{2}' -f $nv.Major, $nv.Minor, $nv.Build } catch { }
  }

  # Outside the package (started by WMI, not by this process), so installing does not close it too: it waits for the
  # app to go, then for the new version, and opens the app again unless something already has.
  function Start-Relauncher {
    if (-not $Relaunch -or $AppPid -le 0) { return }
    $helper = @'
$deadline = (Get-Date).AddMinutes(25)
while ((Get-Process -Id __PID__ -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
if (Get-Process -Id __PID__ -ErrorAction SilentlyContinue) { exit }
$until = (Get-Date).AddMinutes(10)
do {
  Start-Sleep -Seconds 3
  $p = Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq '__FAMILY__' } | Select-Object -First 1
} while ((-not $p -or [string]$p.Version -eq '__VERSION__' -or [string]$p.Status -ne 'Ok') -and (Get-Date) -lt $until)
Start-Sleep -Seconds 2
if ('__EXE__' -and (Get-Process -Name '__EXE__' -ErrorAction SilentlyContinue)) { exit }
Start-Process 'shell:AppsFolder\__FAMILY__!__APP__'
'@
    $helper = $helper.Replace('__PID__', [string]$AppPid).Replace('__FAMILY__', $out.family).Replace('__VERSION__', $out.version).Replace('__EXE__', $ExeName).Replace('__APP__', $AppId)
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($helper))
    $si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
      CommandLine = 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ' + $enc
      ProcessStartupInformation = $si
    }
    $out.helper = [int]$made.ReturnValue
  }

  if ($Action -eq 'check' -or $out.updates -eq 0) {
    $out.ok = $true
  } elseif ($Action -eq 'request') {
    # The card's button: the Store's own window, over ours, asks to confirm, downloads and installs. It needs ours as
    # its owner; without one it is not tried, and main.js opens the Store's page instead.
    if ($Hwnd -eq 0 -or $out.window) { throw 'no window of ours to show the Store over' }
    Start-Relauncher
    $r = Wait-Progress ($ctx.RequestDownloadAndInstallStorePackageUpdatesAsync($updates)) ([Windows.Services.Store.StorePackageUpdateResult]) ([Windows.Services.Store.StorePackageUpdateStatus])
    $out.state = [string]$r.OverallState
    $out.ok = $true
  } elseif (-not $out.canSilent) {
    $out.ok = $true
    $out.state = 'NotAllowed'
  } elseif ($Action -eq 'download') {
    $r = Wait-Progress ($ctx.TrySilentDownloadStorePackageUpdatesAsync($updates)) ([Windows.Services.Store.StorePackageUpdateResult]) ([Windows.Services.Store.StorePackageUpdateStatus])
    $out.state = [string]$r.OverallState
    $out.ok = $true
  } elseif ($Action -eq 'install') {
    Start-Relauncher
    $r = Wait-Progress ($ctx.TrySilentDownloadAndInstallStorePackageUpdatesAsync($updates)) ([Windows.Services.Store.StorePackageUpdateResult]) ([Windows.Services.Store.StorePackageUpdateStatus])
    $out.state = [string]$r.OverallState
    $out.ok = $true
  }
} catch { Set-Failure $_.Exception }
[Console]::Out.WriteLine(($out | ConvertTo-Json -Compress))
`;

/** The last line of the helper's output that is a JSON object, or null. */
function readAnswer(stdout) {
  const lines = String(stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try { const j = JSON.parse(lines[i]); if (j && typeof j === "object") return j; } catch { /* not this one */ }
  }
  return null;
}

// ---- the flow ---------------------------------------------------------------------------------------------------

/**
 * @param {object} o
 * @param {() => boolean} o.isStore          this is the Store's copy (process.windowsStore)
 * @param {() => string} o.version           this build's version
 * @param {(action: string, opts: object) => Promise<object|null>} o.run   one PowerShell step; its JSON answer or null
 * @param {() => object} o.settings          the knobs (DEFAULTS' keys), read every time
 * @param {() => number} o.idleSeconds       since the last key or mouse movement
 * @param {() => Promise<string>|string} o.busy   "" when nothing of ours is running
 * @param {() => object} o.loadState / @param {(s: object) => void} o.saveState   what survives a restart
 * @param {(o: {relaunch: boolean}) => void} o.restart   the app quits (and comes back with relaunch) after an install
 *                                                       that finished with the app still running
 * @param {(version: string) => void} [o.notAllowed]  an update is there but the Store will not let it in silently
 * @param {(version: string) => void} [o.onReady]     the version waiting for the card changed ("" when none is)
 * @param {(line: string) => void} [o.log]
 * @param {() => number} [o.now] / [o.later] / [o.cancel]   clock and timers, for the tests
 */
function createStoreUpdate(o) {
  const now = o.now || Date.now;
  const later = o.later || ((f, ms) => { const t = setTimeout(f, ms); if (t && t.unref) t.unref(); return t; });
  const cancel = o.cancel || clearTimeout;
  const log = (line) => { try { if (o.log) o.log(line); } catch { /* the log is no reason to stop */ } };
  const settings = () => Object.assign({}, DEFAULTS, (() => { try { return o.settings() || {}; } catch { return {}; } })());

  let st = { checks: [], wanted: "", staged: false, toldNotAllowed: "", ready: "" };
  try { st = Object.assign(st, o.loadState() || {}); } catch { /* fresh */ }
  if (!Array.isArray(st.checks)) st.checks = [];
  const save = () => { try { o.saveState(st); } catch { /* kept in memory */ } };
  // A card's version this build already is (or is past): it was put in, by the card, the Store or a reinstall.
  if (st.ready && compareVersions(o.version(), st.ready) >= 0) { st.ready = ""; save(); }

  /** The version the card offers: there, but the Store will not put it in by itself. "" when none is. */
  function setReady(v) {
    const next = v && compareVersions(o.version(), v) < 0 ? String(v) : "";
    if (next === (st.ready || "")) return;
    st.ready = next;
    save();
    log(next ? `the card offers ${next}` : "the card is gone");
    try { if (o.onReady) o.onReady(next); } catch { /* best effort */ }
  }

  let timer = null, busyStep = false, installing = false;

  const on = () => { try { return o.isStore() && settings().enabled !== false; } catch { return false; } };

  /** When the next check may be made: Microsoft's 30 minutes after the last, and under the day's cap. */
  function nextAllowed(t) {
    const s = settings();
    st.checks = st.checks.filter((x) => typeof x === "number" && t - x < DAY_MS).sort((a, b) => a - b);
    const last = st.checks[st.checks.length - 1] || 0;
    let at = Math.max(t, last + MIN_GAP_MS);
    const cap = Math.max(1, Math.min(10, s.maxChecksPerDay));
    if (st.checks.length >= cap) at = Math.max(at, st.checks[st.checks.length - cap] + DAY_MS);
    return at;
  }

  function schedule(ms) {
    if (timer) cancel(timer);
    timer = later(() => { timer = null; void step(); }, Math.max(1000, ms));
  }

  /** The next thing to do, whatever state this is in. */
  async function step() {
    if (!on() || busyStep || installing) return;
    const s = settings();
    if (st.staged) {
      if (await quiet(s.idleMinutes * 60)) return install(true);
      return schedule(s.pollMs);
    }
    const t = now();
    const at = nextAllowed(t);
    if (at > t) return schedule(at - t);
    busyStep = true;
    st.checks.push(t);
    save();
    let r = null;
    try { r = await o.run("download", {}); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    busyStep = false;
    if (!r || !r.ok) {
      log(`check failed: ${(r && (r.error || r.hresult)) || "no answer"}${r && r.hresult ? ` (${r.hresult})` : ""}`);
      return schedule(s.retryMinutes * 60_000);
    }
    log(`checked: ${r.updates || 0} update(s), silent ${r.canSilent ? "allowed" : "not allowed"}${r.state ? `, ${r.state}` : ""} (this is ${r.version || o.version()})`);
    if (!r.updates) {
      setReady("");
      // The Store does not have it yet: again later while the server says there is one, else at the periodic time.
      const wanted = st.wanted && compareVersions(o.version(), st.wanted) < 0;
      return schedule(wanted ? s.retryMinutes * 60_000 : s.periodicHours * 3_600_000);
    }
    if (r.state === "NotAllowed" || !r.canSilent) {
      // The card, in the window: its button asks the Store (request()).
      setReady(r.next || st.wanted);
      if (st.toldNotAllowed !== st.wanted && o.notAllowed) {
        st.toldNotAllowed = st.wanted;
        save();
        try { o.notAllowed(st.wanted); } catch { /* best effort */ }
      }
      return schedule(s.periodicHours * 3_600_000);
    }
    setReady("");
    if (r.state === "Completed") {
      st.staged = true;
      save();
      log("downloaded; waiting for a quiet moment to put it in");
      return schedule(1000);
    }
    log(`download ended ${r.state || "without a state"}`);
    return schedule(s.retryMinutes * 60_000);
  }

  async function quiet(needSeconds) {
    let idle = 0;
    try { idle = Number(o.idleSeconds()) || 0; } catch { return false; }
    if (idle < needSeconds) return false;
    let why = "unknown";
    try { why = await o.busy(); } catch { why = "unknown"; }
    return !why;
  }

  /** Put the staged update in. `relaunch`: the app should come back (an install at a quiet moment, not at a quit). */
  async function install(relaunch) {
    if (installing) return;
    installing = true;
    st.from = o.version();
    st.at = now();
    st.relaunch = !!relaunch;
    save();
    log(`installing (relaunch ${relaunch ? "yes" : "no"})`);
    let r = null;
    try { r = await o.run("install", { relaunch }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    // Still here: Windows did not close the app to install, or the install did not happen.
    installing = false;
    if (r && r.ok && r.state === "Completed") {
      log("installed with the app still running; restarting on the new version");
      st.staged = false;
      save();
      try { o.restart({ relaunch }); } catch { /* the next launch is the new version anyway */ }
      return;
    }
    log(`install did not finish: ${(r && (r.state || r.error)) || "no answer"}`);
    st.staged = false;
    delete st.from;
    save();
    schedule(settings().retryMinutes * 60_000);
  }

  return {
    /**
     * The bootstrap's word on updates (desktop.update), offered whenever it comes. Starts the checks on a Store copy,
     * at once when the server names a newer build. False when this is not the Store's copy, or it is switched off: the
     * caller's notices apply then, as before.
     */
    offer(u) {
      if (!on()) return false;
      const latest = String((u && u.latest) || "");
      if (latest && compareVersions(o.version(), latest) < 0 && latest !== st.wanted) {
        st.wanted = latest;
        save();
        log(`the server names ${latest}; asking the Store`);
        schedule(1000);
      } else if (!timer && !busyStep && !installing) {
        schedule(st.staged ? 1000 : Math.max(1000, nextAllowed(now()) - now()));
      }
      return true;
    },
    /** At quit: the staged update goes in (and the app stays closed), as the site's build does. Null when none is. */
    atQuit() {
      if (!on() || !st.staged || installing) return null;
      return install(false);
    },
    /**
     * Once at launch: the version this copy updated from, when it just did ({ updated, from, relaunched }), else null.
     * Said once.
     */
    afterLaunch() {
      if (!st.from) return null;
      const from = st.from, relaunched = !!st.relaunch, fromCard = !!st.fromCard;
      const cur = o.version();
      delete st.from; delete st.at; delete st.relaunch; delete st.fromCard;
      st.staged = false;
      save();
      if (compareVersions(cur, from) <= 0) { log(`still ${cur} after an install from ${from}`); return null; }
      log(`updated from ${from} to ${cur}`);
      return { updated: cur, from, relaunched, ...(fromCard ? { fromCard } : {}) };
    },
    staged: () => !!st.staged,
    /** The version the window's card offers ("" when none): there, but the Store will not put it in by itself. */
    ready: () => (on() && st.ready) || "",
    /**
     * The card's button: the Store's own window over ours, to confirm, download and install; the app comes back on the
     * new version. { ok: true } when it went in (the app restarts); else { ok: false, reason }: "canceled" (no, in the
     * Store's window), "none" (the Store has nothing waiting now), "busy" (a step of ours is running), "failed".
     */
    async request() {
      if (!on()) return { ok: false, reason: "unsupported" };
      if (installing || busyStep) return { ok: false, reason: "busy" };
      installing = true;
      st.checks.push(now());
      st.from = o.version();
      st.at = now();
      st.relaunch = true;
      st.fromCard = true;
      save();
      log("asked from the card: the Store's own window");
      let r = null;
      try { r = await o.run("request", { relaunch: true }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      installing = false;
      if (r && r.ok && r.state === "Completed") {
        log("installed from the card with the app still running; restarting on the new version");
        st.staged = false;
        save();
        setReady("");
        try { o.restart({ relaunch: true }); } catch { /* the next launch is the new version anyway */ }
        return { ok: true };
      }
      delete st.from; delete st.at; delete st.relaunch; delete st.fromCard;
      save();
      if (r && r.ok && !r.updates) {
        log("asked from the card, but the Store has nothing waiting now");
        setReady("");
        return { ok: false, reason: "none" };
      }
      if (r && r.ok && r.state === "Canceled") {
        log("asked from the card: not now, in the Store's window");
        return { ok: false, reason: "canceled" };
      }
      log(`asked from the card: did not finish: ${(r && (r.state || r.error || r.hresult)) || "no answer"}`);
      return { ok: false, reason: "failed" };
    },
  };
}

/** The relaunch helper as the install step builds it, for the CI parse check (scripts/nativeCheck.js winstore). */
function helperTemplate() {
  const m = /\$helper = @'\n([\s\S]*?)\n'@/.exec(PS_BODY);
  return m ? m[1] : "";
}

module.exports = { createStoreUpdate, scriptFor, readAnswer, compareVersions, helperTemplate, DEFAULTS, MIN_GAP_MS };
