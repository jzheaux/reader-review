/** A zip, written: each file packed where it's made (`packed`), and put together here (`zip`). */

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** `text` as a file of a zip, `{ name, data, crc, size }`. */
export async function packed(name, text) {
  const bytes = new TextEncoder().encode(text);
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return { name, data: new Uint8Array(await new Response(stream).arrayBuffer()), crc: crc32(bytes), size: bytes.length };
}

/** The zip of `files`, as `packed` makes them, two of one name told apart. */
export function zip(files) {
  const names = new Set();
  const parts = [];
  const central = [];
  let at = 0;
  for (const { name, data, crc, size } of files) {
    let own = name;
    for (let i = 2; names.has(own); i++) own = name.replace(/(\.review)?(\.[^.]+)$/, `-${i}$1$2`);
    names.add(own);
    const written = new TextEncoder().encode(own);
    // What both its headers say: its name is UTF-8, it's deflated, and dated the first day a zip can say.
    const about = (view, o) => {
      view.setUint16(o, 20, true);
      view.setUint16(o + 2, 0x800, true);
      view.setUint16(o + 4, 8, true);
      view.setUint16(o + 8, 0x21, true);
      view.setUint32(o + 10, crc, true);
      view.setUint32(o + 14, data.length, true);
      view.setUint32(o + 18, size, true);
      view.setUint16(o + 22, written.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    about(local, 4);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    about(entry, 6);
    entry.setUint32(42, at, true);
    parts.push(local.buffer, written, data);
    central.push(entry.buffer, written);
    at += 30 + written.length + data.length;
  }
  const length = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, length, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...central, end.buffer]);
}
