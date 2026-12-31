// "Split and Move": a tab's terminal goes beside another tab. "Unsplit": it gets a tab again.
// Hiding a tab or a pane: what runs in it goes on, and the sidebar shows it again or closes it.
import { run, spaces, panes, notify } from "herdr";

const wait = (cx, ms) => new Promise(done => cx.timer.after(ms, done));

// The tab that `id` goes beside: the shown one, or for the shown tab itself its neighbour.
export function moveTarget(id) {
  const tabs = (spaces().find(s => s.tabs.some(t => t.id === id))?.tabs ?? []).filter(t => !t.settled || t.active), at = tabs.findIndex(t => t.id === id);
  const own = panes().filter(p => p.tab === id);
  if (own.length !== 1 || !own[0].terminal) return null;
  const beside = tabs[at]?.active ? tabs[at - 1] ?? tabs[at + 1] : tabs.find(t => t.active);
  return beside ? { terminal: own[0].terminal, beside: beside.id, name: beside.name } : null;
}
// The terminal keeps running while its pane moves to the tab `id`, or to a new one after it.
// Each step is done by the terminal's machine, so wait for it; if the new place fails, the
// terminal gets a tab back.
async function relocate(terminal, id, place, cx) {
  const paneOf = () => panes().find(p => p.terminal === terminal);
  const until = async done => { for (let i = 0; i < 100 && !done(); i++) await wait(cx, 50); return done(); };
  run("terminal.park", { terminal });
  if (!await until(() => !paneOf())) return null;
  const home = spaces().find(s => s.tabs.some(t => t.id === id));
  if (home && !home.active) run("space.select", { id: home.id });
  run("tab.select", { id });
  await until(() => spaces().some(s => s.active && s.tabs.some(t => t.id === id && t.active)));
  try { run("terminal.keep", { terminal, place }); } catch { }
  if (!await until(paneOf)) { run("terminal.keep", { terminal, place: "tab" }); await until(paneOf); }
  return paneOf()?.tab ?? null;
}
// "Move to Space", or an agent dragged to another card: it goes on in a new tab there, still in its
// own folder. Herdr drops a space without tabs, so its last one leaves an empty shell behind.
export async function moveToSpace({ terminal, space }, cx) {
  const pane = panes().find(p => p.terminal === terminal), all = spaces(), to = all.find(s => s.id === space);
  const from = pane && all.find(s => s.tabs.some(t => t.id === pane.tab)), tab = from?.tabs.find(t => t.id === pane.tab);
  const beside = to?.tabs.find(t => t.active) ?? to?.tabs[0];
  if (!tab || !beside || from.id === to.id || (from.machine ?? null) !== (to.machine ?? null)) return;
  const alone = panes().filter(p => p.tab === tab.id).length === 1, name = alone ? (tab.named ? tab.name : "") : pane.name ?? "";
  if (alone && from.tabs.length === 1) {
    // Where the space was made may be long out of date: only when it still has that folder's name.
    const made = from.folder?.split(/[\\/]/).filter(Boolean).pop() === from.name, folder = made ? from.folder : pane.cwd ?? from.folder;
    run("tab.new", { space: from.id, ...(folder ? { folder } : {}) });
    for (let i = 0; i < 100 && !(spaces().find(s => s.id === from.id)?.tabs.length > 1); i++) await wait(cx, 50);
    if (!(spaces().find(s => s.id === from.id)?.tabs.length > 1)) return;
  }
  const next = await relocate(terminal, beside.id, "tab", cx);
  if (next) run("tab.rename", { id: next, name }); // no name: not the terminal's id either
}
export async function moveBeside({ id, place }, cx) {
  const m = moveTarget(id);
  if (m) await relocate(m.terminal, m.beside, place, cx);
}

