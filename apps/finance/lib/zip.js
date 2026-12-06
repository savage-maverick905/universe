// A minimal ZIP reader, enough for .xlsx files, with no dependencies. Entries are inflated with the browser's built-in
// DecompressionStream, so nothing is downloaded and the file never leaves the device. Runs in browsers and Node 22.
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const MAX_ENTRY = 60 * 1024 * 1024; // refuse to inflate anything bigger than this (zip bombs)

export async function inflate(bytes, format = 'deflate-raw') {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unpack files. Update it, or export the statement as CSV.');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  if (out.length > MAX_ENTRY) throw new Error('The file is too large to read here');
  return out;
}

// Returns Map<name, () => Promise<Uint8Array>>: nothing is inflated until you ask for that entry.
export function listZip(buffer) {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('This is not a valid .xlsx file. Open it and save it again as Excel Workbook (.xlsx) or CSV.');
  const count = u16(b, end + 10), dir = u32(b, end + 16), out = new Map(), dec = new TextDecoder();
  let p = dir;
  for (let i = 0; i < count && p + 46 <= b.length; i++) {
    if (u32(b, p) !== 0x02014b50) break;
    const method = u16(b, p + 10), csize = u32(b, p + 20), usize = u32(b, p + 24), nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32), local = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen)); p += 46 + nlen + xlen + clen;
    out.set(name, async () => {
      if (usize > MAX_ENTRY) throw new Error('The file is too large to read here');
      if (u32(b, local) !== 0x04034b50) throw new Error('The file is damaged');
      const start = local + 30 + u16(b, local + 26) + u16(b, local + 28), raw = b.subarray(start, start + csize);
      if (method === 0) return raw;
      if (method === 8) return inflate(raw, 'deflate-raw');
      throw new Error('This file uses a compression method that is not supported');
    });
  }
  return out;
}
