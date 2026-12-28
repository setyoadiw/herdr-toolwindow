// The emulator's screen, as Android Studio gets it: a gRPC stream that sends a picture
// whenever the screen changes. Just enough HTTP/2 for that one call. Herdr's sockets only
// send text (as UTF-8), so every byte sent here has to be one that text can make:
// numbers are picked so they fit.
const be = (n, size) => Array.from({ length: size }, (_, i) => String.fromCharCode((n >>> (8 * (size - 1 - i))) & 255)).join("");
const frame = (type, flags, stream, body) => be(body.length, 3) + be(type, 1) + be(flags, 1) + be(stream, 4) + body;
const str = s => (s.length < 127 ? be(s.length, 1) : "\x7f" + be(s.length - 127, 1)) + s;
const header = (name, value) => "\0" + str(name) + str(value);

// A number of 3 bytes in protobuf whose first two are one UTF-8 character: 66 to 95 more
// than a multiple of 128. `fit` gives the nearest one from n up; `varint` writes it.
export const fit = n => { let k = Math.floor(n / 128); if (n % 128 > 66) k++; return Math.min(63, k) * 128 + 66; };
const varint = n => String.fromCharCode(((n % 128 + 128 - 0xc0) << 6) | Math.floor(n / 128)) + "\0";
const utf8 = s => { let n = 0; for (const c of s) n += c.codePointAt(0) < 0x80 ? 1 : 2; return n; };
// ImageFormat { format: PNG, width, height }, the picture is scaled to fit in.
export function request(width, height) {
  const message = "\x18" + varint(fit(width)) + "\x20" + varint(fit(height));
  return "\0" + be(utf8(message), 4) + message;
}
export function opening(token, width, height, authority) {
  let heads = header(":method", "POST") + header(":scheme", "http") + header(":path", "/android.emulation.control.EmulatorController/streamScreenshot") + header(":authority", authority)
    + header("te", "trailers") + header("content-type", "application/grpc") + (token ? header("authorization", `Bearer ${token}`) : "");
  // The length has to be bytes that text can make as well.
  for (let n = 1; heads.length % 256 > 127; n += 20) heads += header("x-fill", "-".repeat(Math.min(n, 100)));
  const data = request(width, height);
  return "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n" + frame(4, 0, 0, "\0\x02\0\0\0\0" + "\0\x04\x7f\x7f\x7f\x7f") + frame(8, 0, 0, "\x7f\x7f\0\0")
    + be(heads.length, 3) + "\x01\x04" + be(1, 4) + heads + be(utf8(data), 3) + "\0\x01" + be(1, 4) + data;
}

// Bytes in, in any pieces; whole things out.
export class Bytes {
  constructor() { this.parts = []; this.size = 0; }
  add(b) { this.parts.push(b); this.size += b.length; }
  take(n) {
    if (this.size < n) return null;
    const out = new Uint8Array(n);
    for (let at = 0; at < n;) {
      const p = this.parts[0], k = Math.min(p.length, n - at);
      out.set(k === p.length ? p : p.subarray(0, k), at); at += k;
      if (k === p.length) this.parts.shift(); else this.parts[0] = p.subarray(k);
    }
    this.size -= n;
    return out;
  }
}
const num = (b, at, size) => { let n = 0; for (let i = 0; i < size; i++) n = n * 256 + b[at + i]; return n; };

// Image { format = 1 { rotation = 2, width = 3, height = 4 }, image = 4 }
export function parseImage(b) {
  const out = { width: 0, height: 0, rotation: 0, png: null };
  const walk = (from, to, on) => {
    let at = from;
    const read = () => { let n = 0, k = 1; for (;;) { const c = b[at++]; n += (c & 127) * k; if (c < 128 || at >= to) return n; k *= 128; } };
    while (at < to) {
      const key = read(), field = key >>> 3, kind = key & 7;
      if (kind === 0) on(field, read()); else if (kind === 2) { const size = read(); on(field, null, at, at + size); at += size; } else at += kind === 1 ? 8 : 4;
    }
  };
  walk(0, b.length, (field, _n, s, e) => {
    // A copy: Herdr's writeFile ignores where a part of an array starts.
    if (field === 4 && s !== undefined) out.png = b.slice(s, e);
    if (field === 1 && s !== undefined) walk(s, e, (f, n, s2, e2) => { if (f === 3) out.width = n; if (f === 4) out.height = n; if (f === 2 && s2 !== undefined) walk(s2, e2, (g, m) => { if (g === 1) out.rotation = m; }); });
  });
  return out;
}

// Gives pictures to `on` until `stopped()` or the emulator ends it. `on` may be slow:
// pictures that come meanwhile are dropped but for the last.
export async function stream({ connect, port, token, width, height, on, stopped }) {
  const socket = await connect("127.0.0.1", port), bytes = new Bytes(), body = new Bytes();
  let head = null, size = null, used = 0, busy = null, next = null, failed = null;
  const show = image => {
    if (busy) { next = image; return; }
    busy = Promise.resolve(on(image)).catch(e => { failed = e; }).then(() => { busy = null; const n = next; next = null; if (n && !stopped()) show(n); });
  };
  try {
    await socket.write(opening(token, width, height, `127.0.0.1:${port}`));
    for (;;) {
      let got; try { got = await socket.read(65536); } catch (e) {
        // Herdr gives up reading after 30 quiet seconds, and a still screen is quiet: the caller asks again.
        if (stopped() || /timed out/i.test(String(e?.message ?? e))) return;
        throw e;
      }
      if (stopped()) return;
      if (failed) throw failed;
      if (!got) throw new Error("The emulator closed the connection");
      bytes.add(got);
      for (;;) {
        head ??= bytes.take(9);
        if (!head) break;
        const length = num(head, 0, 3), payload = length ? bytes.take(length) : new Uint8Array(0);
        if (!payload) break;
        const type = head[3], flags = head[4]; head = null;
        if (type === 0) {
          body.add(payload); used += length;
          // Room for more, in steps whose bytes are plain text too.
          if (used >= 1 << 24) { used -= 1 << 24; await socket.write(frame(8, 0, 0, "\x01\0\0\0") + frame(8, 0, 1, "\x01\0\0\0")); }
          for (;;) {
            if (size === null) { const h = body.take(5); if (!h) break; size = num(h, 1, 4); }
            const message = body.take(size);
            if (!message) break;
            size = null;
            const image = parseImage(message);
            if (image.png?.length) show(image);
          }
          if (flags & 1) throw new Error("The emulator ended the picture");
        } else if (type === 1 && flags & 1) throw new Error("The emulator refused to show its screen");
        else if (type === 3 || type === 7) throw new Error("The emulator ended the picture");
        else if (type === 4 && !(flags & 1)) await socket.write(frame(4, 1, 0, ""));
        else if (type === 6 && !(flags & 1) && payload.every(c => c < 128)) await socket.write(frame(6, 1, 0, String.fromCharCode(...payload)));
      }
    }
  } finally { socket.close(); }
}
