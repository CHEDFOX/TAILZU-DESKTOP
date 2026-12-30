// THE COMPUTER ITSELF: shut down, restart, sleep, lock, volume, brightness, dark mode, a screenshot… each done by the system's
// own way in, for Ask's `system` action (TAILZU-BACKEND agent/system.ts names the acts). No menus, no clicks, no card: they
// asked for it. What ends their session is given a few seconds first by the run (agent.js), in which Esc calls it off, and
// apps are never forced shut: one with unsaved work still stops it, as from the system's own menu.
"use strict";

const ACTS = new Set([
  "shutdown", "restart", "sleep", "hibernate", "signout", "lock", "screenoff", "cancel",
  "volume", "volumeup", "volumedown", "mute", "unmute", "brightness", "brightnessup", "brightnessdown",
  "playpause", "next", "previous", "screenshot", "showdesktop", "darkmode", "lightmode", "emptytrash",
]);
/** Ends or suspends the session: a moment to take it back. */
const ENDS = new Set(["shutdown", "restart", "signout", "hibernate"]);
const CAN_WAIT = new Set(["shutdown", "restart", "signout", "hibernate", "sleep", "lock"]);
/** Never further off than this, whatever was asked for. */
const DELAY_MAX_S = 12 * 3600;
/** One "louder" or "brighter". */
const STEP = 10;
/** An act that waited is said this long before it is done, with a way to stop it (`warn`). */
const WARN_MS = 10000;
/** Due longer ago than this (the computer was asleep), it is not done at all: they have come back to it. */
const LATE_MS = 60000;

const level = (v, f) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.max(0, Math.min(100, Math.round(Number(v)))) : f);

// ---- Windows ----------------------------------------------------------------------------------------------------------

