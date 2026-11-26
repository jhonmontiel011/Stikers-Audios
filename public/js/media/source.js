/** Lectura de los archivos del usuario: video, miniaturas y audio. */
import { LIMITS } from '../config.js';
import { AppError, toAppError, throwIfAborted } from '../core/errors.js';
import { boxes } from './mp4-parser.js';
import { str } from './bytes.js';

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|3gp|ogv|mpg|mpeg|wmv|flv|ts)$/i;

export function checkVideoFile(file) {
  if (!file.size) throw new AppError('FILE_EMPTY');
  if (!file.type.startsWith('video/') && !VIDEO_EXT.test(file.name)) throw new AppError('NOT_VIDEO');
  if (file.size > LIMITS.maxInputBytes) throw new AppError('FILE_TOO_BIG');
}

export function waitFor(target, event, { timeout = 15000, signal, code = 'CORRUPT_FILE' } = {}) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      target.removeEventListener(event, ok);
      target.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
      fn(value);
    };
    const ok = () => done(resolve);
    const fail = () => done(reject, new AppError(target.error?.code === 4 ? 'UNSUPPORTED_FORMAT' : code, target.error?.message));
    const abort = () => done(reject, new AppError('CANCELLED'));
    const timer = setTimeout(() => done(reject, new AppError(code, `Sin respuesta (${event})`)), timeout);
    target.addEventListener(event, ok);
    target.addEventListener('error', fail);
    signal?.addEventListener('abort', abort);
  });
}

export async function seek(video, time, options) {
  const target = Math.min(Math.max(0, time), Math.max(0, video.duration - 0.001));
  if (Math.abs(video.currentTime - target) < 1e-4 && video.readyState >= 2) return;
  const seeked = waitFor(video, 'seeked', options);
  video.currentTime = target;
  await seeked;
}

export async function openVideo(video, url) {
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const loaded = waitFor(video, 'loadedmetadata', { code: 'UNSUPPORTED_FORMAT' });
  video.src = url;
  video.load();
  await loaded;
  // Algunos WebM grabados en el navegador no declaran duración hasta saltar al final.
  if (video.duration === Infinity) {
    const changed = waitFor(video, 'durationchange');
    video.currentTime = 1e9;
    await changed;
    video.currentTime = 0;
  }
  if (!video.videoWidth || !video.videoHeight) throw new AppError('UNSUPPORTED_FORMAT', 'Sin imagen decodificable');
  if (!Number.isFinite(video.duration)) throw new AppError('CORRUPT_FILE', 'Duración desconocida');
  if (video.duration < LIMITS.minDuration) throw new AppError('VIDEO_TOO_SHORT');
  if (video.duration > LIMITS.maxInputDuration) throw new AppError('VIDEO_TOO_LONG');
  // iOS no decodifica el primer cuadro hasta que se salta a una posición.
  await seek(video, 0.001);
}

export async function makeThumbnails(url, count, onThumb, signal) {
  const video = document.createElement('video');
  try {
    await openVideo(video, url);
    for (let i = 0; i < count; i++) {
      throwIfAborted(signal);
      await seek(video, ((i + 0.5) / count) * video.duration, { signal });
      const canvas = Object.assign(document.createElement('canvas'), { width: 96, height: 96 });
      const side = Math.min(video.videoWidth, video.videoHeight);
      canvas.getContext('2d').drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, 96, 96);
      onThumb(i, canvas);
    }
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

/** true / false si se puede saber mirando el contenedor; null si no se sabe. */
export function containerHasAudio(data) {
  try {
    if (data.length > 12 && str(data, 4, 4) === 'ftyp') {
      for (const top of boxes(data)) {
        if (top.type !== 'moov') continue;
        for (const trak of boxes(data, top.body, top.end)) {
          if (trak.type !== 'trak') continue;
          for (const mdia of boxes(data, trak.body, trak.end)) {
            if (mdia.type !== 'mdia') continue;
            for (const h of boxes(data, mdia.body, mdia.end)) {
              if (h.type === 'hdlr' && str(data, h.body + 8, 4) === 'soun') return true;
            }
          }
        }
        return false;
      }
    }
    if (data[0] === 0x1a && data[1] === 0x45) { // WebM/MKV: identificadores de códec en la cabecera
      const head = new TextDecoder('latin1').decode(data.subarray(0, 1 << 20));
      if (/A_(OPUS|VORBIS|AAC|MPEG|PCM|AC3|FLAC)/.test(head)) return true;
      if (/V_(VP8|VP9|AV1|MPEG)/.test(head)) return false;
    }
  } catch { /* contenedor dañado: no se puede saber */ }
  return null;
}

let sharedContext;
export function audioContext() {
  const Ctor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Ctor) throw new AppError('BROWSER_UNSUPPORTED', 'Sin Web Audio');
  sharedContext ??= new Ctor();
  return sharedContext;
}

/** Decodifica la pista de audio de un video o de un archivo de sonido. */
export async function decodeAudio(file) {
  let bytes;
  try { bytes = await file.arrayBuffer(); } catch (e) { throw toAppError(e, 'FILE_UNREADABLE'); }
  const hasAudio = containerHasAudio(new Uint8Array(bytes));
  if (hasAudio === false) throw new AppError('NO_AUDIO');
  try {
    // Forma con callbacks: compatible con Safari antiguo. Nota: transfiere el ArrayBuffer.
    const ctx = audioContext();
    const buffer = await new Promise((res, rej) => ctx.decodeAudioData(bytes, res, rej)?.catch?.(rej));
    if (!buffer.length) throw new AppError('NO_AUDIO');
    return buffer;
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (e?.name === 'RangeError') throw toAppError(e);
    throw new AppError('AUDIO_UNSUPPORTED', e?.message);
  }
}

export function gainAndClamp(samples, gain) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * gain));
    samples[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  return peak;
}

/** Extrae [start, start+duration] como mono 48 kHz con el volumen aplicado. */
export async function renderSegment(buffer, start, duration, volume) {
  const rate = LIMITS.sampleRate;
  const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
  const ctx = new Offline(1, Math.round(duration * rate), rate);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  if (start < buffer.duration) node.start(0, Math.max(0, start), duration);
  const rendered = await ctx.startRendering();
  const samples = rendered.getChannelData(0).slice();
  const peak = gainAndClamp(samples, volume);
  return { samples, peak };
}
