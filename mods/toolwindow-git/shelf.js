// JetBrains' shelf, in its own files: .idea/shelf/<name>.xml describes a list and
// .idea/shelf/<name>/shelved.patch holds it, with binary files beside the patch.
// Format from intellij-community: ShelveChangesManager, ShelvedChangeList.
// `io` is { exec, read, write, windows } so this runs without Herdr too.

import { parseStatus } from "./git.js";

const DIR = ".idea/shelf", MACRO = "$PROJECT_DIR$";
const APPLY = ["-c", "core.quotePath=false", "apply", "--whitespace=nowarn"];
const DIFF = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"];

const decode = s => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_m, x, d, n) => x ? String.fromCodePoint(parseInt(x, 16)) : d ? String.fromCodePoint(Number(d)) : { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[n.toLowerCase()]);
const encode = s => s.replace(/[&<>"\n\r\t]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\n": "&#10;", "\r": "&#13;", "\t": "&#9;" })[c]);
const attrs = s => Object.fromEntries([...s.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)].map(m => [m[1], decode(m[2])]));
const options = s => Object.fromEntries([...s.matchAll(/<option\s+([^>]*?)\/?>/g)].map(m => attrs(m[1])).map(a => [a.name, a.value ?? ""]));

export function parseList(xml) {
  const head = /<changelist\b([^>]*)>/.exec(xml);
  if (!head) return null;
  const a = attrs(head[1]), binaries = [...xml.matchAll(/<binary>([\s\S]*?)<\/binary>/g)].map(m => options(m[1]));
  const own = options(xml.replace(/<binary>[\s\S]*?<\/binary>/g, ""));
  if (!a.name || !own.PATH) return null;
  return {
    name: a.name, date: Number(a.date) || 0, recycled: a.recycled === "true", toDelete: a.toDelete === "true", deleted: a.deleted === "true", path: own.PATH, description: own.DESCRIPTION ?? "",
    binaries: binaries.map(b => ({ before: b.BEFORE_PATH ?? null, after: b.AFTER_PATH ?? null, shelved: b.SHELVED_PATH ?? null })),
  };
}

export function writeList(l) {
  const option = (name, value, pad) => value === null || value === undefined ? "" : `${pad}<option name="${name}" value="${encode(value)}" />\n`;
  return `<changelist name="${encode(l.name)}" date="${l.date}" recycled="${l.recycled}"${l.toDelete ? ' toDelete="true"' : ""}${l.deleted ? ' deleted="true"' : ""}>\n`
    + option("PATH", l.path, "  ") + option("DESCRIPTION", l.description, "  ")
    + l.binaries.map(b => `  <binary>\n${option("BEFORE_PATH", b.before, "    ")}${option("AFTER_PATH", b.after, "    ")}${option("SHELVED_PATH", b.shelved, "    ")}  </binary>\n`).join("")
    + "</changelist>";
}

