// Rewriting commits: a plan for `git rebase -i`, made here and run without an editor.
// entries: oldest first, { hash, subject, action, message }. A squash adds its message
// to the commit it goes into; a fixup drops it. `then` is commands to run after a pick,
// and `named` the message for the commit the last of them made.
const kept = e => e.action === "pick" || e.action === "reword";
const joins = e => e.action === "squash" || e.action === "fixup";

export function problem(entries) {
  const first = entries.find(e => e.action !== "drop");
  return first && joins(first) ? "The first commit has nothing to be squashed into" : null;
}

// -> { todo, messages }: message n is used by the plan's nth `exec` line.
export function plan(entries) {
  const lines = [], messages = [];
  const file = n => `"$(git rev-parse --git-dir)/herdr-message-${n}"`;
  for (let i = 0; i < entries.length;) {
    const e = entries[i++];
    if (!kept(e)) { lines.push(`drop ${e.hash}`); continue; }
    lines.push(`pick ${e.hash}`);
    for (const command of e.then ?? []) lines.push(`exec ${command}`);
    if (e.named) { lines.push(`exec git commit --amend --only --allow-empty --no-verify -q -F ${file(messages.length)}`); messages.push(e.named.trim() + "\n"); }
    const parts = [e.message.trim()], dropped = [];
    let changed = e.action === "reword";
    for (; i < entries.length && !kept(entries[i]); i++) {
      if (entries[i].action === "drop") { dropped.push(`drop ${entries[i].hash}`); continue; }
      lines.push(`fixup ${entries[i].hash}`);
      if (entries[i].action === "squash" && entries[i].message.trim()) { parts.push(entries[i].message.trim()); changed = true; }
    }
    if (changed) { lines.push(`exec git commit --amend --only --allow-empty --no-verify -q -F ${file(messages.length)}`); messages.push(parts.join("\n\n") + "\n"); }
    lines.push(...dropped);
  }
  return { todo: lines.join("\n") + "\n", messages };
}

// Puts "fixup! X" and "squash! X" commits after the X they belong to.
export function arrange(entries) {
  const out = [];
  for (const e of entries) {
    const m = /^(fixup|squash)! (.+)$/.exec(e.subject), of = m?.[2].replace(/^((fixup|squash)! )+/, "");
    const at = m ? out.findIndex(o => o.subject === of || (/^[0-9a-f]{7,40}$/.test(of) && o.hash.startsWith(of))) : -1;
    if (at < 0) { out.push(e); continue; }
    let to = at + 1;
    while (out[to] && joins(out[to])) to++;
    const rest = e.message.split("\n").slice(1).join("\n").trim();
    out.splice(to, 0, { ...e, action: m[1] === "squash" && rest ? "squash" : "fixup", message: rest });
  }
  return out;
}

// io: git(args) -> { code, stdout, stderr }, write(path, text). base: the commit
// before the first entry, or null for the very first commit. head: what the branch
// pointed at when the plan was made.
export async function rewrite(io, { base, entries, head }) {
  const bad = problem(entries);
  if (bad) throw new Error(bad);
  if (!base && entries.every(e => e.action === "drop")) throw new Error("At least one commit has to stay");
  const must = async args => { const r = await io.git(args); if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim()); return r.stdout.trim(); };
  if (await must(["rev-parse", "HEAD"]) !== head) throw new Error("The branch has moved since. Try again.");
  const dir = await must(["rev-parse", "--absolute-git-dir"]), { todo, messages } = plan(entries);
  await io.write(`${dir}/herdr-todo`, todo);
  for (let n = 0; n < messages.length; n++) await io.write(`${dir}/herdr-message-${n}`, messages[n]);
  const r = await io.git(["-c", `sequence.editor=f() { cp "$(git rev-parse --git-dir)/herdr-todo" "$1"; }; f`, "-c", "core.editor=true", "-c", "rebase.updateRefs=false", "-c", "advice.mergeConflict=false",
    "rebase", "-i", "--autostash", "--no-autosquash", "--no-rebase-merges", "--empty=keep", ...(base ? [base] : ["--root"])]);
  const said = `${r.stdout}\n${r.stderr}`;
  if (r.code !== 0) {
    if (/CONFLICT|could not apply/i.test(said)) throw new Error("The commits conflict. Fix the files and choose Continue, or Abort to put everything back.");
    throw new Error(said.split(/[\r\n]+/).filter(l => l && !/^(hint:|Rebasing|Executing)/.test(l)).join("\n") || "The rebase stopped");
  }
  if (/autostash resulted in conflicts/i.test(said)) return "Done, but your uncommitted changes conflict with the result. Git kept them safe in the stash (git stash pop).";
  return null;
}

// A remote's address as a web page of this commit, or null. Never keeps a login in it.
export function webPage(url, hash) {
  let m = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(:\d+)?\/(.+)$/.exec(url), port = "";
  if (m) port = /^https?:/.test(url) ? m[2] ?? "" : "";
  else { m = /^(?:[^@/\\]+@)?([^:/\\]+\.[^:/\\]+):()?(.+)$/.exec(url); if (!m) return null; }
  const host = m[1].replace(/^(github|gitlab|bitbucket)\.(com|org)-.+$/, "$1.$2"), path = m[3].replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  return { host, url: `https://${host}${port}/${path}/${/gitlab/.test(host) ? "-/commit" : /bitbucket/.test(host) ? "commits" : "commit"}/${hash}` };
}
