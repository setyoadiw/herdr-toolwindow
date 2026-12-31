// Git panel in the style of JetBrains' Git tool window: branches, commit
// graph, commit details, diffs, and committing. Follows the terminal in its tab.
import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces, panes, theme, settings, window as win, props, run, openOverlay, closeOverlay, notify, layout, hc, readTextFile, writeTextFile, checking } from "herdr";
import { applyChanges, takeFiles, leaveOut, splitOff, pathsOf } from "./changes.js";
import { exec, repo, Console } from "./console.js";
import { LOG_FORMAT, parseLog, parseBranches, parseNameStatus, parseStatus, layoutGraph, treeRows, refLabels, when } from "./git.js";
import { fileIcon, folderIcon, findNode } from "./ui.js";
import { Popup, openPopup } from "./popup.js";
import { CommitPanel, showCommit } from "./commit.js";
import { ProjectPanel } from "./project.js";
import { DiffWindow, DiffTab, showWorkDiff, showDiff, showDiffApart } from "./diff.js";
import { tabPlace, isOurPane } from "./tabs.js";
import { EditTab, canEdit, openEditor, saveEditors } from "./editor.js";
import { Dialog, openDialog } from "./dialog.js";
import { Menu, openMenu } from "./menu.js";
import { RebaseWindow, openRebase } from "./rebase.js";
import { RevisionWindow, openRevision } from "./revision.js";
import { rewrite, arrange, webPage } from "./rewrite.js";

const STRIP = 34, HEAD = 36, ROW = 26, LANE = 12, MAX_LANES = 14, PAGE = 1000, WORK = "work";
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "--literal-pathspecs"];
const icon = name => `mods/workspace-chrome/${name}.svg`;
const own = name => `mods/toolwindow-git/${name}.svg`;
const MAIN = new Set(["main", "master"]);
const DOING = { Fetch: "Fetching", Pull: "Pulling", Push: "Pushing", Checkout: "Checking out", Create: "Creating", Merge: "Merging", Delete: "Deleting", Rename: "Renaming", Update: "Updating", Revert: "Reverting", Reset: "Resetting", Undo: "Undoing", Edit: "Editing", Drop: "Dropping", Rebase: "Rebasing", Tag: "Tagging", Patch: "Saving patch", "Cherry-pick": "Cherry-picking", Abort: "Aborting", Continue: "Continuing" };
const doing = label => label.replace(/^\S+/, word => DOING[word] ?? word);
const short = hash => hash.slice(0, 8);
const shownTab = () => spaces().find(s => s.active)?.tabs.find(t => t.active)?.id ?? null;

// The section across the window's bottom, when the layout has one.
const dock = () => findNode(layout()?.root ?? layout(), "git-dock");

export default class GitPanel extends View {
  init(_props, cx) {
    if (props()?.overlay) {
      this.popup = new ({ dialog: Dialog, diff: DiffWindow, menu: Menu, rebase: RebaseWindow, revision: RevisionWindow }[props().view] ?? Popup)(props().request, cx);
      // Left open while this mod reloaded: whoever asked is gone.
      const { overlay } = props();
      if (!this.popup.request) cx.timer.after(0, () => closeOverlay(overlay));
      return;
    }
    if (props()?.view === "difftab") { this.popup = new DiffTab(cx); return; }
    if (props()?.view === "edittab") { this.popup = new EditTab(cx); this.popup.showDiff = showWorkDiff; return; }
    if (props()?.view === "commit") { this.popup = new CommitPanel(cx); return; }
    if (props()?.view === "project") { this.popup = new ProjectPanel(cx); return; }
    // The branch button in the window's top bar: this same panel, without its
    // history, following whichever tab is shown.
    this.bar = props()?.view === "branch";
    // The section across the bottom: one panel for the window, not one per tab.
    this.dock = props()?.view === "dock";
    this.handle = cx.focus_handle();
    this.tab = null;
    this.size = { width: 1000, height: 400 };
    try { this.widths = JSON.parse(localStorage.getItem("widths")) ?? {}; } catch { this.widths = {}; }
    this.closed = new Set(["tag"]);
    // The branch list: hidden, only my branches, grouped by folder, with tags.
    this.tree = { hidden: false, mine: false, group: true, tags: true };
    try { Object.assign(this.tree, JSON.parse(localStorage.getItem("branches"))); } catch { /* as usual */ }
    this.branchSearch = InputState.new({ placeholder: "Branch or tag" });
    this.branchSearch.on("change", (_e, cx) => cx.notify());
    this.search = InputState.new({ placeholder: "Search text, author or hash" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value().trim(); this.filter(); cx.notify(); });
    this.query = "";
    // How the log is searched, and what each line shows.
    this.look = { regex: false, match: false, author: true, date: true, hash: false, branches: true, tags: true };
    try { Object.assign(this.look, JSON.parse(localStorage.getItem("log-view"))); } catch { /* as usual */ }
    this.scroll = VirtualListScrollHandle.new();
    this.view = "log"; // or "console"
    this.console = new Console();
    this.reset(null);
    if (checking()) return;
    if (this.dock) cx.timer.after(400, () => {
      // It replaces the copies that were split into tabs.
      const all = panes();
      for (const p of all) if (p.mod === "toolwindow-git" && !isOurPane(p.pane) && all.some(o => o.tab === p.tab && o.pane !== p.pane)) run("pane.close", { pane: p.pane });
    });
    if (this.bar || this.dock) {
      this.names = new Map(); // last seen branch by folder, shown while git answers
      this.tick(cx);
      // Follow a change of tab or space at once, not at the next refresh.
      cx.timer.every(150, cx => { if (!this.shown()) return; const { cwd, on } = this.where(); if (JSON.stringify([cwd, on]) !== this.key) { this.tick(cx); cx.notify(); } });
    }
    if (!this.bar) cx.timer.every(200, cx => { const v = this.console.version(); if (v !== this.said && this.view === "console" && this.shown()) { this.said = v; cx.notify(); } });
    cx.timer.every(100, cx => { if (this.stale) { this.stale = false; cx.notify(); } });
    // Looks often, but only runs git when the shared check is due (state.js).
    cx.timer.every(500, cx => {
      if (win()?.visible === false || win()?.active === false || !this.shown()) return;
      if (this.root ? repo.news(this.root, this.on, this.seen) : Date.now() - this.asked >= 3000) this.tick(cx);
    });
  }

  // Herdr doesn't tell a pane mod which pane it is. Only a shown copy is laid
  // out, so its first layout happens in its own tab.
  bind(cx) {
    this.tab = shownTab();
    if (this.dock) return;
    // A split beside a terminal belongs in the bottom section now.
    const here = panes().filter(p => p.tab === this.tab), own = here.filter(p => p.mod === "toolwindow-git" && !isOurPane(p.pane));
    if (dock() && own.length && here.length > own.length) {
      cx.timer.after(0, () => { for (const p of own) run("pane.close", { pane: p.pane }); run("layout.show", { id: "git-dock" }); });
      return;
    }
    this.tick(cx);
    // Opening it a second time in a tab closes it, so one palette entry toggles.
    cx.timer.after(80, () => {
      const mine = panes().filter(p => p.mod === "toolwindow-git" && !isOurPane(p.pane) && p.tab === this.tab);
      if (mine.length > 1) for (const p of mine) run("pane.close", { pane: p.pane });
      else if (mine[0] && !mine[0].name) run("pane.rename", { pane: mine[0].pane, name: "Git" });
    });
  }

  async close() { await this.popup?.close?.(); }
  // A task started from inside another one may not reach this panel with its own
  // cx.notify(), so the panel's timer draws again too.
  redraw(cx) { this.stale = true; cx.notify(); }

  shown() { return this.bar || (this.dock && !dock()?.hidden) || !this.dock && this.tab !== null && shownTab() === this.tab; }

  reset(key) {
    this.key = key; this.root = null; this.signature = null; this.error = null; this.note = null;
    this.commits = []; this.graph = []; this.rows = []; this.files = []; this.branches = { local: [], remote: [], tag: [] };
    this.ref = null; this.history = null; this.limit = this.bar ? 1 : PAGE; this.selected = null; this.detail = null; this.shownFile = null; this.remoteUrls = {}; this.reach = null;
    this.operation = null; this.ticking = false; this.closedDirs = new Set();
  }

  // The folder of the tab's terminal in use, kept while this panel has the keyboard.
  where() {
    if (this.bar || this.dock) this.tab = shownTab();
    const mine = panes().filter(p => p.tab === this.tab && p.terminal && p.cwd);
    const pane = mine.find(p => p.focused) ?? mine.find(p => p.pane === this.lastPane) ?? mine[0];
    if (pane) this.lastPane = pane.pane;
    // A diff tab has no terminal: stay with the project the diff is from.
    const diff = !pane && tabPlace(this.tab);
    if (diff) return diff;
    const space = spaces().find(s => s.tabs.some(t => t.id === this.tab)) ?? spaces().find(s => s.active);
    const tabs = new Set((space?.tabs ?? []).map(t => t.id));
    const cwd = pane?.cwd ?? props()?.folder ?? panes().find(p => tabs.has(p.tab) && p.cwd)?.cwd ?? space?.folder;
    return { cwd, on: space?.machine ?? null };
  }

  git(args, timeout) { return exec("git", args, { cwd: this.root, on: this.on, ...(timeout ? { timeout } : {}) }); }
  async read(args) {
    const key = this.key, r = await this.git([...READ, ...args]);
    if (this.key !== key) throw Object.assign(new Error("The project changed"), { moved: true });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
    return r.stdout;
  }

  // ---- loading

