/** WebP animado: ensamblado a partir de cuadros WebP individuales y lectura para validar. */
import { concat, ascii, str, view, le16, le24, le32 } from './bytes.js';

function* chunks(data, start, end) {
  const dv = view(data);
  let o = start;
  while (o + 8 <= end) {
    const size = dv.getUint32(o + 4, true);
    if (o + 8 + size > end) throw new Error('Fragmento WebP truncado');
    yield { type: str(data, o, 4), start: o, body: o + 8, size };
    o += 8 + size + (size & 1);
  }
}
const chunk = (type, body) => concat([ascii(type), le32(body.length), body, new Uint8Array(body.length & 1)]);

function riffEnd(data) {
  if (data.length < 12 || str(data, 0, 4) !== 'RIFF' || str(data, 8, 4) !== 'WEBP') throw new Error('No es un WebP');
  const end = view(data).getUint32(4, true) + 8;
  if (end > data.length) throw new Error('WebP incompleto');
  return end;
}

/** @param {{data:Uint8Array,duration:number}[]} frames cuadros del mismo tamaño (ms) */
export function muxAnimatedWebp(frames, width, height) {
  if (!frames.length) throw new Error('Sin cuadros');
  let alpha = false;
  const anmf = frames.map(({ data, duration }) => {
    const image = [];
    for (const c of chunks(data, 12, riffEnd(data))) {
      if (!['ALPH', 'VP8 ', 'VP8L'].includes(c.type)) continue;
      if (c.type === 'ALPH') alpha = true;
      image.push(chunk(c.type, data.subarray(c.body, c.body + c.size)));
    }
    if (!image.length) throw new Error('Cuadro sin imagen');
    // 0x02: no mezclar con el cuadro anterior.
    return chunk('ANMF', concat([le24(0), le24(0), le24(width - 1), le24(height - 1), le24(duration), Uint8Array.of(2), ...image]));
  });
  const body = concat([
    ascii('WEBP'),
    chunk('VP8X', concat([Uint8Array.of(alpha ? 0x12 : 0x02, 0, 0, 0), le24(width - 1), le24(height - 1)])),
    chunk('ANIM', concat([le32(0), le16(0)])),
    ...anmf,
  ]);
  return concat([ascii('RIFF'), le32(body.length), body]);
}

export function parseWebp(data) {
  const end = riffEnd(data);
  const u24 = (o) => data[o] | (data[o + 1] << 8) | (data[o + 2] << 16);
  const info = { animated: false, width: 0, height: 0, frameDurations: [] };
  for (const c of chunks(data, 12, end)) {
    if (c.type === 'VP8X') {
      info.animated = Boolean(data[c.body] & 2);
      info.width = u24(c.body + 4) + 1;
      info.height = u24(c.body + 7) + 1;
    }
    if (c.type === 'ANMF') info.frameDurations.push(u24(c.body + 12));
  }
  info.duration = info.frameDurations.reduce((a, b) => a + b, 0) / 1000;
  return info;
}
