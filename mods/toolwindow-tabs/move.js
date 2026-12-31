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
  run("tab.select", { id });
  await until(() => spaces().some(s => s.tabs.some(t => t.id === id && t.active)));
  try { run("terminal.keep", { terminal, place }); } catch { }
  if (!await until(paneOf)) { run("terminal.keep", { terminal, place: "tab" }); await until(paneOf); }
  return paneOf()?.tab ?? null;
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