  tick(cx, force = false) {
    const { cwd, on } = this.where(), key = JSON.stringify([cwd, on]);
    if (key !== this.key) { this.reset(key); this.on = on; }
    if (force) this.signature = null;
    if (this.ticking || !cwd) return;
    this.ticking = true; this.asked = Date.now();
    const fresh = Boolean(this.fresh);
    this.fresh = false;
    cx.spawn(async cx => {
      const current = () => this.key === key;
      try {
        if (!this.root) {
          const { root } = await repo.root(cwd, on, ms => cx.sleep(ms));
          if (!current()) return;
          if (!root) { if (!this.error) { this.error = "This terminal's folder is not a git repository"; this.redraw(cx); } this.fitDock(false); return; }
          this.root = root;
          this.fitDock(true);
        }
        const { id, refs, status, head, operation, config } = await repo.look(this.root, on, ms => cx.sleep(ms), fresh);
        if (!current()) return;
        this.seen = id;
        const ref = this.ref, limit = this.limit, history = this.history;
        const signature = JSON.stringify([refs, head, config, ref, limit, history]);
        const statusChanged = status !== this.status || operation !== this.operation;
        this.hasHead = Boolean(head); this.head = head; this.operation = operation; this.status = status;
        const first = !this.signature, changed = first || statusChanged || Boolean(this.error) || signature !== this.signature;
        if (statusChanged || first) this.files = parseStatus(status);
        if (signature !== this.signature) {
          const branches = parseBranches(refs);
          const what = history ? ["--follow", history.hash] : ref ? [ref] : ["--branches", "--remotes", "--tags", ...(this.hasHead ? ["HEAD"] : [])];
          const known = !ref || ref === "HEAD" || [...branches.local, ...branches.remote, ...branches.tag].some(b => b.ref === ref);
          const out = this.hasHead && known && !this.bar ? await this.read(["log", "--topo-order", "--no-show-signature", "--decorate=full", "--no-color", `--max-count=${limit}`, `--format=${LOG_FORMAT}`, ...what, "--", ...(history ? [history.path] : [])]) : "";
          const urls = await this.git([...READ, "config", "--get-regexp", "^remote\\..*\\.url$"]);
          if (this.tree.mine && !this.bar) await this.findMine();
          // Everything is read: from here on nothing waits, so projects can't mix.
          if (!current()) return;
          if (!known) this.ref = null;
          if (ref !== this.ref || limit !== this.limit || history !== this.history) this.signature = null; // changed meanwhile: the next pass loads it
          else this.signature = signature;
          this.branches = branches;
          this.remoteUrls = Object.fromEntries(urls.stdout.split(/\r?\n/).filter(Boolean).map(l => { const cut = l.indexOf(" "); return [l.slice(7, cut - 4), l.slice(cut + 1)]; }));
          this.commits = parseLog(out); this.graph = layoutGraph(this.commits);
        }
        this.error = null;
        this.filter();
        // Also when the chosen commit is gone, as after rewriting it.
        const gone = /^[0-9a-f]{40,}$/.test(this.selected ?? "") && !this.commits.some(c => c.hash === this.selected);
        if ((!this.selected || gone) && !this.bar) this.select(this.commits[0]?.hash, cx);
        if (changed) this.redraw(cx);
      } catch (e) {
        const text = String(e?.message ?? e);
        if (current() && this.error !== text) { this.error = text; this.redraw(cx); }
      } finally {
        if (current()) {
          this.ticking = false;
          if (this.again || (!this.signature && !this.error)) { this.again = false; this.tick(cx); }
        }
      }
    });
  }

  reload(cx) { if (this.ticking) { this.signature = null; this.again = true; } else this.tick(cx, true); }

  filter() {
    const q = this.query, rows = [], { regex, match } = this.look, fold = text => match ? text : text.toLowerCase(), want = fold(q);
    let test = text => fold(text).includes(want);
    this.badPattern = false;
    if (q && regex) try { let pattern; try { pattern = new RegExp(q, match ? "u" : "iu"); } catch { pattern = new RegExp(q, match ? "" : "i"); } test = text => pattern.test(text); } catch { this.badPattern = true; test = () => false; }
    if (!q && this.root && !this.history) rows.push({ id: WORK });
    this.commits.forEach((c, i) => {
      if (!q || test(c.subject) || test(c.author) || test(c.email) || (!this.badPattern && c.hash.startsWith(q.toLowerCase()))) rows.push({ id: c.hash, commit: c, graph: q || this.history ? null : this.graph[i] });
    });
    if (this.commits.length >= this.limit) rows.push({ id: "more" });
    this.rows = rows;
  }

  select(id, cx) {
    if (!id) return;
    if (id === "more") { this.limit += PAGE; this.reload(cx); cx.notify(); return; }
    // Uncommitted changes live in the commit panel on the right (commit.js).
    if (id === WORK) { showCommit(); return; }
    this.selected = id; this.shownFile = null; this.detail = null; this.closedDirs = new Set();
    cx.notify();
    const commit = this.commits.find(c => c.hash === id), key = this.key;
    if (!commit) return;
    cx.spawn(async cx => {
      let detail;
      try {
        const body = await this.read(["show", "-s", "--no-show-signature", "--format=%B", id]);
        const names = commit.parents.length
          ? await this.read(["diff", "--name-status", "-z", "-M", commit.parents[0], id, "--"])
          : await this.read(["diff-tree", "--root", "-r", "--no-commit-id", "--name-status", "-z", id]);
        detail = { commit, body: body.trim(), files: parseNameStatus(names) };
      } catch (e) { detail = { commit, body: commit.subject, files: [], error: String(e?.message ?? e) }; }
      if (this.key === key && this.selected === id) { this.detail = detail; this.redraw(cx); }
    });
  }

  // Shows a file of the chosen commit or comparison in the diff viewer (diff.js).
  target(file, files = this.detail.files, other = {}) {
    const id = this.selected, commit = this.detail.commit;
    return { cwd: this.where().cwd, on: this.on, root: this.root, from: commit ? commit.parents[0] ?? null : id.slice(4), to: commit ? id : null,
      names: commit ? [commit.parents[0] ? short(commit.parents[0]) : "", short(id)] : [this.detail.compare, "Working tree"], file, files: this.fileOrder(files),
      tell: path => { if (this.selected === id) { this.shownFile = path; this.stale = true; } }, ...other };
  }
  openDiff(file, cx, files) { this.shownFile = file.path; showDiff(this.target(file, files), cx); cx.notify(); }
  // The files in the order the tree lists them, so Next File goes down the tree.
  fileOrder(files) { return treeRows(files, f => f.path, { compact: true }).filter(r => !r.dir).map(r => r.item); }

  // ---- acting

  act(label, commands, cx, done) {
    if (!this.root) return;
    if (this.busy) { this.note = { ok: false, text: `Wait: ${doing(this.busy).toLowerCase()} is still running` }; cx.notify(); return; }
    const root = this.root, on = this.on, key = this.key;
    this.busy = label; this.note = null;
    cx.spawn(async cx => {
      let note = { ok: true, text: `${label}: done` };
      try {
        await saveEditors(root);
        for (const args of commands) {
          // A step can also be a function; text it returns is the result to show.
          if (typeof args === "function") { const said = await args(); if (said) note = { ok: true, text: said }; continue; }
          const r = await exec("git", args, { cwd: root, on, timeout: 180000 });
          if (r.code !== 0) throw new Error((r.stderr.replace(/^hint:.*$\r?\n?/gm, "").trim() || r.stdout.trim() || `git exited with ${r.code}`));
        }
        done?.();
      } catch (e) { note = { ok: false, text: `${label} failed: ${e?.message ?? e}` }; }
      this.busy = null;
      if (this.key === key) { this.say(done && note.ok ? null : note, cx); this.reload(cx); }
      // You're in another project by now, but should still hear that it failed.
      else if (!note.ok) notify({ title: `Git: ${root.split("/").pop()}`, body: note.text, level: "error" });
      this.redraw(cx);
    });
    this.redraw(cx);
  }
  // A step that stops when the branch isn't where it was when the dialog opened.
  still(head) {
    const root = this.root, on = this.on;
    return async () => { const r = await exec("git", [...READ, "rev-parse", "HEAD"], { cwd: root, on }); if (r.stdout.trim() !== head) throw new Error("The branch has moved since. Try again."); };
  }
  // Cherry-pick or revert. When its changes are already there, git stops halfway: step out again.
  replay(op, args) {
    const root = this.root, on = this.on, git = args => exec("git", args, { cwd: root, on, timeout: 180000 });
    return async () => {
      const r = await git([op, ...args]), said = `${r.stdout}\n${r.stderr}`;
      if (r.code === 0) return null;
      if (/is now empty|nothing to commit/i.test(said)) { if (op !== "revert") await git([op, "--skip"]); return op === "revert" ? "Nothing to revert: those changes are already gone" : "Nothing to pick: those changes are already here"; }
      throw new Error(r.stderr.replace(/^hint:.*$\r?\n?/gm, "").trim() || r.stdout.trim());
    };
  }

  // Good news leaves the status bar by itself; errors stay until closed.
  say(note, cx) {
    this.note = note; this.stale = true;
    if (note?.ok) cx.timer.after(8000, cx => { if (this.note === note) { this.note = null; this.redraw(cx); } });
  }

