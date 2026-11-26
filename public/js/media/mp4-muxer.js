/** Muxer MP4 mínimo (H.264 + AAC-LC), con moov al principio (fast start). */
import { concat, u8, u16, u24, u32, i32, ascii } from './bytes.js';

const MOVIE_TIMESCALE = 1000;
export const VIDEO_TIMESCALE = 90000;
const AAC_FRAME = 1024;
const MATRIX = concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));

const box = (type, ...body) => {
  const data = concat(body);
  return concat([u32(data.length + 8), ascii(type), data]);
};
const full = (type, version, flags, ...body) => box(type, u8(version), u24(flags), ...body);
const zeros = (n) => new Uint8Array(n);

/** Descriptor MPEG-4 (esds). */
const descriptor = (tag, ...body) => {
  const data = concat(body);
  const n = data.length;
  return concat([u8(tag), u8(0x80 | (n >> 21)), u8(0x80 | ((n >> 14) & 127)), u8(0x80 | ((n >> 7) & 127)), u8(n & 127), data]);
};

function videoEntry({ width, height, avcC }) {
  return box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height),
    u32(0x480000), u32(0x480000), u32(0), u16(1), zeros(32), u16(24), u16(0xffff),
    box('avcC', avcC));
}

function audioEntry({ sampleRate, channels, asc, bitrate }) {
  const esds = full('esds', 0, 0, descriptor(3, u16(2), u8(0),
    descriptor(4, u8(0x40), u8(0x15), u24(0), u32(bitrate), u32(bitrate), descriptor(5, asc)),
    descriptor(6, u8(2))));
  return box('mp4a', zeros(6), u16(1), zeros(8), u16(channels), u16(16), zeros(4), u32(sampleRate * 65536), esds);
}

/** Agrupa muestras en bloques de ~0,5 s para intercalar audio y video. */
function chunkTrack(track) {
  const chunks = [];
  let time = 0;
  let current;
  track.samples.forEach((s) => {
    const slot = Math.floor(time / track.timescale / 0.5);
    if (!current || current.slot !== slot) chunks.push((current = { slot, track, samples: [] }));
    current.samples.push(s);
    time += s.duration;
  });
  return chunks;
}

function runLength(values) {
  const runs = [];
  for (const v of values) {
    const last = runs.at(-1);
    if (last && last[1] === v) last[0]++;
    else runs.push([1, v]);
  }
  return runs;
}

function sampleTable(track, chunks) {
  const times = runLength(track.samples.map((s) => s.duration));
  const stsc = [];
  chunks.forEach((c, i) => {
    if (!stsc.length || stsc.at(-1)[1] !== c.samples.length) stsc.push([i + 1, c.samples.length]);
  });
  const tables = [
    full('stsd', 0, 0, u32(1), track.entry),
    full('stts', 0, 0, u32(times.length), ...times.flatMap(([n, d]) => [u32(n), u32(d)])),
    full('stsc', 0, 0, u32(stsc.length), ...stsc.flatMap(([first, n]) => [u32(first), u32(n), u32(1)])),
    full('stsz', 0, 0, u32(0), u32(track.samples.length), ...track.samples.map((s) => u32(s.data.length))),
    full('stco', 0, 0, u32(chunks.length), ...chunks.map((c) => u32(c.offset ?? 0))),
  ];
  if (track.kind === 'video') {
    const keys = track.samples.flatMap((s, i) => (s.isKey ? [i + 1] : []));
    tables.push(full('stss', 0, 0, u32(keys.length), ...keys.map(u32)));
  }
  return box('stbl', ...tables);
}

function trackBox(track, id, chunks, duration) {
  const mediaDuration = track.samples.reduce((n, s) => n + s.duration, 0);
  const isVideo = track.kind === 'video';
  const movieDuration = Math.round(duration * MOVIE_TIMESCALE);
  const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(movieDuration), zeros(8),
    u16(0), u16(isVideo ? 0 : 1), u16(isVideo ? 0 : 0x100), u16(0), MATRIX,
    u32(isVideo ? track.width * 65536 : 0), u32(isVideo ? track.height * 65536 : 0));
  // La lista de edición salta el relleno inicial del codificador AAC y recorta el final.
  const edts = box('edts', full('elst', 0, 0, u32(1), u32(movieDuration), i32(track.priming ?? 0), u32(0x10000)));
  const handler = isVideo ? ['vide', 'VideoHandler'] : ['soun', 'SoundHandler'];
  const header = isVideo ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4));
  const mdia = box('mdia',
    full('mdhd', 0, 0, u32(0), u32(0), u32(track.timescale), u32(mediaDuration), u16(0x55c4), u16(0)),
    full('hdlr', 0, 0, u32(0), ascii(handler[0]), zeros(12), ascii(`${handler[1]}\0`)),
    box('minf', header, box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), sampleTable(track, chunks)));
  return box('trak', tkhd, edts, mdia);
}

/**
 * @param {{video:{width,height,avcC,samples}, audio?:{sampleRate,channels,asc,bitrate,samples:Uint8Array[],priming}, duration:number}} input
 * @returns {Uint8Array}
 */
export function muxMp4({ video, audio, duration }) {
  if (!video?.samples?.length || !video.avcC) throw new Error('Pista de video vacía');
  const tracks = [{ ...video, kind: 'video', timescale: VIDEO_TIMESCALE, entry: videoEntry(video) }];
  if (audio) {
    if (!audio.samples.length || !audio.asc) throw new Error('Pista de audio vacía');
    tracks.push({
      ...audio, kind: 'audio', timescale: audio.sampleRate, entry: audioEntry(audio),
      samples: audio.samples.map((data) => ({ data, duration: AAC_FRAME })),
    });
  }
  const chunked = tracks.map(chunkTrack);
  const order = chunked.flat().sort((a, b) => a.slot - b.slot);
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41'));
  const moov = () => box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(Math.round(duration * MOVIE_TIMESCALE)),
      u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(tracks.length + 1)),
    ...tracks.map((t, i) => trackBox(t, i + 1, chunked[i], duration)));
  // Primera pasada: conocer el tamaño de moov. Segunda: escribir desplazamientos reales.
  let offset = ftyp.length + moov().length + 8;
  for (const chunk of order) {
    chunk.offset = offset;
    for (const s of chunk.samples) offset += s.data.length;
  }
  const mdat = box('mdat', ...order.flatMap((c) => c.samples.map((s) => s.data)));
  return concat([ftyp, moov(), mdat]);
}
