// JetBrains' Commit tool window for Herdr's Changes panel: tick files, write a
// message, commit; and a Shelf tab on the IDE's own shelf (shelf.js).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, readTextFile, writeTextFile, watchFolder, theme, settings, window as win, run, checking, notify } from "herdr";
import { exec, repo } from "./console.js";
import { REF_FORMAT, parseBranches, parseStatus, treeRows } from "./git.js";
import { icon, own, fileIcon, folderIcon, checkBox, menuView } from "./ui.js";
import { openDialog } from "./dialog.js";
import { showDiff as openDiff, workFiles, shelfFiles, inOrder } from "./diff.js";
import { tabPlace } from "./tabs.js";
import { saveEditors } from "./editor.js";
import { Shelf } from "./shelf.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "--literal-pathspecs"];
const drafts = new Map(); // message being written, per repository
const idOf = (root, on) => root ? JSON.stringify([root, on ?? null]) : null;
const count = n => `${n} file${n === 1 ? "" : "s"}`;
const plural = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
const chunks = list => Array.from({ length: Math.ceil(list.length / 80) }, (_, i) => list.slice(i * 80, i * 80 + 80));
const remember = (key, value) => localStorage.setItem(`commit.${key}`, JSON.stringify(value));
const recall = (key, usual) => { try { return JSON.parse(localStorage.getItem(`commit.${key}`)) ?? usual; } catch { return usual; } };
function ago(ms) {
  const min = Math.floor((Date.now() - ms) / 60000);
  return min < 1 ? "moments ago" : min < 60 ? `${plural(min, "minute")} ago` : min < 1440 ? `${plural(Math.floor(min / 60), "hour")} ago` : min < 43200 ? `${plural(Math.floor(min / 1440), "day")} ago` : new Date(ms).toLocaleDateString();
}
// The folder in use: the focused terminal's. When the keyboard is in a panel, the
// terminal last used in this tab, so clicking around never changes the project.
let lastPane = null, wanted = false;
export function location() {
  const space = spaces().find(s => s.active), f = focused(), all = panes();
  if (f?.pane === null && f.terminal) return { cwd: f.cwd || space?.folder, on: f.terminal.includes("/") ? f.terminal.split("/")[0] : null };
  const tab = space?.tabs.find(t => t.active)?.id, mine = all.filter(p => p.tab === tab && p.terminal && p.cwd);
  const pane = mine.find(p => p.pane === f?.pane) ?? mine.find(p => p.pane === lastPane) ?? mine[0];
  if (pane) lastPane = pane.pane;
  const diff = !pane && tabPlace(tab); // a diff tab has no terminal
  if (diff) return diff;
  return { cwd: pane?.cwd || space?.folder, on: space?.machine ?? null };
}

// Opens the panel at the right, on its Commit tab, ready to type.
// ask: { target: { hash, subject }, squash } or { message }.
export function showCommit(ask = {}) {
  wanted = ask; remember("tab", "commit");
  run("layout.select", { stack: "panel-body", child: "changes" });
  run("layout.show", { id: "panel" });
}