  confirm(title, button, go, cx) { openDialog(this, { title: button, text: title, button, go: (_n, _c, cx) => go(cx) }, cx); }
  badName(name, kind = "branch") {
    if (/^[-/.]|[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|\/\/|\/\.|@\{|[/.]$|\.lock(\/|$)/.test(name) || name === "@" || name === "HEAD") return `Not a valid ${kind} name`;
    return null;
  }
  newBranch(from, label, cx, value = "") {
    const exists = name => this.branches.local.find(b => b.name === name);
    openDialog(this, {
      title: `Create Branch from ${label}`, label: "Branch Name:", button: "Create", value,
      checks: [{ id: "checkout", label: "Checkout branch", on: true }, { id: "overwrite", label: "Overwrite existing branch", on: false }],
      problem: (name, { overwrite }) => this.badName(name) ?? (!exists(name) ? null : exists(name).head ? `${name} is the branch you're on` : overwrite ? null : `${name} already exists`),
      warning: name => exists(name) ? `${name} will move here. Commits only on it will no longer be on any branch.` : null,
      go: (name, { checkout, overwrite }, cx) => this.act(`Create ${name}`, [checkout ? ["switch", "--no-track", overwrite ? "-C" : "-c", name, from] : ["branch", "--no-track", ...(overwrite ? ["-f"] : []), name, from]], cx),
    }, cx);
    cx.notify();
  }
  renameBranch(b, cx) {
    openDialog(this, {
      title: `Rename Branch ${b.name}`, label: "New Name:", button: "Rename", value: b.name,
      problem: name => name === b.name ? "That's its name now" : this.badName(name) ?? (this.branches.local.some(l => l.name === name) ? `${name} already exists` : null),
      go: (name, _checks, cx) => this.act(`Rename ${b.name}`, [["branch", "-m", b.name, name]], cx),
    }, cx);
    cx.notify();
  }
  current() { return this.branches.local.find(b => b.head); }

  fetch(cx) { this.act("Fetch", [["fetch", "--all", "--prune"]], cx); }
  pull(cx) { this.act("Pull", [["pull", "--ff-only"]], cx); }
  goCommit() { showCommit(); }
  // Puts the bottom section away where there's no git, and back where there is. The
  // top bar's copy does it, as it always runs. Only a change of folder counts, so
  // opening it by hand holds, and one the person hid stays hidden.
  fitDock(git) {
    if (!this.bar || this.hadGit === git) return;
    this.hadGit = git;
    const d = dock();
    if (!d) return;
    if (!git && !d.hidden) { localStorage.setItem("dock-away", "1"); run("layout.hide", { id: "git-dock" }); }
    else if (git && localStorage.getItem("dock-away")) { localStorage.removeItem("dock-away"); run("layout.show", { id: "git-dock" }); }
  }
  // Shows or hides the bottom section: "Show Git Log", or null without one.
  dockLabel() { const d = dock(); return d ? (d.hidden ? "Show Git Log" : "Hide Git Log") : null; }
  // With a branch, Herdr's dialog checks it out at once.
  newWorktree(branch) {
    const space = spaces().find(s => s.tabs.some(t => t.id === this.tab));
    openOverlay({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { space: space?.id, folder: this.root, action: "new", ...(branch ? { branch } : {}) } });
  }
  checkoutRevision(cx) {
    openDialog(this, {
      title: "Checkout Tag or Revision", label: "Reference:", button: "Checkout", placeholder: "Tag, branch or hash",
      problem: name => name.startsWith("-") ? "A revision can't start with -" : null,
      warning: () => "You'll be on no branch (detached HEAD).",
      go: (name, _checks, cx) => this.act(`Checkout ${name}`, [["switch", "--detach", name]], cx),
    }, cx);
    cx.notify();
  }
  // Branches checked out lately, newest first, from the reflog.
  async recentBranches() {
    const out = await this.read(["reflog", "--max-count=300", "--format=%gs"]), names = [this.current()?.name];
    for (const line of out.split("\n")) { const m = /^checkout: moving from (\S+) to (\S+)/.exec(line); if (m) names.push(m[2], m[1]); }
    return [...new Set(names)].filter(n => this.branches.local.some(b => b.name === n)).slice(0, 5);
  }

  // ---- the branch list's buttons

  setTree(change, cx) { Object.assign(this.tree, change); localStorage.setItem("branches", JSON.stringify(this.tree)); cx.notify(); }
  // Branches whose latest commit is mine.
  async findMine() {
    const me = (await this.git([...READ, "config", "user.email"])).stdout.trim().toLowerCase();
    const out = await this.read(["for-each-ref", "--format=%(refname)%09%(authoremail)", "refs/heads", "refs/remotes"]);
    this.mine = new Set(out.split(/\r?\n/).map(l => l.split("\t")).filter(([, mail]) => me && mail?.toLowerCase() === `<${me}>`).map(([ref]) => ref));
  }
  // Starred branches come first. main and master are, until someone says otherwise.
  stars() {
    const text = localStorage.getItem("stars");
    if (text !== this.starText) { this.starText = text; try { this.starred = JSON.parse(text) ?? {}; } catch { this.starred = {}; } }
    return this.starred ?? {};
  }
  isStar(b) { return this.stars()[this.root]?.[b.ref] ?? (b.kind !== "tag" && MAIN.has(b.kind === "remote" ? b.name.slice(b.name.indexOf("/") + 1) : b.name)); }
  star(b, cx) {
    const all = this.stars();
    localStorage.setItem("stars", JSON.stringify({ ...all, [this.root]: { ...all[this.root], [b.ref]: !this.isStar(b) } })); cx.notify();
  }
  // The branch chosen in the list.
  chosen() { return !this.ref ? null : this.ref === "HEAD" ? this.current() ?? null : [...this.branches.local, ...this.branches.remote, ...this.branches.tag].find(b => b.ref === this.ref) ?? null; }
  removeBranch(b, cx) { this.confirm(`Delete local branch ${b.name}? Git refuses if it isn't merged.`, "Delete", cx => this.act(`Delete ${b.name}`, [["branch", "-d", b.name]], cx), cx); }

  // [id, icon, tip, action, enabled, active], or null for a divider.
  stripButtons() {
    const b = this.chosen(), free = Boolean(this.root) && !this.busy, local = b?.kind === "local", what = b ? `'${b.name}'` : "", tree = this.tree;
    const folds = () => ["local", "remote", "tag"].flatMap(kind => [kind, ...treeRows(this.branches[kind], b => b.name, { prefix: kind }).filter(r => r.dir).map(r => r.id)]);
    const pickFirst = "choose a branch first";
    const hide = ["hide", icon(tree.hidden ? "chevron-right" : "chevron-left"), tree.hidden ? "Show Git Branches" : "Hide Git Branches", cx => this.setTree({ hidden: !tree.hidden }, cx), true];
    const fetch = ["fetch-all", own("fetch"), "Fetch All Remotes", cx => this.fetch(cx), free];
    if (tree.hidden) return [hide, null, fetch];
    return [
      hide, null,
      ["new", icon("plus"), `New Branch from ${b ? what : "HEAD"}…`, cx => this.newBranch(b?.ref ?? "HEAD", b?.name ?? "HEAD", cx), free && this.hasHead],
      ["update", own("update"), b ? `Update ${what}` : `Update: ${pickFirst}`, cx => this.update(b, cx), free && local && Boolean(b.upstream)],
      ["delete", own("trash"), !b ? `Delete: ${pickFirst}` : !local ? "Delete: local branches only" : b.head ? "Delete: this is the branch you're on" : `Delete ${what}…`, cx => this.removeBranch(b, cx), free && local && !b.head],
      ["compare", own("compare"), b ? `Show Diff of ${what} with Working Tree` : `Show Diff with Working Tree: ${pickFirst}`, cx => this.compare(b, cx), Boolean(b)],
      ["mine", icon("search"), tree.mine ? "Show All Branches" : "Show My Branches", cx => { const mine = !tree.mine; this.prepare(async cx => { if (mine) await this.findMine(); this.setTree({ mine }, cx); }, cx); }, Boolean(this.root), tree.mine],
      fetch,
      ["star", own("star"), b ? `${this.isStar(b) ? "Unmark" : "Mark"} ${what} as Favorite` : `Mark as Favorite: ${pickFirst}`, cx => this.star(b, cx), Boolean(b), Boolean(b && this.isStar(b))],
      ["locate", own("locate"), `Go to the Latest Commit of ${b ? what : "HEAD"}`, cx => this.find(b?.ref ?? "HEAD", cx), Boolean(this.root) && this.hasHead], null,
      ["settings", icon("settings"), "Branch List Settings", cx => openMenu(this, [
        ["Group by Directory", cx => this.setTree({ group: !tree.group }, cx), true, tree.group], ["Show Tags", cx => this.setTree({ tags: !tree.tags }, cx), true, tree.tags]], this.pressed ?? { x: 0, y: 0 }, cx), true],
      ["open-all", own("expand"), "Expand All", cx => { this.closed = new Set(); cx.notify(); }, true],
      ["close-all", own("collapse"), "Collapse All", cx => { this.closed = new Set(folds()); cx.notify(); }, true],
    ];
  }
  branchStrip(t) { return this.buttonStrip("git-strip", this.stripButtons(), t); }
  buttonStrip(name, buttons, t) {
    return v_flex().id(name).w(STRIP).flex_none().h_full().min_h(0).py(4).gap(1).items_center().overflow_y_scroll().border_r(1).border_color(t.border)
      .children(buttons.map(b => {
        if (!b) return div().w(18).h(1).my(3).flex_none().bg(t.border);
        const [id, path, tip, go, on, active] = b;
        return div().id(`gs-${id}`).size(24).flex_none().flex().items_center().justify_center().rounded(5).tooltip(tip).when(Boolean(active) && id !== "star", e => e.bg(t.accent + "3c"))
          .when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_mouse_down("left", e => { this.pressed = { x: e.position.x + 14, y: e.position.y }; }).on_click((_e, cx) => go(cx)))
          .child(svg(path).size(14).text_color(!on ? t.input : active && id === "star" ? t.ansi3 : t.muted));
      }));
  }

  remotes() { const named = Object.keys(this.remoteUrls); return named.length ? named : [...new Set(this.branches.remote.map(r => r.name.split("/")[0]))]; }
  // "origin/feat/x" as ["origin", "feat/x"], or null when it's on no remote.
  onRemote(name) {
    const remote = this.remotes().filter(r => name?.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    return remote ? [remote, name.slice(remote.length + 1)] : null;
  }
  // A branch's upstream as [remote, branch], or null when it has none.
  upstream(b) { return this.onRemote(b?.upstream); }

  push(cx, b = this.current()) {
    if (!b) { this.note = { ok: false, text: "No branch is checked out" }; cx.notify(); return; }
    const remotes = this.remotes(), remote = remotes.includes("origin") || !remotes.length ? "origin" : remotes[0], up = this.upstream(b);
    if (up && !this.branches.remote.some(r => r.name === b.upstream)) this.confirm(`${b.upstream} isn't on the remote any more. Push ${b.name} as a new branch there?`, "Push", cx => this.act("Push", [["push", up[0], `refs/heads/${b.name}:refs/heads/${up[1]}`]], cx), cx);
    else if (up) this.confirm(`Push ${b.ahead} commit${b.ahead === 1 ? "" : "s"} from ${b.name} (tracks ${b.upstream})?`, "Push", cx => this.act("Push", [["push", up[0], `refs/heads/${b.name}:refs/heads/${up[1]}`]], cx), cx);
    else this.confirm(`Push ${b.name} to ${remote} as a new remote branch?`, "Push", cx => this.act("Push", [["push", "-u", remote, `refs/heads/${b.name}`]], cx), cx);
  }

  // Bring a branch up to its upstream. One that isn't checked out moves without
  // a checkout, and git refuses unless it only has to move forward.
  update(b, cx) {
    const up = this.upstream(b);
    if (b.head) this.pull(cx);
    else if (up) this.act(`Update ${b.name}`, [["fetch", up[0], `refs/heads/${up[1]}:refs/heads/${b.name}`]], cx);
  }

  // What differs between a branch and the files on disk now.
  compare(b, cx) {
    if (this.bar) {
      cx.spawn(async cx => {
        try {
          const files = parseNameStatus(await this.read(["diff", "--name-status", "-z", "-M", b.ref, "--"]));
          if (!files.length) this.say({ ok: true, text: `No differences from ${b.name}` }, cx);
          else showDiff({ cwd: this.where().cwd, on: this.on, root: this.root, from: b.ref, to: null, names: [b.name, "Working tree"], file: this.fileOrder(files)[0], files: this.fileOrder(files) }, cx);
        } catch (e) { if (!e?.moved) this.note = { ok: false, text: String(e?.message ?? e) }; }
        this.redraw(cx);
      });
      return;
    }
    const id = `cmp:${b.ref}`, key = this.key;
    this.selected = id; this.shownFile = null; this.detail = null; this.closedDirs = new Set(); cx.notify();
    cx.spawn(async cx => {
      let detail = { compare: b.name, files: [] };
      try { detail.files = parseNameStatus(await this.read(["diff", "--name-status", "-z", "-M", b.ref, "--"])); } catch (e) { detail.error = String(e?.message ?? e); }
      if (this.key === key && this.selected === id) { this.detail = detail; this.redraw(cx); }
    });
  }

  // [label, action, enabled], or null for a divider.
  branchMenu(b) {
    const head = this.current(), here = head?.name ?? "HEAD", local = b.kind === "local", items = [];
    if (!b.head) {
      if (local) items.push(["Checkout", cx => this.act(`Checkout ${b.name}`, [["switch", b.name]], cx)]);
      if (b.kind === "remote") {
        const name = (this.onRemote(b.name) ?? [, b.name])[1], exists = this.branches.local.some(l => l.name === name);
        items.push(["Checkout", cx => this.act(`Checkout ${name}`, [exists ? ["switch", name] : ["switch", "--track", "-c", name, b.name]], cx)]);
      }
      if (b.kind === "tag") items.push(["Checkout tag", cx => this.act(`Checkout ${b.name}`, [["switch", "--detach", b.ref]], cx)]);
    }
    items.push([`New Branch from '${b.name}'…`, cx => this.newBranch(b.ref, b.name, cx, b.kind === "remote" ? (this.onRemote(b.name) ?? [, b.name])[1] : b.kind === "tag" ? "" : b.name)]);
    if (local && !b.head) items.push(["Checkout in New Worktree…", cx => this.confirm(`Check out ${b.name} in a new worktree, opened as its own space?`, "Create", () => this.newWorktree(b.name), cx)]);
    items.push(null, ["Show Diff with Working Tree", cx => this.compare(b, cx)]);
    if (!b.head) items.push([`Merge into '${here}'`, cx => this.confirm(`Merge ${b.name} into ${here}?`, "Merge", cx => this.act(`Merge ${b.name}`, [["merge", "--no-edit", b.ref]], cx), cx)]);
    if (local) items.push(null, ["Update", cx => this.update(b, cx), Boolean(b.upstream)], ["Push…", cx => this.push(cx, b)], null, ["Rename…", cx => this.renameBranch(b, cx)]);
    else items.push(null);
    if (local && !b.head) items.push(["Delete", cx => this.removeBranch(b, cx)]);
    items.push(["Copy Name", cx => this.copy(b.name, cx)]);
    return items;
  }

  // What the loaded history says about a commit: is it on this branch, is it on a
  // remote, and the run of plain commits from HEAD down that can be rewritten.
  facts() {
    if (this.reach?.of === this.commits && this.reach.head === this.head) return this.reach;
    const all = new Map(this.commits.map(c => [c.hash, c])), children = new Map();
    for (const c of this.commits) for (const p of c.parents) { if (!children.has(p)) children.set(p, []); children.get(p).push(c.hash); }
    const from = tips => { const seen = new Set(), todo = [...tips]; while (todo.length) { const h = todo.pop(); if (seen.has(h) || !all.has(h)) continue; seen.add(h); todo.push(...all.get(h).parents); } return seen; };
    const chain = [];
    for (let c = all.get(this.head); c && c.parents.length < 2; c = all.get(c.parents[0])) chain.push(c);
    return this.reach = { of: this.commits, head: this.head, all, children, here: from([this.head]), pushed: from(this.branches.remote.map(b => b.hash)), chain };
  }
  io() {
    const root = this.root, on = this.on;
    return {
      git: args => exec("git", args, { cwd: root, on, timeout: 600000 }),
      write: async (path, text) => {
        if (!on) { await writeTextFile(path, text, await readTextFile(path)); return; }
        const r = await exec("sh", ["-c", 'printf %s "$2" > "$1"', "write", path, text], { on });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot write in the git folder");
      },
    };
  }
  // The commits from c up to HEAD, oldest first, ready for a plan.
  async entries(c) {
    const { chain } = this.facts(), list = chain.slice(0, chain.indexOf(c) + 1).reverse();
    const out = await this.read(["log", "--no-show-signature", "--format=%H%x00%B%x01", ...(c.parents.length ? [`${c.parents[0]}..${this.head}`] : [this.head])]);
    const bodies = new Map(out.split("\x01").map(e => e.replace(/^\s+/, "").split("\0")).filter(e => e.length === 2));
    return list.map(e => ({ hash: e.hash, subject: e.subject, action: "pick", message: (bodies.get(e.hash) ?? e.subject).trim() }));
  }
  rebase(label, c, entries, head, cx) { const io = this.io(); this.act(label, [() => rewrite(io, { base: c.parents[0] ?? null, entries, head })], cx); }
  // Said before commits others may have are replaced.
  // Asks git: the loaded history may not reach as far as the remote's branches.
  async shared(c) {
    return (await this.read(["for-each-ref", "--count=1", "--format=%(refname)", `--contains=${c.hash}`, "refs/remotes"])).trim() ? "Already pushed: after this you need a force push, and it affects everyone using the branch." : null;
  }
  // Runs a step that reads git first, and shows what goes wrong.
  prepare(work, cx) { cx.spawn(async cx => { try { await work(cx); } catch (e) { if (!e?.moved) this.note = { ok: false, text: String(e?.message ?? e) }; } this.redraw(cx); }); }

  editMessage(c, cx) {
    this.prepare(async cx => {
      const head = this.head, entries = await this.entries(c), was = entries[0].message, note = await this.shared(c);
      openDialog(this, { title: `Edit Message of ${short(c.hash)}`, icon: icon("square-pen"), area: true, label: "Message", value: was, button: "Save", warning: () => note, go: (text, _c, cx) => {
        if (text.trim() === was) return;
        if (c.hash === head) this.act("Edit message", [this.still(head), ["commit", "--amend", "--only", "--allow-empty", "--no-verify", "-q", "-m", text]], cx);
        else { entries[0] = { ...entries[0], action: "reword", message: text }; this.rebase("Edit message", c, entries, head, cx); }
      } }, cx);
    }, cx);
  }
  dropCommit(c, cx) {
    this.prepare(async cx => {
      const head = this.head, entries = await this.entries(c), note = await this.shared(c);
      openDialog(this, { title: "Drop Commit", icon: icon("x"), text: "This commit and its changes are removed from the branch.", list: [`${short(c.hash)} ${c.subject}`], button: "Drop", warning: () => note,
        go: (_n, _c, cx) => { entries[0].action = "drop"; this.rebase("Drop commit", c, entries, head, cx); } }, cx);
    }, cx);
  }
  rebaseFrom(c, cx) {
    this.prepare(async cx => {
      const head = this.head, plain = await this.entries(c), entries = arrange(plain), note = await this.shared(c);
      openRebase(this, { entries, ready: entries.some(e => e.action !== "pick"), branch: this.current()?.name ?? "HEAD", note, go: (entries, cx) => this.rebase("Rebase", c, entries, head, cx) }, cx);
    }, cx);
  }
  resetTo(c, cx) {
    const name = this.current()?.name, dirty = this.files.filter(f => !f.fresh).length;
    this.prepare(async cx => {
    const lost = Number(await this.read(["rev-list", "--count", `${c.hash}..HEAD`]));
    openDialog(this, {
      title: `Reset ${name} to ${short(c.hash)}`, icon: own("rollback"), text: `${name} will point at “${c.subject}”.${lost ? ` ${lost} newer commit${lost === 1 ? "" : "s"} will no longer be on it.` : ""}`, button: "Reset", choice: "mixed",
      choices: [{ id: "soft", label: "Soft", text: "Files stay as they are; the difference is staged." }, { id: "mixed", label: "Mixed", text: "Files stay as they are; the difference is not staged." },
        { id: "hard", label: "Hard", text: "Files are set to that commit. Uncommitted changes are lost." }, { id: "keep", label: "Keep", text: "Files are set to that commit, but uncommitted changes are kept. Stops if they overlap." }],
      warning: (_n, { choice }) => choice === "hard" && dirty ? `Your changes to ${dirty} file${dirty === 1 ? "" : "s"} will be lost for good.` : null,
      go: (_n, { choice }, cx) => this.act(`Reset to ${short(c.hash)}`, [["reset", "-q", `--${choice}`, c.hash]], cx),
    }, cx);
    }, cx);
  }
  undoCommit(c, cx) {
    const head = this.head;
    this.prepare(async cx => {
      const message = (await this.read(["show", "-s", "--no-show-signature", "--format=%B", c.hash])).trim(), note = await this.shared(c);
      openDialog(this, { title: "Undo Commit", icon: own("rollback"), text: "The commit goes away and its changes come back as uncommitted, with its message ready in the commit panel.", list: [`${short(c.hash)} ${c.subject}`], button: "Undo", warning: () => note,
        go: (_n, _c, cx) => this.act("Undo commit", [this.still(head), ["reset", "-q", "--soft", `${c.hash}~1`], () => { showCommit({ message }); }], cx) }, cx);
    }, cx);
  }
  createPatch(c, cx, files) {
    const slug = c.subject.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 50) || short(c.hash), root = this.root, on = this.on;
    openDialog(this, { title: "Create Patch", icon: own("patch"), label: "Save as:", value: `${slug}.patch`, text: `In ${root}, or give a full path.`, button: "Create",
      go: (name, _c, cx) => {
        const path = /^([A-Za-z]:|[\\/])/.test(name) ? name : `${root}/${name}`;
        this.act("Patch", [async () => { if (await readTextFile(path, { on }).catch(() => "") !== null) throw new Error(`${name} already exists`); }, ["--literal-pathspecs", "format-patch", "-1", c.hash, `--output=${path}`, ...(files ? ["--", ...pathsOf(files)] : [])], () => `Saved ${path}`], cx);
      } }, cx);
  }
  newTag(c, cx) {
    openDialog(this, { title: `Tag ${short(c.hash)}`, icon: own("tag"), label: "Tag Name:", button: "Create", problem: name => this.badName(name, "tag") ?? (this.branches.tag.some(b => b.name === name) ? `${name} already exists` : null),
      go: (name, _c, cx) => this.act(`Tag ${name}`, [["tag", "--no-sign", name, c.hash]], cx) }, cx);
  }
  showRevision(c, cx) {
    const root = this.root, on = this.on;
    this.prepare(async cx => {
      const paths = (await this.read(["ls-tree", "-r", "-z", "--full-tree", "--name-only", c.hash])).split("\0").filter(Boolean);
      openRevision(this, { title: `${short(c.hash)} ${c.subject}`, paths, load: async path => { const r = await exec("git", [...READ, "show", `${c.hash}:${path}`], { cwd: root, on }); if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot show this file"); return r.stdout; } }, cx);
    }, cx);
  }
  pushTo(c, cx) {
    const b = this.current(), remotes = this.remotes(), up = this.upstream(b) ?? [remotes.includes("origin") || !remotes.length ? "origin" : remotes[0], b.name];
    this.prepare(async cx => {
      const list = (await this.read(["log", "--no-show-signature", "--no-color", "--abbrev=8", "--format=%h %s", c.hash, "--not", "--remotes"])).split(/\r?\n/).filter(Boolean);
      openDialog(this, { title: `Push up to ${short(c.hash)}`, icon: own("push"), text: `To ${up[0]}/${up[1]}. Newer commits stay here.`, list, button: "Push", go: (_n, _c, cx) => this.act("Push", [["push", up[0], `${c.hash}:refs/heads/${up[1]}`]], cx) }, cx);
    }, cx);
  }
  // The agent to tell about a commit: one in this tab, else in this space.
  agent() {
    const tabs = new Set(spaces().find(s => s.tabs.some(t => t.id === this.tab))?.tabs.map(t => t.id)), all = panes().filter(p => p.terminal && p.status !== null);
    return (all.find(p => p.tab === this.tab && p.pane === this.lastPane) ?? all.find(p => p.tab === this.tab) ?? all.find(p => tabs.has(p.tab)))?.terminal ?? null;
  }
  tellAgent(c, cx, files = []) {
    const to = this.agent();
    if (!to) return;
    this.prepare(async () => {
      // Keys, not `hc send`: that one presses Enter.
      const r = await hc(["keys", to, ...[...` ${files.length > 20 ? `${files.length} files` : files.map(f => f.path).join(" ")}${files.length ? " in " : ""}commit ${c.hash.slice(0, 12)} `].map(k => k === " " ? "space" : k)]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "The agent could not be reached");
      run("agent.focus", { terminal: to });
    }, cx);
  }
  setLook(change, cx) { Object.assign(this.look, change); localStorage.setItem("log-view", JSON.stringify(this.look)); this.filter(); cx.notify(); }
  refresh(cx) { this.fresh = true; this.reload(cx); cx.notify(); }
  // "Go to Hash, Branch or Tag": also when a filter hides it or it isn't loaded yet.
  askGoTo(cx) {
    openDialog(this, { title: "Go to Commit", icon: own("goto"), label: "Hash, Branch or Tag:", button: "Go", problem: name => /^-|\s/.test(name) ? "Not a hash, branch or tag" : null, go: (name, _c, cx) => this.find(name, cx) }, cx);
  }
  find(name, cx) {
    const key = this.key;
    this.prepare(async cx => {
      const r = await this.git([...READ, "rev-parse", "-q", "--verify", `${name}^{commit}`]), hash = r.stdout.trim();
      if (this.key !== key) return;
      if (r.code !== 0) throw new Error(`No commit, branch or tag is called ${name}`);
      if (!this.rows.some(r => r.id === hash)) { this.query = ""; this.search.set_value(""); this.filter(); }
      if (!this.commits.some(c => c.hash === hash) && (this.ref || this.history)) { this.ref = null; this.history = null; await this.reloaded(cx); }
      while (this.key === key && !this.commits.some(c => c.hash === hash) && this.commits.length >= this.limit && this.limit < 20 * PAGE) { this.limit = Math.min(this.limit * 3, 20 * PAGE); await this.reloaded(cx); }
      if (this.key !== key) return;
      if (!this.commits.some(c => c.hash === hash)) throw new Error(this.commits.length >= this.limit ? `${short(hash)} is older than the ${this.commits.length} newest commits` : `${short(hash)} isn't on any branch`);
      this.goTo(hash, cx);
    }, cx);
  }
  async reloaded(cx) {
    this.reload(cx);
    do await cx.sleep(40); while (this.ticking);
    if (this.error) throw new Error(this.error);
  }
  logTools(t) {
    const c = this.commits.find(c => c.hash === this.selected), pick = c && this.commitMenu(c).find(i => i?.[0] === "Cherry-Pick"), ready = Boolean(this.root), v = this.look;
    const toggle = (label, id) => [label, cx => this.setLook({ [id]: !this.look[id] }, cx), true, v[id]];
    const tool = (id, path, tip, on, go) => div().id(`lt-${id}`).size(24).flex_none().flex().items_center().justify_center().rounded(5).tooltip(tip)
      .when(on, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_mouse_down("left", e => { this.pressed = { x: e.position.x - 8, y: e.position.y + 14 }; }).on_click((_e, cx) => go(cx)))
      .child(svg(path).size(14).text_color(on ? t.muted : t.input));
    return h_flex().flex_none().gap(2)
      .child(tool("refresh", own("refresh"), "Refresh", ready, cx => this.refresh(cx)))
      .child(tool("pick", own("cherry"), !c ? "Cherry-Pick: choose a commit first" : pick[2] === false ? "Cherry-Pick: this commit can't be picked onto the current branch now" : `Cherry-Pick ${short(c.hash)}`, Boolean(pick) && pick[2] !== false, cx => pick[1](cx)))
      .child(tool("view", own("eye"), "View Options", true, cx => openMenu(this, [toggle("Author", "author"), toggle("Date", "date"), toggle("Hash", "hash"), null, toggle("Branch Labels", "branches"), toggle("Tag Labels", "tags")], this.pressed ?? { x: 0, y: 0 }, cx)))
      .child(tool("goto", own("goto"), "Go to Hash, Branch or Tag…", ready, cx => this.askGoTo(cx)));
  }
  goTo(hash, cx) {
    const at = this.rows.findIndex(r => r.id === hash);
    if (at < 0) return;
    this.select(hash, cx); this.scroll.scroll_to_item(at, "center"); this.handle.focus();
  }
  page(c) {
    const urls = this.remoteUrls, name = this.upstream(this.current())?.[0];
    return webPage(urls[name] ?? urls.origin ?? Object.values(urls)[0] ?? "", c.hash);
  }

  commitMenu(c) {
    const b = this.current(), branch = b?.name ?? "HEAD", { here, chain, pushed, children } = this.facts(), free = !this.busy && !this.operation;
    const single = c.parents.length < 2, mine = here.has(c.hash), plain = free && chain.includes(c), isHead = c.hash === this.head, page = this.page(c);
    const child = (children.get(c.hash) ?? []).find(h => here.has(h)) ?? children.get(c.hash)?.[0], shows = h => Boolean(h) && this.rows.some(r => r.id === h);
    return [
      ["Copy Revision Number", cx => this.copy(c.hash, cx), true, undefined, { icon: own("copy"), key: "Ctrl+Alt+Shift+C" }],
      ["Add to Agent Context", cx => this.tellAgent(c, cx), Boolean(this.agent())],
      ["Create Patch…", cx => this.createPatch(c, cx), single && !this.busy, undefined, { icon: own("patch") }],
      ["Cherry-Pick", cx => this.confirm(`Cherry-pick ${short(c.hash)} onto ${branch}?`, "Cherry-pick", cx => this.act("Cherry-pick", [this.replay("cherry-pick", [c.hash])], cx), cx), free && single && !mine, undefined, { icon: own("cherry") }], null,
      ["Checkout Revision", cx => this.confirm(`Check out ${short(c.hash)}? You'll be on no branch (detached HEAD).`, "Checkout", cx => this.act(`Checkout ${short(c.hash)}`, [["switch", "--detach", c.hash]], cx), cx), free],
      ["Show Repository at Revision", cx => this.showRevision(c, cx)],
      ["Compare with Local", cx => this.compare({ ref: c.hash, name: short(c.hash) }, cx)], null,
      ["Reset Current Branch to Here…", cx => this.resetTo(c, cx), free && Boolean(b), undefined, { icon: own("rollback") }],
      ["Revert Commit", cx => this.confirm(`Add a commit on ${branch} that undoes ${short(c.hash)}?`, "Revert", cx => this.act("Revert", [this.replay("revert", ["--no-edit", c.hash])], cx), cx), free && single],
      ["Undo Commit…", cx => this.undoCommit(c, cx), plain && isHead && c.parents.length === 1], null,
      ["Edit Commit Message…", cx => this.editMessage(c, cx), plain],
      ["Fixup…", () => showCommit({ target: { hash: c.hash, subject: c.subject } }), plain],
      ["Squash Into…", () => showCommit({ target: { hash: c.hash, subject: c.subject }, squash: true }), plain],
      ["Drop Commit", cx => this.dropCommit(c, cx), plain && chain.length + (chain[chain.length - 1]?.parents.length ? 1 : 0) > 1],
      ["Interactively Rebase from Here…", cx => this.rebaseFrom(c, cx), plain],
      ["Push All up to Here…", cx => this.pushTo(c, cx), free && mine && Boolean(b) && !pushed.has(c.hash) && Object.keys(this.remoteUrls).length > 0], null,
      ["New Branch…", cx => this.newBranch(c.hash, short(c.hash), cx), !this.busy, undefined, { key: "Ctrl+Alt+N" }],
      ["New Tag…", cx => this.newTag(c, cx), !this.busy], null,
      ["Go to Child Commit", cx => this.goTo(child, cx), shows(child), undefined, { key: "Left" }],
      ["Go to Parent Commit", cx => this.goTo(c.parents[0], cx), shows(c.parents[0]), undefined, { key: "Right" }], null,
      ["View in Browser", cx => cx.open_url(page.url), Boolean(page) && pushed.has(c.hash), undefined, page?.host === "github.com" ? { icon: "icons/gh.svg" } : {}],
    ];
  }

  // The menu of changed files: one file, or all of a folder.
  fileMenu(files) {
    // The log may have been read again since this commit was chosen.
    const { commit: old, compare } = this.detail, c = old && (this.commits.find(o => o.hash === old.hash) ?? old), one = files.length === 1 ? files[0] : null, first = this.fileOrder(files)[0], ref = c ? c.hash : this.selected.slice(4), name = c ? short(c.hash) : compare;
    const parent = c?.parents[0] ?? null, single = c && c.parents.length < 2, free = !this.busy && !this.operation, kept = files.filter(f => f.status !== (c ? "D" : "A"));
    const apart = Boolean(c) && this.facts().chain.includes(c) && free && Boolean(parent) && files.length < this.detail.files.length;
    const local = (from, label, f) => cx => showDiff(this.target(f, [f], { from, to: null, names: [label, "Local"] }), cx);
    const show = ["Show Diff", cx => this.openDiff(first, cx, one ? undefined : files), true, undefined, { icon: own("compare"), key: "Ctrl+D" }];
    const tab = ["Show Diff in a New Tab", () => showDiffApart(this.target(first, one ? undefined : files)), true, undefined, { icon: own("compare") }];
    const edit = ["Edit Source", cx => this.editSource(one, cx), Boolean(one) && canEdit(this.on) && (Boolean(c) || one.status !== "D"), undefined, { icon: icon("square-pen"), key: "F4" }];
    const open = ["Open Repository Version", cx => this.showVersion(ref, name, one, cx), Boolean(one) && kept.length === 1];
    const get = ["Get from Revision…", cx => this.getFrom(ref, name, kept, cx), !this.busy && kept.length > 0, undefined, { icon: own("get") }];
    if (!c) return [show, tab, edit, open, null, get];
    return [show, tab,
      ["Compare with Local", cx => local(c.hash, name, { ...one, from: undefined })(cx), Boolean(one) && one.status !== "D"],
      ["Compare Before with Local", cx => local(parent, short(parent), one)(cx), Boolean(one && parent) && one.status !== "A"], edit, open, null,
      ["Revert Selected Changes…", cx => this.bring(c, files, true, cx), free, undefined, { icon: own("rollback") }],
      ["Cherry-Pick Selected Changes…", cx => this.bring(c, files, false, cx), free, undefined, { icon: own("cherry") }],
      ["Extract Selected Changes to Separate Commit…", cx => this.extract(c, files, cx), apart],
      ["Drop Selected Changes…", cx => this.dropChanges(c, files, cx), apart],
      ["Create Patch…", cx => this.createPatch(c, cx, files), single && !this.busy, undefined, { icon: own("patch") }], get,
      ["History Up to Here", cx => this.showHistory({ path: one.path, hash: c.hash }, cx), Boolean(one), undefined, { icon: icon("clock") }],
      ["Show Changes to Parents", cx => this.toParents(c, first, files, cx), Boolean(parent)],
      ["Add to Agent Context", cx => this.tellAgent(c, cx, files), Boolean(this.agent())],
    ];
  }
  listed(files) { const all = pathsOf(files); return all.length > 8 ? [...all.slice(0, 7), `… and ${all.length - 7} more`] : all; }
  // Git for one piece of work, bound to the project it started in.
  gitHere() { const root = this.root, on = this.on; return args => exec("git", args, { cwd: root, on, timeout: 180000 }); }
  editSource(f, cx) {
    const root = this.root, on = this.on, { cwd } = this.where(), path = `${root}/${f.path}`;
    this.prepare(async () => {
      if (await readTextFile(path, { on: null }).catch(() => "") === null) throw new Error(`${f.path} isn't in your project any more`);
      openEditor({ cwd, on, root }, f.path);
    }, cx);
  }
  showVersion(ref, name, f, cx) {
    const git = this.gitHere();
    openRevision(this, { title: name, paths: [f.path], single: true, load: async path => { const r = await git([...READ, "show", `${ref}:${path}`]); if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot show this file"); return r.stdout; } }, cx);
  }
  bring(c, files, undo, cx) {
    const git = this.gitHere(), verb = undo ? "Revert" : "Cherry-Pick";
    openDialog(this, { title: `${verb} Selected Changes`, icon: own(undo ? "rollback" : "cherry"), list: this.listed(files), button: verb,
      text: undo ? `What ${short(c.hash)} changed in ${files.length === 1 ? "this file" : "these files"} is undone. Your other edits stay, and nothing is committed yet.` : `What ${short(c.hash)} changed in ${files.length === 1 ? "this file" : "these files"} is added to your files. Nothing is committed yet.`,
      go: (_n, _c, cx) => this.act(verb, [async () => {
        const { none } = await applyChanges(git, { from: c.parents[0] ?? null, to: c.hash, files, undo });
        return none ? (undo ? "Nothing to revert: those changes are already gone" : "Nothing to pick: those changes are already here") : `${undo ? "Reverted" : "Picked"} in your files, ready to commit`;
      }], cx) }, cx);
  }
  getFrom(ref, name, files, cx) {
    const git = this.gitHere(), paths = files.map(f => f.path), dirty = this.files.filter(f => paths.includes(f.path)).length;
    openDialog(this, { title: `Get from ${name}`, icon: own("get"), text: `${files.length === 1 ? "This file becomes" : "These files become"} as in ${name}. Nothing is committed yet.`, list: this.listed(files.map(f => ({ path: f.path }))), button: "Get",
      warning: () => dirty ? `${dirty === 1 ? "A file has" : `${dirty} files have`} uncommitted changes, which will be lost.` : null,
      go: (_n, _c, cx) => this.act("Get", [async () => { await takeFiles(git, { at: ref, paths }); return `Got ${paths.length === 1 ? paths[0] : `${paths.length} files`} from ${name}`; }], cx) }, cx);
  }
  dropChanges(c, files, cx) {
    this.prepare(async cx => {
      const head = this.head, entries = await this.entries(c), note = await this.shared(c);
      openDialog(this, { title: "Drop Selected Changes", icon: icon("x"), text: `These changes are removed from ${short(c.hash)} and from your files.`, list: this.listed(files), button: "Drop", warning: () => note,
        go: (_n, _c, cx) => { entries[0].then = leaveOut(files); this.rebase("Drop changes", c, entries, head, cx); } }, cx);
    }, cx);
  }
  extract(c, files, cx) {
    this.prepare(async cx => {
      const head = this.head, entries = await this.entries(c), note = await this.shared(c);
      openDialog(this, { title: "Extract to Separate Commit", icon: own("commit"), area: true, label: "Message", value: entries[0].message, button: "Extract", warning: () => note,
        go: (text, _c, cx) => { entries[0].then = splitOff(c.hash, files); entries[0].named = text; this.rebase("Extract", c, entries, head, cx); } }, cx);
    }, cx);
  }
  // Only the commits that changed one file, up to a commit.
  showHistory(history, cx) {
    this.history = history; this.ref = null; this.limit = PAGE; this.query = ""; this.search.set_value(""); this.reload(cx); cx.notify();
  }
  toParents(c, first, files, cx) {
    if (c.parents.length < 2) { this.openDiff(first, cx, files); return; }
    openMenu(this, c.parents.map(p => [`Changes to ${short(p)} ${this.commits.find(o => o.hash === p)?.subject ?? ""}`.trim(), cx => showDiff(this.target(first, files, { from: p, names: [short(p), short(c.hash)] }), cx)]), this.menuAt ?? { x: 0, y: 0 }, cx);
  }
  copy(text, cx) { cx.write_to_clipboard(text); this.say({ ok: true, text: `Copied ${text}` }, cx); cx.notify(); }

  // ---- drawing

  colors(t) { return [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1]; }

  button(id, label, go, t, { primary = false, enabled = true, glyph = null } = {}) {
    return h_flex().id(id).h(24).px(8).gap(5).flex_none().items_center().rounded(6).text_size(12.5)
      .bg(primary && enabled ? t.solid : t.raised).text_color(!enabled ? t.dim : primary ? t.solid_foreground : t.foreground)
      .when(enabled, e => e.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => go(cx)))
      .when(Boolean(glyph), e => e.child(svg(icon(glyph ?? "x")).size(12).flex_none()))
      .child(label);
  }

  showView(id, cx) { this.view = id; if (id === "console") { this.console.follow = true; this.console.made = null; } this.handle.focus(); cx.notify(); }
  toolbar(t, width) {
    const b = this.current(), ready = Boolean(this.root) && !this.busy;
    return h_flex().h(36).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .when(this.dock, e => e.child(div().flex_none().pl(4).pr(6).font_semibold().child("Git")))
      .children([["log", "Log"], ["console", "Console"]].map(([id, label]) => div().id(`view-${id}`).h_full().px(8).flex().flex_none().items_center().border_b(2).border_color(this.view === id ? t.accent : t.background)
        .text_color(this.view === id ? t.foreground : t.muted).cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.showView(id, cx)).child(label)))
      .child(div().flex_1())
      .child(this.button("fetch", "Fetch", cx => this.fetch(cx), t, { enabled: ready }))
      .child(this.button("pull", "Pull", cx => this.pull(cx), t, { enabled: ready && Boolean(b?.upstream) }))
      .child(this.button("push", "Push", cx => this.push(cx), t, { enabled: ready && Boolean(b) }))
      .when(this.dock, e => e.child(div().id("git-hide").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().hover(s => s.bg(t.hover)).tooltip("Hide")
        .on_click(() => run("layout.hide", { id: "git-dock" })).child(svg(icon("minus")).size(14).text_color(t.dim))));
  }

  // The top bar's button. Its block is made as wide as the name needs.
  branchBar(t, cx) {
    const b = this.current(), known = Boolean(this.root && this.signature), z = settings().zoom || 1;
    if (known) this.names?.set(this.key, b?.name ?? (this.head ? `detached ${short(this.head)}` : "No commits"));
    const name = this.error && !this.root ? "No Git" : this.names?.get(this.key) ?? "…";
    const counts = [b?.ahead ? [`↑${b.ahead}`, t.ansi2] : null, b?.behind ? [`↓${b.behind}`, t.ansi4] : null].filter(Boolean);
    // Everything in the button; drawn once more, unseen and never cut short, to
    // learn how wide its block has to be.
    const parts = () => [
      svg(icon("git-branch")).size(14).flex_none().text_color(this.operation ? t.ansi1 : this.root ? t.accent : t.dim),
      div().min_w(0).truncate().font_medium().text_color(this.root ? t.foreground : t.dim).child(name),
      ...counts.map(([text, color]) => div().flex_none().text_size(12).text_color(color).child(text)),
      svg(icon("chevron-down")).size(12).flex_none().text_color(t.dim),
    ];
    const fit = width => {
      const want = Math.min(280, Math.ceil(width / z) + 8);
      if (checking() || name === "…" || this.wide === want) return;
      this.wide = want; run("layout.resize", { id: "branch-bar", px: want });
    };
    // There's no room for messages here, so they show as notifications.
    const note = this.note;
    if (note && note !== this.told) { this.told = note; cx.timer.after(0, () => notify({ title: note.ok ? note.text : "Git", ...(note.ok ? {} : { body: note.text }), level: note.ok ? "success" : "error", ...(note.ok ? { timeout: 4000 } : {}) })); }
    return h_flex().size_full().pl(8).pt(10).items_center().text_color(t.foreground).text_size(12.8).relative() // level with the tabs
      .child(div().absolute().top(0).left(0).w(1000).h(1).overflow_hidden().opacity(0).child(h_flex().child(
        h_flex().id("branch-fit").flex_none().px(8).gap(6).children(parts()).on_size_change((s, cx) => { const { width } = s; cx.timer.after(0, () => fit(width)); }))))
      .child(h_flex().id("branch").relative().h(30).max_w_full().px(8).gap(6).min_w(0).items_center().rounded(7).overflow_hidden().when(Boolean(this.root), e => e.cursor_pointer().hover(s => s.bg(t.hover)))
        .tooltip(this.busy ? `${doing(this.busy)}…` : this.operation ? `${name}: ${this.operation} in progress` : name === "No Git" ? "This terminal's folder is not a git repository" : name)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation(); // else the press drags the window
          this.branchAt = e.bounds && e.local_position ? { x: e.position.x - e.local_position.x, y: e.position.y - e.local_position.y + 34 * z } : null;
        })
        .on_click((_e, cx) => { if (this.root) openPopup(this, this.branchAt, cx); })
        .children(parts())
        .when(Boolean(this.busy), e => e.child(div().id("branch-busy").absolute().bottom(0).left(0).w(40).h(2).rounded(1).bg(t.accent).loop("left", { from: 0, to: Math.max(20, (this.wide ?? 120) - 56), period: 1400 }))));
  }

  strip(t) {
    const op = this.operation;
    return v_flex().flex_none()
      .when(Boolean(op), e => e.child(h_flex().px(10).py(5).gap(8).items_center().bg(t.raised).border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_color(t.blocked).child(`${op === "am" ? "Applying a patch (git am)" : `A ${op}`} is in progress. Fix the conflicts, mark them resolved in the commit panel, then continue.`))
        .child(this.button("op-abort", "Abort", cx => this.confirm(`Abort the ${op}? Conflict fixes made so far are lost.`, "Abort", cx => this.act(`Abort ${op}`, [[op, "--abort"]], cx), cx), t, { enabled: !this.busy }))
        .child(this.button("op-go", "Continue", cx => this.act(`Continue ${op}`, [["-c", "core.editor=true", op, "--continue"]], cx), t, { primary: true, enabled: !this.busy && !this.files.some(f => f.conflict) }))))
      .when(Boolean(this.note && !this.note.ok), e => e.child(h_flex().px(10).py(5).gap(8).items_center().border_b(1).border_color(t.border).text_size(12.5)
        .child(div().id("note").flex_1().min_w(0).max_h(90).overflow_y_scroll().text_color(t.ansi1).child(this.note.text))
        .when(this.view === "log", e => e.child(div().id("note-more").flex_none().px(4).text_color(t.accent).cursor_pointer().hover(s => s.opacity(0.8)).on_click((_e, cx) => this.showView("console", cx)).child("Show in Console")))
        .child(div().id("note-x").p(4).rounded(4).cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.note = null; cx.notify(); }).child(svg(icon("x")).size(11).text_color(t.dim)))));
  }

