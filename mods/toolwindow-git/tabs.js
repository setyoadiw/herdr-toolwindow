// The diff and editor tabs in the main area: { key: { tab, pane, target, apart } }.
// A tab only knows its key. Kept on disk without lists of files, which git gives again.
import { run, spaces, panes } from "herdr";
import { kept, keep } from "./kept.js";

export const store = globalThis.gitDiffTabs ??= { tabs: { ...kept("tabs", {}) }, version: 0 };
export function save() {
  store.version++;
  const keys = Object.keys(store.tabs), open = new Set(spaces().flatMap(s => s.tabs.map(t => t.id)));
  // Another machine's tabs may not be known yet, so only forget when many are kept.
  if (keys.length > 30) for (const k of keys.slice(0, -10)) if (!open.has(store.tabs[k].tab)) delete store.tabs[k];
  keep("tabs", JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(store.tabs).map(([k, r]) => [k, { ...r, target: { ...r.target, files: undefined, ...(r.target.kind === "shelf" ? { file: { ...r.target.file, text: undefined } } : {}) } }])))));
}
// The project such a tab belongs to: it has no terminal to tell.
export const tabPlace = tab => { const all = Object.values(store.tabs), r = tab && (all.find(r => r.tab === tab) ?? all.find(r => !r.tab && r.name && spaces().some(s => s.tabs.some(t => t.id === tab && t.name === r.name)))); return r ? { cwd: r.target.cwd, on: r.target.on } : null; };
export const isOurPane = pane => Object.values(store.tabs).some(r => r.pane === pane);

const base = path => path.slice(path.lastIndexOf("/") + 1);
export const title = target => target.kind === "edit" ? base(target.file.path) : `Diff: ${base(target.file.path)}`;

// Shows a target in this space's open tab that `fits`, else in a new one.
export function openTab(target, view, fits, more = {}) {
  const space = spaces().find(s => s.active), all = panes();
  const r = Object.values(store.tabs).find(r => fits(r) && space?.tabs.some(t => t.id === r.tab) && all.some(p => p.pane === r.pane));
  if (r) {
    r.target = target; save();
    run("tab.rename", { id: r.tab, name: title(target) });
    run("tab.select", { id: r.tab });
    run("pane.focus", { pane: r.pane });
    return;
  }
  // Asked again before the new tab was there.
  const coming = Object.values(store.tabs).find(r => !r.tab && fits(r) && Date.now() - r.asked < 3000);
  if (coming) { coming.target = target; save(); return; }
  const key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  // Two tabs can have the same title: invisible characters tell a new one apart until it's found.
  const name = title(target) + "\u2060".repeat(1 + (store.next = ((store.next ?? 0) + 1) % 20));
  store.tabs[key] = { tab: null, pane: null, asked: Date.now(), name, ...more, target }; save();
  run("tab.new", { name, mod: "toolwindow-git", props: { view, key } });
}

// Herdr doesn't tell a pane mod which pane it is; a new tab holds only this one.
export function bindTab(key, name) {
  const r = store.tabs[key];
  if (!r || r.tab) return;
  const tab = spaces().flatMap(s => s.tabs).find(t => t.name === r.name), pane = tab && panes().find(p => p.tab === tab.id && p.mod === "toolwindow-git" && !isOurPane(p.pane));
  if (!pane) return;
  run("tab.rename", { id: tab.id, name: title(r.target) });
  r.tab = tab.id; r.pane = pane.pane; save(); run("pane.rename", { pane: r.pane, name });
}
export const tabShown = key => { const r = store.tabs[key]; return Boolean(r?.tab) && spaces().find(s => s.active)?.tabs.find(t => t.active)?.id === r.tab; };

// A file or folder got another name: its open editors go along.
export function moveTabs(root, from, to) {
  let any = false;
  for (const r of Object.values(store.tabs)) {
    const path = r.target.file.path;
    if (r.target.kind !== "edit" || r.target.root !== root || !(path === from || path.startsWith(from + "/"))) continue;
    r.target = { ...r.target, file: { path: to + path.slice(from.length) } }; any = true;
    if (r.tab && spaces().some(s => s.tabs.some(t => t.id === r.tab))) run("tab.rename", { id: r.tab, name: title(r.target) });
  }
  if (any) save();
}
