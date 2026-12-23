// Builds the Microsoft Store copy's two small programs, which run from inside its package: resources\TzStore.exe
// (native/TzStore.cs), its update steps, so the Store answers them (src/main/storeUpdate.js), and resources\TzStart.exe
// (native/TzStart.cs), which Windows starts at sign-in and which starts the app hidden (src/main/loginStart.js). With the C#
// compiler every Windows has (.NET Framework 4): no SDK, no toolchain to install. Not on Windows: nothing to build, said so.
//
//   npm run tzstore
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

if (process.platform !== "win32") { console.log("tzstore: not on Windows, not built"); process.exit(0); }
const win = process.env.WINDIR || "C:\\Windows";
const csc = ["Framework64", "Framework"].map((d) => path.join(win, "Microsoft.NET", d, "v4.0.30319", "csc.exe")).find((p) => fs.existsSync(p));
if (!csc) { console.error("tzstore: no .NET Framework 4 C# compiler on this Windows"); process.exit(1); }
const root = path.join(__dirname, "..");
fs.mkdirSync(path.join(root, "build"), { recursive: true });
for (const [name, target, ...refs] of [["TzStore", "exe", "System.Management.dll"], ["TzStart", "winexe"]]) {
  const out = path.join(root, "build", name + ".exe");
  execFileSync(csc, ["/nologo", "/target:" + target, "/platform:anycpu", "/optimize+", ...refs.concat("System.Core.dll").map((r) => "/r:" + r),
    "/out:" + out, path.join(root, "native", name + ".cs")], { stdio: "inherit" });
  console.log("tzstore: built " + out);
}
