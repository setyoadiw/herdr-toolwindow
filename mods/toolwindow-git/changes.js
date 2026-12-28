// Actions on some of a commit's files: apply or undo only their changes, or take
// the files as they were. git(args) -> { code, stdout, stderr }, run in the
// repository's top folder. files: { status, path, from }, as parseNameStatus gives.
const LITERAL = "--literal-pathspecs";
export const pathsOf = files => [...new Set(files.flatMap(f => f.from ? [f.from, f.path] : [f.path]))];
const fits = paths => { if (paths.reduce((n, p) => n + p.length + 3, 0) > 24000) throw new Error("Too many files at once. Choose fewer."); return paths; };
const need = r => { if (r.code !== 0) throw new Error(r.stderr.replace(/^(hint|warning):.*$\r?\n?/gm, "").trim() || r.stdout.trim() || `git exited with ${r.code}`); return r.stdout; };

// Puts the changes from `from` (null: nothing) to `to` into the files on disk, or
// takes them out with `undo`. All or nothing; other edits in the files stay.
export async function applyChanges(git, { from, to, files, undo = false }) {
  const paths = fits(pathsOf(files)), patch = `${need(await git(["rev-parse", "--absolute-git-dir"])).trim()}/herdr-changes.patch`;
  const flags = ["--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `--output=${patch}`];
  need(await git([LITERAL, ...(from ? ["diff", "-M", ...flags, from, to] : ["diff-tree", "--root", "-r", "-p", "--no-commit-id", ...flags, to]), "--", ...paths]));
  const apply = (back, ...more) => git(["apply", "--whitespace=nowarn", ...(back ? ["-R"] : []), ...more, patch]);
  const r = await apply(undo);
  if (r.code !== 0) {
    if ((await apply(!undo, "--check")).code === 0) return { none: true };
    const names = [...new Set([...r.stderr.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+|: .*)$/gm)].map(m => m[1]))];
    throw new Error(/already exists in working directory/.test(r.stderr) ? `${names[0]} already exists` : `${names[0] ?? "A file"} is too different now, so nothing was changed`);
  }
  // Files that came into being belong to git, like the others.
  const made = files.flatMap(f => undo ? (f.status === "D" ? [f.path] : f.status === "R" ? [f.from] : []) : ["A", "R", "C"].includes(f.status) ? [f.path] : []);
  if (made.length) need(await git([LITERAL, "add", "-f", "--", ...made]));
  // One that went away again, and that HEAD doesn't have, leaves nothing behind.
  const gone = files.flatMap(f => undo ? (["A", "R", "C"].includes(f.status) ? [f.path] : []) : f.status === "D" ? [f.path] : f.status === "R" ? [f.from] : []);
  if (gone.length) {
    const kept = new Set((await git([LITERAL, "ls-tree", "-r", "-z", "--name-only", "HEAD", "--", ...gone])).stdout.split("\0")), left = gone.filter(p => !kept.has(p));
    if (left.length) need(await git([LITERAL, "rm", "--cached", "-q", "-f", "--ignore-unmatch", "--", ...left]));
  }
  return { none: false };
}

// The files as they were at a commit, replacing what is on disk.
export async function takeFiles(git, { at, paths }) {
  fits(paths);
  const known = new Set(need(await git([LITERAL, "ls-files", "-z", "--", ...paths])).split("\0"));
  need(await git([LITERAL, "restore", `--source=${at}`, "--worktree", "--", ...paths]));
  const made = paths.filter(p => !known.has(p));
  if (made.length) need(await git([LITERAL, "add", "-f", "--", ...made]));
}

// Steps for rewrite.js's plan, run right after a commit was picked. Each one commits
// what it changes: a rebase stops at a step that leaves files changed.
const quote = path => { if (/[\r\n]/.test(path)) throw new Error("A file name with a line break can't be used here"); return `'${path.replace(/'/g, "'\\''")}'`; };
const put = (at, files) => `git ${LITERAL} restore --source=${at} --staged --worktree -- ${fits(pathsOf(files)).map(quote).join(" ")}`;
export const leaveOut = files => [`${put("HEAD^", files)} && git commit --amend --no-edit --allow-empty --no-verify -q`];
export const splitOff = (hash, files) => [...leaveOut(files), `${put(hash, files)} && git commit --no-verify -q -C ${hash}`];
