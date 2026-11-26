/** Reglas del recorte: siempre dentro del video y entre la duración mínima y máxima. */
import { LIMITS } from '../config.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const maxClip = (total) => Math.min(LIMITS.maxDuration, total);

export function moveStart(sel, start, total) {
  const end = sel.start + sel.duration;
  const s = clamp(start, 0, end - LIMITS.minDuration);
  const duration = Math.min(end - s, maxClip(total)); // al superar el máximo, el final acompaña
  return { start: s, duration };
}

export function moveEnd(sel, end, total) {
  const e = clamp(end, sel.start + LIMITS.minDuration, total);
  const duration = Math.min(e - sel.start, maxClip(total));
  return { start: e - duration, duration };
}

export function moveWindow(sel, start, total) {
  return { start: clamp(start, 0, Math.max(0, total - sel.duration)), duration: sel.duration };
}

export function setDuration(sel, duration, total) {
  const d = clamp(duration, LIMITS.minDuration, maxClip(total));
  return moveWindow({ start: sel.start, duration: d }, sel.start, total);
}