const ps = (script) => ({ cmd: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", script] });
/** The media keys every keyboard has, pressed for them. */
const vk = (code, times = 1) => ps(`$s=New-Object -ComObject WScript.Shell; 1..${times}|ForEach-Object{$s.SendKeys([char]${code})}`);
/** The default speakers' own level and mute (Core Audio), which a key can only nudge. `$v` is the endpoint in `body`. */
const speakers = (body) => ps(`$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume { int a(); int b(); int c(); int d(); int SetMasterVolumeLevelScalar(float l, ref Guid g); int e(); int GetMasterVolumeLevelScalar(out float l); int f(); int h(); int i(); int j(); int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid g); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, out IAudioEndpointVolume v); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator { int a(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] public class Enumerator { }
public static class Speakers {
  static Guid none = Guid.Empty;
  static IAudioEndpointVolume At() { IMMDevice d; Marshal.ThrowExceptionForHR(((IMMDeviceEnumerator)(new Enumerator())).GetDefaultAudioEndpoint(0, 1, out d)); Guid id = typeof(IAudioEndpointVolume).GUID; IAudioEndpointVolume v; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out v)); return v; }
  public static float Get() { float l; Marshal.ThrowExceptionForHR(At().GetMasterVolumeLevelScalar(out l)); return l; }
  public static void Set(float l) { Marshal.ThrowExceptionForHR(At().SetMasterVolumeLevelScalar(Math.Max(0f, Math.Min(1f, l)), ref none)); }
  public static void Mute(bool m) { int r = At().SetMute(m, ref none); if (r < 0) Marshal.ThrowExceptionForHR(r); }
}
'@
${body}`);
const winBright = (expr) => ps(`$ErrorActionPreference='Stop'; $now=(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness; $to=[Math]::Max(0,[Math]::Min(100,(${expr}))); Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName WmiSetBrightness -Arguments @{Timeout=[uint32]1;Brightness=[byte]$to} | Out-Null }`);
const winTheme = (light) => ps(`$ErrorActionPreference='Stop'; $k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'; Set-ItemProperty $k AppsUseLightTheme ${light}; Set-ItemProperty $k SystemUsesLightTheme ${light}`);
/** A program of the system's own folder by its whole path, never one of that name found first elsewhere. */
const sys32 = (root, exe) => `${root || "C:\\Windows"}\\System32\\${exe}`;

/** What is run for an act on Windows: programs to try in order, each only if the one before it failed. */
function windows(act, v, root) {
  switch (act) {
    // /t 0: a longer wait makes the system close apps by force.
    case "shutdown": return [{ cmd: sys32(root, "shutdown.exe"), args: ["/s", "/t", "0"] }];
    case "restart": return [{ cmd: sys32(root, "shutdown.exe"), args: ["/r", "/t", "0"] }];
    case "signout": return [{ cmd: sys32(root, "shutdown.exe"), args: ["/l"] }];
    case "hibernate": return [{ cmd: sys32(root, "shutdown.exe"), args: ["/h"] }];
    case "sleep": return [ps("Add-Type -AssemblyName System.Windows.Forms; if(-not [System.Windows.Forms.Application]::SetSuspendState('Suspend',$false,$false)){exit 1}")];
    case "lock": return [{ cmd: sys32(root, "rundll32.exe"), args: ["user32.dll,LockWorkStation"] }];
    case "screenoff": return [ps("Add-Type -Namespace X -Name M -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool PostMessage(System.IntPtr h,uint m,System.IntPtr w,System.IntPtr l);'; [void][X.M]::PostMessage([System.IntPtr]0xffff,0x0112,[System.IntPtr]0xF170,[System.IntPtr]2)")];
    case "volume": return [speakers(`[Speakers]::Set(${v / 100}); [Speakers]::Mute($${v === 0 ? "true" : "false"})`), ps(`$s=New-Object -ComObject WScript.Shell; 1..50|ForEach-Object{$s.SendKeys([char]174)}; ${v > 1 ? `1..${Math.round(v / 2)}|ForEach-Object{$s.SendKeys([char]175)}` : ""}`)];
    case "volumeup": return [speakers(`[Speakers]::Mute($false); [Speakers]::Set([Speakers]::Get()+${STEP / 100})`), vk(175, STEP / 2)];
    case "volumedown": return [speakers(`[Speakers]::Set([Speakers]::Get()-${STEP / 100})`), vk(174, STEP / 2)];
    case "mute": return [speakers("[Speakers]::Mute($true)"), vk(173)];
    case "unmute": return [speakers("[Speakers]::Mute($false)"), vk(173)];
    case "brightness": return [winBright(String(v))];
    case "brightnessup": return [winBright(`$now+${STEP}`)];
    case "brightnessdown": return [winBright(`$now-${STEP}`)];
    case "playpause": return [vk(179)];
    case "next": return [vk(176)];
    case "previous": return [vk(177)];
    case "showdesktop": return [ps("(New-Object -ComObject Shell.Application).MinimizeAll()")];
    case "darkmode": return [winTheme(0)];
    case "lightmode": return [winTheme(1)];
    case "emptytrash": return [ps("Clear-RecycleBin -Force -ErrorAction Stop")];
    default: return [];
  }
}

// ---- macOS ------------------------------------------------------------------------------------------------------------

const osa = (...lines) => ({ cmd: "/usr/bin/osascript", args: lines.flatMap((l) => ["-e", l]) });
const events = (what) => osa(`tell application "System Events" to ${what}`);
/** The event the Apple menu sends the login window, with no dialog. */
const loginwindow = (code) => osa(`tell application "loginwindow" to «event ${code}»`);
function mac(act, v) {
  switch (act) {
    case "shutdown": return [events("shut down"), loginwindow("aevtshut")];
    case "restart": return [events("restart"), loginwindow("aevtrest")];
    case "signout": return [loginwindow("aevtrlgo"), events("log out")];
    case "sleep": case "hibernate": return [{ cmd: "/usr/bin/pmset", args: ["sleepnow"] }];
    case "screenoff": return [{ cmd: "/usr/bin/pmset", args: ["displaysleepnow"] }];
    case "lock": return [events('keystroke "q" using {control down, command down}'), { cmd: "/usr/bin/pmset", args: ["displaysleepnow"] }];
    case "volume": return [osa(`set volume output volume ${v}${v > 0 ? " without output muted" : ""}`)];
    case "volumeup": return [osa(`set volume output volume ((output volume of (get volume settings)) + ${STEP}) without output muted`)];
    case "volumedown": return [osa(`set volume output volume ((output volume of (get volume settings)) - ${STEP})`)];
    case "mute": return [osa("set volume with output muted")];
    case "unmute": return [osa("set volume without output muted")];
    // The brightness keys are all macOS gives: sixteen steps from dark to full.
    case "brightness": return [osa('tell application "System Events"', "repeat 16 times", "key code 145", "end repeat", `repeat ${Math.round(v / 100 * 16)} times`, "key code 144", "end repeat", "end tell")];
    case "brightnessup": return [osa('tell application "System Events"', "repeat 2 times", "key code 144", "end repeat", "end tell")];
    case "brightnessdown": return [osa('tell application "System Events"', "repeat 2 times", "key code 145", "end repeat", "end tell")];
    case "playpause": case "next": case "previous": {
      const verb = { playpause: "playpause", next: "next track", previous: "previous track" }[act];
      // Compiled only when it is run, so a Mac without Spotify is not asked where it is.
      return [osa('tell application "System Events" to set isUp to exists process "Spotify"', "if isUp then", `run script "tell application \\"Spotify\\" to ${verb}"`, "else", `run script "tell application \\"Music\\" to ${verb}"`, "end if")];
    }
    case "showdesktop": return [events("key code 103"), events("set visible of every process whose visible is true and frontmost is false to false")];
    case "darkmode": return [events("tell appearance preferences to set dark mode to true")];
    case "lightmode": return [events("tell appearance preferences to set dark mode to false")];
    case "emptytrash": return [osa('tell application "Finder" to empty trash')];
    default: return [];
  }
}

// ---- Linux ------------------------------------------------------------------------------------------------------------

const c = (cmd, ...args) => ({ cmd, args });
function linux(act, v) {
  switch (act) {
    // The desktop's own way first: it asks the apps to close, and one with unsaved work can say no. systemctl does not.
    case "shutdown": return [c("gnome-session-quit", "--power-off"), c("qdbus", "org.kde.Shutdown", "/Shutdown", "logoutAndShutdown"), c("qdbus6", "org.kde.Shutdown", "/Shutdown", "logoutAndShutdown"), c("systemctl", "poweroff")];
    case "restart": return [c("gnome-session-quit", "--reboot"), c("qdbus", "org.kde.Shutdown", "/Shutdown", "logoutAndReboot"), c("qdbus6", "org.kde.Shutdown", "/Shutdown", "logoutAndReboot"), c("systemctl", "reboot")];
    case "sleep": return [c("systemctl", "suspend")];
    case "hibernate": return [c("systemctl", "hibernate")];
    case "signout": return [c("gnome-session-quit", "--logout", "--no-prompt"), c("qdbus", "org.kde.Shutdown", "/Shutdown", "logout"), c("qdbus6", "org.kde.Shutdown", "/Shutdown", "logout")];
    case "lock": return [c("loginctl", "lock-session"), c("xdg-screensaver", "lock")];
    case "screenoff": return [c("xset", "dpms", "force", "off")];
    case "volume": return [c("wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", `${v}%`), c("pactl", "set-sink-volume", "@DEFAULT_SINK@", `${v}%`)];
    case "volumeup": return [c("wpctl", "set-volume", "-l", "1", "@DEFAULT_AUDIO_SINK@", `${STEP}%+`), c("pactl", "set-sink-volume", "@DEFAULT_SINK@", `+${STEP}%`)];
    case "volumedown": return [c("wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", `${STEP}%-`), c("pactl", "set-sink-volume", "@DEFAULT_SINK@", `-${STEP}%`)];
    case "mute": case "unmute": return [c("wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", act === "mute" ? "1" : "0"), c("pactl", "set-sink-mute", "@DEFAULT_SINK@", act === "mute" ? "1" : "0")];
    case "brightness": return [c("brightnessctl", "set", `${Math.max(1, v)}%`)];
    case "brightnessup": return [c("brightnessctl", "set", `+${STEP}%`)];
    case "brightnessdown": return [c("brightnessctl", "set", `${STEP}%-`)];
    case "playpause": return [c("playerctl", "play-pause")];
    case "next": return [c("playerctl", "next")];
    case "previous": return [c("playerctl", "previous")];
    case "showdesktop": return [c("wmctrl", "-k", "on"), c("xdotool", "key", "super+d")];
    case "darkmode": return [c("gsettings", "set", "org.gnome.desktop.interface", "color-scheme", "prefer-dark")];
    case "lightmode": return [c("gsettings", "set", "org.gnome.desktop.interface", "color-scheme", "default")];
    case "emptytrash": return [c("gio", "trash", "--empty")];
    default: return [];
  }
}

/** The programs an act runs here, to be tried in order. */
function commandsFor(act, value, platform = process.platform, env = process.env) {
  const v = level(value, 50);
  return platform === "win32" ? windows(act, v, env.SystemRoot) : platform === "darwin" ? mac(act, v) : linux(act, v);
}

/**
 * @param {{ execFile: Function, platform?: string, env?: object, log?: Function, screenshot?: () => Promise<string>, timers?: { set: Function, clear: Function }, warn?: (act: string, ms: number, stop: () => void) => void, now?: () => number }} o
 *   `warn` tells them one that waited is about to be done, and how to stop it.
 *   `screenshot` saves a picture of the screen and says where.
 */
function createSystem(o) {
  const platform = o.platform || process.platform, log = o.log || (() => {});
  const timers = o.timers || { set: setTimeout, clear: clearTimeout };
  const waiting = new Map(), clock = o.now || Date.now;
  const exec = (p) => new Promise((resolve) => {
    try {
      o.execFile(p.cmd, p.args, { timeout: 20000, windowsHide: true }, (err) => resolve(err ? { ok: false, error: String((err && (err.code === "ENOENT" ? "not on this computer" : err.killed ? "too slow" : "didn’t work")) || "didn’t work") } : { ok: true }));
    } catch { resolve({ ok: false, error: "didn’t work" }); }
  });

  async function now(act, value) {
    if (act === "screenshot") {
      if (typeof o.screenshot !== "function") return { ok: false, error: "no screenshot here" };
      try { const where = await o.screenshot(); return where ? { ok: true, note: `saved as ${where}` } : { ok: false, error: "couldn’t see the screen" }; } catch { return { ok: false, error: "couldn’t see the screen" }; }
    }
    const ways = commandsFor(act, value, platform, o.env || process.env);
    if (!ways.length) return { ok: false, error: "not on this computer" };
    let r = null;
    for (const w of ways) {
      r = await exec(w);
      if (r.ok) return { ok: true, note: "done" };
    }
    log(`system: ${act}: ${r.error}`);
    return r;
  }

  return {
    can: (act) => ACTS.has(act),
    /** Whether a run waits a moment before this one, to be called off in. */
    ends: (act, inS) => ENDS.has(act) && !(Number(inS) > 0),
    waiting: () => [...waiting.keys()],
    async run(act, value, inS) {
      if (!ACTS.has(act)) return { ok: false, error: "not something I can do" };
      if (act === "cancel") {
        const had = waiting.size;
        for (const t of waiting.values()) timers.clear(t);
        waiting.clear();
        return { ok: true, note: had ? "called off" : "nothing was waiting" };
      }
      const s = Math.min(DELAY_MAX_S, Math.round(Number(inS) || 0));
      if (s > 0 && CAN_WAIT.has(act)) {
        // One of a kind: "in 10 minutes" after "in an hour" is the ten minutes.
        if (waiting.has(act)) timers.clear(waiting.get(act));
        const due = clock() + s * 1000;
        const stop = () => { if (waiting.has(act)) { timers.clear(waiting.get(act)); waiting.delete(act); } };
        const go = () => { waiting.delete(act); if (clock() - due <= LATE_MS) now(act, value).catch(() => {}); else log(`system: ${act}: too late, left`); };
        // A few seconds' notice of what ends their session, inside the time they gave it.
        const notice = ENDS.has(act) && typeof o.warn === "function" ? Math.min(WARN_MS, s * 1000 / 2) : 0;
        waiting.set(act, timers.set(() => {
          if (!notice) { go(); return; }
          if (clock() - due > LATE_MS) { go(); return; }
          waiting.set(act, timers.set(go, notice));
          try { o.warn(act, notice, stop); } catch { /* it is done all the same, as they asked */ }
        }, s * 1000 - notice));
        return { ok: true, note: `will ${act} in ${s} seconds` };
      }
      return now(act, value);
    },
  };
}

module.exports = { createSystem, commandsFor, ACTS };
