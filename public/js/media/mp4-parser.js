/** Lector de la estructura MP4/MOV usado por el validador y la detección de audio. */
import { str, view } from './bytes.js';

export function* boxes(data, start = 0, end = data.length) {
  const dv = view(data);
  let o = start;
  while (o + 8 <= end) {
    let size = dv.getUint32(o);
    let header = 8;
    if (size === 1) {
      if (o + 16 > end) throw new Error('Caja truncada');
      size = Number(dv.getBigUint64(o + 8));
      header = 16;
    } else if (size === 0) size = end - o;
    if (size < header || o + size > end) throw new Error('Caja MP4 truncada o dañada');
    yield { type: str(data, o + 4, 4), start: o, body: o + header, end: o + size };
    o += size;
  }
}

const child = (data, parent, type) => {
  for (const b of boxes(data, parent.body, parent.end)) if (b.type === type) return b;
  return null;
};
const path = (data, parent, ...types) => types.reduce((p, t) => p && child(data, p, t), parent);

function parseTrack(data, trak) {
  const dv = view(data);
  const mdia = child(data, trak, 'mdia');
  const hdlr = path(data, mdia, 'hdlr');
  const mdhd = path(data, mdia, 'mdhd');
  const stbl = path(data, mdia, 'minf', 'stbl');
  if (!hdlr || !mdhd || !stbl) throw new Error('Pista incompleta');
  const v1 = data[mdhd.body] === 1;
  const timescale = dv.getUint32(mdhd.body + (v1 ? 20 : 12));
  const duration = v1 ? Number(dv.getBigUint64(mdhd.body + 24)) : dv.getUint32(mdhd.body + 16);
  const track = { handler: str(data, hdlr.body + 8, 4), duration: duration / timescale, timescale };
  const stsd = child(data, stbl, 'stsd');
  const entry = stsd.body + 8;
  track.codec = str(data, entry + 4, 4);
  if (track.handler === 'vide') {
    track.width = dv.getUint16(entry + 32);
    track.height = dv.getUint16(entry + 34);
  }
  if (track.handler === 'soun') track.channels = dv.getUint16(entry + 24);
  const stsz = child(data, stbl, 'stsz');
  const stsc = child(data, stbl, 'stsc');
  const stco = child(data, stbl, 'stco');
  const co64 = child(data, stbl, 'co64');
  if (!stsz || !stsc || !(stco || co64)) throw new Error('Tablas de muestras incompletas');
  const uniform = dv.getUint32(stsz.body + 4);
  track.sampleCount = dv.getUint32(stsz.body + 8);
  const sizes = Array.from({ length: track.sampleCount }, (_, i) => uniform || dv.getUint32(stsz.body + 12 + i * 4));
  const chunkBox = stco ?? co64;
  const offsets = Array.from({ length: dv.getUint32(chunkBox.body + 4) }, (_, i) =>
    stco ? dv.getUint32(stco.body + 8 + i * 4) : Number(dv.getBigUint64(co64.body + 8 + i * 8)));
  const runs = Array.from({ length: dv.getUint32(stsc.body + 4) }, (_, i) => ({
    first: dv.getUint32(stsc.body + 8 + i * 12), perChunk: dv.getUint32(stsc.body + 12 + i * 12),
  }));
  // Rangos de bytes de cada bloque, para comprobar que todo cae dentro de mdat.
  let sample = 0;
  track.ranges = offsets.map((offset, i) => {
    const run = runs.filter((r) => r.first <= i + 1).at(-1);
    let length = 0;
    for (let n = 0; n < (run?.perChunk ?? 0); n++) length += sizes[sample++] ?? 0;
    return [offset, offset + length];
  });
  track.samplesMapped = sample;
  return track;
}

export function parseMp4(data) {
  const top = [...boxes(data)];
  const find = (t) => top.find((b) => b.type === t);
  const moov = find('moov');
  if (!find('ftyp') || !moov || !find('mdat')) throw new Error('Faltan cajas ftyp, moov o mdat');
  const mvhd = child(data, moov, 'mvhd');
  const dv = view(data);
  const v1 = data[mvhd.body] === 1;
  const timescale = dv.getUint32(mvhd.body + (v1 ? 20 : 12));
  const duration = v1 ? Number(dv.getBigUint64(mvhd.body + 24)) : dv.getUint32(mvhd.body + 16);
  return {
    brand: str(data, find('ftyp').body, 4),
    fastStart: moov.start < find('mdat').start,
    duration: duration / timescale,
    mdat: top.filter((b) => b.type === 'mdat').map((b) => [b.body, b.end]),
    tracks: [...boxes(data, moov.body, moov.end)].filter((b) => b.type === 'trak').map((t) => parseTrack(data, t)),
  };
}
