/** Comprobaciones sobre los bytes finales. Un fallo "error" bloquea la exportación. */
import { LIMITS } from '../config.js';
import { parseMp4 } from './mp4-parser.js';
import { parseWebp } from './webp.js';
import { parseOggOpus } from './ogg.js';

function report() {
  const checks = [];
  return {
    check: (label, ok, level = 'error') => checks.push({ label, ok: Boolean(ok), level }),
    result: (info = {}) => ({ checks, info, passed: checks.every((c) => c.ok || c.level !== 'error') }),
  };
}
const kb = (n) => `${Math.ceil(n / 1024)} KB`;

export function validateMp4(data, { expectAudio }) {
  const r = report();
  let mp4;
  try { mp4 = parseMp4(data); } catch (e) {
    r.check(`Estructura MP4 legible (${e.message})`, false);
    return r.result();
  }
  const video = mp4.tracks.filter((t) => t.handler === 'vide');
  const audio = mp4.tracks.filter((t) => t.handler === 'soun');
  const v = video[0];
  r.check('Contenedor MP4 con índice al principio', mp4.fastStart);
  r.check('Una sola pista de video H.264', video.length === 1 && v.codec === 'avc1');
  r.check(`Imagen de ${LIMITS.size} × ${LIMITS.size} px`, v?.width === LIMITS.size && v?.height === LIMITS.size);
  r.check(`Duración entre ${LIMITS.minDuration} y ${LIMITS.maxDuration} s (${mp4.duration.toFixed(2)} s)`,
    mp4.duration >= LIMITS.minDuration - 0.05 && mp4.duration <= LIMITS.maxDuration + 0.05);
  r.check(`Peso dentro del límite (${kb(data.length)})`, data.length <= LIMITS.mp4MaxBytes);
  r.check('Todos los datos presentes en el archivo', mp4.tracks.every((t) =>
    t.sampleCount > 0 && t.samplesMapped === t.sampleCount &&
    t.ranges.every(([a, b]) => mp4.mdat.some(([s, e]) => a >= s && b <= e))));
  if (expectAudio) {
    const a = audio[0];
    r.check('Pista de audio AAC', audio.length === 1 && a.codec === 'mp4a');
    // La pista AAC incluye relleno del codificador, por eso se admite un pequeño margen.
    r.check('Audio y video con la misma duración', a && Math.abs(a.duration - v.duration) <= 0.2);
  } else {
    r.check('Sin pista de audio, como elegiste', audio.length === 0);
    r.check('No lleva sonido: WhatsApp no tendrá audio original que conservar', false, 'warning');
  }
  return r.result({ duration: mp4.duration, width: v?.width, height: v?.height, hasAudio: audio.length > 0 });
}

export function validateWebp(data) {
  const r = report();
  let info;
  try { info = parseWebp(data); } catch (e) {
    r.check(`WebP legible (${e.message})`, false);
    return r.result();
  }
  r.check('WebP animado', info.animated && info.frameDurations.length > 1);
  r.check('512 × 512 px', info.width === 512 && info.height === 512);
  r.check(`Máximo 500 KB (${kb(data.length)})`, data.length <= LIMITS.webpMaxBytes);
  r.check('Cuadros de 8 ms o más', info.frameDurations.every((d) => d >= LIMITS.webpMinFrameMs));
  r.check('Animación de 10 s o menos', info.duration <= LIMITS.webpMaxDuration);
  return r.result(info);
}

export function validateOgg(data) {
  const r = report();
  try {
    const info = parseOggOpus(data);
    r.check('Ogg Opus íntegro', true);
    r.check('Audio mono', info.channels === 1);
    r.check('Duración dentro del límite', info.duration > 0 && info.duration <= LIMITS.maxDuration + 0.1);
    return r.result(info);
  } catch (e) {
    r.check(`Ogg Opus legible (${e.message})`, false);
    return r.result();
  }
}
