/** Invocación segura de FFmpeg / ffprobe. */
import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { computeLayout, normalizeView } from '../public/js/core/geometry.js';
import { LIMITS } from '../public/js/config.js';

export class ConvertError extends Error {
  constructor(code, message, status = 422) { super(message); this.code = code; this.status = status; }
}

export function run(command, args, { timeout = 90_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, timeout, killSignal: 'SIGKILL' });
    const out = [];
    let err = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString());
      else reject(new ConvertError('SERVER_FAILED', err || 'FFmpeg se detuvo (tiempo agotado o memoria)'));
    });
  });
}

export async function ffmpegAvailable() {
  try {
    const encoders = await run('ffmpeg', ['-hide_banner', '-encoders']);
    await run('ffprobe', ['-version']);
    return encoders.includes('libx264');
  } catch { return false; }
}

/**
 * Solo contenedores binarios conocidos. Evita que FFmpeg interprete listas de
 * reproducción u otros formatos de texto capaces de leer archivos del servidor.
 */
export async function sniff(file) {
  const handle = await open(file);
  try {
    const b = Buffer.alloc(189);
    await handle.read(b, 0, 189, 0);
    const s = (o, n) => b.toString('latin1', o, o + n);
    if (['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(s(4, 4))) return 'mov';
    if (b.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
    if (s(0, 4) === 'RIFF' && s(8, 4) === 'AVI ') return 'avi';
    if (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE') return 'wav';
    if (s(0, 4) === 'OggS') return 'ogg';
    if (s(0, 3) === 'FLV') return 'flv';
    if (s(0, 4) === 'fLaC') return 'flac';
    if (s(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return 'mp3';
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'aac';
    if (b.readUInt32BE(0) === 0x000001ba) return 'mpeg';
    if (b.readUInt32BE(0) === 0x3026b275) return 'asf';
    if (b[0] === 0x47 && b[188] === 0x47) return 'mpegts';
    return null;
  } finally { await handle.close(); }
}

const input = (format, file) => ['-protocol_whitelist', 'file', '-f', format, '-i', file];

export async function probe(file) {
  const format = await sniff(file);
  if (!format) throw new ConvertError('UNSUPPORTED_FORMAT', 'Formato no reconocido', 415);
  let data;
  try {
    data = JSON.parse(await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', ...input(format, file)], { timeout: 20_000 }));
  } catch { throw new ConvertError('CORRUPT_FILE', 'No se pudo analizar el archivo'); }
  const video = data.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = data.streams.find((s) => s.codec_type === 'audio');
  let width = 0;
  let height = 0;
  if (video) {
    const [n, d] = (video.sample_aspect_ratio ?? '1:1').split(':').map(Number);
    width = Math.round(video.width * (n > 0 && d > 0 ? n / d : 1));
    height = video.height;
    const rotation = Number(video.side_data_list?.find((x) => x.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0);
    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  }
  return { format, video, audio, width, height, duration: Number(data.format.duration) || 0 };
}

export function parseParams(query) {
  const num = (key, min, max, fallback) => {
    const raw = query.get(key);
    const v = raw === null ? fallback : Number(raw);
    if (!Number.isFinite(v) || v < min || v > max) throw new ConvertError('SERVER_FAILED', `Parámetro inválido: ${key}`, 400);
    return v;
  };
  const audio = query.get('audio') ?? 'original';
  if (!['original', 'file', 'none'].includes(audio)) throw new ConvertError('SERVER_FAILED', 'Parámetro inválido: audio', 400);
  return {
    start: num('start', 0, 36000, 0),
    duration: num('duration', LIMITS.minDuration, LIMITS.maxDuration, LIMITS.maxDuration),
    volume: num('volume', 0, 2, 1),
    audioStart: num('audioStart', 0, 36000, 0),
    audio,
    view: normalizeView({
      fit: query.get('fit'), background: query.get('background'),
      zoom: num('zoom', 0.5, 4, 1), panX: num('panX', -1, 1, 0), panY: num('panY', -1, 1, 0),
    }),
  };
}

export function videoFilter(width, height, view) {
  const size = LIMITS.size;
  const { src, dst } = computeLayout(width, height, view);
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const w = Math.min(width, even(src.w));
  const h = Math.min(height, even(src.h));
  const x = Math.max(0, Math.min(width - w, Math.round(src.x)));
  const y = Math.max(0, Math.min(height - h, Math.round(src.y)));
  const fg = `scale=${width}:${height},setsar=1,format=rgba,crop=${w}:${h}:${x}:${y},scale=${even(dst.w)}:${even(dst.h)}:flags=lanczos`;
  const bg = view.background === 'blur'
    ? `scale=${width}:${height},crop='min(iw,ih)':'min(iw,ih)',scale=24:24,scale=${size}:${size}:flags=bicubic,drawbox=c=black@0.25:t=fill,setsar=1`
    : `scale=${size}:${size},drawbox=c=${view.background}:t=fill:replace=1,setsar=1`;
  return `[0:v:0]fps=${LIMITS.fps},split[a][b];[a]${bg}[bg];[b]${fg}[fg];` +
    `[bg][fg]overlay=${Math.round(dst.x)}:${Math.round(dst.y)}:format=rgb,format=yuv420p[v]`;
}

export async function convert({ videoPath, audioPath, outPath, params, signal }) {
  const source = await probe(videoPath);
  if (!source.video) throw new ConvertError('NOT_VIDEO', 'El archivo no tiene imagen');
  if (source.duration && params.start >= source.duration) throw new ConvertError('SERVER_FAILED', 'El inicio supera la duración', 400);
  let duration = source.duration ? Math.min(params.duration, source.duration - params.start) : params.duration;
  duration = Math.floor(duration * LIMITS.fps + 0.01) / LIMITS.fps;
  if (duration < LIMITS.minDuration - 0.05) throw new ConvertError('VIDEO_TOO_SHORT', 'Recorte demasiado corto');
  const t = duration.toFixed(4);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(params.start), '-t', t, ...input(source.format, videoPath)];
  let audioMap = null;
  if (params.audio === 'original') {
    if (!source.audio) throw new ConvertError('NO_AUDIO', 'El video no tiene audio');
    audioMap = '0:a:0';
  } else if (params.audio === 'file') {
    const extra = audioPath ? await probe(audioPath) : null;
    if (!extra?.audio) throw new ConvertError('AUDIO_UNSUPPORTED', 'El archivo de audio no es válido');
    args.push('-ss', String(params.audioStart), '-t', t, ...input(extra.format, audioPath));
    audioMap = '1:a:0';
  }
  let filter = videoFilter(source.width, source.height, params.view);
  if (audioMap) filter += `;[${audioMap}]aresample=${LIMITS.sampleRate}:async=1:first_pts=0,volume=${params.volume},alimiter=limit=1:level=false,apad,atrim=0:${t}[a_out]`;
  args.push('-filter_complex', filter, '-map', '[v]');
  if (audioMap) args.push('-map', '[a_out]', '-c:a', 'aac', '-b:a', '96k', '-ac', '1');
  args.push('-t', t, '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.1', '-preset', 'veryfast',
    '-b:v', '1200k', '-maxrate', '1800k', '-bufsize', '2400k', '-g', '60', '-map_metadata', '-1',
    '-movflags', '+faststart', '-f', 'mp4', outPath);
  await run('ffmpeg', args, { signal });
}

export async function makePreview({ videoPath, outPath, signal }) {
  const source = await probe(videoPath);
  if (!source.video) throw new ConvertError('NOT_VIDEO', 'El archivo no tiene imagen');
  if (source.duration > LIMITS.maxInputDuration) throw new ConvertError('VIDEO_TOO_LONG', 'Video demasiado largo', 413);
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...input(source.format, videoPath),
    '-map', '0:v:0', '-map', '0:a:0?', '-t', String(LIMITS.maxInputDuration),
    '-vf', "scale=iw*sar:ih,scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-map_metadata', '-1', '-movflags', '+faststart', '-fs', String(LIMITS.maxInputBytes), '-f', 'mp4', outPath],
  { signal, timeout: 180_000 });
}