export class CommitPanel {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.size = { width: 368, height: 700 };
    this.tab = recall("tab", "commit");
    this.view = { folders: false, fresh: true, unshelved: false, ...recall("view", {}) };
    this.signoff = recall("signoff", false);
    this.scroll = ScrollHandle.new();
    this.message = TextareaState.new({ placeholder: "Commit Message", rows: 6 });
    this.message.on("change", (_e, cx) => { if (this.root) drafts.set(this.id(), this.message.value()); cx.notify(); });
    this.message.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.message.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.kept = new Map(); // ticks, folds, Amend and message, per repository
    this.reset(null);
    if (checking()) return;
    this.refresh(cx);
    // Work started inside another task can't always redraw this panel itself.
    cx.timer.every(150, cx => { this.answer(cx); if (this.stale) { this.stale = false; cx.notify(); } });
    cx.timer.every(500, cx => {
      if (win()?.active === false || win()?.visible === false) return;
      if (JSON.stringify(location()) !== this.key || this.dirty || Date.now() >= this.due || (this.root && this.tab === "commit" && (repo.status(this.root, this.on) ?? this.status) !== this.status)) this.refresh(cx);
    });
  }

  // Someone asked for this panel from the Git panel.
  answer(cx) {
    if (!wanted || (!this.root && !this.error)) return; // reading the project sets the message
    const { target, squash, message } = wanted;
    wanted = false;
    if (this.tab !== "commit") { this.tab = "commit"; this.selected = null; }
    if (target) this.setAmend(true, cx, { ...target, squash });
    if (message && !this.message.value().trim()) { this.message.set_value(message); if (this.root) drafts.set(this.id(), message); }
    this.message.focus(); this.refresh(cx); cx.notify();
  }

  close() { this.watching?.cancel(); this.watching = null; this.closedNow = true; }

  id() { return idOf(this.root, this.on); }
  redraw(cx) { this.stale = true; cx.notify(); }
  // A message at the bottom; good news goes away by itself.
  say(note, cx) {
    this.note = note; this.stale = true;
    if (note?.ok) cx.timer.after(8000, cx => { if (this.note === note) { this.note = null; this.redraw(cx); } });
  }

  reset(key) {
    // Back in this repository, or in another folder of it, things are as you left them.
    if (this.root) this.kept.set(this.id(), { draft: this.message.value(), checked: this.checked, closed: this.closed, selected: this.selected, amend: this.amend, amendHead: this.amendHead, target: this.target, skipHooks: this.skipHooks, held: this.held });
    this.listed = false; this.amendHead = null; this.warned = null;
    this.key = key; this.root = null; this.files = []; this.lists = []; this.status = null; this.error = null; this.note = null; this.menu = null;
    this.checked = new Set(); this.closed = new Set(["deleted"]); this.selected = null; this.due = 0; this.dirty = false; this.loading = false; this.shelf = null;
    this.amend = false; this.target = null; this.skipHooks = false; this.held = null;
    this.message.set_value("");
    this.watching?.cancel(); this.watching = null;
  }

  // Git in the project shown now. Work of several steps keeps the one it began with:
  // the terminal can move to another project halfway.
  here() {
    const { root, on, key } = this, id = this.id();
    const git = (args, timeout) => exec("git", args, { cwd: root, on, ...(timeout ? { timeout } : {}) });
    const must = async (args, timeout) => {
      const r = await git(args, timeout);
      if (r.code !== 0) throw new Error((r.stderr.trim() || r.stdout.trim() || `git exited with ${r.code}`));
      return r.stdout;
    };
    return { root, on, id, git, must, still: () => this.key === key || (id !== null && this.id() === id) };
  }

  // ---- loading

  // fresh: files may have just changed, so an earlier check won't do.
  refresh(cx, fresh = this.dirty) {
    const at = location(), key = JSON.stringify(at);
    if (key !== this.key) this.reset(key);
    if (this.loading || (this.busy && this.busyIn === key) || !at.cwd) return;
    this.loading = true; this.dirty = false;
    // A pass that began before the last action would show things as they were.
    const started = Date.now(), pass = this.pass = {}, current = () => this.pass === pass && this.key === key && !this.closedNow;
    cx.spawn(async cx => {
      try {
        if (!this.root) {
          const { root } = await repo.root(at.cwd, at.on, ms => cx.sleep(ms));
          if (!current()) return;
          if (!root) { this.error = "Not a git repository"; return; }
          this.root = root; this.on = at.on;
          const { draft, ...was } = this.kept.get(this.id()) ?? {};
          Object.assign(this, was);
          this.message.set_value(draft ?? drafts.get(this.id()) ?? "");
          if (!this.on) {
            this.shelf = new Shelf({ exec, read: path => readTextFile(path), write: writeTextFile, windows: win()?.platform === "windows" }, this.root);
            this.watch(cx, key);
          }
        }
        const { status, head } = await repo.look(this.root, this.on, ms => cx.sleep(ms), fresh);
        const lists = this.tab === "shelf" && this.shelf ? await this.shelf.load() : null;
        if (!current()) return;
        this.hasHead = Boolean(head); this.error = null;
        if (lists) { this.lists = lists; this.listed = true; }
        if (status !== this.status) {
          this.status = status; this.files = parseStatus(status);
          const here = new Set(this.files.map(f => f.path));
          for (const path of this.checked) if (!here.has(path)) this.checked.delete(path);
        }
      } catch (e) { if (current()) this.error = String(e?.message ?? e); }
      finally {
        if (this.pass === pass) { this.loading = false; this.due = Date.now() + Math.max(5000, 5 * (Date.now() - started)); if (this.drawn !== this.status || this.shownError !== this.error || this.tab === "shelf") { this.drawn = this.status; this.shownError = this.error; this.stale = true; } cx.notify(); }
      }
    });
  }

  watch(cx, key) {
    const root = this.root;
    cx.spawn(async cx => {
      try {
        while (this.key === key && !this.closedNow) {
          const pending = this.watching = watchFolder(root), paths = await pending;
          if (this.key !== key || this.closedNow) return;
          if (paths.length) { await cx.sleep(150); this.dirty = true; }
        }
      } catch { /* the timer still refreshes */ }
    });
  }

  // ---- acting

  // One job at a time; `work` may return the text to show when it's done.
  act(label, work, cx) {
    if (!this.root) return;
    if (this.busy) { this.note = { ok: false, text: `Wait: ${this.busy.toLowerCase()} is still running` }; cx.notify(); return; }
    const at = this.here();
    this.busy = label; this.busyIn = this.key; this.note = null; this.menu = null;
    cx.spawn(async cx => {
      let note;
      try { await saveEditors(at.root); const text = await work(cx, at); note = text ? { ok: true, text } : null; } catch (e) { note = { ok: false, text: String(e?.message ?? e) }; }
      this.busy = null;
      if (at.still()) { this.say(note, cx); this.status = null; }
      // You're in another project by now, but should still hear that it failed.
      else if (note && !note.ok) notify({ title: `Git: ${at.root.split("/").pop()}`, body: `${label} failed: ${note.text}`, level: "error" });
      this.loading = false; this.pass = null; this.refresh(cx, true); this.redraw(cx);
    });
    this.redraw(cx);
  }

  picked() { return this.files.filter(f => this.checked.has(f.path) && !f.conflict && (!f.fresh || this.view.fresh)); }
  // What the toolbar acts on: the highlighted line, else the ticked files.
  targets() {
    const row = this.selected && this.rows().find(r => r.id === this.selected);
    return row?.files ?? this.picked();
  }

  canCommit() {
    if (this.busy || !this.root || this.files.some(f => f.conflict)) return false;
    if (this.target) return this.picked().length > 0;
    return Boolean(this.message.value().trim()) && (this.amend || this.picked().length > 0);
  }

  commit(push, cx) {
    if (!this.canCommit()) return;
    const files = this.picked(), text = this.message.value().trim(), { amend, target, signoff, skipHooks, amendHead, held } = this, { id, still } = this.here();
    this.act("Committing", async (cx, { root, on, git, must }) => {
      // Never rewrite a commit an agent made after you ticked Amend.
      if (amend && !target && (await must([...READ, "rev-parse", "HEAD"])).trim() !== amendHead) {
        if (still()) this.amend = false;
        throw new Error("The last commit isn't the one you chose to amend any more, so nothing was changed. Look at it, then tick Amend again.");
      }
      let merging = false;
      for (const ref of ["MERGE_HEAD", "CHERRY_PICK_HEAD"]) merging ||= (await git([...READ, "rev-parse", "-q", "--verify", ref])).code === 0;
      // Git refuses to commit only some files while merging, so there they are staged instead.
      const paths = files.map(f => f.path);
      for (const part of chunks(merging ? paths : files.filter(f => f.fresh).map(f => f.path))) await must(["--literal-pathspecs", "add", "-A", "--", ...part]);
      const args = [...(target?.squash ? ["-c", "core.editor=true"] : []), "--literal-pathspecs", "commit", ...(skipHooks ? ["--no-verify"] : []), ...(signoff ? ["--signoff"] : []), ...(target ? [`--${target.squash ? "squash" : "fixup"}=${target.hash}`] : [...(amend ? ["--amend"] : []), "-m", text])];
      if (!merging) {
        if (!paths.length) args.push("--only");
        else if (paths.join(" ").length < 24000) args.push("--only", "--", ...paths);
        else {
          if (on) throw new Error("Too many files for one commit on another machine. Tick fewer.");
          const file = (await must(["rev-parse", "--path-format=absolute", "--git-path", "herdr-commit-paths"])).trim();
          await writeTextFile(file, paths.join("\0"), await readTextFile(file));
          args.push("--only", `--pathspec-from-file=${file}`, "--pathspec-file-nul");
        }
      }
      await must(args, 600000);
      // A fixup doesn't use the message, so one being written stays.
      const left = target ? held ?? "" : "";
      if (still()) { this.message.set_value(left); this.checked.clear(); this.amend = false; this.target = null; this.held = null; this.skipHooks = false; }
      this.kept.delete(id); left ? drafts.set(id, left) : drafts.delete(id);
      if (push) this.later = cx => this.push(cx);
      return `${amend ? "Amended" : "Committed"} ${paths.length ? count(paths.length) : "the message"}`;
    }, cx);
    // Ask about the push once the commit is really there.
    if (push) cx.spawn(async cx => {
      while (this.busy) await cx.sleep(60);
      const next = this.later; this.later = null;
      if (next && this.id() === id) next(cx);
    });
  }

  push(cx) {
    const { must, still } = this.here();
    cx.spawn(async cx => {
      try {
        const all = parseBranches(await must([...READ, "for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes"])), b = all.local.find(b => b.head);
        if (!b) throw new Error("No branch is checked out");
        const remotes = (await must(["remote"])).split("\n").map(l => l.trim()).filter(Boolean);
        if (!remotes.length) throw new Error("This repository has no remote to push to");
        // The upstream can have another name, be gone, or be a branch of this very repository.
        const of = remotes.filter(r => b.upstream.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0], known = Boolean(of) && all.remote.some(r => r.name === b.upstream);
        const remote = of ?? (remotes.includes("origin") ? "origin" : remotes[0]), name = of ? b.upstream.slice(of.length + 1) : b.name;
        const range = known ? [`refs/remotes/${b.upstream}..HEAD`] : ["HEAD", "--not", `--remotes=${remote}`];
        const log = (await must([...READ, "log", "--no-show-signature", "--format=%h %s", "--max-count=1000", ...range, "--"])).split("\n").filter(Boolean);
        if (!still()) return;
        openDialog(this, {
          title: "Push Commits", text: `${b.name} → ${remote}/${name}${known ? "" : " (new)"}${known && b.behind ? `. The remote has ${plural(b.behind, "commit")} you don't have, so git will refuse until you update.` : ""}`,
          list: log.length ? log : ["Nothing new to push"], button: "Push",
          go: (_n, _c, cx) => this.act("Pushing", async (_cx, { must }) => { await must(["push", ...(of ? [] : ["-u"]), remote, `refs/heads/${b.name}:refs/heads/${name}`], 180000); return "Pushed"; }, cx),
        }, cx);
      } catch (e) { if (still()) this.note = { ok: false, text: String(e?.message ?? e) }; }
      this.redraw(cx);
    });
  }

  setAmend(on, cx, target = null) {
    const { must, still } = this.here();
    this.target = on ? target : null; this.amendHead = null;
    if (this.note && this.note === this.warned) this.note = null;
    if (on && !this.amend) this.held = this.message.value();
    if (!on && this.amend && this.held !== null) { this.message.set_value(this.held); this.held = null; }
    this.amend = on;
    if (on && !target) cx.spawn(async cx => {
      const mine = () => still() && this.amend && !this.target;
      try {
        const out = await must([...READ, "log", "-1", "--no-show-signature", "--format=%H%n%B"]), cut = out.indexOf("\n"), hash = out.slice(0, cut).trim();
        if (!mine()) return;
        this.amendHead = hash;
        if (!this.held?.trim()) this.message.set_value(out.slice(cut + 1).trim());
        const pushed = (await must([...READ, "branch", "-r", "--contains", hash])).trim();
        if (mine() && pushed) this.note = this.warned = { ok: false, text: "The last commit is already pushed. Amending it means a force push later." };
      } catch (e) { if (mine()) this.note = { ok: false, text: String(e?.message ?? e) }; }
      this.redraw(cx);
    });
    cx.notify();
  }

  rollback(files, cx) {
    const mine = files.filter(f => !f.fresh);
    if (!mine.length || !this.hasHead) return;
    openDialog(this, {
      title: `Roll Back ${count(mine.length)}`, text: "Your changes to these files are lost for good. Shelve them instead if you may want them back.", list: mine.map(f => f.path), button: "Rollback",
      go: (_n, _c, cx) => this.act("Rolling back", async (_cx, { must }) => {
        const added = mine.filter(f => f.status === "A").map(f => f.path), changed = mine.filter(f => f.status !== "A").map(f => f.path);
        for (const part of chunks(changed)) await must(["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", ...part]);
        for (const part of chunks(added)) await must(["--literal-pathspecs", "rm", "-q", "--cached", "--", ...part]);
        return `Rolled back ${count(mine.length)}`;
      }, cx),
    }, cx);
  }

  shelve(files, name, cx) {
    this.act("Shelving", async (_cx, { still }) => { await this.shelf.shelve(files, name); if (still()) for (const f of files) this.checked.delete(f.path); return `Shelved ${count(files.length)} as "${name}"`; }, cx);
  }
  askShelve(files, cx) {
    openDialog(this, { title: `Shelve ${count(files.length)}`, label: "Name:", value: this.message.value().trim().split("\n")[0] || "Changes", button: "Shelve", go: (name, _c, cx) => this.shelve(files, name, cx) }, cx);
  }
  unshelve(row, keep, cx) {
    const only = row.kind === "list" ? null : row.files.map(f => f.path);
    this.act("Unshelving", async () => { await this.shelf.unshelve(row.list, only, keep); return `Unshelved ${count(row.files.length)}`; }, cx);
  }
  removeShelved(row, cx) {
    if (!row.list.deleted) { this.act("Deleting", async () => { await this.shelf.remove(row.list, row.kind === "list" ? null : row.files.map(f => f.path)); return "Moved to Recently Deleted"; }, cx); return; }
    openDialog(this, { title: "Delete Permanently", text: `"${row.list.description}" is removed from the shelf for good, here and in the IDE.`, list: row.list.files.map(f => f.path), button: "Delete",
      go: (_n, _c, cx) => this.act("Deleting", async () => { await this.shelf.erase(row.list); return "Deleted"; }, cx) }, cx);
  }

  // `shelf` is the list the files are on, if any.
  showDiff(files, first, cx, shelf) {
    if (!files.length) return;
    const root = this.root, on = this.on;
    // Next File goes down the shelf as it's shown.
    const base = f => f.path.split("/").pop(), list = !shelf ? workFiles(files) : shelfFiles(this.view.folders ? inOrder(files) : [...files].sort((a, b) => base(a).localeCompare(base(b))));
    openDiff({ kind: shelf ? "shelf" : "work", shelf: shelf?.name, cwd: location().cwd, on, root, file: list.find(f => f.path === first) ?? list[0], files: list }, cx);
  }

  // ---- rows: { id, depth, open, kind, label, note, files, file, list }

  rows() { return this.tab === "shelf" ? this.shelfRows() : this.changeRows(); }

  fill(rows, files, id, depth, extra = {}) {
    const root = this.root?.split("/").pop();
    if (this.view.folders) {
      for (const r of treeRows(files, f => f.path, { closed: this.closed, prefix: id, depth, compact: true })) rows.push(r.dir
        ? { id: r.id, depth: r.depth, open: r.open, kind: "dir", label: r.name, note: count(r.items.length), files: r.items, ...extra }
        : { id: `${id}:${r.item.path}`, depth: r.depth, kind: "file", label: r.name, files: [r.item], file: r.item, ...extra });
    } else for (const f of [...files].sort((a, b) => a.path.split("/").pop().localeCompare(b.path.split("/").pop()))) {
      const cut = f.path.lastIndexOf("/");
      rows.push({ id: `${id}:${f.path}`, depth, kind: "file", label: f.path.slice(cut + 1), note: cut < 0 ? root : f.path.slice(0, cut), files: [f], file: f, ...extra });
    }
  }

  changeRows() {
    const rows = [], group = (id, label, files) => {
      if (!files.length) return;
      const open = !this.closed.has(id);
      rows.push({ id, depth: 0, open, kind: "group", label, note: count(files.length), files });
      if (open) this.fill(rows, files, id, 1);
    };
    group("conflicts", "Merge Conflicts", this.files.filter(f => f.conflict));
    group("changes", "Changes", this.files.filter(f => !f.conflict && !f.fresh));
    if (this.view.fresh) group("fresh", "Unversioned Files", this.files.filter(f => f.fresh));
    return rows;
  }

  shelfRows() {
    const rows = [], list = (l, depth) => {
      const id = `l-${l.name}`, open = !this.closed.has(id);
      rows.push({ id, depth, open, kind: "list", label: l.description || l.name, note: `${count(l.files.length)}, ${ago(l.date)}`, files: l.files, list: l });
      if (open) this.fill(rows, l.files, id, depth + 1, { list: l });
    };
    for (const l of this.lists) if (!l.deleted && (!l.recycled || this.view.unshelved)) list(l, 0);
    const gone = this.lists.filter(l => l.deleted);
    if (gone.length) {
      const open = !this.closed.has("deleted");
      rows.push({ id: "deleted", depth: 0, open, kind: "bin", label: "Recently Deleted", note: plural(gone.length, "list"), files: [] });
      if (open) for (const l of gone) list(l, 1);
    }
    return rows;
  }

  rowMenu(row) {
    if (this.tab === "shelf") {
      const l = row.list;
      if (!l) return null;
      const whole = row.kind === "list";
      return [
        ["Unshelve", cx => this.unshelve(row, false, cx)], ["Unshelve and Keep on Shelf", cx => this.unshelve(row, true, cx)], ["Show Diff", cx => this.showDiff(l.files, row.file?.path ?? (this.view.folders ? inOrder(row.files) : row.files)[0]?.path, cx, l)], null,
        ...(whole && !l.deleted ? [["Rename…", cx => openDialog(this, { title: "Rename Shelf", label: "Name:", value: l.description, button: "Rename", go: (name, _c, cx) => this.act("Renaming", async () => { await this.shelf.rename(l, name); }, cx) }, cx)]] : []),
        ...(whole && (l.deleted || l.recycled) ? [["Restore", cx => this.act("Restoring", async () => { await this.shelf.restore(l); return "Restored"; }, cx)]] : []),
        ...(l.deleted && !whole ? [] : [[l.deleted ? "Delete Permanently…" : "Delete", cx => this.removeShelved(row, cx)]]),
      ];
    }
    const files = row.files, tracked = files.filter(f => !f.fresh), conflicts = files.some(f => f.conflict), paths = files.map(f => f.path);
    const add = (label, cx) => this.act("Adding", async (_cx, { must }) => { for (const part of chunks(paths)) await must(["--literal-pathspecs", "add", "-A", "--", ...part]); }, cx);
    return [
      ["Show Diff", cx => this.showDiff(row.kind === "file" ? this.shown() : files, paths[0], cx)], null,
      ...(conflicts ? [["Mark as Resolved", cx => add("Mark", cx)]] : [["Rollback…", cx => this.rollback(files, cx), tracked.length > 0 && this.hasHead], ["Shelve Changes…", cx => this.askShelve(files, cx), Boolean(this.shelf) && this.hasHead]]),
      ...(!tracked.length ? [["Add to Git", cx => add("Add", cx)]] : []), null,
      [row.kind === "file" ? "Copy Path" : "Copy Paths", cx => { cx.write_to_clipboard(paths.join("\n")); this.say({ ok: true, text: "Copied" }, cx); }],
    ];
  }
  shown() { return this.changeRows().filter(r => r.file).map(r => r.file); }

  // ---- drawing

  // Opens a menu where the button was pressed: the root adds the position.
  menuOn(element, items) { return element.on_mouse_down("left", () => { this.pending = items(); }); }

  tool(id, path, tip, go, t, on = true) {
    return div().id(id).p(5).flex_none().rounded(5).tooltip(tip).when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .when(on && Boolean(go), e => e.on_click((_e, cx) => go(cx))).child(svg(path).size(15).text_color(on ? t.muted : t.input));
  }

  set(change, cx) { Object.assign(this.view, change); remember("view", this.view); cx.notify(); }

  header(t) {
    const tab = (id, label) => div().id(`tab-${id}`).h(26).px(10).flex().items_center().rounded(6).border_1().border_color(this.tab === id ? t.accent + "88" : t.background).when(this.tab === id, e => e.bg(t.accent + "2c"))
      .when(this.tab !== id, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.tab = id; this.selected = null; this.dirty = true; remember("tab", id); this.refresh(cx); cx.notify(); })).child(label);
    return h_flex().h(38).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
      .child(tab("commit", "Commit")).child(tab("shelf", "Shelf")).child(div().flex_1())
      .child(this.menuOn(this.tool("more", own("more"), "More", null, t), () => [
        ["Fetch", cx => this.act("Fetching", async (_cx, { must }) => { await must(["fetch", "--all", "--prune"], 180000); return "Fetched"; }, cx)],
        ["Update Project (pull)", cx => this.act("Pulling", async (_cx, { must }) => { await must(["pull", "--ff-only"], 180000); return "Updated"; }, cx)],
        ["Push…", cx => this.push(cx)], null, ["Show or Hide Git Log", () => run("layout.toggle", { id: "git-dock" })],
      ]))
      .child(this.tool("hide", icon("minus"), "Hide", () => run("layout.hide", { id: "panel" }), t));
  }

  toolbar(t) {
    const rows = this.rows(), files = this.targets(), row = rows.find(r => r.id === this.selected), ready = Boolean(this.root) && !this.busy, shelfTab = this.tab === "shelf";
    const tracked = files.filter(f => !f.fresh), clean = files.length > 0 && !files.some(f => f.conflict);
    const foldable = () => { const was = this.closed; this.closed = new Set(); const ids = this.rows().filter(r => r.open !== undefined).map(r => r.id); this.closed = was; return ids; };
    const folds = [
      this.tool("expand", own("expand"), "Expand All", cx => { this.closed = new Set(); cx.notify(); }, t),
      this.tool("collapse", own("collapse"), "Collapse All", cx => { this.closed = new Set(foldable()); cx.notify(); }, t),
    ];
    const bar = h_flex().h(34).flex_none().px(6).gap(1).items_center();
    const folders = ["Group by Directory", cx => this.set({ folders: !this.view.folders }, cx), true, this.view.folders];
    if (shelfTab) return bar
      .child(this.tool("unshelve", own("unshelve"), "Unshelve Silently", cx => this.unshelve(row, false, cx), t, ready && Boolean(row?.list)))
      .child(this.menuOn(this.tool("eye", own("eye"), "View Options", null, t), () => [folders, ["Show Already Unshelved", cx => this.set({ unshelved: !this.view.unshelved }, cx), true, this.view.unshelved]]))
      .children(folds);
    return bar
      .child(this.tool("refresh", own("refresh"), "Refresh", cx => { this.status = null; this.refresh(cx, true); }, t, ready))
      .child(this.tool("rollback", own("rollback"), `Rollback… (${count(tracked.length)})`, cx => this.rollback(files, cx), t, ready && tracked.length > 0 && clean && this.hasHead))
      .child(this.tool("diff", own("compare"), "Show Diff", cx => this.showDiff(row?.file ? this.shown() : files, files[0]?.path, cx), t, files.length > 0))
      .child(this.tool("shelve", own("shelve"), this.shelf ? `Shelve Silently (${count(files.length)})` : "Shelving works on this computer only", cx => this.shelve(files, "Changes", cx), t, ready && clean && Boolean(this.shelf) && this.hasHead))
      .child(this.menuOn(this.tool("eye", own("eye"), "View Options", null, t), () => [folders, ["Show Unversioned Files", cx => this.set({ fresh: !this.view.fresh }, cx), true, this.view.fresh]]))
      .child(div().w(1).h(18).mx(4).bg(t.border))
      .child(this.tool("locate", own("locate"), "Scroll to Selected", cx => { this.scroll.scroll_to_item(rows.indexOf(row)); cx.notify(); }, t, Boolean(row)))
      .children(folds);
  }

  row(r, t) {
    const state = r.files.length && r.files.every(f => this.checked.has(f.path)) ? "all" : r.files.some(f => this.checked.has(f.path)) ? "some" : "none";
    const flip = cx => { for (const f of r.files) state === "all" ? this.checked.delete(f.path) : this.checked.add(f.path); cx.notify(); };
    const f = r.file, box = this.tab === "commit" && !r.files.some(f => f.conflict), faded = Boolean(r.list?.recycled || r.list?.deleted);
    const tone = f && (f.conflict || f.fresh ? t.ansi1 : { A: t.ansi2, D: t.dim, M: t.ansi4 }[f.status] ?? t.foreground);
    const toggle = cx => { this.closed.has(r.id) ? this.closed.delete(r.id) : this.closed.add(r.id); cx.notify(); };
    return h_flex().id(r.id).h(25).flex_none().pr(8).pl(5 + r.depth * 17).gap(6).items_center().rounded(5).cursor_pointer()
      .when(this.selected === r.id, e => e.bg(t.accent + "3c")).when(this.selected !== r.id, e => e.hover(s => s.bg(t.hover)))
      .on_mouse_down("right", (_e, cx) => { this.selected = r.id; this.pending = this.rowMenu(r); cx.notify(); })
      .on_click((e, cx) => {
        this.selected = r.id; this.handle.focus();
        if (e.click_count === 2) { if (f) this.showDiff(r.list ? r.list.files : this.shown(), f.path, cx, r.list); else toggle(cx); }
        cx.notify();
      })
      .child(div().id(`fold-${r.id}`).size(14).flex_none().flex().items_center().justify_center()
        .when(r.open !== undefined, e => e.on_click((_e, cx) => { cx.stop_propagation(); toggle(cx); }).child(svg(icon(r.open ? "chevron-down" : "chevron-right")).size(12).text_color(t.muted))))
      .children(box ? [checkBox(`box-${r.id}`, state, flip, t)] : [])
      .children(f ? [fileIcon(r.label)] : r.kind === "dir" ? [folderIcon()] : [])
      .child(div().flex_none().max_w(this.size.width * 0.66).truncate().when(!f && r.kind !== "dir", e => e.font_medium()).text_color(faded ? t.dim : tone ?? t.foreground).when(f?.status === "D", e => e.line_through()).child(r.label))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(r.note ?? ""));
  }

  footer(t) {
    const can = this.canCommit(), merge = this.files.some(f => f.conflict);
    const button = (id, label, primary, go) => div().id(id).h(28).px(13).flex().flex_none().items_center().rounded(6).border_1().border_color(primary && can ? t.accent : t.input)
      .when(primary && can, e => e.bg(t.accent)).text_color(!can ? t.dim : primary ? t.accent_foreground : t.foreground).when(can, e => e.cursor_pointer().hover(s => s.opacity(0.88)).on_click((_e, cx) => go(cx))).child(label);
    return v_flex().flex_none().px(10).pt(8).pb(10).gap(8).border_t(1).border_color(t.border)
      .child(h_flex().h(22).gap(7).items_center()
        .child(checkBox("amend", this.amend ? "all" : "none", cx => { if (this.hasHead) this.setAmend(!this.amend, cx); }, t))
        .child(div().id("amend-label").flex_none().cursor_pointer().on_click((_e, cx) => { if (this.hasHead) this.setAmend(!this.amend, cx); }).child("Amend"))
        .child(h_flex().id("amend-what").min_w(0).gap(3).items_center().cursor_pointer().on_mouse_down("left", (e, cx) => this.lazyMenu(e, cx, at => this.amendMenu(at)))
          .child(div().min_w(0).truncate().text_color(t.ansi4).child(this.target ? this.target.subject : "last commit")).child(svg(icon("chevron-down")).size(12).flex_none().text_color(t.muted)))
        .child(div().id("history").p(4).flex_none().rounded(5).tooltip("Commit Message History").cursor_pointer().hover(s => s.bg(t.hover)).on_mouse_down("left", (e, cx) => this.lazyMenu(e, cx, at => this.historyMenu(at))).child(svg(icon("clock")).size(14).text_color(t.muted)))
        .child(div().flex_1())
        .when(this.picked().length > 0, e => e.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${this.picked().length} selected`))))
      .child(div().id("message").h(Math.round(Math.max(76, Math.min(170, this.size.height * 0.24)))).p(8).rounded(6).border_1().border_color(this.typing ? t.accent : t.input).overflow_hidden().cursor_text()
        .on_mouse_down("left", () => this.message.focus())
        .child(this.target ? div().text_color(t.dim).child(`${this.target.squash ? "squash" : "fixup"}! ${this.target.subject}`) : Textarea.new(this.message).size_full().text_size(12.8).text_color(t.foreground)))
      .when(merge, e => e.child(div().text_size(12).text_color(t.ansi1).child("Resolve the merge conflicts before committing")))
      .child(h_flex().gap(8).items_center()
        .child(button("commit", this.amend && !this.target ? "Amend Commit" : "Commit", true, cx => this.commit(false, cx)))
        .child(button("commit-push", this.amend && !this.target ? "Amend and Push…" : "Commit and Push…", false, cx => this.commit(true, cx)))
        .child(div().flex_1())
        .child(this.menuOn(this.tool("options", icon("settings"), "Commit Options", null, t), () => [
          ["Sign-off commit", cx => { this.signoff = !this.signoff; remember("signoff", this.signoff); cx.notify(); }, true, this.signoff],
          ["Skip git hooks this time", cx => { this.skipHooks = !this.skipHooks; cx.notify(); }, true, this.skipHooks],
        ])));
  }

  // A menu that asks git first.
  lazyMenu(e, cx, items) {
    if (!this.hasHead || !this.origin) return;
    const z = settings().zoom || 1, x = (e.position.x - this.origin.x) / z, y = (e.position.y - this.origin.y) / z;
    const at = this.here();
    cx.spawn(async cx => {
      try { const got = await items(at); if (at.still()) this.menu = { items: got, x, y }; } catch (e) { if (at.still()) this.note = { ok: false, text: String(e?.message ?? e) }; }
      this.redraw(cx);
    });
  }
  async amendMenu({ must }) {
    const head = (await must([...READ, "rev-parse", "HEAD"])).trim();
    const log = (await must([...READ, "log", "--no-show-signature", "--no-merges", "--format=%H%x09%s", "--max-count=10"])).split("\n").filter(Boolean).map(l => ({ hash: l.slice(0, l.indexOf("\t")), subject: l.slice(l.indexOf("\t") + 1) })).filter(c => c.hash !== head).slice(0, 9);
    return [["last commit", cx => this.setAmend(true, cx), true, this.amend && !this.target], ...(log.length ? [null] : []), ...log.map(c => [`fixup! ${c.subject}`, cx => this.setAmend(true, cx, c), true, this.target?.hash === c.hash])];
  }
  async historyMenu({ must }) {
    const all = (await must([...READ, "log", "--no-show-signature", "--no-merges", "--format=%B%x00", "--max-count=40"])).split("\0").map(m => m.trim()).filter(Boolean);
    return [...new Set(all)].slice(0, 14).map(m => [m.split("\n")[0], cx => { this.message.set_value(m); drafts.set(this.id(), m); this.message.focus(); cx.notify(); }]);
  }

  onKey(e, cx) {
    if (e.key === "escape" && this.menu) this.menu = null;
    else if (e.key === "enter" && (e.modifiers.control || e.modifiers.platform) && this.typing) this.commit(false, cx);
    else if (this.typing) return;
    else if (e.key === "up" || e.key === "down") {
      const rows = this.rows(), next = rows[rows.findIndex(r => r.id === this.selected) + (e.key === "down" ? 1 : -1)];
      if (!next) return;
      this.selected = next.id; this.scroll.scroll_to_item(rows.indexOf(next));
    } else {
      const row = this.rows().find(r => r.id === this.selected);
      if (!row) return;
      if (e.key === "space" && this.tab === "commit") { const all = row.files.every(f => this.checked.has(f.path)); for (const f of row.files) if (!f.conflict) all ? this.checked.delete(f.path) : this.checked.add(f.path); }
      else if (e.key === "enter" && row.file) this.showDiff(row.list ? row.list.files : this.shown(), row.file.path, cx, row.list);
      else if (e.key === "left" && row.open) this.closed.add(row.id);
      else if (e.key === "right" && row.open === false) this.closed.delete(row.id);
      else return;
    }
    cx.stop_propagation(); cx.notify();
  }

  render(cx) {
    const t = theme(), shelfTab = this.tab === "shelf";
    if (!checking() && JSON.stringify(location()) !== this.key) this.refresh(cx);
    const rows = this.rows(), shown = rows.slice(0, 800);
    const empty = this.error ?? (!this.root || (this.loading && this.status === null) ? "Loading…" : shelfTab ? (this.shelf ? (this.listed ? "Nothing on the shelf" : "Loading…") : "The shelf works for projects on this computer only") : "No changes");
    const place = (e, cx) => {
      const items = this.pending, z = settings().zoom || 1;
      this.pending = null;
      if (e.local_position) this.origin = { x: e.position.x - e.local_position.x, y: e.position.y - e.local_position.y };
      if (!items) return;
      this.menu = e.local_position ? { items, x: e.local_position.x / z, y: e.local_position.y / z } : null;
      cx.notify();
    };
    return v_flex().id("commit-panel").size_full().min_h(0).relative().overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.8)
      .track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .on_mouse_move(e => { if (e.local_position) this.origin = { x: e.position.x - e.local_position.x, y: e.position.y - e.local_position.y }; })
      .on_size_change((s, cx) => { const z = settings().zoom || 1; this.size = { width: s.width / z, height: s.height / z }; cx.notify(); })
      .on_mouse_down("left", place).on_mouse_down("right", place)
      .child(this.header(t)).child(this.toolbar(t))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("commit-rows").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).px(6).pb(6).children(shown.map(r => this.row(r, t)))
          .when(rows.length > shown.length, e => e.child(div().p(8).text_color(t.dim).child(`Showing the first ${shown.length} lines. Collapse groups to see more.`)))
          .when(!rows.length, e => e.child(div().p(8).text_color(t.dim).child(empty))))
        .child(Scrollbar.vertical("commit-rows").absolute().inset_0()))
      .when(Boolean(this.note && !this.note.ok), e => e.child(h_flex().flex_none().px(10).py(6).gap(6).items_start().border_t(1).border_color(t.border).text_size(12)
        .child(div().id("commit-note").flex_1().min_w(0).max_h(96).overflow_y_scroll().text_color(t.ansi1).child(this.note?.text ?? ""))
        .child(this.tool("note-x", icon("x"), "Close", cx => { this.note = null; cx.notify(); }, t))))
      .when(Boolean(this.busy || this.note?.ok), e => e.child(h_flex().h(24).flex_none().px(12).gap(8).items_center().text_size(11.5).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(this.busy ? `${this.busy}…` : this.note?.text ?? ""))
        .when(Boolean(this.busy), e => e.child(div().relative().w(110).h(3).flex_none().rounded(2).overflow_hidden().bg(t.border)
          .child(div().id("commit-progress").absolute().top(0).left(0).w(36).h(3).rounded(2).bg(t.accent).loop("left", { from: 0, to: 74, period: 1400 }))))))
      .children(shelfTab ? [] : [this.footer(t)])
      .children(this.menu ? [menuView(this.menu, this.size, cx => { this.menu = null; cx.notify(); }, t)] : []);
  }
}