// "Unsplit": the given terminal of a split tab gets a tab of its own, or without one, all but
// the first pane do. A file or diff can't move, so it's the one that stays.
export async function unsplit({ id, terminal }, cx) {
  const own = panes().filter(p => p.tab === id), stays = own.find(p => !p.terminal) ?? own[0];
  const out = terminal ? own.filter(p => p.terminal === terminal) : own.filter(p => p !== stays && p.terminal);
  if (own.length < 2) return;
  // Each lands right after the tab, so the last goes first.
  for (const p of out.reverse()) {
    const tab = await relocate(p.terminal, id, "tab", cx);
    // A new tab is named after the terminal's address; without a name it shows its title.
    if (tab && tab !== id) run("tab.rename", { id: tab, name: p.name ?? "" });
  }
  if (!terminal) run("tab.select", { id });
}

// An agent or a running program is worth keeping. A shell at its prompt isn't, nor a file or a diff:
// those close.
const busy = p => Boolean(p.terminal) && !p.program?.shell;
export const keeps = id => panes().some(p => p.tab === id && busy(p));
export function hideTab(id) {
  if (!keeps(id)) return run("tab.close", { id });
  const space = spaces().find(s => s.tabs.some(t => t.id === id));
  if (space?.tabs.some(t => t.id !== id && !t.settled)) return run("tab.settle", { id });
  notify({ title: "The only tab can't be hidden", body: "There's no other tab to show in this space. To close it, right-click the agent or the space in the sidebar.", level: "info" });
}
// One pane of a split tab goes to a hidden tab of its own.
export async function hidePane({ id, terminal }, cx) {
  if (panes().filter(p => p.tab === id).length < 2) return hideTab(id);
  const pane = panes().find(p => p.terminal === terminal);
  if (!pane) return;
  if (!busy(pane)) return run("pane.close", { pane: pane.pane });
  const name = pane.name, tab = await relocate(terminal, id, "tab", cx);
  if (!tab || tab === id) return;
  run("tab.rename", { id: tab, name: name ?? "" });
  run("tab.select", { id });
  run("tab.settle", { id: tab });
}

// What "Hide Other Tabs" and the like are about, seen from the tab `id`. Idle ones are agents that
// wait for nothing and shells at their prompt: not one at work, with news, or a file.
export function tabGroups(id) {
  const space = spaces().find(s => s.tabs.some(t => t.id === id)), all = panes();
  const shown = (space?.tabs ?? []).filter(t => !t.settled || t.active), at = shown.findIndex(t => t.id === id);
  const own = t => all.filter(p => p.tab === t.id);
  const idle = t => own(t).length > 0 && own(t).every(p => p.terminal && (p.program?.shell || p.status === "idle"));
  const blank = t => own(t).length === 1 && Boolean(own(t)[0].terminal) && !busy(own(t)[0]);
  // "All" leaves an empty shell to look at: one that's there, or else a new one.
  const spare = shown.find(t => t.active && blank(t)) ?? shown.find(blank);
  return { space, spare, others: shown.filter(t => t.id !== id), right: shown.slice(at + 1),
    idle: shown.filter(t => !t.active && idle(t)), all: shown.filter(t => t !== spare) };
}
// Each tab does what its own button does: hide, or close when nothing runs in it.
export async function hideMany({ id, which }, cx) {
  const groups = tabGroups(id), going = groups[which] ?? [], { space, spare } = groups;
  if (!space || !going.length) return;
  const current = () => spaces().find(s => s.id === space.id)?.tabs.find(t => t.active)?.id;
  const until = async done => { for (let i = 0; i < 100 && !done(); i++) await wait(cx, 50); return done(); };
  const gone = new Set(going.map(t => t.id));
  if (which === "all" && !spare) run("tab.new", { space: space.id });
  else if (gone.has(current())) run("tab.select", { id: which === "all" ? spare.id : id });
  // Only once another tab is shown, so the space never runs empty.
  if (!await until(() => current() && !gone.has(current()))) return;
  for (const t of going) run(keeps(t.id) ? "tab.settle" : "tab.close", { id: t.id });
}
