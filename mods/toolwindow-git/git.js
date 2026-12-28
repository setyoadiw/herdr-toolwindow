// Parsing and graph layout: no UI, no Herdr calls.

export const LOG_FORMAT = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e";

export function parseLog(out) {
  return out.split("\x1e").map(s => s.replace(/^\r?\n/, "")).filter(Boolean).map(line => {
    const [hash, parents, author, email, at, refs, subject] = line.split("\x1f");
    return { hash, parents: parents ? parents.split(" ") : [], author, email, at: Number(at) * 1000, refs: parseRefs(refs), subject: subject ?? "" };
  });
}

// Decorations from --decorate=full.
export function parseRefs(text) {
  const refs = [];
  for (let name of (text ?? "").split(", ").filter(Boolean)) {
    let head = false;
    if (name.startsWith("HEAD -> ")) { head = true; name = name.slice(8); }
    if (name.startsWith("tag: refs/tags/")) refs.push({ kind: "tag", name: name.slice(15) });
    else if (name.startsWith("refs/heads/")) refs.push({ kind: "local", name: name.slice(11), head });
    else if (name.startsWith("refs/remotes/")) { if (!name.endsWith("/HEAD")) refs.push({ kind: "remote", name: name.slice(13) }); }
    else if (name === "HEAD") refs.push({ kind: "head", name: "HEAD", head: true });
  }
  return refs;
}

// One row per commit: its column, color, and line pieces [x1, y1, x2, y2, color],
// x in lanes and y from 0 (row top) to 1 (row bottom). The dot sits at y 0.5.
export function layoutGraph(commits) {
  const lanes = []; // { want: hash, color } or null
  let colors = 0;
  const free = () => { const i = lanes.indexOf(null); return i < 0 ? lanes.length : i; };
  return commits.map(({ hash, parents }) => {
    let col = lanes.findIndex(l => l?.want === hash);
    const fresh = col < 0;
    if (fresh) { col = free(); lanes[col] = { want: hash, color: colors++ }; }
    const color = lanes[col].color, lines = [];
    lanes.forEach((lane, i) => {
      if (!lane) return;
      if (lane.want === hash) {
        if (!(fresh && i === col)) lines.push([i, 0, col, 0.5, lane.color]);
        lanes[i] = null;
      } else lines.push([i, 0, i, 1, lane.color]);
    });
    parents.forEach((parent, n) => {
      if (n === 0) {
        lanes[col] = { want: parent, color };
        lines.push([col, 0.5, col, 1, color]);
        return;
      }
      let to = lanes.findIndex(l => l?.want === parent);
      if (to < 0) { to = free(); lanes[to] = { want: parent, color: colors++ }; }
      lines.push([col, 0.5, to, 1, lanes[to].color]);
    });
    while (lanes.length && !lanes[lanes.length - 1]) lanes.pop();
    return { col, color, lines, width: 1 + Math.max(col, ...lines.map(l => Math.max(l[0], l[2]))) };
  });
}

// `for-each-ref` rows, tab separated.
export const REF_FORMAT = "%(refname)%09%(objectname)%09%(upstream:short)%09%(upstream:track,nobracket)%09%(HEAD)%09%(symref)";
export function parseBranches(out) {
  const res = { local: [], remote: [], tag: [] };
  for (const line of out.split("\n").filter(Boolean)) {
    const [ref, hash, upstream, track, head, symref] = line.replace(/\r$/, "").split("\t");
    if (symref) continue;
    const kind = ref.startsWith("refs/heads/") ? "local" : ref.startsWith("refs/remotes/") ? "remote" : "tag";
    const name = ref.replace(/^refs\/(heads|remotes|tags)\//, "");
    res[kind].push({ kind, ref, name, hash, upstream, head: head === "*", ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0) });
  }
  return res;
}

// `diff --name-status -z`
export function parseNameStatus(out) {
  const parts = out.split("\0"), files = [];
  for (let i = 0; i < parts.length && parts[i];) {
    const status = parts[i++][0];
    if (status === "R" || status === "C") { const from = parts[i++]; files.push({ status, from, path: parts[i++] }); }
    else files.push({ status, path: parts[i++] });
  }
  return files;
}

// `status --porcelain=v1 -z --no-renames`
export function parseStatus(out) {
  // "?? folder/" is a repository of its own, such as a worktree: not files to commit here.
  return out.split("\0").filter(e => e && !(e.startsWith("??") && e.endsWith("/"))).map(entry => {
    const x = entry[0], y = entry[1], path = entry.slice(3), fresh = x === "?";
    const conflict = x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
    return {
      path, fresh, conflict,
      status: conflict ? "U" : fresh || x === "A" || y === "A" ? "A" : x === "D" || y === "D" ? "D" : "M",
      staged: conflict || fresh || x === " " ? "none" : y === " " ? "all" : "some",
    };
  });
}

