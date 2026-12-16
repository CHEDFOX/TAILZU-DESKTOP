// TzStore.exe: THE MICROSOFT STORE, ASKED FROM INSIDE THE PACKAGE (src/main/storeUpdate.js).
//
// The Store answers only a process with the package's identity. Windows gives it to a packaged app's child processes
// whose program is INSIDE the package, never to one from outside it: the Windows PowerShell the update steps were run
// in (System32) had none, and every check was refused ("The process has no package identity", 0x80073D54), so no Store
// copy ever updated itself. This is the same steps, as a small program shipped in the package (resources\TzStore.exe),
// so it runs with the app's identity.
//
//   TzStore.exe <check|download|install|request> <hwnd> <timeoutMs> <appPid> <appId> <exeName> <relaunch 0|1>
//
// It answers one line of JSON on stdout, the same fields the PowerShell answered (storeUpdate.js readAnswer): ok, action,
// error, hresult, bridge, family, version, updates, canSilent, next, state, window, helper. The Store's types are found at
// run time, as the PowerShell found them, so it is built with the C# compiler every Windows has (.NET Framework 4) and no
// SDK: see .github/workflows/build.yml.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

[ComImport, Guid("3E68D4BD-7135-4D10-8018-9FB6D9F33FA1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IInitializeWithWindow { void Initialize(IntPtr hwnd); }

static class TzStore {
  static readonly List<KeyValuePair<string, object>> Out = new List<KeyValuePair<string, object>>();
  static void Set(string k, object v) {
    for (int i = 0; i < Out.Count; i++) if (Out[i].Key == k) { Out[i] = new KeyValuePair<string, object>(k, v); return; }
    Out.Add(new KeyValuePair<string, object>(k, v));
  }

  static string Json(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"' || c == '\\') b.Append('\\').Append(c);
      else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  static string Answer() {
    return "{" + string.Join(",", Out.Select(kv => Json(kv.Key) + ":" + (kv.Value is bool ? ((bool)kv.Value ? "true" : "false")
      : kv.Value is int ? ((int)kv.Value).ToString(CultureInfo.InvariantCulture) : Json(Convert.ToString(kv.Value, CultureInfo.InvariantCulture)))).ToArray()) + "}";
  }

  static Type WinRT(string name, string ns) { return Type.GetType(name + ", " + ns + ", ContentType=WindowsRuntime", true); }
  static MethodInfo asOp, asProg;
  static int timeoutMs = 600000;

  /** An IAsyncOperation<T> waited for, its result. */
  static object WaitOp(object op, Type result) {
    var t = (Task)asOp.MakeGenericMethod(result).Invoke(null, new[] { op });
    if (!t.Wait(timeoutMs)) throw new TimeoutException("timed out");
    return t.GetType().GetProperty("Result").GetValue(t, null);
  }
  /** An IAsyncOperationWithProgress<T, P> waited for, its result. */
  static object WaitProgress(object op, Type result, Type progress) {
    var t = (Task)asProg.MakeGenericMethod(result, progress).Invoke(null, new[] { op });
    if (!t.Wait(timeoutMs)) throw new TimeoutException("timed out");
    return t.GetType().GetProperty("Result").GetValue(t, null);
  }
  static object Get(object o, string prop) { return o.GetType().GetProperty(prop).GetValue(o, null); }
  static object Call(object o, string method, params object[] a) {
    var m = o.GetType().GetMethods().First(x => x.Name == method && x.GetParameters().Length == a.Length);
    return m.Invoke(o, a);
  }
  static string Ver(object v) {
    return string.Format(CultureInfo.InvariantCulture, "{0}.{1}.{2}", Get(v, "Major"), Get(v, "Minor"), Get(v, "Build"));
  }

  /**
   * OUTSIDE THE PACKAGE (made by WMI, not by this process), so installing does not close it too: it waits for the app to
   * go, then for the new version, and opens the app again unless something already has. The PowerShell's own helper.
   */
  static void StartRelauncher(int appPid, string family, string version, string exeName, string appId) {
    string helper = @"$deadline = (Get-Date).AddMinutes(25)
while ((Get-Process -Id __PID__ -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
if (Get-Process -Id __PID__ -ErrorAction SilentlyContinue) { exit }
$until = (Get-Date).AddMinutes(10)
do {
  Start-Sleep -Seconds 3
  $p = Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq '__FAMILY__' } | Select-Object -First 1
} while ((-not $p -or [string]$p.Version -eq '__VERSION__' -or [string]$p.Status -ne 'Ok') -and (Get-Date) -lt $until)
Start-Sleep -Seconds 2
if ('__EXE__' -and (Get-Process -Name '__EXE__' -ErrorAction SilentlyContinue)) { exit }
Start-Process 'shell:AppsFolder\__FAMILY__!__APP__'"
      .Replace("__PID__", appPid.ToString(CultureInfo.InvariantCulture)).Replace("__FAMILY__", family).Replace("__VERSION__", version)
      .Replace("__EXE__", exeName).Replace("__APP__", appId);
    string enc = Convert.ToBase64String(Encoding.Unicode.GetBytes(helper));
    using (var startup = new ManagementClass("Win32_ProcessStartup")) {
      var si = startup.CreateInstance();
      si["ShowWindow"] = (ushort)0;
      using (var proc = new ManagementClass("Win32_Process")) {
        var inParams = proc.GetMethodParameters("Create");
        inParams["CommandLine"] = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand " + enc;
        inParams["ProcessStartupInformation"] = si;
        var r = proc.InvokeMethod("Create", inParams, null);
        Set("helper", Convert.ToInt32(r["ReturnValue"], CultureInfo.InvariantCulture));
      }
    }
  }

  static int Main(string[] args) {
    string action = args.Length > 0 ? args[0] : "";
    Set("ok", false);
    Set("action", action);
    try {
      if (!new[] { "check", "download", "install", "request" }.Contains(action)) throw new ArgumentException("no such step: " + action);
      long hwnd = args.Length > 1 ? long.Parse(args[1], CultureInfo.InvariantCulture) : 0;
      timeoutMs = Math.Max(10000, args.Length > 2 ? int.Parse(args[2], CultureInfo.InvariantCulture) : 600000);
      int appPid = args.Length > 3 ? int.Parse(args[3], CultureInfo.InvariantCulture) : 0;
      string appId = args.Length > 4 && args[4].Length > 0 ? args[4] : "Tailzu";
      string exeName = args.Length > 5 ? args[5] : "";
      bool relaunch = args.Length > 6 && args[6] == "1";

      var rt = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
      var asTask = rt.GetType("System.WindowsRuntimeSystemExtensions").GetMethods()
        .Where(m => m.Name == "AsTask" && m.IsGenericMethodDefinition && m.GetParameters().Length == 1).ToArray();
      asOp = asTask.FirstOrDefault(m => m.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1");
      asProg = asTask.FirstOrDefault(m => m.GetParameters()[0].ParameterType.Name == "IAsyncOperationWithProgress`2");
      Set("bridge", asOp != null && asProg != null);

      Type ctxT = WinRT("Windows.Services.Store.StoreContext", "Windows.Services.Store");
      Type updT = WinRT("Windows.Services.Store.StorePackageUpdate", "Windows.Services.Store");
      Type resT = WinRT("Windows.Services.Store.StorePackageUpdateResult", "Windows.Services.Store");
      Type staT = WinRT("Windows.Services.Store.StorePackageUpdateStatus", "Windows.Services.Store");
      Type pkgT = WinRT("Windows.ApplicationModel.Package", "Windows.ApplicationModel");

      object id = Get(pkgT.GetProperty("Current").GetValue(null, null), "Id");
      string family = Convert.ToString(Get(id, "FamilyName"), CultureInfo.InvariantCulture);
      object v = Get(id, "Version");
      string version = string.Format(CultureInfo.InvariantCulture, "{0}.{1}.{2}.{3}", Get(v, "Major"), Get(v, "Minor"), Get(v, "Build"), Get(v, "Revision"));
      Set("family", family);
      Set("version", version);

      object ctx = ctxT.GetMethod("GetDefault", Type.EmptyTypes).Invoke(null, null);
      // A desktop app says which window owns anything the Store shows (IInitializeWithWindow); the check refuses without
      // one in some packaged desktop apps (0x80070578).
      if (hwnd != 0) {
        try { ((IInitializeWithWindow)ctx).Initialize(new IntPtr(hwnd)); } catch (Exception e) { Set("window", e.Message); }
      }

      Type listT = typeof(IReadOnlyList<>).MakeGenericType(updT);
      object updates = WaitOp(Call(ctx, "GetAppAndOptionalStorePackageUpdatesAsync"), listT);
      int count = ((IEnumerable)updates).Cast<object>().Count();
      Set("updates", count);
      Set("canSilent", (bool)Get(ctx, "CanSilentlyDownloadStorePackageUpdates"));
      if (count > 0) {
        try { Set("next", Ver(Get(Get(Get(((IEnumerable)updates).Cast<object>().First(), "Package"), "Id"), "Version"))); } catch { }
      }

      if (action == "check" || count == 0) {
        Set("ok", true);
      } else if (action == "request") {
        // The card's button: the Store's own window, over ours, asks to confirm, downloads and installs.
        if (hwnd == 0 || Out.Any(kv => kv.Key == "window")) throw new InvalidOperationException("no window of ours to show the Store over");
        if (relaunch) StartRelauncher(appPid, family, version, exeName, appId);
        object r = WaitProgress(Call(ctx, "RequestDownloadAndInstallStorePackageUpdatesAsync", updates), resT, staT);
        Set("state", Convert.ToString(Get(r, "OverallState"), CultureInfo.InvariantCulture));
        Set("ok", true);
      } else if (!(bool)Get(ctx, "CanSilentlyDownloadStorePackageUpdates")) {
        Set("ok", true);
        Set("state", "NotAllowed");
      } else if (action == "download") {
        object r = WaitProgress(Call(ctx, "TrySilentDownloadStorePackageUpdatesAsync", updates), resT, staT);
        Set("state", Convert.ToString(Get(r, "OverallState"), CultureInfo.InvariantCulture));
        Set("ok", true);
      } else if (action == "install") {
        if (relaunch) StartRelauncher(appPid, family, version, exeName, appId);
        object r = WaitProgress(Call(ctx, "TrySilentDownloadAndInstallStorePackageUpdatesAsync", updates), resT, staT);
        Set("state", Convert.ToString(Get(r, "OverallState"), CultureInfo.InvariantCulture));
        Set("ok", true);
      }
    } catch (Exception e) {
      while ((e is TargetInvocationException || e is AggregateException) && e.InnerException != null) e = e.InnerException;
      while (e.InnerException != null) e = e.InnerException;
      Set("error", e.Message);
      Set("hresult", string.Format(CultureInfo.InvariantCulture, "0x{0:X8}", e.HResult));
    }
    Console.Out.WriteLine(Answer());
    return 0;
  }
}
