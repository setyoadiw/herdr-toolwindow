// Cut, copy and paste for a terminal.
import { run, terminals, terminalRows, panes, notify } from "herdr";

export const selectionOf = address => terminals().find(t => t.address === address)?.selection ?? null;
const wait = (cx, ms) => new Promise(done => cx.timer.after(ms, done));

const press = (terminal, keys, times = 1) => { for (let i = 0; i < times; i++) run("terminal.send_key", { terminal, keys }); };

// Claude Code's full-screen view takes the mouse and has a selection of its own, which Herdr
// can't see. Its keys: Ctrl+Shift+C copies it (and does nothing without one), Backspace
// deletes it if it's in the draft. Copy and Cut are always on there.
export const ownSelection = address => !selectionOf(address) && terminals().find(t => t.address === address)?.program?.key === "claude"
  && panes().some(p => p.terminal === address && p.scroll === null);

export function copy(terminal) {
  if (ownSelection(terminal)) return press(terminal, "ctrl-shift-c");
  run("pane.focus", { terminal }); run("terminal.copy");
}
export function paste(terminal) { run("pane.focus", { terminal }); run("terminal.paste"); }

// A terminal can't take text out of what a program printed. In the line being typed the
// program can: copy, walk its cursor to the selection's end, then backspace over it.
export async function cut(terminal, cx) {
  if (ownSelection(terminal)) return cutDraft(terminal, cx);
  const s = selectionOf(terminal);
  if (!s) return;
  copy(terminal);
  const [from, to] = s.start.row < s.end.row || (s.start.row === s.end.row && s.start.col <= s.end.col) ? [s.start, s.end] : [s.end, s.start];
  await wait(cx, 60);
  run("terminal.select", { terminal });
  await wait(cx, 60);
  const cursor = selectionOf(terminal)?.end;
  run("terminal.clear_selection", { terminal });
  const keep = () => notify({ title: "Copied, not cut", body: "Only text on the line you're typing can be cut.", level: "info" });
  if (!cursor || from.row !== to.row || cursor.row !== from.row) return keep();
  // Where each character starts: a wide one takes two columns.
  let col = 0, last = -1;
  const starts = (terminalRows(terminal, cursor.row, 1)?.rows[0]?.cells ?? []).map(c => { const at = col; col += c.wide ? 2 : 1; if (c.text.trim()) last = at; return at; });
  const end = Math.min(to.col, Math.max(last, cursor.col - 1)), between = (a, b) => starts.filter(at => at >= a && at < b).length;
  const count = between(from.col, end + 1);
  if (!count) return keep();
  press(terminal, "left", between(end + 1, cursor.col));
  press(terminal, "right", between(cursor.col, end + 1));
  press(terminal, "backspace", count);
}

const screen = terminal => {
  const total = terminalRows(terminal, 0, 1)?.total ?? 0, from = Math.max(0, total - 128);
  return (terminalRows(terminal, from, 128)?.rows ?? []).map(r => r.cells.map(c => c.text || " ").join("").trimEnd());
};
// The draft: from the last prompt mark to the line under it.
function draft(rows) {
  const at = rows.findLastIndex(r => /^[❯>!] ?/.test(r)), end = rows.findIndex((r, i) => i > at && /^[─━]{3}/.test(r));
  return at < 0 || end < 0 ? null : rows.slice(at, end).join("\n").slice(1).trim();
}
const squash = text => text.replace(/\s/g, "");
// Backspace deletes a selection in the draft, and otherwise one character. Copying first would
// clear the selection, so look at what went away and put that on the clipboard.
async function cutDraft(terminal, cx) {
  const keep = () => notify({ title: "Nothing was cut", body: "Select some of the text you're typing first. Text in an answer can only be copied.", level: "info" });
  const before = draft(screen(terminal));
  if (!before) return keep();
  press(terminal, "backspace");
  await wait(cx, 250);
  const after = draft(screen(terminal)) ?? "", a = [...squash(before)], b = [...squash(after)];
  let from = 0, tail = 0;
  while (from < a.length && a[from] === b[from]) from++;
  while (tail < Math.min(a.length, b.length) - from && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  // An empty draft shows a suggestion in its place, so nothing of it is left to compare.
  if (from + tail < b.length) from = tail = 0;
  const gone = a.slice(from, a.length - tail);
  if (gone.length <= 1) {
    if (gone.length) press(terminal, gone[0]);
    else if (before !== after) press(terminal, "space");
    return keep();
  }
  // A pasted block or an image goes in one Backspace, and its text isn't on the screen.
  if (/\[(Pastedtext|Image)#\d+/.test(gone.join(""))) { press(terminal, "ctrl-_"); return keep(); }
  // Claude Code copies a selection when it's made, with its real line breaks: keep that copy.
  if (squash(cx.read_from_clipboard() ?? "") === gone.join("")) return;
  let seen = 0, start = 0, end = before.length;
  for (let i = 0; i < before.length; i++) {
    if (/\s/.test(before[i])) continue;
    if (seen === from) start = i;
    seen++;
    if (seen === from + gone.length) { end = i + 1; break; }
  }
  cx.write_to_clipboard(before.slice(start, end).replace(/\n\s*/g, " "));
}

export function splitTab(id, direction) { run("tab.select", { id }); run("pane.split", { direction }); }
