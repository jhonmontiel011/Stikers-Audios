/** Conversión local con WebCodecs. Nada sale del dispositivo. */
import { LIMITS } from '../config.js';
import { AppError, toAppError, throwIfAborted } from '../core/errors.js';
import { drawFrame } from '../core/geometry.js';
import { seek } from './source.js';
import { muxMp4, VIDEO_TIMESCALE } from './mp4-muxer.js';
import { muxAnimatedWebp } from './webp.js';
import { muxOggOpus } from './ogg.js';

const videoConfig = {
  codec: 'avc1.42E01F', width: LIMITS.size, height: LIMITS.size, bitrate: LIMITS.videoBitrate,
  framerate: LIMITS.fps, avc: { format: 'avc' },
};
const aacConfig = { codec: 'mp4a.40.2', sampleRate: LIMITS.sampleRate, numberOfChannels: 1, bitrate: LIMITS.audioBitrate };
const opusConfig = { codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 };

async function supported(Encoder, config) {
  try { return Boolean(Encoder && (await globalThis[Encoder].isConfigSupported(config)).supported); } catch { return false; }
}

export async function detectCapabilities() {
  const probe = document.createElement('canvas');
  probe.width = probe.height = 2;
  return {
    h264: 'VideoFrame' in globalThis && (await supported('VideoEncoder', videoConfig)),
    aac: 'AudioData' in globalThis && (await supported('AudioEncoder', aacConfig)),
    opus: 'AudioData' in globalThis && (await supported('AudioEncoder', opusConfig)),
    webp: probe.toDataURL('image/webp').startsWith('data:image/webp'),
  };
}

function createCanvas() {
  const canvas = Object.assign(document.createElement('canvas'), { width: LIMITS.size, height: LIMITS.size });
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new AppError('OUT_OF_MEMORY', 'No se pudo crear el lienzo');
  return { canvas, ctx };
}

/** Número de cuadros completos del recorte; audio y video usan la misma cuenta. */
export const frameCount = (duration, fps) => Math.max(2, Math.floor(duration * fps + 0.01));

/** Recorre el recorte cuadro a cuadro: la sincronía no depende de la velocidad del equipo. */
async function forEachFrame({ video, view, start, duration, fps, signal }, onFrame) {
  const { canvas, ctx } = createCanvas();
  const count = frameCount(duration, fps);
  video.pause();
  for (let i = 0; i < count; i++) {
    throwIfAborted(signal);
    await seek(video, start + (i + 0.5) / fps, { signal, code: 'INTERRUPTED' });
    drawFrame(ctx, video, video.videoWidth, video.videoHeight, view);
    await onFrame(canvas, i, count);
  }
  return count;
}

function startEncoder(Type, config, onChunk) {
  const state = { error: null };
  state.encoder = new Type({
    output: (chunk, meta) => { try { onChunk(chunk, meta); } catch (e) { state.error = e; } },
    error: (e) => { state.error = e; },
  });
  state.encoder.configure(config);
  state.check = () => { if (state.error) throw toAppError(state.error, 'ENCODE_FAILED'); };
  state.finish = async () => {
    state.check();
    await withTimeout(state.encoder.flush(), 30000);
    state.check();
  };
  state.close = () => { if (state.encoder.state !== 'closed') state.encoder.close(); };
  return state;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new AppError('INTERRUPTED', 'Codificador sin respuesta')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const chunkBytes = (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); return b; };
const toBytes = (src) => new Uint8Array(ArrayBuffer.isView(src) ? src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) : src.slice(0));

async function encodeAudioPackets(config, samples, signal) {
  const packets = [];
  let description;
  const state = startEncoder(globalThis.AudioEncoder, config, (chunk, meta) => {
    if (meta?.decoderConfig?.description) description = toBytes(meta.decoderConfig.description);
    packets.push({ data: chunkBytes(chunk), duration: chunk.duration });
  });
  try {
    for (let o = 0; o < samples.length; o += 4800) {
      throwIfAborted(signal);
      state.check();
      const part = samples.slice(o, o + 4800);
      const data = new globalThis.AudioData({
        format: 'f32-planar', sampleRate: config.sampleRate, numberOfChannels: 1,
        numberOfFrames: part.length, timestamp: Math.round((o / config.sampleRate) * 1e6), data: part,
      });
      state.encoder.encode(data);
      data.close();
    }
    await state.finish();
  } finally { state.close(); }
  if (!packets.length) throw new AppError('ENCODE_FAILED', 'El codificador de audio no produjo datos');
  return { packets, description };
}

// AudioSpecificConfig por defecto: AAC-LC, 48 kHz, mono.
const DEFAULT_ASC = Uint8Array.of(0x11, 0x88);

async function encodeAac(samples, signal) {
  const padded = new Float32Array(samples.length + 4096); // el relleno inicial no recorta el final
  padded.set(samples);
  const { packets, description } = await encodeAudioPackets({ ...aacConfig, aac: { format: 'aac' } }, padded, signal);
  return { samples: packets.map((p) => p.data), asc: description ?? DEFAULT_ASC, channels: 1, sampleRate: LIMITS.sampleRate, bitrate: LIMITS.audioBitrate };
}

