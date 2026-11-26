export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const be = (n, len) => Uint8Array.from({ length: len }, (_, i) => Math.floor(n / 256 ** (len - 1 - i)) % 256);
const le = (n, len) => Uint8Array.from({ length: len }, (_, i) => Math.floor(n / 256 ** i) % 256);
export const u8 = (n) => be(n, 1);
export const u16 = (n) => be(n, 2);
export const u24 = (n) => be(n, 3);
export const u32 = (n) => be(n >>> 0, 4);
export const i32 = u32;
export const le16 = (n) => le(n, 2);
export const le24 = (n) => le(n, 3);
export const le32 = (n) => le(n >>> 0, 4);
export const le64 = (n) => le(n, 8);
export const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const str = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
export const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
