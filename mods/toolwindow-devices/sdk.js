// The Android SDK on this computer, its virtual devices, and starting and stopping them.
// `io` is { exec, readFile, readdir, exists, home, platform }.
const values = text => Object.fromEntries((text ?? "").split(/\r?\n/).map(l => /^\s*([^=#]+?)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
const quiet = p => p.catch(() => null);
const slashes = p => p.replace(/\\/g, "/");

export async function findSdk(io) {
  const { home, platform } = io, win = platform === "windows", exe = win ? ".exe" : "";
  const r = await quiet(win ? io.exec("cmd", ["/c", "echo %ANDROID_HOME%;%ANDROID_SDK_ROOT%;"]) : io.exec("sh", ["-c", 'echo "$ANDROID_HOME;$ANDROID_SDK_ROOT;"']));
  const env = (r?.stdout ?? "").trim().split(";").filter(p => p && !p.includes("%")).map(slashes);
  const places = [...env, win ? `${home}/AppData/Local/Android/Sdk` : platform === "macos" ? `${home}/Library/Android/sdk` : `${home}/Android/Sdk`];
  for (const root of [...new Set(places)]) {
    const adb = `${root}/platform-tools/adb${exe}`;
    // Outside the home folder files can't be looked at, only run.
    if ((await quiet(io.exists(adb))) || (!root.startsWith(home) && (await quiet(io.exec(adb, ["version"])))?.code === 0)) return { root, adb, emulator: `${root}/emulator/emulator${exe}` };
  }
  return null;
}

const NAMES = { 26: "8.0 (“Oreo”)", 27: "8.1 (“Oreo”)", 28: "9.0 (“Pie”)", 29: "10.0 (“Q”)", 30: "11.0 (“R”)", 31: "12.0 (“S”)", 32: "12L (“Sv2”)", 33: "13.0 (“Tiramisu”)", 34: "14.0 (“UpsideDownCake”)", 35: "15.0 (“VanillaIceCream”)", 36: "16.0 (“Baklava”)", 37: "17.0 (“CinnamonBun”)" };
export const androidOf = (api, release) => { const n = parseInt(api, 10); return NAMES[n] ? `Android ${NAMES[n]}` : release ? `Android ${release}` : api ? `API ${api}` : ""; };
export const apiOf = api => !api ? "" : /^\d+$/.test(api) && Number(api) >= 36 ? `${api}.0` : api;

// { id, name, api, abi, path, size, skin }
export async function listAvds(io) {
  const dir = `${io.home}/.android/avd`, files = (await quiet(io.readdir(dir))) ?? [];
  const all = await Promise.all(files.filter(f => f.endsWith(".ini")).map(async f => {
    const id = f.slice(0, -4), ini = values(await quiet(io.readFile(`${dir}/${f}`))), path = slashes(ini.path ?? `${dir}/${id}.avd`);
    const c = values((await quiet(io.readFile(`${path}/config.ini`))) ?? (await quiet(io.readFile(`${dir}/${id}.avd/config.ini`))));
    if (!Object.keys(c).length) return null;
    return { id, name: c["avd.ini.displayname"] || id.replace(/_/g, " "), api: (ini.target ?? c.target ?? "").replace(/^android-/, ""), abi: c["abi.type"] ?? "", path, size: [Number(c["hw.lcd.width"]) || 1080, Number(c["hw.lcd.height"]) || 1920], skin: slashes(c["skin.path"] ?? "") };
  }));
  return all.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}

// What running emulators say about themselves: { id, port, grpc, token }
export async function runningEmulators(io) {
  const { home, platform } = io, dirs = platform === "windows" ? [`${home}/AppData/Local/Temp/avd/running`] : platform === "macos" ? [`${home}/Library/Caches/TemporaryItems/avd/running`] : [`${home}/.android/avd/running`];
  const out = [];
  for (const dir of dirs) for (const f of ((await quiet(io.readdir(dir))) ?? []).filter(f => /^pid_\d+\.ini$/.test(f))) {
    const v = values(await quiet(io.readFile(`${dir}/${f}`)));
    if (v["port.serial"]) out.push({ id: v["avd.id"], port: Number(v["port.serial"]), grpc: Number(v["grpc.port"]) || null, token: v["grpc.token"] ?? null, pid: Number(f.slice(4, -4)) });
  }
  return out;
}

// As Android Studio starts them, but one keeps running while nothing looks at its screen.
export const startArgs = (id, { own = false, cold = false, wipe = false } = {}) => ["-avd", id, "-netdelay", "none", "-netspeed", "full", ...(own ? [] : ["-qt-hide-window"]), "-grpc-use-token", ...(cold ? ["-no-snapshot-load"] : []), ...(wipe ? ["-wipe-data"] : [])];
export async function startAvd(io, sdk, id, options) {
  if (!/^[\w.() -]+$/.test(id)) throw new Error("This device's name can't be used here");
  const args = startArgs(id, options), q = s => `'${s.replace(/'/g, "''")}'`;
  if (io.platform === "windows") {
    // On its own, so it outlives this command and Herdr. Waits a moment to tell when it fails.
    const script = `$ErrorActionPreference='Stop'; $o=[IO.Path]::GetTempFileName(); $e=[IO.Path]::GetTempFileName(); $p=Start-Process -FilePath ${q(sdk.emulator)} -ArgumentList ${args.map(a => q(/\s/.test(a) ? `"${a}"` : a)).join(",")} -WindowStyle Hidden -PassThru -RedirectStandardOutput $o -RedirectStandardError $e; $null=$p.Handle; if ($p.WaitForExit(4000)) { Get-Content $o,$e | Select-String 'ERROR|FATAL|PANIC' | Select-Object -Last 3 | ForEach-Object { $_.Line }; if ($p.ExitCode) { exit 1 } }`;
    const r = await io.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 60000 });
    if (r.code !== 0) throw new Error((r.stdout || r.stderr).trim().replace(/^(ERROR|FATAL)\s*\|\s*/gm, "") || "The emulator stopped right away");
    return;
  }
  const r = await io.exec("sh", ["-c", '"$@" >/dev/null 2>&1 & p=$!; sleep 3; kill -0 $p 2>/dev/null || exit 1', "sh", sdk.emulator, ...args]);
  if (r.code !== 0) throw new Error("The emulator stopped right away");
}