/**
 * Mide el retardo que introduce el codificador AAC de este equipo: codifica un impulso,
 * lo decodifica y compara posiciones. Se compensa con la lista de edición del MP4.
 */
async function measureAacDelay(video, signal) {
  const at = 9600;
  const impulse = new Float32Array(24000);
  for (let i = 0; i < 48; i++) impulse[at + i] = i % 2 ? -0.9 : 0.9;
  try {
    const audio = await encodeAac(impulse, signal);
    const file = muxMp4({ video, audio, duration: 0.6 });
    const ctx = new OfflineAudioContext(1, 1, LIMITS.sampleRate);
    const out = (await ctx.decodeAudioData(file.buffer)).getChannelData(0);
    let best = 0;
    for (let i = 1; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[best])) best = i;
    const delay = best - at;
    return delay > 0 && delay <= 4800 ? delay : 0;
  } catch (e) {
    throwIfAborted(signal);
    console.warn('No se pudo medir el retardo AAC', e);
    return 0;
  }
}

/** Crea el MP4 cuadrado H.264 + AAC. */
export async function encodeMp4({ video, view, start, duration, audio, signal, onProgress }) {
  const frames = [];
  let avcC;
  const state = startEncoder(globalThis.VideoEncoder, videoConfig, (chunk, meta) => {
    if (meta?.decoderConfig?.description) avcC = toBytes(meta.decoderConfig.description);
    frames.push({ data: chunkBytes(chunk), isKey: chunk.type === 'key', time: chunk.timestamp });
  });
  const frameTicks = VIDEO_TIMESCALE / LIMITS.fps;
  let count;
  try {
    let audioTrack = null;
    onProgress('audio', 0);
    if (audio) audioTrack = await encodeAac(audio, signal);
    onProgress('video', 0);
    count = await forEachFrame({ video, view, start, duration, fps: LIMITS.fps, signal }, async (canvas, i, total) => {
      state.check();
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / LIMITS.fps), duration: Math.round(1e6 / LIMITS.fps) });
      state.encoder.encode(frame, { keyFrame: i % (LIMITS.fps * 2) === 0 });
      frame.close();
      const since = Date.now();
      while (state.encoder.encodeQueueSize > 4) {
        state.check();
        if (Date.now() - since > 20000) throw new AppError('INTERRUPTED');
        await new Promise((r) => setTimeout(r, 5));
      }
      onProgress('video', (i + 1) / total);
    });
    await state.finish();
    if (frames.length !== count || !avcC) throw new AppError('ENCODE_FAILED', `Cuadros ${frames.length}/${count}`);
    const videoTrack = {
      width: LIMITS.size, height: LIMITS.size, avcC,
      samples: frames.map((f) => ({ data: f.data, isKey: f.isKey, duration: frameTicks })),
    };
    if (audioTrack) audioTrack.priming = await measureAacDelay(videoTrack, signal);
    return muxMp4({ video: videoTrack, audio: audioTrack, duration: count / LIMITS.fps });
  } finally { state.close(); }
}

const canvasToWebp = (canvas, quality) => new Promise((resolve, reject) => {
  canvas.toBlob(async (blob) => {
    if (blob?.type !== 'image/webp') return reject(new AppError('BROWSER_UNSUPPORTED', 'Sin codificador WebP'));
    resolve(new Uint8Array(await blob.arrayBuffer()));
  }, 'image/webp', quality);
});

/** WebP animado ≤ 500 KB: baja calidad y fluidez hasta que cabe. */
export async function encodeWebp({ video, view, start, duration, signal, onProgress }) {
  const ladder = [[15, 0.75], [12, 0.6], [10, 0.45], [8, 0.3], [8, 0.12], [5, 0.05]];
  for (let step = 0; step < ladder.length; step++) {
    const [fps, quality] = ladder[step];
    const frames = [];
    let bytes = 0;
    try {
      await forEachFrame({ video, view, start, duration, fps, signal }, async (canvas, i, total) => {
        const data = await canvasToWebp(canvas, quality);
        bytes += data.length;
        if (bytes > LIMITS.webpMaxBytes + total * 32) throw new RangeError('too-big');
        frames.push({ data, duration: Math.round(((i + 1) * 1000) / fps) - Math.round((i * 1000) / fps) });
        onProgress((step + (i + 1) / total) / ladder.length);
      });
    } catch (e) {
      if (e.message === 'too-big') continue;
      throw e;
    }
    const file = muxAnimatedWebp(frames, LIMITS.size, LIMITS.size);
    if (file.length <= LIMITS.webpMaxBytes) return file;
  }
  throw new AppError('ENCODE_FAILED', 'La animación no cabe en 500 KB; usa un recorte más corto');
}

/** Pista de sonido suelta en Ogg Opus mono. */
export async function encodeOgg(samples, signal) {
  const padded = new Float32Array(samples.length + 960);
  padded.set(samples);
  const { packets, description } = await encodeAudioPackets(opusConfig, padded, signal);
  const preSkip = description?.length >= 19 ? description[10] | (description[11] << 8) : 312;
  return muxOggOpus({
    channels: 1, preSkip, totalSamples: samples.length,
    packets: packets.map((p) => ({ data: p.data, samples: Math.round(((p.duration || 20000) * 48000) / 1e6) })),
  });
}