  // Always there, so nothing jumps when work starts: the last result on the
  // left, and what's running with its moving line on the right.
  statusBar(t) {
    const task = this.busy ? doing(this.busy) : this.root && this.ticking && !this.signature ? "Loading log" : null;
    const TRACK = 150, BAR = 48, ok = this.note?.ok ? this.note.text : null;
    return h_flex().h(24).flex_none().px(10).gap(8).items_center().border_t(1).border_color(t.border).text_size(12).text_color(t.dim)
      .when(Boolean(ok), e => e.child(svg(icon("check")).size(11).flex_none().text_color(t.ansi2)))
      .child(div().flex_1().min_w(0).truncate().when(Boolean(ok), e => e.text_color(t.muted)).child(ok ?? (this.root ? `${this.root.split("/").pop()} · ${this.commits.length}${this.commits.length >= this.limit ? "+" : ""} commits` : "")))
      .when(Boolean(task), e => e
        .child(div().flex_none().max_w(260).truncate().text_color(t.muted).child(`${task}…`))
        .child(div().relative().w(TRACK).h(3).flex_none().rounded(2).overflow_hidden().bg(t.border)
          .child(div().id("progress").absolute().top(0).left(0).w(BAR).h(3).rounded(2).bg(t.accent).loop("left", { from: 0, to: TRACK - BAR, period: 1600 }))));
  }