// Lines longer than this are cut: a minified file can be one line of a megabyte.
const WIDE = 1500;
const untab = text => (text.length > WIDE ? text.slice(0, WIDE).replace(/[\uD800-\uDBFF]$/, "") + " … (long line cut)" : text).replace(/\t/g, "    ").replace(/\r$/, "");
export function parseDiff(out, most = 3000) {
  const all = out.replace(/\n$/, "").split("\n"), first = all.findIndex(l => l.startsWith("@@"));
  if (first < 0) {
    const text = /^(Binary files|GIT binary patch)/m.test(out) ? "Binary file changed" : /^similarity index 100%/m.test(out) ? "The file was renamed, its text is the same" : /^rename from /m.test(out) ? "The file was moved or renamed, its text is the same" : /^old mode/m.test(out) ? "Only the file's mode changed (such as executable)" : /^new file mode/m.test(out) ? "The new file is empty" : /^deleted file mode/m.test(out) ? "The deleted file was empty" : null;
    return [{ kind: "", text: text ?? "No text changes", none: text === null }];
  }
  // How many lines of each side the current part still has: what comes after them isn't text.
  let a = 0, b = 0, olds = 0, news = 0;
  const rows = [];
  for (let i = first; i < all.length && rows.length < most; i++) {
    const line = all[i], hunk = olds > 0 || news > 0 ? null : /^@@+ -(\d+)(?:,(\d+))? .*?\+(\d+)(?:,(\d+))?/.exec(line);
    if (hunk) { a = Number(hunk[1]); b = Number(hunk[3]); olds = Number(hunk[2] ?? 1); news = Number(hunk[4] ?? 1); rows.push({ kind: "@", text: line }); continue; }
    if (line[0] === "\\") { const last = rows[rows.length - 1]; if (last && "-+ ".includes(last.kind)) last.end = true; continue; }
    if (olds <= 0 && news <= 0) continue; // the headings of another part
    const text = untab(line.slice(1)) || " ";
    if (line[0] === "-") { olds--; rows.push({ kind: "-", a: a++, text }); }
    else if (line[0] === "+") { news--; rows.push({ kind: "+", b: b++, text }); }
    else { olds--; news--; rows.push({ kind: " ", a: a++, b: b++, text }); }
  }
  if (all.length - first > most) rows.push({ kind: "", text: `… diff cut at ${most.toLocaleString("en-US")} lines` });
  return rows;
}

// The whole file with its changes, or only the changed parts when it's huge.
// read(flags) runs the diff with those flags and gives its text.
export const MOST = 12000; // Herdr stops code that takes over half a second
export async function wholeDiff(read) {
  let out;
  try { out = await read(["-U1000000"]); } catch (e) { if (e?.same) throw e; return parseDiff(await read([]), MOST); } // more than a program may print
  let lines = 0;
  for (let at = -1; lines <= MOST && (at = out.indexOf("\n", at + 1)) >= 0;) lines++;
  return parseDiff(lines > MOST ? await read([]) : out, MOST);
}

// A working-tree file against HEAD. `--no-index` exits with 1 when files differ.
export function workDiffArgs(file, hasHead, more = []) {
  const flags = ["--no-ext-diff", "--no-textconv", "--no-color", ...more];
  return file.fresh ? ["diff", "--no-index", ...flags, "--", "/dev/null", file.path] : ["diff", ...flags, ...(hasHead ? ["HEAD"] : ["--cached"]), "--", file.path];
}

const two = n => String(n).padStart(2, "0");
export function when(ms) {
  const d = new Date(ms), now = new Date(), clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400000);
  if (days === 0) return `Today ${clock}`;
  if (days === 1) return `Yesterday ${clock}`;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`;
}

// Slash paths as folder rows: { dir, id, name, depth, items, open } or { item, name, depth }.
// `compact` joins folders that hold only one folder (backend/internal/routes).
export function treeRows(items, pathOf, { closed = new Set(), prefix = "", depth = 0, compact = false, first = () => false } = {}) {
  const root = { dirs: new Map(), leaves: [], items };
  for (const item of items) {
    const parts = pathOf(item).split("/"), name = parts.pop();
    let node = root;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), leaves: [], items: [] });
      node = node.dirs.get(part);
      node.items.push(item);
    }
    node.leaves.push({ item, name });
  }
  const rows = [], order = (a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1;
  const walk = (node, at, depth) => {
    const leaves = [...node.leaves].sort((a, b) => order(a.name, b.name)), leaf = l => rows.push({ item: l.item, name: l.name, depth });
    leaves.filter(l => first(l.item)).forEach(leaf);
    for (let [name, dir] of [...node.dirs].sort((a, b) => order(a[0], b[0]))) {
      while (compact && !dir.leaves.length && dir.dirs.size === 1) { const [[next, child]] = dir.dirs; name += `/${next}`; dir = child; }
      const id = `${at}/${name}`, open = !closed.has(id);
      rows.push({ dir: true, id, name, depth, items: dir.items, open });
      if (open) walk(dir, id, depth + 1);
    }
    leaves.filter(l => !first(l.item)).forEach(leaf);
  };
  walk(root, prefix, depth);
  return rows;
}

// Labels for one commit: a branch and its remote twin share one ("origin & main").
export function refLabels(refs) {
  const out = [], used = new Set();
  for (const r of refs.filter(r => r.kind === "local" || r.kind === "head")) {
    const twin = refs.find(x => x.kind === "remote" && x.name.slice(x.name.indexOf("/") + 1) === r.name);
    if (twin) used.add(twin);
    out.push({ ...r, name: twin ? `${twin.name.split("/")[0]} & ${r.name}` : r.name });
  }
  out.sort((a, b) => Number(Boolean(b.head)) - Number(Boolean(a.head)));
  return [...out, ...refs.filter(r => (r.kind === "remote" && !used.has(r)) || r.kind === "tag")];
}
