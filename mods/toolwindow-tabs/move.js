// "Split and Move": a tab's terminal goes beside another tab.
import { run, spaces, panes } from "herdr";

const wait = (cx, ms) => new Promise(done => cx.timer.after(ms, done));

// The tab that `id` goes beside: the shown one, or for the shown tab itself its neighbour.
export function moveTarget(id) {
  const tabs = spaces().find(s => s.tabs.some(t => t.id === id))?.tabs ?? [], at = tabs.findIndex(t => t.id === id);
  const own = panes().filter(p => p.tab === id);
  if (own.length !== 1 || !own[0].terminal) return null;
  const beside = tabs[at]?.active ? tabs[at - 1] ?? tabs[at + 1] : tabs.find(t => t.active);
  return beside ? { terminal: own[0].terminal, beside: beside.id, name: beside.name } : null;
}
// The terminal keeps running while its pane moves. Each step is done by the terminal's machine,
// so wait for it; if the new place fails, the terminal gets a tab back.
export async function moveBeside({ id, place }, cx) {
  const m = moveTarget(id);
  if (!m) return;
  const paneOf = () => panes().find(p => p.terminal === m.terminal);
  const until = async done => { for (let i = 0; i < 100 && !done(); i++) await wait(cx, 50); return done(); };
  run("terminal.park", { terminal: m.terminal });
  if (!await until(() => !paneOf())) return;
  run("tab.select", { id: m.beside });
  await until(() => spaces().some(s => s.tabs.some(t => t.id === m.beside && t.active)));
  try { run("terminal.keep", { terminal: m.terminal, place }); } catch { }
  if (!await until(paneOf)) run("terminal.keep", { terminal: m.terminal, place: "tab" });
}