// One part per file: { path, status, text }. Hunk lines start with a space, +, - or \,
// so a heading in the first column is always a real one.
export function splitPatch(patch) {
  const parts = [];
  let now = null;
  for (const line of patch.split(/(?<=\n)/)) {
    const index = line.startsWith("Index: "), git = line.startsWith("diff --git ");
    if (index || (git && (!now || now.git))) { now = { lines: [], git: false }; parts.push(now); }
    if (!now) continue;
    if (git) now.git = true;
    now.lines.push(line);
  }
  return parts.map(({ lines }) => {
    const find = start => lines.find(l => l.startsWith(start))?.slice(start.length).replace(/[\r\n]+$/, "").split("\t")[0];
    const before = find("--- "), after = find("+++ "), header = /^diff --git a\/(.*) b\/\1\s*$/.exec(lines.find(l => l.startsWith("diff --git ")) ?? "")?.[1];
    const strip = p => p && p !== "/dev/null" ? p.replace(/^[ab]\//, "") : null;
    const fresh = before === "/dev/null" || lines.some(l => l.startsWith("new file mode")), gone = after === "/dev/null" || lines.some(l => l.startsWith("deleted file mode"));
    // Moved files; one that wasn't edited too has no --- and +++.
    const from = find("rename from "), to = find("rename to ");
    if (from && to) return { path: to, from, status: "R", text: lines.join("") };
    return { path: strip(after) ?? strip(before) ?? header ?? find("Index: "), status: fresh ? "A" : gone ? "D" : "M", text: lines.join("") };
  }).filter(p => p.path);
}

// Only the lines inside hunks; one before "\\ No newline at end of file" has no ending of its own.
function withCrlf(text) {
  const lines = text.split("\n"), first = lines.findIndex(l => l.startsWith("@@ "));
  return lines.map((l, i) => first >= 0 && i > first && /^[ +-]/.test(l) && !l.endsWith("\r") && !lines[i + 1]?.startsWith("\\") ? `${l}\r` : l).join("\n");
}

// Pairs of places [i, j] where two lists have the same line, in order.
function common(a, b) {
  const out = [], work = [[0, a.length, 0, b.length]];
  while (work.length) {
    let [i, m, j, n] = work.pop();
    while (i < m && j < n && a[i] === b[j]) out.push([i++, j++]);
    while (i < m && j < n && a[m - 1] === b[n - 1]) out.push([--m, --n]);
    if (i >= m || j >= n) continue;
    // Lines that are there once on both sides tie the rest together.
    const seen = new Map(), at = (k, side, x) => { const s = seen.get(k) ?? [0, 0, 0, 0]; s[side]++; s[side + 2] = x; seen.set(k, s); };
    for (let x = i; x < m; x++) at(a[x], 0, x);
    for (let y = j; y < n; y++) at(b[y], 1, y);
    const once = [...seen.values()].filter(s => s[0] === 1 && s[1] === 1), piles = [], back = new Map();
    for (const s of once) {
      let lo = 0, hi = piles.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (piles[mid][3] < s[3]) lo = mid + 1; else hi = mid; }
      back.set(s, piles[lo - 1]); piles[lo] = s;
    }
    let to = [m, n];
    for (let s = piles[piles.length - 1]; s; s = back.get(s)) { out.push([s[2], s[3]]); work.push([s[2] + 1, to[0], s[3] + 1, to[1]]); to = [s[2], s[3]]; }
    if (to[0] !== m || to[1] !== n) work.push([i, to[0], j, to[1]]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}
// One file's patch without the lines whose only change is their ending (Windows or Unix
// style), which would hide the real edit. For showing, never for applying.
export function sameEnds(text) {
  const lines = text.replace(/\n$/, "").split("\n"), first = lines.findIndex(l => l.startsWith("@@ "));
  if (first < 0) return text;
  const out = lines.slice(0, first), cr = l => l.lines[0].endsWith("\r");
  let dels = [], adds = [];
  const flush = () => {
    const key = l => l.lines.map(x => x.replace(/\r$/, "")).join("\n").slice(1), put = l => out.push(...l.lines);
    if (dels.some(cr) !== adds.some(cr) || dels.every(cr) !== adds.every(cr)) {
      let i = 0, j = 0;
      for (const [x, y] of dels.length && adds.length ? common(dels.map(key), adds.map(key)) : []) {
        while (i < x) put(dels[i++]);
        while (j < y) put(adds[j++]);
        out.push(" " + adds[y].lines[0].slice(1), ...adds[y].lines.slice(1)); i++; j++;
      }
      dels = dels.slice(i); adds = adds.slice(j);
    }
    dels.forEach(put); adds.forEach(put); dels = []; adds = [];
  };
  for (const line of lines.slice(first)) {
    if (line[0] === "\\" && (adds.length || dels.length)) { (adds.length ? adds : dels).slice(-1)[0].lines.push(line); continue; }
    if (line[0] === "-") { if (adds.length) flush(); dels.push({ lines: [line] }); } else if (line[0] === "+") adds.push({ lines: [line] }); else { flush(); out.push(line); }
  }
  flush();
  return out.join("\n") + "\n";
}

const chunks = (list, n = 80) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const message = r => (r.stderr || r.stdout || `exit code ${r.code}`).trim();

export class Shelf {
  constructor(io, root) { this.io = io; this.root = root; this.dir = `${root}/${DIR}`; }

  git(args) { return this.io.exec("git", args, { cwd: this.root, timeout: 120000 }); }
  async must(args) { const r = await this.git(args); if (r.code !== 0) throw new Error(message(r)); return r.stdout; }

  // Make folders, copy and delete, which Herdr has no functions for.
  async files(op, ...paths) {
    const q = p => `'${p.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
    const r = this.io.windows
      ? await this.io.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; " + {
        mkdir: () => `[void][IO.Directory]::CreateDirectory(${q(paths[0])})`,
        copy: () => `[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName(${q(paths[1])})); [IO.File]::Copy(${q(paths[0])}, ${q(paths[1])}, $${paths[2] === "over"})`,
        remove: () => paths.map(p => `if (Test-Path -LiteralPath ${q(p)}) { Remove-Item -LiteralPath ${q(p)} -Recurse -Force }`).join("; "),
      }[op]()], { cwd: this.root })
      : op === "mkdir" ? await this.io.exec("mkdir", ["-p", "--", paths[0]], { cwd: this.root })
        : op === "remove" ? await this.io.exec("rm", ["-rf", "--", ...paths], { cwd: this.root })
          : await this.io.exec("sh", ["-c", 'mkdir -p -- "$(dirname -- "$2")" && { [ "$3" = over ] || [ ! -e "$2" ]; } && cp -- "$1" "$2"', "sh", ...paths], { cwd: this.root });
    if (r.code !== 0) throw new Error(message(r));
  }

  full(path) { return path.replace(/\\/g, "/").replace(MACRO, this.root); }
  xml(list) { return `${this.dir}/${list.name}.xml`; }

  // A shelf moved in the IDE's settings lives somewhere this doesn't look.
  async custom() {
    const text = await this.io.read(`${this.root}/.idea/workspace.xml`).catch(() => null);
    return Boolean(text && /name="USE_CUSTOM_SHELF_PATH"\s+value="true"/.test(text));
  }

  async load() {
    const listed = await this.must(["ls-files", "-z", "-o", "-c", "--", DIR]);
    const names = [...new Set(listed.split("\0"))].filter(p => p.endsWith(".xml") && p.split("/").length === 3);
    const lists = await Promise.all(names.map(async path => {
      const xml = await this.io.read(`${this.root}/${path}`).catch(() => null), list = xml && parseList(xml);
      if (!list) return null;
      const known = this.known?.get(list.path);
      Object.assign(list, { xml, file: `${this.root}/${path}` });
      const { files, patch } = known?.xml === xml ? known : await this.contents(list);
      return Object.assign(list, { files, patch });
    }));
    const found = lists.filter(Boolean).sort((a, b) => b.date - a.date);
    this.known = new Map(found.map(l => [l.path, l]));
    return found;
  }

  // One list by its name, or null when it's gone.
  async one(name) {
    const xml = await this.io.read(`${this.dir}/${name}.xml`).catch(() => null), list = xml && parseList(xml);
    return list ? Object.assign(list, await this.contents(list)) : null;
  }

  async contents(list) {
    const binaries = list.binaries.map(b => ({ path: b.after ?? b.before, status: !b.before ? "A" : !b.after ? "D" : "M", binary: b }));
    const patch = await this.io.read(this.full(list.path)).catch(() => undefined);
    if (typeof patch === "string") return { patch, files: [...splitPatch(patch), ...binaries] };
    if (patch === null) return { patch: null, files: binaries };
    // Too large to read here: git still can.
    const r = await this.git([...APPLY, "--numstat", "-z", this.full(list.path)]);
    return { patch: undefined, files: [...(r.code === 0 ? r.stdout.split("\0").filter(Boolean).map(l => ({ path: l.split("\t").slice(2).join("\t"), status: "M", text: null })) : []), ...binaries] };
  }

  async save(list, change) {
    const next = { ...list, ...change }, text = writeList(next);
    await this.io.write(list.file ?? this.xml(list), text, list.xml ?? null);
    return { ...next, xml: text };
  }

  // The first free name, like the IDE: Changes, Changes1, Changes2…
  async reserve(description) {
    const base = description.replace(/[^\p{L}\p{N}._ -]+/gu, "_").trim().slice(0, 60).replace(/[. ]+$/, "") || "Changes";
    const taken = new Set((await this.must(["ls-files", "-z", "-o", "-c", "--", DIR])).split("\0").map(p => (p.split("/")[2] ?? "").replace(/\.xml$/, "").toLowerCase()));
    for (let i = 0; ; i++) if (!taken.has(`${base}${i || ""}`.toLowerCase())) return `${base}${i || ""}`;
  }

  async create(description, patch, binaries, change = {}) {
    // A project the IDE never opened: ignore the same files it would.
    if ((await this.io.read(`${this.root}/.idea/.gitignore`).catch(() => "")) === null && !(await this.must(["ls-files", "-o", "-c", "--", ".idea"])).trim()) {
      await this.files("mkdir", this.dir);
      await this.io.write(`${this.root}/.idea/.gitignore`, "# Default ignored files\n/shelf/\n/workspace.xml\n", null);
    }
    const name = await this.reserve(description), folder = `${this.dir}/${name}`;
    await this.files("mkdir", folder);
    await this.io.write(`${folder}/shelved.patch`, patch, null);
    const kept = [];
    for (const b of binaries) {
      let shelved = null;
      if (b.from) {
        const file = b.after.split("/").pop(), dot = file.lastIndexOf("."), used = new Set(["shelved.patch", ...kept.map(k => k.shelved?.split("/").pop())]);
        let as = file;
        for (let i = 1; used.has(as); i++) as = dot > 0 ? `${file.slice(0, dot)}${i}${file.slice(dot)}` : `${file}${i}`;
        await this.files("copy", b.from, `${folder}/${as}`);
        shelved = `${MACRO}/${DIR}/${name}/${as}`;
      }
      kept.push({ before: b.before, after: b.after, shelved });
    }
    return { name, folder, date: Date.now(), recycled: false, toDelete: false, deleted: false, path: `${MACRO}/${DIR}/${name}/shelved.patch`, description, binaries: kept, ...change };
  }

  // Saves the files' changes as a list, then takes them out of the working tree.
  // Nothing is taken out until git has matched the saved patch to the files.
  async shelve(files, description) {
    if (!files.length) throw new Error("Nothing to shelve");
    if (files.some(f => f.conflict)) throw new Error("Resolve the conflicts first");
    if (await this.custom()) throw new Error("This project keeps its shelf in a custom folder (IDE settings), which isn't supported here");
    // The list on screen can be seconds old: a file committed or added since isn't what it was.
    const now = new Map();
    for (const part of chunks(files.map(f => f.path))) for (const f of parseStatus(await this.must(["--no-optional-locks", "-c", "core.fsmonitor=false", "--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...part]))) now.set(f.path, f);
    const moved = files.find(f => { const n = now.get(f.path); return !n || n.fresh !== Boolean(f.fresh) || n.status !== f.status; });
    if (moved) throw new Error(`Nothing was shelved: ${moved.path} has changed meanwhile. Try again.`);
    const tracked = files.filter(f => !f.fresh), texts = [], binary = new Set();
    for (const part of chunks(tracked.map(f => f.path))) {
      for (const line of (await this.must([...DIFF, "HEAD", "--numstat", "-z", "--", ...part])).split("\0")) if (line.startsWith("-\t-\t")) binary.add(line.slice(4));
      texts.push(await this.must([...DIFF, "HEAD", "--", ...part]));
    }
    for (const f of files.filter(f => f.fresh)) {
      const r = await this.git([...DIFF, "--no-index", "--", "/dev/null", f.path]);
      if (r.code > 1) throw new Error(message(r));
      if (/^Binary files /m.test(r.stdout)) binary.add(f.path); else texts.push(r.stdout);
    }
    const parts = splitPatch(texts.join("")).filter(p => !binary.has(p.path)), found = new Set(parts.map(p => p.path));
    if (parts.some(p => /^(index \S+ 160000|(new file|deleted file|old|new) mode 160000)/m.test(p.text))) throw new Error("Submodules can't be shelved");
    const lost = files.filter(f => !found.has(f.path) && !binary.has(f.path));
    if (lost.length) throw new Error(`Can't shelve ${lost[0].path}: git shows no change for it, or its name needs quoting`);
    // The IDE writes files without text changes last: its reader needs that.
    const hunks = p => /^@@ /m.test(p.text), ordered = [...parts.filter(hunks), ...parts.filter(p => !hunks(p))];
    const patch = ordered.map(p => (hunks(p) ? `Index: ${p.path}\n${"=".repeat(67)}\n` : "") + p.text).join("");
    const byPath = new Map(files.map(f => [f.path, f]));
    const binaries = [...binary].map(path => {
      const f = byPath.get(path), gone = f.status === "D";
      return { before: f.fresh || f.status === "A" ? null : path, after: gone ? null : path, from: gone ? null : `${this.root}/${path}` };
    });
    const list = await this.create(description, patch, binaries), saved = `${list.folder}/shelved.patch`;
    try {
      if (parts.length) {
        const seen = new Set((await this.must([...APPLY, "--numstat", "-z", saved])).split("\0").filter(Boolean).map(l => l.split("\t").slice(2).join("\t")));
        if (seen.size !== found.size || [...found].some(p => !seen.has(p))) throw new Error("the saved patch is incomplete");
        await this.must([...APPLY, "--check", "-R", saved]);
      }
      for (const b of list.binaries.filter(b => b.shelved)) {
        const [a, c] = (await this.must(["hash-object", "--no-filters", "--", this.full(b.shelved), `${this.root}/${b.after}`])).trim().split(/\s+/);
        if (a !== c) throw new Error(`${b.after} changed meanwhile`);
      }
      await this.save(list, {});
    } catch (e) {
      await this.files("remove", list.folder);
      throw new Error(`Nothing was shelved or changed: ${e?.message ?? e}`);
    }
    try {
      // Undoing the patch, not restoring files, so an edit made this very moment is never lost.
      if (parts.length) await this.must([...APPLY, "-R", saved]);
      const added = files.filter(f => binary.has(f.path) && (f.fresh || f.status === "A")), changed = files.filter(f => binary.has(f.path) && !added.includes(f));
      for (const part of chunks(changed.map(f => f.path))) await this.must(["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", ...part]);
      if (added.length) await this.files("remove", ...added.map(f => `${this.root}/${f.path}`));
      for (const part of chunks(tracked.filter(f => f.staged !== "none").map(f => f.path))) await this.must(["--literal-pathspecs", "reset", "-q", "--", ...part]);
      // With core.autocrlf, a file can match HEAD and still be listed as changed until
      // git looks at it again. Adding one without a difference only updates that record.
      for (const part of chunks(tracked.filter(f => f.status !== "A").map(f => f.path))) {
        const differs = new Set((await this.must([...DIFF, "HEAD", "--name-only", "-z", "--", ...part])).split("\0")), same = part.filter(p => !differs.has(p));
        if (same.length) await this.git(["--literal-pathspecs", "add", "--", ...same]);
      }
    } catch (e) { throw new Error(`Shelved as "${description}", but the files could not be reset: ${e?.message ?? e}`); }
    return list;
  }

  // Applies a list, or some of its files. All or nothing: git checks before it writes.
  async unshelve(list, only = null, keep = false) {
    const chosen = list.files.filter(f => !only || only.includes(f.path)), texts = chosen.filter(f => !f.binary), binaries = chosen.filter(f => f.binary);
    if (!chosen.length) throw new Error("Nothing to unshelve");
    const whole = chosen.length === list.files.length, saved = this.full(list.path);
    if (!whole && list.patch === undefined) throw new Error("This list is too large to take single files from. Unshelve all of it.");
    for (const f of binaries) {
      if (f.binary.after && !f.binary.shelved) throw new Error(`The shelf has no copy of ${f.path}`);
      if ((await this.must(["--literal-pathspecs", "status", "--porcelain", "--ignored", "--untracked-files=all", "--", f.path])).trim()) throw new Error(`${f.path} has changes of its own. Commit, shelve or roll them back first.`);
    }
    let temp = null;
    try {
      if (texts.length) {
        let from = saved;
        const scratch = async text => {
          temp ??= (await this.must(["rev-parse", "--path-format=absolute", "--git-path", "herdr-unshelve.patch"])).trim();
          await this.io.write(temp, text, await this.io.read(temp).catch(() => null));
          from = temp;
        };
        if (!whole) await scratch(texts.map(f => f.text).join(""));
        // The IDE saves patches with LF, and git would then mix line endings. Give files
        // that use CRLF a patch that does too, and fall back to the patch as it is.
        const plain = from, fixed = typeof list.patch !== "string" ? [] : await Promise.all(texts.map(async f => {
          const text = f.status === "A" ? null : await this.io.read(`${this.root}/${f.path}`).catch(() => null);
          return text?.includes("\r\n") && !/(^|[^\r])\n/.test(text) ? withCrlf(f.text) : f.text;
        }));
        const differs = fixed.some((t, i) => t !== texts[i].text);
        if (differs) await scratch(fixed.join(""));
        let check = await this.git([...APPLY, "--check", from]);
        if (check.code !== 0 && differs) {
          if (whole) from = plain; else await scratch(texts.map(f => f.text).join(""));
          check = await this.git([...APPLY, "--check", from]);
        }
        if (check.code !== 0) throw new Error(`Nothing was changed. These files have moved on since the shelf was made; unshelve in the IDE to merge them.\n${message(check)}`);
        await this.must([...APPLY, from]);
      }
      for (const f of binaries) {
        if (f.binary.after) await this.files("copy", this.full(f.binary.shelved), `${this.root}/${f.path}`, "over");
        else await this.files("remove", `${this.root}/${f.path}`);
      }
    } finally { if (temp) await this.files("remove", temp).catch(() => {}); }
    // New files go under version control again, as the IDE does.
    for (const part of chunks(chosen.filter(f => f.status === "A" || f.status === "R").flatMap(f => f.from ? [f.from, f.path] : [f.path]))) await this.git(["--literal-pathspecs", "add", "--", ...part]);
    if (!keep) await this.takeOut(list, only, { recycled: true });
  }

  // Marks a list unshelved or deleted. For some of its files, those move to a
  // list of their own with that mark, as in the IDE.
  async takeOut(list, only, mark) {
    const out = list.files.filter(f => !only || only.includes(f.path)), rest = list.files.filter(f => !out.includes(f));
    if (!rest.length) { await this.save(list, { ...mark, date: Date.now() }); return; }
    if (typeof list.patch !== "string") throw new Error("This list is too large to split");
    const text = files => files.filter(f => !f.binary).map(f => f.text).join("");
    const copies = out.filter(f => f.binary).map(({ binary: b }) => ({ before: b.before, after: b.after, from: b.shelved ? this.full(b.shelved) : null }));
    const moved = await this.create(list.description, text(out), copies, mark);
    await this.save(moved, {});
    await this.io.write(this.full(list.path), text(rest), list.patch);
    this.known?.delete(list.path);
    await this.save(list, { binaries: rest.filter(f => f.binary).map(f => f.binary) });
  }

  remove(list, only = null) { return this.takeOut(list, only, { deleted: true }); }
  restore(list) { return this.save(list, { deleted: false, recycled: false, date: Date.now() }); }
  rename(list, description) { return this.save(list, { description }); }

  // Gone for good: only ever this list's own folder and description.
  async erase(list) {
    const folder = `${this.dir}/${list.name}`, patch = this.full(list.path);
    if (!list.name || /[\\/]|^\.+$/.test(list.name)) throw new Error("Unexpected list name");
    await this.files("remove", list.file, patch.startsWith(`${folder}/`) ? folder : patch.startsWith(`${this.dir}/`) ? patch : list.file);
  }
}
