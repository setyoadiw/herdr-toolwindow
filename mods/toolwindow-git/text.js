// Between a file's text and an editor that only knows "\n".
const BOM = "\uFEFF"; // an invisible mark some Windows files start with: kept, but never shown
export const decode = raw => (raw.startsWith(BOM) ? raw.slice(1) : raw).replace(/\r\n/g, "\n");

// Lines the person didn't touch keep the line ending they had; new ones get the
// file's usual one.
export function encode(text, raw) {
  if (raw.startsWith(BOM)) return BOM + encode(text, raw.slice(1));
  const crlf = (raw.match(/\r\n/g) ?? []).length, all = (raw.match(/\n/g) ?? []).length;
  if (!crlf) return text;
  if (crlf === all) return text.replace(/\n/g, "\r\n");
  const usual = crlf * 2 >= all ? "\r\n" : "\n", ends = raw.split("\n").slice(0, -1).map(l => l.endsWith("\r") ? "\r\n" : "\n");
  const was = decode(raw).split("\n"), now = text.split("\n"), most = Math.min(was.length, now.length);
  let head = 0, tail = 0;
  while (head < most && was[head] === now[head]) head++;
  while (tail < most - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return now.map((l, i) => i === now.length - 1 ? l : l + ((i < head ? ends[i] : i >= now.length - tail ? ends[i - now.length + was.length] : null) ?? usual)).join("");
}

// How the file is indented: { size, tabs }.
export function indentOf(text) {
  let tabs = 0, spaces = 0; const steps = {};
  let last = 0;
  for (const line of text.split("\n", 2000)) {
    if (!line.trim()) continue;
    if (line[0] === "\t") { tabs++; continue; }
    const n = line.length - line.trimStart().length, step = Math.abs(n - last);
    if (n) spaces++;
    if (step > 1 && step <= 8) steps[step] = (steps[step] ?? 0) + 1;
    last = n;
  }
  if (tabs > spaces) return { size: 4, tabs: true };
  return { size: Number(Object.entries(steps).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2), tabs: false };
}

// Where a line starts, counted from 1.
export function startOf(text, line) { let at = 0; for (let n = 1; n < line; n++) { const next = text.indexOf("\n", at); if (next < 0) break; at = next + 1; } return at; }

// Markdown as the preview shows it: settings at its very top (front matter) become
// a block of code instead of a line and a heading.
export function readable(text) {
  const m = /^\uFEFF?---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  return m && /^[\w-]+[ \t]*:/m.test(m[1]) && !m[1].includes("```") ? "```yaml\n" + m[1] + "\n```\n\n" + text.slice(m[0].length) : text.replace(/^\uFEFF/, "");
}

// Where a link in a Markdown file leads: { web }, { file } inside the project, or null.
// Other kinds of address are never opened: they could start a program.
export function linkOf(from, url) {
  if (/^(https?:\/\/|mailto:)/i.test(url)) return { web: url };
  let path = url.replace(/[?#].*$/, "");
  try { path = decodeURIComponent(path); } catch { /* a plain % in the name */ }
  if (!path || /^[a-z][a-z0-9+.-]*:|^[\\/]{2}|\\/i.test(path)) return null;
  const parts = path.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const p of path.split("/")) { if (p === "..") { if (!parts.length) return null; parts.pop(); } else if (p && p !== ".") parts.push(p); }
  return parts.length ? { file: parts.join("/") } : null;
}