  // One tree line: indent, chevron for folders, then its content.
  treeRow(id, depth, open, t) {
    return h_flex().id(id).h(24).flex_none().pr(8).pl(6 + depth * 16).gap(6).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
      .child(div().size(12).flex_none().children(open === null ? [] : [svg(icon(open ? "chevron-down" : "chevron-right")).size(12).text_color(t.muted)]));
  }

  toggle(set, id, cx) { set.has(id) ? set.delete(id) : set.add(id); cx.notify(); }

  toolIcon(id, path, tip, go, t) {
    return div().id(id).p(4).flex_none().rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tip).on_click((_e, cx) => go(cx)).child(svg(path).size(13).text_color(t.muted));
  }

  sidebar(t) {
    const show = (ref, cx) => { this.ref = this.ref === ref ? null : ref; this.history = null; this.selected = null; this.shownFile = null; this.reload(cx); cx.notify(); };
    const query = this.branchSearch.value().trim().toLowerCase(), closed = query ? new Set() : this.closed, head = this.current();
    const branch = (b, name, depth) => {
      const star = this.isStar(b);
      return this.treeRow(`b-${b.ref}`, depth, null, t).when(this.ref === b.ref, e => e.bg(t.selected))
        .on_click((_e, cx) => show(b.ref, cx)).on_mouse_down("right", () => { this.pending = this.branchMenu(b); })
        .child(svg(star ? own("star") : b.head || b.kind === "tag" ? own("tag") : icon("git-branch")).size(13).flex_none().text_color(star || b.head ? t.ansi3 : t.dim))
        .child(div().flex_1().min_w(0).truncate().when(b.head, e => e.font_semibold()).child(name))
        .when(b.ahead > 0, e => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`↑${b.ahead}`)))
        .when(b.behind > 0, e => e.child(div().flex_none().text_size(11).text_color(t.ansi4).child(`↓${b.behind}`)));
    };
    const group = (kind, title) => {
      const list = this.branches[kind].filter(b => (!query || b.name.toLowerCase().includes(query)) && (!this.tree.mine || b.head || this.mine?.has(b.ref))), open = !closed.has(kind);
      if (!list.length) return [];
      const rows = !open ? [] : this.tree.group ? treeRows(list, b => b.name, { closed, prefix: kind, depth: 1, first: b => this.isStar(b) })
        : [...list].sort((a, b) => Number(this.isStar(b)) - Number(this.isStar(a)) || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map(b => ({ item: b, name: b.name, depth: 1 }));
      return [
        this.treeRow(`g-${kind}`, 0, open, t).on_click((_e, cx) => this.toggle(this.closed, kind, cx)).child(div().flex_1().child(title)),
        ...rows.slice(0, 400).map(r => r.dir
          ? this.treeRow(`d-${r.id}`, r.depth, r.open, t).on_click((_e, cx) => this.toggle(this.closed, r.id, cx))
            .child(folderIcon()).child(div().flex_1().min_w(0).truncate().child(r.name))
          : branch(r.item, r.name, r.depth)),
        ...(rows.length > 400 ? [div().px(24).py(4).text_size(11.5).text_color(t.dim).child("More: use the filter above")] : []),
      ];
    };
    const all = [...group("local", "Local"), ...group("remote", "Remote"), ...(this.tree.tags ? group("tag", "Tags") : [])];
    return v_flex().w(this.columns().left - STRIP).flex_none().h_full().min_h(0).border_r(1).border_color(t.border)
      .child(h_flex().h(HEAD).flex_none().px(6).items_center().border_b(1).border_color(t.border).child(this.searchBox(this.branchSearch, t).flex_1()))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("git-branches").absolute().inset_0().overflow_y_scroll().p(6)
          .children(query ? [] : [
            this.treeRow("all", 0, null, t).when(!this.ref, e => e.bg(t.selected)).on_click((_e, cx) => { if (this.ref || this.history) show(this.ref, cx); }).child("All branches"),
            this.treeRow("head", 0, null, t).when(this.ref === "HEAD", e => e.bg(t.selected)).on_click((_e, cx) => show("HEAD", cx))
              .when(Boolean(head), e => e.on_mouse_down("right", () => { this.pending = this.branchMenu(head); }))
              .child(div().flex_1().min_w(0).truncate().child(head ? "HEAD (Current Branch)" : "HEAD (Detached)")),
          ]).children(all)
          .when(Boolean(query) && !all.length, e => e.child(div().p(6).text_color(t.dim).child("No branch or tag matches"))))
        .child(Scrollbar.vertical("git-branches").absolute().inset_0()));
  }

  graphCell(g, isHead, t) {
    const colors = this.colors(t), pick = n => colors[n % colors.length], x = lane => 10 + lane * LANE, width = 14 + Math.min(g.width, MAX_LANES) * LANE;
    const box = div().relative().w(width).h(ROW).flex_none().overflow_hidden();
    const lines = g.lines.map(([x1, y1, x2, y2, c]) => {
      const a = PathBuilder.stroke(1.6).move_to(x(x1), y1 * ROW), mid = (y1 + y2) / 2 * ROW;
      const path = x1 === x2 ? a.line_to(x(x2), y2 * ROW) : a.cubic_bezier_to(x(x2), y2 * ROW, x(x1), mid, x(x2), mid);
      return globalThis.window.paint_path(path.build(), pick(c)).absolute().top(0).left(0).size_full();
    });
    const r = isHead ? 5 : 4;
    return box.children(lines).child(div().absolute().left(x(g.col) - r).top(ROW / 2 - r).size(r * 2).rounded(r).bg(isHead ? t.background : pick(g.color)).when(isHead, e => e.border(2).border_color(pick(g.color))));
  }

  logRow({ id, commit, graph }, t, width) {
    const row = h_flex().w_full().h(ROW).pr(12).gap(8).items_center().when(this.selected === id, e => e.bg(t.selected)).hover(s => s.bg(t.hover));
    if (id === WORK) return row.child(div().w(26).flex_none().flex().justify_center().child(div().size(8).rounded(4).border(1.5).border_color(this.files.length ? t.blocked : t.dim)))
      .child(div().text_color(this.files.length ? t.foreground : t.dim).child(this.files.length ? `Uncommitted changes (${this.files.length})` : "No uncommitted changes"));
    if (id === "more") return row.pl(14).text_color(t.accent).child(`Load ${PAGE} more commits`);
    const tone = { local: t.ansi2, remote: t.ansi5, tag: t.ansi3, head: t.accent };
    const v = this.look, labels = refLabels(commit.refs).filter(r => r.kind === "tag" ? v.tags : v.branches), room = width > 760 ? 3 : width > 600 ? 2 : 1;
    return row.when(!graph, e => e.pl(12))
      .children(graph ? [this.graphCell(graph, commit.hash === this.head, t)] : [])
      .child(div().flex_1().min_w(0).truncate().when(commit.parents.length > 1, e => e.text_color(t.muted)).child(commit.subject || "(no message)"))
      .children(labels.slice(0, room).map(r => div().flex_none().max_w(Math.max(70, Math.min(170, width * 0.2))).truncate().px(5).rounded(4).text_size(11).bg(tone[r.kind] + "22").text_color(tone[r.kind]).when(Boolean(r.head), e => e.font_semibold()).child(r.name)))
      .when(labels.length > room, e => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`+${labels.length - room}`)))
      .when(v.hash && width > 340, e => e.child(div().w(64).flex_none().text_size(12.5).text_color(t.dim).child(short(commit.hash))))
      .when(v.author && width > 420, e => e.child(div().w(110).flex_none().truncate().text_size(12.5).text_color(t.muted).child(commit.author)))
      .when(v.date && width > 540, e => e.child(div().w(116).flex_none().truncate().text_size(12.5).text_color(t.dim).child(when(commit.at))));
  }

  searchBox(input, t, bad = false) {
    return h_flex().h(26).min_w(0).px(8).gap(6).items_center().rounded(6).border_1().border_color(bad ? t.ansi1 : t.border)
      .child(svg(icon("search")).size(12).flex_none().text_color(t.dim))
      .child(Input.new(input).h_full().flex_1().text_size(12.5).text_color(t.foreground));
  }
  log(t, width) {
    const option = (id, label, tip) => div().id(`so-${id}`).h(20).px(4).flex().flex_none().items_center().rounded(4).text_size(12).cursor_pointer().tooltip(tip).text_color(this.look[id] ? t.foreground : t.dim)
      .when(this.look[id], e => e.bg(t.accent + "3c")).when(!this.look[id], e => e.hover(s => s.bg(t.hover))).on_click((_e, cx) => this.setLook({ [id]: !this.look[id] }, cx)).child(label);
    return v_flex().flex_1().min_w(0).min_h(0).h_full()
      .child(h_flex().h(HEAD).flex_none().px(6).gap(6).items_center().border_b(1).border_color(t.border)
        .child(this.searchBox(this.search, t, this.badPattern).pr(3).w(Math.max(120, Math.min(300, width - 126))).child(option("regex", ".*", "Regular Expression")).child(option("match", "Cc", "Match Case")))
        .children(this.history ? [h_flex().h(24).min_w(0).max_w(260).px(7).gap(5).items_center().rounded(5).bg(t.raised).text_size(12.5)
          .child(svg(icon("clock")).size(12).flex_none().text_color(t.muted)).child(div().id("history-of").min_w(0).truncate().tooltip(this.history.path).child(this.history.path.split("/").pop()))
          .child(div().id("history-x").flex_none().p(2).rounded(4).cursor_pointer().tooltip("Show All Commits").hover(s => s.bg(t.hover)).on_click((_e, cx) => { const hash = this.selected; this.history = null; this.shownFile = null; this.prepare(async cx => { await this.reloaded(cx); this.goTo(hash, cx); }, cx); cx.notify(); }).child(svg(icon("x")).size(11).text_color(t.muted)))] : [])
        .child(div().flex_1()).child(this.logTools(t)))
      .child(this.logRows(t, width));
  }
  logRows(t, width) {
    return div().flex_1().min_w(0).min_h(0).relative()
      .child(v_virtual_list("git-commits", this.rows.length, ROW, i => this.rows[i].id, range => this.rows.slice(range.start, range.end).map(r => this.logRow(r, t, width)))
        .on_item_click((id, cx) => { this.handle.focus(); this.select(id, cx); })
        .on_item_secondary_click((id, _e, cx) => {
          const commit = this.commits.find(c => c.hash === id);
          if (commit) { this.pending = this.commitMenu(commit); this.select(id, cx); }
        }).track_scroll(this.scroll).size_full())
      .child(Scrollbar.vertical("git-commits").absolute().inset_0())
      .when(Boolean(this.query) && !this.rows.length, e => e.child(div().absolute().top(12).left(14).text_color(t.dim).child(this.badPattern ? "This pattern isn't complete or valid" : `Nothing matches in the ${this.commits.length} loaded commits`)));
  }

  fileRow(f, name, depth, t) {
    const tone = { A: t.ansi2, D: t.dim, U: t.ansi1, M: t.ansi4, R: t.ansi6, C: t.ansi6 }[f.status] ?? t.muted;
    return this.treeRow(`f-${f.path}`, depth, null, t).when((this.shownFile ?? this.history?.path) === f.path, e => e.bg(t.selected)).on_click((_e, cx) => this.openDiff(f, cx))
      .on_mouse_down("right", () => { this.shownFile = f.path; this.pending = this.fileMenu([f]); })
      .child(fileIcon(name))
      .child(div().flex_1().min_w(0).truncate().text_color(tone).when(f.status === "D", e => e.line_through()).child(name))
      .when(f.status === "U", e => e.child(div().flex_none().text_size(11.5).text_color(t.ansi1).child("conflict")));
  }

  // The repository, its folders, then files.
  fileTree(files, t) {
    if (!files.length) return [];
    const count = n => `${n} file${n === 1 ? "" : "s"}`, open = !this.closedDirs.has("root");
    const folder = (id, name, depth, isOpen, list) => this.treeRow(`fd-${id}`, depth, isOpen, t).on_click((_e, cx) => this.toggle(this.closedDirs, id, cx)).on_mouse_down("right", () => { this.pending = this.fileMenu(list); })
      .child(folderIcon(!depth))
      .child(div().min_w(0).truncate().child(name)).child(div().flex_none().text_size(12).text_color(t.dim).child(count(list.length)));
    const rows = open ? treeRows(files, f => f.path, { closed: this.closedDirs, prefix: "root", depth: 1, compact: true }) : [];
    return [
      folder("root", this.root.split("/").pop(), 0, open, files),
      ...rows.slice(0, 600).map(r => r.dir ? folder(r.id, r.name, r.depth, r.open, r.items)
        : this.fileRow(r.item, r.name, r.depth, t)),
      ...(rows.length > 600 ? [div().px(8).py(4).text_size(11.5).text_color(t.dim).child(`Showing the first 600 lines of ${files.length} files. Collapse folders to see more.`)] : []),
    ];
  }

  foldTools(files, t) {
    return h_flex().flex_none()
      .child(this.toolIcon("expand", own("expand"), "Expand all", cx => { this.closedDirs = new Set(); cx.notify(); }, t))
      .child(this.toolIcon("collapse", own("collapse"), "Collapse all", cx => { this.closedDirs = new Set(treeRows(files, f => f.path, { prefix: "root", compact: true }).filter(r => r.dir).map(r => r.id)); cx.notify(); }, t));
  }

  details(t) {
    const list = (rows, empty) => div().flex_1().min_h(48).relative()
      .child(v_flex().id("git-files").absolute().inset_0().overflow_y_scroll().p(6).children(rows).when(!rows.length, e => e.child(div().p(6).text_color(t.dim).child(empty))))
      .child(Scrollbar.vertical("git-files").absolute().inset_0());
    const d = this.detail;
    if (!d) return div().p(14).text_color(t.dim).child(this.selected ? "Loading commit…" : "Select a commit");
    if (d.compare) return v_flex().size_full().min_h(0)
      .child(h_flex().h(HEAD).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).child(div().flex_1().min_w(0).truncate().font_medium().child(`${d.compare} ↔ working tree`)).child(this.foldTools(d.files, t)))
      .child(list(this.fileTree(d.files, t), d.error ?? "No differences"));
    const c = d.commit, cut = d.body.indexOf("\n"), subject = cut < 0 ? d.body : d.body.slice(0, cut), rest = cut < 0 ? "" : d.body.slice(cut + 1).trim();
    return v_flex().size_full().min_h(0)
      .child(h_flex().h(HEAD).flex_none().px(14).items_center().border_b(1).border_color(t.border).child(div().flex_1().font_medium().child(`${d.files.length} changed file${d.files.length === 1 ? "" : "s"}`)).when(c.parents.length > 1, e => e.child(div().text_size(11.5).text_color(t.dim).child("merge, against first parent"))).child(this.foldTools(d.files, t)))
      .child(list(this.fileTree(d.files, t), d.error ?? "No file changes"))
      .child(v_flex().id("git-message").flex_none().max_h(Math.max(90, this.size.height * 0.4)).overflow_y_scroll().p(12).gap(6).border_t(1).border_color(t.border)
        .font_family(settings().font_family ?? "JetBrains Mono").text_size(12.5)
        .child(div().font_bold().child(subject))
        .when(Boolean(rest), e => e.child(div().child(rest)))
        .child(div().pt(4).text_color(t.muted).child(`${short(c.hash)} ${c.author} <${c.email}> on ${when(c.at)}`)));
  }

  // Column widths: the person's own, kept inside what the panel has room for.
  columns() {
    const { width } = this.size, side = width > 760, wide = width > 560, MIDDLE = 260;
    if (!wide) return { left: 0, right: 0 };
    const fit = (want, min, max) => Math.round(Math.max(min, Math.min(want, max)));
    const left = !side ? 0 : this.tree.hidden ? STRIP : fit(this.widths.left ?? 230 + STRIP, 140 + STRIP, width - MIDDLE - 220);
    return { left, right: fit(this.widths.right ?? Math.min(400, Math.max(250, width * 0.3)), 220, width - left - MIDDLE) };
  }

  dragStart(side, x) { this.drag = { side, x, from: this.columns()[side] }; }
  dragMove(x) {
    const { side, from } = this.drag, moved = (x - this.drag.x) / (settings().zoom || 1);
    this.widths[side] = from + (side === "left" ? moved : -moved);
    this.widths[side] = this.columns()[side];
  }
  dragEnd() { this.drag = null; localStorage.setItem("widths", JSON.stringify(this.widths)); }

  // A 7px grip over a column's edge. Double-click goes back to the usual width.
  grip(side, at, t) {
    const line = div().w(this.drag?.side === side ? 2 : 1).h_full().when(this.drag?.side === side, e => e.bg(t.accent));
    return h_flex().id(`grip-${side}`).absolute().top(0).h_full().w(7).justify_center().cursor_col_resize().hover(s => s.bg(t.accent + "55"))
      .when(side === "left", e => e.left(at - 4)).when(side === "right", e => e.right(at - 4))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count === 2) { delete this.widths[side]; this.dragEnd(); } else this.dragStart(side, e.position.x);
        cx.notify();
      }).child(line);
  }

  onKey(e, cx) {
    if (this.view === "console") return;
    if (this.handle.is_focused?.() !== false && !e.modifiers.control && !e.modifiers.alt && (e.key === "up" || e.key === "down")) {
      const at = this.rows.findIndex(r => r.id === this.selected), next = at < 0 ? this.rows.find(r => r.commit) : this.rows[at + (e.key === "down" ? 1 : -1)];
      if (!next || next.id === "more" || next.id === WORK) return;
      this.select(next.id, cx); this.scroll.scroll_to_item(this.rows.indexOf(next));
    } else {
      const c = this.handle.is_focused?.() !== false && this.commits.find(c => c.hash === this.selected), m = e.modifiers;
      const file = this.handle.is_focused?.() !== false && this.detail?.files.find(f => f.path === this.shownFile), key = m.control && !m.alt && !m.shift && e.key === "d" ? "Ctrl+D" : e.key === "f4" ? "F4" : null;
      const act = file && key && this.fileMenu([file]).find(i => i?.[4]?.key === key);
      if (act) { if (act[2] !== false) act[1](cx); cx.stop_propagation(); cx.notify(); return; }
      if (!c) return;
      const item = name => { const i = this.commitMenu(c).find(i => i?.[0] === name); if (i[2] !== false) i[1](cx); };
      if (!m.control && !m.alt && e.key === "left") item("Go to Child Commit");
      else if (!m.control && !m.alt && e.key === "right") item("Go to Parent Commit");
      else if (m.control && m.alt && m.shift && e.key === "c") item("Copy Revision Number");
      else if (m.control && m.alt && !m.shift && e.key === "n") item("New Branch…");
      else return;
    }
    cx.stop_propagation(); cx.notify();
  }

  render(cx) {
    if (this.popup) return this.popup.render(cx);
    const t = theme(), { width, height } = this.size;
    if (!checking() && this.shown()) { const { cwd, on } = this.where(); if (JSON.stringify([cwd, on]) !== this.key) this.tick(cx); }
    if (this.bar) return this.branchBar(t, cx);
    const wide = width > 560, { left, right } = this.columns(), side = left > 0;
    const middle = this.view === "console" ? null : this.log(t, width - left - right);
    const body = !this.root
      ? div().flex_1().p(16).text_color(t.dim).child(this.error ?? "Loading…")
      : this.view === "console" ? this.console.render(this, t, width)
      : wide
        ? h_flex().relative().flex_1().min_h(0).items_stretch().children(side ? [this.branchStrip(t), ...(this.tree.hidden ? [] : [this.sidebar(t)])] : []).child(middle).child(div().w(right).flex_none().h_full().min_h(0).border_l(1).border_color(t.border).child(this.details(t)))
          .children(side && !this.tree.hidden ? [this.grip("left", left, t)] : []).child(this.grip("right", right, t))
        : v_flex().flex_1().min_h(0).child(middle).child(div().h(height * 0.4).flex_none().border_t(1).border_color(t.border).child(this.details(t)));
    return v_flex().id("toolwindow-git").size_full().min_h(0).relative().overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .on_size_change((s, cx) => { const z = settings().zoom || 1; this.size = { width: s.width / z, height: s.height / z }; if (this.tab === null && !checking()) this.bind(cx); cx.notify(); })
      .on_mouse_down("right", (e, cx) => {
        const items = this.pending;
        this.pending = null;
        if (items) { this.menuAt = e.position; this.handle.focus(); openMenu(this, items, e.position, cx); }
      })
      .when(Boolean(this.drag), e => e.cursor_col_resize()
        .on_window_mouse_move((e, cx) => {
          if (!this.drag) return;
          if (e.pressed_button === "left") this.dragMove(e.position.x); else this.dragEnd(); // released outside the window
          cx.notify();
        })
        .on_window_mouse_up("left", (_e, cx) => { if (this.drag) { this.dragEnd(); cx.notify(); } }))
      .child(this.toolbar(t, width)).child(this.strip(t))
      .when(Boolean(this.root && this.error), e => e.child(div().px(10).py(5).text_size(12.5).text_color(t.ansi1).child(this.error ?? "")))
      .child(body)
      .child(this.statusBar(t));
  }
}
