// What the Console tab remembers and how it reads. No Herdr here, so it can be
// tested with plain node.
const READS = new Set(["rev-parse", "status", "log", "show", "diff", "for-each-ref", "ls-tree", "ls-files", "config", "reflog", "cat-file", "merge-base", "check-ignore", "rev-list", "hash-object"]);
const KEEP = 20000, KEPT = { action: 300, quiet: 200 };

// The panel's own look-ups, as opposed to something you asked for.
export function isQuiet(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += args[i] === "-c" || args[i] === "-C" ? 2 : 1;
  return args.includes("--no-optional-locks") || READS.has(args[i]) || (args[i] === "apply" && args.some(a => a === "--check" || a === "--numstat"));
}
// Never keep a password or token from a remote's address.
export const mask = text => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, "$1***@");
const quoted = arg => /^[\w@%+=:,./\\^~{}-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`;
export const commandText = args => mask(["git", ...args.map(quoted)].join(" "));
// As a terminal would leave it: progress lines end at their last state.
export function outputText(text) {
  const clean = mask(text.slice(0, KEEP).replace(/\r\n/g, "\n").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split("\n").map(l => l.replace(/\r+$/, "").split("\r").pop()).join("\n").replace(/\t/g, "    ")).trimEnd();
  return text.length > KEEP ? `${clean}\n… (output cut short)` : clean;
}
export function add(list, entry) {
  list.push(entry);
  const same = list.filter(e => e.quiet === entry.quiet);
  if (same.length > KEPT[entry.quiet ? "quiet" : "action"]) list.splice(list.indexOf(same[0]), 1);
}
export function wrap(text, cols) {
  const out = [];
  for (const line of text.split("\n")) {
    const chars = [...line];
    if (!chars.length) out.push("");
    for (let at = 0; at < chars.length; at += cols) out.push(chars.slice(at, at + cols).join(""));
  }
  return out;
}
const two = n => String(n).padStart(2, "0");
export const clock = ms => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, "0")}`; };
export const took = ms => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

// Rows of one entry: { kind: command | out | error | end, text }.
export function entryRows(e, cols) {
  const name = e.root ? e.root.split("/").pop() : "", flat = e.command.replace(/\s*\n\s*/g, " ⏎ ");
  const head = `${clock(e.at)}: [${name}] ${flat.length > 1500 ? `${flat.slice(0, 1500)}…` : flat}`, failed = !e.running && e.code !== 0 && !(e.quiet && e.code === 1 && !e.err); // a look-up that found nothing is fine
  const rows = wrap(head, cols).map(text => ({ kind: "command", text }));
  for (const text of [e.out, e.err]) if (text) rows.push(...wrap(text, cols).map(line => ({ kind: failed && text === e.err ? "error" : "out", text: line })));
  if (e.running) rows.push({ kind: "end", text: "Running…" });
  else if (failed) rows.push({ kind: "error", text: e.code === null ? "Did not finish" : `Exit code ${e.code} (${took(e.ms)})` });
  else if (!e.quiet) rows.push({ kind: "end", text: `Done in ${took(e.ms)}` });
  return rows;
}
export const entryText = e => [`${clock(e.at)}: [${e.root ? e.root.split("/").pop() : ""}] ${e.command}`, e.out, e.err, e.running ? "Running…" : e.code !== 0 ? `Exit code ${e.code ?? "none"}` : ""].filter(Boolean).join("\n");
