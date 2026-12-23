// TzStart.exe: THE STORE COPY, STARTED WITH THE COMPUTER (src/main/loginStart.js).
//
// Windows starts a packaged app at sign-in through a startup task in its manifest (build/startup-task.xml), and never through
// the Run key: a package's Run key is its own copy, which Windows does not read. A task passes no argument, and the app opens
// its window unless it is told that the computer started it. So the task starts this program, and this program starts the app
// with --hidden. It is in the package (resources\TzStart.exe), so what it starts has the package's identity, and so has it:
// Windows says what a task is set to only to its own package.
//
//   TzStart.exe                  Windows, at sign-in: starts the app, hidden
//   TzStart.exe state|on|off     the app: turns the task on or off, and answers what it is set to then, as one line of JSON on
//                                stdout: ok, action, state (Enabled, Disabled, DisabledByUser, DisabledByPolicy,
//                                EnabledByPolicy), error, hresult
//
// A windowed program, so no console flashes at sign-in. Built as TzStore.exe is (scripts/build-tzstore.js): the C# compiler
// every Windows has, Windows' own types found at run time, no SDK.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;

static class TzStart {
  const string App = "X0 Bot.exe";      // the app (package.json build.productName), one folder up from this program
  const string TaskId = "X0BotStart";   // build/startup-task.xml's. Never changed: Windows keeps the person's choice under it

  static Type WinRT(string name) { return Type.GetType(name + ", Windows.ApplicationModel, ContentType=WindowsRuntime", true); }

  /** An IAsyncOperation<T> waited for, its result. */
  static object Wait(object op, Type result) {
    var rt = Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
    var asTask = rt.GetType("System.WindowsRuntimeSystemExtensions").GetMethods().First(m => m.Name == "AsTask" && m.IsGenericMethodDefinition
      && m.GetParameters().Length == 1 && m.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1");
    var t = (Task)asTask.MakeGenericMethod(result).Invoke(null, new[] { op });
    if (!t.Wait(20000)) throw new TimeoutException("timed out");
    return t.GetType().GetProperty("Result").GetValue(t, null);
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

  /** The app, hidden: from this program's own folder (a packaged program is not started in it). */
  static int Start() {
    string app = Path.Combine(Path.GetDirectoryName(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)), App);
    using (Process.Start(new ProcessStartInfo(app, "--hidden") { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(app) })) { }
    return 0;
  }

  static int Main(string[] args) {
    string action = args.Length > 0 ? args[0] : "";
    if (action != "state" && action != "on" && action != "off") {
      try { return Start(); } catch { return 1; }      // nothing to show anyone at sign-in
    }
    string state = "", error = "", hresult = "";
    try {
      Type taskT = WinRT("Windows.ApplicationModel.StartupTask"), stateT = WinRT("Windows.ApplicationModel.StartupTaskState");
      object task = Wait(taskT.GetMethod("GetAsync").Invoke(null, new object[] { TaskId }), taskT);
      if (action == "on") Wait(taskT.GetMethod("RequestEnableAsync").Invoke(task, null), stateT);
      if (action == "off") taskT.GetMethod("Disable").Invoke(task, null);
      // Asked for again, not kept from before: what it is set to now.
      task = Wait(taskT.GetMethod("GetAsync").Invoke(null, new object[] { TaskId }), taskT);
      state = Convert.ToString(taskT.GetProperty("State").GetValue(task, null), CultureInfo.InvariantCulture);
    } catch (Exception e) {
      while (e.InnerException != null) e = e.InnerException;
      error = e.Message;
      hresult = string.Format(CultureInfo.InvariantCulture, "0x{0:X8}", e.HResult);
    }
    Console.Out.WriteLine("{\"ok\":" + (error == "" ? "true" : "false") + ",\"action\":" + Json(action) + ",\"state\":" + Json(state)
      + ",\"error\":" + Json(error) + ",\"hresult\":" + Json(hresult) + "}");
    return 0;
  }
}
