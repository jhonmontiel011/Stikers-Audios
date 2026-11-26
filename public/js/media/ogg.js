/** Contenedor Ogg para Opus (RFC 7845). */
import { concat, ascii, str, view, le16, le32, le64 } from './bytes.js';

const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r >>> 0;
});
export function oggCrc(data) {
  let c = 0;
  for (const b of data) c = ((c << 8) ^ CRC[(c >>> 24) ^ b]) >>> 0;
  return c;
}

function page(packet, { flags = 0, granule = 0, serial, sequence }) {
  const lacing = [...Array(Math.floor(packet.length / 255)).fill(255), packet.length % 255];
  if (lacing.length > 255) throw new Error('Paquete Opus demasiado grande');
  const out = concat([ascii('OggS'), Uint8Array.of(0, flags), le64(granule), le32(serial), le32(sequence),
    le32(0), Uint8Array.of(lacing.length, ...lacing), packet]);
  out.set(le32(oggCrc(out)), 22);
  return out;
}

/**
 * @param {{packets:{data:Uint8Array,samples:number}[], channels:number, preSkip:number, totalSamples:number}} input
 * "samples" y "totalSamples" se miden a 48 kHz.
 */
export function muxOggOpus({ packets, channels, preSkip, totalSamples }) {
  const serial = 0x53544b31;
  const head = concat([ascii('OpusHead'), Uint8Array.of(1, channels), le16(preSkip), le32(48000), le16(0), Uint8Array.of(0)]);
  const vendor = ascii('stickersonoro');
  const tags = concat([ascii('OpusTags'), le32(vendor.length), vendor, le32(0)]);
  const pages = [page(head, { flags: 2, serial, sequence: 0 }), page(tags, { serial, sequence: 1 })];
  let granule = 0;
  packets.forEach(({ data, samples }, i) => {
    granule += samples;
    const last = i === packets.length - 1;
    pages.push(page(data, {
      flags: last ? 4 : 0, serial, sequence: i + 2,
      granule: last ? Math.min(granule, totalSamples + preSkip) : granule,
    }));
  });
  return concat(pages);
}

export function parseOggOpus(data) {
  const dv = view(data);
  let o = 0;
  let pages = 0;
  let granule = 0;
  let head;
  let ended = false;
  while (o < data.length) {
    if (str(data, o, 4) !== 'OggS') throw new Error('Página Ogg inválida');
    const segments = data[o + 26];
    const size = data.subarray(o + 27, o + 27 + segments).reduce((a, b) => a + b, 0);
    const end = o + 27 + segments + size;
    if (end > data.length) throw new Error('Ogg incompleto');
    const copy = new Uint8Array(data.subarray(o, end)); // copia real, también con Buffer de Node
    copy.fill(0, 22, 26);
    if (oggCrc(copy) !== dv.getUint32(o + 22, true)) throw new Error('CRC Ogg incorrecto');
    if (pages === 0) {
      const p = o + 27 + segments;
      if (str(data, p, 8) !== 'OpusHead') throw new Error('Falta OpusHead');
      head = { channels: data[p + 9], preSkip: dv.getUint16(p + 10, true) };
    }
    granule = Number(dv.getBigUint64(o + 6, true));
    ended = Boolean(data[o + 5] & 4);
    pages++;
    o = end;
  }
  if (!head || !ended) throw new Error('Flujo Opus incompleto');
  return { ...head, pages, duration: (granule - head.preSkip) / 48000 };
}
