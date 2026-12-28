// What a diff shows, asked of git: lists of files and one file's lines. `exec` is
// given, so this runs without Herdr too. Targets are described in diff.js.
import { parseNameStatus, parseStatus, parseDiff, workDiffArgs, wholeDiff, MOST } from "./git.js";
import { Shelf, sameEnds } from "./shelf.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.suppressBlankEmpty=false", "--literal-pathspecs"];
const FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color"];
// Otherwise a file saved with other line endings looks changed from top to bottom.
const ENDS = "--ignore-cr-at-eol";
const note = text => [{ kind: "", text }];

const SIDES = f => ({ ...f, sides: f.fresh ? ["", "Unversioned"] : ["HEAD", "Working tree"] });
export const workFiles = files => files.map(SIDES);

// A shelf's files. Only its name is kept for after a restart, not its text.
export const shelfFiles = files => files.map(f => ({ ...f, sides: [f.status === "A" ? "" : "Before", "Shelved"] }));

export function makeLoader(exec, readFile) {
  const gitOf = ({ root, on }) => args => exec("git", [...READ, ...args], { cwd: root, on });
  // read(flags) gives git's text for the file. `memo` keeps the last one: when that's
  // still the same there's nothing to work out again, and { same } is thrown.
  async function lines(read, memo) {
    const rows = await wholeDiff(async more => {
      const out = await read([ENDS, ...more]);
      if (memo && more.length) { if (out && out === memo.out) throw { same: true }; memo.out = out; }
      return out;
    });
    if (rows.some(r => r.kind) || !rows[0]?.none) return rows;
    const all = await wholeDiff(read), lone = kind => Boolean(all.findLast(r => r.kind === kind)?.end);
    if (!all.some(r => r.kind)) return rows;
    // That flag also hides a line break added or removed at the very end.
    return lone("-") !== lone("+") ? all : note("Only the line endings changed (Windows or Unix style)");
  }
  async function work(target, f, memo) {
    const git = gitOf(target);
    // Added to git since: it's like any other file now. Before the first commit all files are new.
    const head = (await git(["rev-parse", "-q", "--verify", "HEAD"])).code === 0, fresh = !head || (f.fresh && !(await git(["ls-files", "--", f.path])).stdout);
    return lines(async more => {
      const r = await git(workDiffArgs({ ...f, fresh }, head, more));
      if (fresh && !r.stdout && /could not access/i.test(r.stderr)) throw new Error("This file isn't there any more");
      if (r.code > (fresh ? 1 : 0)) throw new Error(r.stderr.trim());
      return r.stdout;
    }, memo);
  }
  const shelved = async t => { const l = t.shelf ? await new Shelf({ exec, read: readFile }, t.root).one(t.shelf) : null; return l && shelfFiles(l.files); };
  async function shelf(target, f) {
    if (f.text === undefined && !f.binary) {
      f = (await shelved(target))?.find(x => x.path === f.path);
      if (!f) return note("This change isn't on the shelf any more");
    }
    if (f.binary) return note("Binary file");
    if (!f.text) return note("This shelf is too large to preview");
    const rows = parseDiff(sameEnds(f.text), MOST);
    return rows.some(r => r.kind === "+" || r.kind === "-") || !/^@@ /m.test(f.text) ? rows : note("Only the line endings changed (Windows or Unix style)");
  }
  function commit(target, file, memo) {
    const git = gitOf(target), paths = ["--", ...(file.from ? [file.from] : []), file.path];
    return lines(async more => {
      const flags = [...FLAGS, ...more];
      const r = await git([...(target.from ? ["diff", "-M", ...flags, target.from, ...(target.to ? [target.to] : [])] : ["diff-tree", "--root", "-p", "--no-commit-id", ...flags, target.to]), ...paths]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      return r.stdout;
    }, memo);
  }
  return {
    // Rows, or null when git's answer is still the one in `memo`.
    async file(target, f, memo) {
      if (target.kind === "shelf") return shelf(target, f);
      try { return await (target.kind === "work" ? work : commit)(target, f, memo); } catch (e) { if (e?.same) return null; if (memo) memo.out = null; throw e; }
    },
    async files(t) {
      const git = gitOf(t);
      if (t.kind === "shelf") return shelved(t);
      if (t.kind === "work") { const r = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]); return r.code === 0 ? workFiles(parseStatus(r.stdout)) : null; }
      const r = await git(!t.from ? ["diff-tree", "--root", "-r", "--no-commit-id", "--name-status", "-z", t.to] : ["diff", "--name-status", "-z", "-M", t.from, ...(t.to ? [t.to] : []), "--"]);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      return parseNameStatus(r.stdout);
    },
  };
}
