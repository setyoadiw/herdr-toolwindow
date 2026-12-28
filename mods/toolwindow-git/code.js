// Colours for code in a diff. Works line by line, so only what is on screen is
// coloured; the state carried between lines is an open comment or string.
const words = text => new Set(text.split(" "));
const JS = words("abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let namespace never new null number object of override private protected public readonly return satisfies set static string super switch symbol this throw true try type typeof undefined unknown var void while with yield");
const C = words("abstract as async auto await base bool boolean break byte case catch chan char class companion const continue data def default defer delete do double dyn else enum explicit export extends extern false final finally float fn for foreach func fun go goto if impl implements import in inline instanceof int interface internal is let lock long loop map match mod module move mut namespace native new nil null nullptr object operator out override package private protected pub public range readonly record ref return sealed select self short signed sizeof static string struct super suspend switch template this throw throws trait true try type typedef typename union unsafe unsigned use using val var virtual void volatile when where while yield");
const SCRIPT = words("and as assert async await begin break case class continue def del do done echo elif else elsif end esac except exit export false False fi finally for from function global if import in is lambda let local module None nil not null or param pass raise require rescue return self set source static switch then throw true True try unless until use var while with yield");
const SQL = words("add all alter and as asc begin between by cascade case check column commit constraint create cross database default delete desc distinct drop else end exists false foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then transaction true union unique update using values view when where with");
const LIT = words("true false null yes no on off");

const C_LIKE = { line: "//", open: "/*", close: "*/", quotes: "\"'" };
const KINDS = [
  [/\.([mc]?[jt]sx?|vue|svelte|astro)$/, { ...C_LIKE, quotes: "\"'`", long: ["`"], words: JS }],
  [/\.(jsonc?|json5|webmanifest|map)$/, { ...C_LIKE, words: LIT, keys: true }],
  [/\.(py|pyi)$/, { line: "#", quotes: "\"'", long: ['"""', "'''"], words: SCRIPT }],
  [/\.(ya?ml|toml|ini|conf|cfg|properties|env)$|^\.(env|editorconfig|gitconfig|npmrc)|^\.env\./, { line: "#", quotes: "\"'", words: LIT, keys: true, spaced: true }],
  [/\.(sh|bash|zsh|fish|rb|pl|r|ps1|psm1|bat|cmd)$|^(dockerfile|makefile|gemfile|rakefile)|\.dockerfile$|ignore$/, { line: "#", quotes: "\"'", words: SCRIPT, spaced: true }],
  [/\.(css|scss|sass|less)$/, { open: "/*", close: "*/", quotes: "\"'", words: words("important media import from to use include mixin extend function return if else each for supports keyframes layer"), keys: true, css: true }],
  [/\.(html?|xml|svg|xsl|xsd|plist|iml|csproj|jsp|hbs)$/, { open: "<!--", close: "-->", quotes: "\"'", words: new Set(), tags: true }],
  [/\.sql$/, { line: "--", open: "/*", close: "*/", quotes: "'\"`", words: SQL, any: true }],
  [/\.(go|java|kts?|cs|c|h|cc|cpp|hpp|cxx|m|mm|rs|swift|php|scala|dart|groovy|gradle|proto|zig|tf|hcl|prisma|graphql)$/, { ...C_LIKE, words: C }],
];
export const kindOf = path => { const name = path.split("/").pop().toLowerCase(); return KINDS.find(([test]) => test.test(name))?.[1] ?? null; };

