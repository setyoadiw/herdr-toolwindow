// Folders and files on disk, for the Project panel. Listing works on any machine;
// changes are made on this computer only (Windows or macOS), and deleting goes to the
// Recycle Bin or the Trash.
export const PER_FOLDER = 1000;
const quote = text => "'" + text.replace(/['‘’‚‛]/g, "$&$&") + "'"; // PowerShell reads curly quotes as quotes too
const low = text => text.toLowerCase();
const byName = (a, b) => Number(b.dir) - Number(a.dir) || (low(a.name) < low(b.name) ? -1 : low(a.name) > low(b.name) ? 1 : a.name < b.name ? -1 : 1);

const SH = `i=0; for d in "$@"; do printf 'P%s\\0' "$i"; i=$((i+1)); [ -d "$d" ] || { printf 'X\\0'; continue; }; n=0
for p in "$d"/* "$d"/.[!.]* "$d"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=\${p##*/}; [ "$name" = .git ] && continue
n=$((n+1)); [ "$n" -gt ${PER_FOLDER} ] && { printf 'M\\0'; break; }; if [ -d "$p" ]; then printf 'D%s\\0' "$name"; else printf 'F%s\\0' "$name"; fi; done; done`;
const PS = `$o=[Collections.Generic.List[string]]::new(); $i=0; foreach($p in $list){ $o.Add('P'+$i); $i++; $n=0
try{ foreach($e in [IO.DirectoryInfo]::new($p).EnumerateFileSystemInfos()){ if($e.Name -eq '.git'){continue}; $n++; if($n -gt ${PER_FOLDER}){$o.Add('M');break}
if($e.Attributes -band [IO.FileAttributes]::Directory){$o.Add('D'+$e.Name)}else{$o.Add('F'+$e.Name)} } }catch{$o.Add('X')} }
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Out.Write([string]::Join([string][char]0,$o.ToArray()))`;

// The same changes on a Mac. $1 and $2 are full paths; what is said on stderr is shown.
const MAC = {
  file: `[ -e "$1" ] || [ -L "$1" ] && { echo 'It already exists' >&2; exit 1; }; mkdir -p -- "$(dirname -- "$1")" && set -C && : > "$1"`,
  folder: `[ -e "$1" ] || [ -L "$1" ] && { echo 'It already exists' >&2; exit 1; }; mkdir -p -- "$1"`,
  rename: `[ -e "$2" ] || [ -L "$2" ] && { echo 'That name is taken' >&2; exit 1; }; mv -n -- "$1" "$2" && { [ ! -e "$1" ] && [ ! -L "$1" ] || { echo 'That name is taken' >&2; exit 1; }; }`,
  // Only upper and lower case differ: where the disk doesn't tell them apart, "$2" is the file itself.
  recase: `if [ -e "$2" ] || [ -L "$2" ]; then [ "$(stat -f %d:%i -- "$1")" = "$(stat -f %d:%i -- "$2")" ] || { echo 'That name is taken' >&2; exit 1; }; fi
t="$1.$$.renaming"; [ ! -e "$t" ] && mv -n -- "$1" "$t" || exit 1; mv -n -- "$t" "$2" && [ ! -e "$t" ] && [ ! -L "$t" ] || { mv -n -- "$t" "$1"; echo 'That did not work' >&2; exit 1; }`,
  trash: `[ -x /usr/bin/trash ] || { echo 'Deleting needs macOS 15 or newer, so nothing was deleted. Use Finder instead.' >&2; exit 1; }
/usr/bin/trash -s "$1" 2>/dev/null && [ ! -e "$1" ] && [ ! -L "$1" ] || { echo 'It could not be moved to the Trash' >&2; exit 1; }`,
  reveal: `open -R "$1"`,
  idea: `open -b com.jetbrains.intellij "$1" 2>/dev/null || open -b com.jetbrains.intellij.ce "$1" 2>/dev/null || { echo 'IntelliJ IDEA was not found' >&2; exit 1; }`,
  studio: `open -b com.google.android.studio "$1" 2>/dev/null || { echo 'Android Studio was not found' >&2; exit 1; }`,
};

export class Files {
  // io: { exec, windows, mac }
  constructor(io, on) { this.io = io; this.on = on; }

  // Lists many folders at once: full path -> { entries, more }, or null if it can't be read.
  async list(paths) {
    const found = new Map();
    for (let at = 0; at < paths.length; at += 60) {
      const part = paths.slice(at, at + 60);
      const r = this.io.windows ? await this.io.exec("powershell", ["-NoProfile", "-Command", `$list=@(${part.map(quote).join(",")}); ${PS}`])
        : await this.io.exec("sh", ["-c", SH, "files", ...part], { on: this.on });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot list this folder");
      let now = null, path;
      for (const line of r.stdout.split("\0")) {
        const kind = line[0], name = line.slice(1);
        if (kind === "P") { path = part[Number(name)]; now = { entries: [], more: false }; found.set(path, now); }
        else if (kind === "X") { if (!now.entries.length) found.set(path, null); }
        else if (kind === "M") now.more = true;
        else if (kind) now.entries.push({ name, dir: kind === "D" });
      }
    }
    for (const f of found.values()) f?.entries.sort(byName);
    return found;
  }

  async shell(script, ...args) {
    if (!this.io.windows) throw new Error("Files can be changed on this computer only");
    const r = await this.io.exec("powershell", ["-NoProfile", "-Command", `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $a=@(${args.map(a => quote(a.replace(/\//g, "\\"))).join(",")}); try{ ${script} }catch{ [Console]::Error.Write($_.Exception.GetBaseException().Message); exit 1 }`]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "That did not work");
  }
  async mac(what, ...paths) {
    const r = await this.io.exec("sh", ["-c", MAC[what], "files", ...paths]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "That did not work");
  }
  create(path, dir) {
    if (this.io.mac) return this.mac(dir ? "folder" : "file", path);
    return this.shell(dir ? "if([IO.Directory]::Exists($a[0]) -or [IO.File]::Exists($a[0])){throw 'It already exists'}; [void][IO.Directory]::CreateDirectory($a[0])"
      : "[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($a[0])); [IO.File]::Open($a[0],[IO.FileMode]::CreateNew).Close()", path);
  }
  // Never replaces anything: both moves fail when the new name is taken.
  // A folder whose name changes only in upper and lower case has to go through another name.
  rename(from, to) {
    if (this.io.mac) return this.mac(low(from) === low(to) ? "recase" : "rename", from, to);
    return this.shell("if([IO.Directory]::Exists($a[0])){ if($a[0] -ieq $a[1]){ $t=$a[0]+'.'+[guid]::NewGuid().ToString('N'); [IO.Directory]::Move($a[0],$t); try{[IO.Directory]::Move($t,$a[1])}catch{[IO.Directory]::Move($t,$a[0]); throw} }else{[IO.Directory]::Move($a[0],$a[1])} }else{[IO.File]::Move($a[0],$a[1])}", from, to);
  }
  recycle(path) {
    if (this.io.mac) return this.mac("trash", path);
    // Windows deletes for good, without asking, where there is no Recycle Bin.
    return this.shell("if($a[0].StartsWith('\\\\') -or [IO.DriveInfo]::new([IO.Path]::GetPathRoot($a[0])).DriveType -ne 'Fixed'){throw 'This drive has no Recycle Bin, so nothing was deleted. Use Explorer instead.'}; Add-Type -AssemblyName Microsoft.VisualBasic; if([IO.Directory]::Exists($a[0])){[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($a[0],'OnlyErrorDialogs','SendToRecycleBin')}else{[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($a[0],'OnlyErrorDialogs','SendToRecycleBin')}", path);
  }
  explorer(path) { return this.io.mac ? this.mac("reveal", path) : this.shell("Start-Process explorer.exe -ArgumentList ('/select,'+[char]34+$a[0]+[char]34)", path); }
  studio(path) { return this.mac("studio", path); } // offered on a Mac only
  // The IntelliJ that's running, else the newest one installed.
  idea(path) {
    if (this.io.mac) return this.mac("idea", path);
    return this.shell("$x=(Get-Process idea64 -ErrorAction SilentlyContinue | Select-Object -First 1).Path; if(-not $x){$x=(Get-ChildItem (Join-Path $env:ProgramFiles 'JetBrains\\IntelliJ IDEA*\\bin\\idea64.exe'),(Join-Path $env:LOCALAPPDATA 'Programs\\IntelliJ IDEA*\\bin\\idea64.exe') -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1).FullName}; if(-not $x){throw 'IntelliJ IDEA was not found'}; Start-Process $x -ArgumentList ([char]34+$a[0]+[char]34)", path);
  }
}

// git status --ignored: what each path is, and which folders are ignored whole.
export function parseMarks(out) {
  const files = new Map(), ignored = new Set();
  for (const entry of out.split("\0")) {
    if (!entry) continue;
    const xy = entry.slice(0, 2), path = entry.slice(3).replace(/\/$/, "");
    if (xy === "!!") ignored.add(path);
    else if (xy === "??" && entry.endsWith("/")) continue; // a repository of its own
    else files.set(path, xy === "??" ? "?" : /U|AA|DD/.test(xy) ? "U" : xy.includes("D") ? "D" : xy.includes("A") ? "A" : "M");
  }
  return { files, ignored };
}
