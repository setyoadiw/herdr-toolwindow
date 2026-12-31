// One check of a repository, shared by every panel. Whoever needs it first runs
// it; the others wait for that same answer or reuse it while it is recent.
// `io` is { exec, read, changes, now } so this runs without Herdr too:
// changes() counts the git commands that may have changed something.
import { REF_FORMAT } from "./git.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "--literal-pathspecs"];
const EVERY = 3000, SILENT = 1500;
const OPERATIONS = [["rebase-merge/head-name", "rebase"], ["rebase-apply/applying", "am"], ["rebase-apply/next", "rebase"], ["MERGE_HEAD", "merge"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]];

export function makeState(io) {
  const looks = new Map(), roots = new Map(), gitDirs = new Map();
  let next = 1;
  const place = (dir, on) => JSON.stringify([dir, on ?? null]);
  const settled = l => Boolean(l.value || l.error);
  // Big repositories, where a check takes long, are checked less often.
  const pause = l => Math.max(EVERY, 5 * (l.ended - l.began));
  // Closing a panel stops its work midway, so whoever runs a check keeps saying so.
  const dead = l => !settled(l) && io.now() - l.beat > SILENT;
  const old = l => settled(l) ? l.changes !== io.changes() || io.now() - l.ended >= pause(l) : l.changes !== io.changes() || dead(l);

  async function share(map, key, fresh, work, sleep) {
    let l = map.get(key);
    if (!l || fresh || old(l)) {
      l = { id: next++, began: io.now(), beat: io.now(), ended: 0, changes: io.changes(), value: null, error: null };
      map.set(key, l);
      (async () => { while (!settled(l)) { l.beat = io.now(); await sleep(200); } })().catch(() => {});
      try { l.value = await work(); } catch (e) { l.error = e ?? new Error("Git did not answer"); }
      l.ended = io.now();
    } else while (!settled(l)) {
      if (dead(l)) return share(map, key, false, work, sleep);
      await sleep(20);
    }
    if (l.error) throw l.error;
    return { ...l.value, id: l.id };
  }

  async function check(root, on) {
    const git = args => io.exec("git", [...READ, ...args], { cwd: root, on });
    const must = async args => { const r = await git(args); if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim()); return r.stdout; };
    const key = place(root, on);
    if (!gitDirs.has(key)) gitDirs.set(key, (await must(["rev-parse", "--absolute-git-dir"])).trim());
    const file = name => io.read(`${gitDirs.get(key)}/${name}`, on).catch(() => null);
    const [refs, status, config, at, ...found] = await Promise.all([
      must(["for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes", "refs/tags"]),
      must(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]),
      file("config"), file("HEAD"), ...OPERATIONS.map(([name]) => file(name))]);
    // HEAD names a branch, whose commit is in the list just read.
    const name = /^ref: (refs\/heads\/\S+)\s*$/.exec(at ?? "")?.[1], line = name && refs.split("\n").find(l => l.startsWith(`${name}\t`));
    let head = line ? line.split("\t")[1] : /^[0-9a-f]{40,64}\s*$/.test(at ?? "") ? at.trim() : null, operation = OPERATIONS.find((_o, i) => found[i] !== null)?.[1] ?? null;
    if (!head) { const r = await git(["rev-parse", "-q", "--verify", "HEAD"]); head = r.code === 0 ? r.stdout.trim() : ""; }
    if (at === null) // the git folder can't be read as files: ask git
      for (const [ref, op] of OPERATIONS.slice(-3)) if (!operation && (await git(["rev-parse", "-q", "--verify", ref])).code === 0) operation = op;
    return { refs, status, head, operation, config };
  }

  return {
    // { root } or { root: null } when the folder isn't in a repository.
    root: (cwd, on, sleep) => share(roots, place(cwd, on), false, async () => {
      const r = await io.exec("git", ["rev-parse", "--show-toplevel", "--absolute-git-dir"], { cwd, on });
      if (r.code !== 0) return { root: null };
      const [root, dir] = r.stdout.trim().split(/\r?\n/);
      if (dir) gitDirs.set(place(root, on), dir);
      return { root };
    }, sleep),
    // { id, refs, status, head, operation, config }. `fresh`: files changed just now.
    look: (root, on, sleep, fresh = false) => share(looks, place(root, on), fresh, () => check(root, on), sleep),
    // Is there something a panel that last saw `id` should fetch?
    news(root, on, id) { const l = looks.get(place(root, on)); return !l || old(l) || (settled(l) && l.id !== id); },
    // The last answer's files while it's still recent, else null. Never runs git.
    recent(root, on) { const l = looks.get(place(root, on)); return l?.value && !old(l) ? l.value.status : null; },
    status(root, on) { return looks.get(place(root, on))?.value?.status ?? null; },
  };
}
