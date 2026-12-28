// Fingers and keys, sent the moment they happen. An emulator takes a finger over its
// console (about 2 ms each); a phone gets `input` commands in one shell that stays open
// (about 30 ms each). `io` is { console, shell, log }, so this runs without Herdr too.

// The device's own coordinates, for a point on its screen as it's turned now.
// turn: 0 upright, 1 landscape, 2 upside down, 3 landscape the other way. size: upright.
export const upright = ([x, y], turn, [w, h]) => turn === 1 ? [w - 1 - y, x] : turn === 2 ? [w - 1 - x, h - 1 - y] : turn === 3 ? [y, h - 1 - x] : [x, y];

export class Touch {
  // `via` has send(kind, x, y) and run(command), both done when the device took them.
  constructor(via, failed) { this.via = via; this.failed = failed; this.todo = []; this.busy = false; this.over = false; }
  add(item) {
    if (this.over) return;
    const last = this.todo[this.todo.length - 1];
    // A finger that moved on before the last move was sent: only where it is now counts.
    if (item.kind === "move" && last?.kind === "move") { last.x = item.x; last.y = item.y; } else this.todo.push(item);
    if (!this.busy) this.work();
  }
  async work() {
    this.busy = true;
    try { while (this.todo.length && !this.over) { const i = this.todo.shift(); await (i.command ? this.via.run(i.command) : this.via.send(i.kind, i.x, i.y)); } }
    catch (e) { this.todo = []; if (!this.over) this.failed(e); } finally { this.busy = false; }
  }
  down(x, y) { this.add({ kind: "down", x, y }); this.at = [x, y]; }
  move(x, y) { if (this.at && (this.at[0] !== x || this.at[1] !== y)) { this.add({ kind: "move", x, y }); this.at = [x, y]; } }
  up(x, y) { if (!this.at) return; this.move(x, y); this.add({ kind: "up", x, y }); this.at = null; }
  run(command) { this.add({ command }); }
  // Never leaves a finger on the screen.
  close() { const { via, at } = this; this.over = true; this.at = null; Promise.resolve(at && via.send("up", at[0], at[1])).catch(() => {}).then(() => via.close()); }
}

const read = b => { let s = ""; for (const c of b) s += String.fromCharCode(c); return s; };
// Lines out, answers in. ends(text) tells when an answer is whole.
class Talk {
  constructor(open) { this.open = open; this.text = ""; }
  async line() { return this.socket ??= await this.open(); }
  async ask(what, ends) {
    const s = await this.line();
    this.text = "";
    try {
      if (what) await s.write(what);
      while (!ends(this.text)) { const b = await s.read(4096); if (!b) throw new Error("The device closed the connection"); this.text += read(b); }
    } catch (e) { this.socket = null; try { s.close(); } catch {} throw e; }
    return this.text;
  }
  close() { try { this.socket?.close(); } catch {} this.socket = null; }
}

// One shell on the device for all commands: starting one each time takes longer than the command.
export class Shell {
  constructor(open) { this.talk = new Talk(open); this.n = 0; }
  async run(command) {
    const mark = `#done${++this.n}#`, had = this.talk.socket, ask = () => this.talk.ask(`${command} 2>&1 </dev/null; echo '${mark}'\n`, t => t.includes(mark));
    // A shell from before can have ended, such as when the device restarted.
    const out = (await ask().catch(e => { if (had && !this.talk.shut) return ask(); throw e; })).split(mark)[0].trim();
    if (/exception|^error|^usage/im.test(out)) throw new Error(out.split("\n").find(l => /exception|error|usage/i.test(l)).trim());
    return out;
  }
  async send(kind, x, y) {
    if (this.old) return this.late(kind, x, y);
    try { await this.run(`input motionevent ${kind.toUpperCase()} ${x} ${y}`); } catch (e) {
      // Before Android 11 there's only a whole tap or swipe, sent when the finger is up.
      if (kind !== "down" || !/unknown command|motionevent|usage/i.test(e.message)) throw e;
      this.old = true; this.late(kind, x, y);
    }
    if (kind === "down") this.from = [x, y, Date.now()];
  }
  async late(kind, x, y) {
    if (kind === "down") this.from = [x, y, Date.now()];
    if (kind !== "up" || !this.from) return;
    const [a, b, since] = this.from, ms = Math.max(60, Math.min(3000, Date.now() - since)), still = Math.hypot(a - x, b - y) < 12;
    this.from = null;
    await this.run(still && ms < 450 ? `input tap ${x} ${y}` : `input swipe ${a} ${b} ${still ? a : x} ${still ? b : y} ${ms}`);
  }
  close() { this.talk.close(); }
}

// An emulator's console, for the finger; its shell does the rest.
export class Console {
  constructor(open, token, shell, turned) { this.talk = new Talk(open); this.token = token; this.shell = shell; this.turned = turned; }
  async say(what) { const out = await this.talk.ask(what ? `${what}\r\n` : "", t => /(^|\n)(OK\b.*|KO\b.*)\r?\n/.test(t)); if (/(^|\n)KO/.test(out)) throw new Error(/KO:?\s*(.*)/.exec(out)[1] || "The emulator refused"); }
  async send(kind, x, y, again) {
    const had = this.talk.socket;
    if (this.shut) return this.shell.send(kind, x, y);
    try {
      if (!this.talk.socket) { await this.say(""); if (this.token) await this.say(`auth ${this.token}`); }
      const [a, b] = this.turned([x, y]);
      await this.say(`event mouse ${a} ${b} 0 ${kind === "up" ? 0 : 1}`);
    } catch (e) {
      if (kind !== "down") throw e;
      // A connection from before can have ended: once more with a new one.
      if (!again && had) { this.talk.close(); return this.send(kind, x, y, true); }
      // No console here: the slower way still works.
      this.shut = true; this.talk.close(); await this.shell.send(kind, x, y);
    }
  }
  run(command) { return this.shell.run(command); }
  close() { this.talk.close(); this.shell.close(); }
}