const WORD = /[\p{L}_$][\p{L}\p{N}_$]*/uy, CSSWORD = /-{0,2}[a-zA-Z_][\w-]*/y, NUMBER = /(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\w*/y;

// One line to [text, kind] pieces. `state` is null or what ends the open comment or string.
export function pieces(text, kind, state = null) {
  if (!kind) return { parts: [[text, null]], state: null };
  const parts = [];
  let i = 0, end = state;
  const push = (to, tone) => { if (to > i) { const last = parts[parts.length - 1]; if (last && last[1] === tone) last[0] += text.slice(i, to); else parts.push([text.slice(i, to), tone]); i = to; } };
  const until = tone => { // the rest of a comment or string that can cover lines
    let at = i;
    for (;;) {
      at = text.indexOf(end.stop, at);
      if (at < 0) { push(text.length, tone); return; }
      let slashes = 0; while (end.string && text[at - 1 - slashes] === "\\") slashes++;
      if (slashes % 2 === 0) break;
      at++;
    }
    push(at + end.stop.length, tone); end = null;
  };
  if (end) until(end.string ? "string" : "comment");
  while (i < text.length) {
    const c = text[i];
    if (c === " ") { let j = i + 1; while (text[j] === " ") j++; push(j, null); continue; }
    if (kind.open && text.startsWith(kind.open, i)) { end = { stop: kind.close }; const from = i; i += kind.open.length; const at = text.indexOf(kind.close, i); i = from; if (at < 0) push(text.length, "comment"); else { push(at + kind.close.length, "comment"); end = null; } continue; }
    if (kind.line && text.startsWith(kind.line, i) && (!kind.spaced || i === 0 || text[i - 1] === " ")) { push(text.length, "comment"); break; }
    const long = kind.long?.find(q => text.startsWith(q, i));
    if (long) { end = { stop: long, string: true }; push(i + long.length, "string"); until("string"); continue; }
    if (kind.quotes.includes(c) && (!kind.tags || text[i - 1] === "=")) {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      j = Math.min(text.length, j + 1);
      push(j, kind.keys && !kind.css && /^\s*:/.test(text.slice(j)) ? "property" : "string"); continue;
    }
    if (kind.tags && c === "<") { const m = /^<[/?!]?[\w:.-]*/.exec(text.slice(i)); push(i + m[0].length, "tag"); continue; }
    if (c >= "0" && c <= "9") { NUMBER.lastIndex = i; const m = NUMBER.exec(text); push(i + (m?.[0].length ?? 1), "number"); continue; }
    const re = kind.css || kind.tags ? CSSWORD : WORD; re.lastIndex = i;
    const m = re.exec(text);
    if (!m) { push(i + 1, null); continue; }
    const word = m[0], to = i + word.length, next = text.slice(to, to + 40), before = text[i - 1];
    push(to, kind.tags ? (/^\s*=/.test(next) ? "property" : null)
      : before !== "." && kind.words.has(kind.any ? word.toLowerCase() : word) && !/^\??:(?!:)/.test(next) ? "keyword"
      : kind.keys ? (/^[\w.-]*\s*[:=]/.test(next) ? "property" : null)
      : /^\s*\(/.test(next) ? "function"
      : before === "." || /^\??:(?!:)/.test(next) ? "property"
      : /^[A-Z][A-Z0-9_]+$/.test(word) ? "constant" : /^[A-Z]/.test(word) ? "type" : null);
  }
  return { parts, state: end };
}

// Colours the lines of one side, in any order, remembering what it worked out.
// Herdr stops drawing that takes too long, and then nothing shows. So a line far down
// is coloured from a little above it at first, which is nearly always right, while
// advance() reads the lines before it bit by bit. line() gives null when there's no time
// left for it now.
const BLOCK = 64;
export class Painter {
  constructor(lines, path) { this.lines = lines; this.kind = kindOf(path); this.states = [null]; this.done = new Map(); this.rough = new Map(); this.wanted = 0; }
  line(n, until = Infinity, now = Date.now) {
    const late = () => until !== Infinity && now() > until;
    if (this.done.has(n)) return this.done.get(n);
    if (!this.kind) return [[this.lines[n], null]];
    if (late()) { this.wanted = Math.max(this.wanted, n); return null; }
    if (n < this.states.length + BLOCK) while (this.states.length <= n && !late()) this.reach(this.states.length);
    let state = this.states[n];
    if (n >= this.states.length) {
      this.wanted = Math.max(this.wanted, n);
      const from = n - n % BLOCK, known = this.rough.get(from) ?? [null];
      this.rough.set(from, known);
      while (known.length <= n - from) if (late()) return null; else known.push(pieces(this.lines[from + known.length - 1], this.kind, known[known.length - 1]).state);
      return pieces(this.lines[n], this.kind, known[n - from]).parts;
    }
    const { parts } = pieces(this.lines[n], this.kind, state);
    if (this.done.size > 3000) this.done.clear();
    this.done.set(n, parts);
    return parts;
  }
  reach(n) { while (this.states.length <= n) { const at = this.states.length - 1; this.states.push(pieces(this.lines[at], this.kind, this.states[at]).state); } }
  // Works on for about `ms`. True once lines that were guessed can be drawn for sure.
  advance(ms, now = Date.now) {
    if (!this.wanted) return false;
    const end = now() + ms;
    while (this.states.length <= this.wanted && now() < end) this.reach(this.states.length);
    if (this.states.length <= this.wanted) return false;
    this.wanted = 0; this.rough.clear();
    return true;
  }
}

// Splits pieces so [from, to) can have its own background: [text, kind, marked].
export function mark(parts, range) {
  if (!range) return parts;
  const out = []; let at = 0;
  for (const [text, tone] of parts) {
    const a = Math.max(0, Math.min(text.length, range[0] - at)), b = Math.max(a, Math.min(text.length, range[1] - at));
    for (const [x, y, on] of [[0, a, false], [a, b, true], [b, text.length, false]]) if (y > x) out.push([text.slice(x, y), tone, on]);
    at += text.length;
  }
  return out;
}

// parseDiff's rows as lines side by side:
// { l, r } are { no, text, i } or null, `change` numbers the difference they're in,
// `tone` is "add", "del" or "edit"; other rows are { note }.
export function sideBySide(rows) {
  const out = [], left = [], right = [], changes = [];
  let dels = [], adds = [];
  const put = (list, no, { text, end }) => { list.push(text); return { no, text, i: list.length - 1, ...(end ? { end } : {}) }; };
  const flush = () => {
    if (!dels.length && !adds.length) return;
    const change = changes.length, tone = dels.length && adds.length ? "edit" : adds.length ? "add" : "del", rows = Math.max(dels.length, adds.length);
    changes.push({ at: out.length, rows, tone });
    for (let i = 0; i < rows; i++) {
      const l = dels[i] ? put(left, dels[i].a, dels[i]) : null, r = adds[i] ? put(right, adds[i].b, adds[i]) : null, row = { l, r, change, tone };
      if (l && r) [l.mark, r.mark] = changed(l.text, r.text);
      out.push(row);
    }
    dels = []; adds = [];
  };
  for (const r of rows) {
    if (r.kind === "-") { if (adds.length) flush(); dels.push(r); continue; }
    if (r.kind === "+") { adds.push(r); continue; }
    flush();
    if (r.kind === " ") out.push({ l: put(left, r.a, r), r: put(right, r.b, r) });
    else out.push({ note: r.text, hunk: r.kind === "@" });
  }
  flush();
  return { rows: out, left, right, changes };
}

// The part of two versions of a line that differs, or nothing when little is the same.
export function changed(a, b) {
  const most = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < most && a[head] === b[head]) head++;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  // Never between the two halves of one character, such as an emoji.
  const half = (s, at) => at > 0 && at < s.length && /[\uDC00-\uDFFF]/.test(s[at]) && /[\uD800-\uDBFF]/.test(s[at - 1]);
  if (half(a, head) || half(b, head)) head--;
  if (half(a, a.length - tail) || half(b, b.length - tail)) tail--;
  const same = a.slice(0, head).trim().length + a.slice(a.length - tail).trim().length;
  if (head + tail === Math.max(a.length, b.length) || same < Math.min(a.trim().length, b.trim().length) * 0.3) return [null, null];
  return [[head, a.length - tail], [head, b.length - tail]];
}

// Unchanged stretches folded away, keeping three lines around each difference. A
// stretch is known by the number of its middle line on the left, so it stays open when
// the file changes around it.
export function folded(rows, opened, around = 3) {
  const near = new Uint8Array(rows.length);
  rows.forEach((r, i) => { if (r.change !== undefined || r.note !== undefined) for (let j = Math.max(0, i - around); j <= Math.min(rows.length - 1, i + around); j++) near[j] = 1; });
  const out = [];
  for (let i = 0; i < rows.length;) {
    if (near[i]) { out.push(rows[i++]); continue; }
    let j = i; while (j < rows.length && !near[j]) j++;
    const id = n => rows[n].l?.no ?? -n, key = id((i + j) >> 1);
    let open = j - i < 3;
    for (let n = i; n < j && !open && opened.size; n++) open = opened.has(id(n));
    if (open) while (i < j) out.push(rows[i++]);
    else { out.push({ fold: key, count: j - i }); i = j; }
  }
  return out;
}

// One column: the removed lines of a difference, then the added ones.
export function oneColumn(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    const r = rows[i];
    if (r.change === undefined) { out.push(r); i++; continue; }
    let j = i; while (j < rows.length && rows[j].change === r.change) j++;
    const part = rows.slice(i, j);
    for (const p of part) if (p.l) out.push({ l: p.l, r: null, change: r.change, tone: "del" });
    for (const p of part) if (p.r) out.push({ l: null, r: p.r, change: r.change, tone: "add" });
    i = j;
  }
  return out;
}
