/** Cliente del servidor opcional de conversión (solo se usa con permiso del usuario). */
import { AppError } from '../core/errors.js';

export async function serverAvailable() {
  try {
    const res = await fetch('api/health', { cache: 'no-store', signal: AbortSignal.timeout?.(4000) });
    return res.ok && (await res.json()).convert === true;
  } catch { return false; }
}

async function post(url, body, signal) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', body, signal, headers: { 'Content-Type': 'application/octet-stream', 'X-Consent': 'yes' } });
  } catch (e) {
    throw new AppError(signal?.aborted ? 'CANCELLED' : 'NETWORK', e.message);
  }
  if (!res.ok) {
    const info = await res.json().catch(() => ({}));
    const code = { 413: 'FILE_TOO_BIG', 429: 'SERVER_BUSY', 503: 'SERVER_BUSY' }[res.status] ?? info.code ?? 'SERVER_FAILED';
    throw new AppError(code, info.error);
  }
  try { return new Uint8Array(await res.arrayBuffer()); } catch (e) {
    throw new AppError(signal?.aborted ? 'CANCELLED' : 'NETWORK', e.message);
  }
}

/** Convierte un formato que el navegador no abre en un MP4 editable. */
export const requestPreview = (file, signal) => post('api/preview', file, signal);

export function requestConversion({ video, audioFile, params, signal }) {
  const query = new URLSearchParams({ ...params, videoBytes: video.size });
  return post(`api/convert?${query}`, audioFile ? new Blob([video, audioFile]) : video, signal);
}
