/** Encuadre compartido por la vista previa, el codificador local y el servidor. */
import { LIMITS } from '../config.js';

export const DEFAULT_VIEW = Object.freeze({ fit: 'cover', zoom: 1, panX: 0, panY: 0, background: 'black' });
export const ZOOM = Object.freeze({ min: 0.5, max: 4 });

const clamp = (v, a, b) => Math.min(b, Math.max(a, Number.isFinite(v) ? v : a));

export function normalizeView(view = {}) {
  return {
    fit: view.fit === 'contain' ? 'contain' : 'cover',
    zoom: clamp(view.zoom ?? 1, ZOOM.min, ZOOM.max),
    panX: clamp(view.panX ?? 0, -1, 1),
    panY: clamp(view.panY ?? 0, -1, 1),
    background: ['black', 'white', 'blur'].includes(view.background) ? view.background : 'black',
  };
}

/**
 * Devuelve el rectángulo completo del video sobre el lienzo (full) y la parte
 * visible expresada en coordenadas de origen (src) y destino (dst).
 */
export function computeLayout(sw, sh, view, size = LIMITS.size) {
  const v = normalizeView(view);
  const base = v.fit === 'cover' ? Math.max(size / sw, size / sh) : Math.min(size / sw, size / sh);
  const scale = base * v.zoom;
  const w = sw * scale;
  const h = sh * scale;
  const x = (size - w) / 2 + (v.panX * Math.abs(size - w)) / 2;
  const y = (size - h) / 2 + (v.panY * Math.abs(size - h)) / 2;
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const dst = { x: left, y: top, w: Math.min(size, x + w) - left, h: Math.min(size, y + h) - top };
  const src = { x: (dst.x - x) / scale, y: (dst.y - y) / scale, w: dst.w / scale, h: dst.h / scale };
  return { full: { x, y, w, h }, src, dst };
}

/** Dibuja un cuadro del video en un contexto 2D cuadrado. */
export function drawFrame(ctx, source, sw, sh, view, size = LIMITS.size) {
  const v = normalizeView(view);
  const { src, dst } = computeLayout(sw, sh, v, size);
  ctx.save();
  ctx.fillStyle = v.background === 'white' ? '#fff' : '#000';
  ctx.fillRect(0, 0, size, size);
  if (v.background === 'blur') drawBlurredBackground(ctx, source, sw, sh, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, src.x, src.y, src.w, src.h, dst.x, dst.y, dst.w, dst.h);
  ctx.restore();
}

// Desenfoque por reducción y ampliación: funciona también donde ctx.filter no existe (Safari).
let blurCanvas;
function drawBlurredBackground(ctx, source, sw, sh, size) {
  const small = 24;
  blurCanvas ??= Object.assign(document.createElement('canvas'), { width: small, height: small });
  const side = Math.min(sw, sh);
  blurCanvas.getContext('2d').drawImage(source, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, small, small);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(blurCanvas, 0, 0, size, size);
  ctx.fillStyle = 'rgba(0,0,0,.25)';
  ctx.fillRect(0, 0, size, size);
}
