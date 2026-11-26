/** Compartir (Web Share API) y descargar. */
import { AppError } from '../core/errors.js';

export const SHARE_UNAVAILABLE = 'Tu dispositivo no permite compartir directamente. Descarga el sticker y ábrelo desde WhatsApp.';

export function canShareFile(file, nav = globalThis.navigator) {
  try { return typeof nav?.share === 'function' && Boolean(nav.canShare?.({ files: [file] })); } catch { return false; }
}

/** @returns {Promise<'shared'|'cancelled'|'unsupported'|'failed'>} */
export async function shareFile(file, nav = globalThis.navigator) {
  if (!canShareFile(file, nav)) return 'unsupported';
  try {
    await nav.share({ files: [file] }); // sin texto: algunos sistemas descartan el archivo si lo hay
    return 'shared';
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    console.warn('Error al compartir', error);
    return 'failed';
  }
}

export function downloadFile(file) {
  try {
    const url = URL.createObjectURL(file);
    const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
    document.body.append(link);
    link.click();
    link.remove();
    // Se libera tarde para no cortar descargas lentas.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    throw new AppError('DOWNLOAD_FAILED', error.message);
  }
}

export function detectPlatform(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints) {
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && touchPoints > 1)) return 'ios';
  return 'desktop';
}

const IN_WHATSAPP = [
  'Abre un chat en WhatsApp y el panel de stickers.',
  'Toca «Crear sticker» y elige este video de la galería.',
  'Toca el botón de sonido, elige conservar el audio original, revisa y envía.',
];
export const PLATFORM_STEPS = {
  android: ['Descarga el archivo (queda en Descargas y suele aparecer en la galería).', ...IN_WHATSAPP],
  ios: ['Toca «Compartir en WhatsApp» y elige «Guardar video» para llevarlo a Fotos. Si usaste «Descargar», ábrelo en Archivos y compártelo hacia Fotos.', ...IN_WHATSAPP],
  desktop: [
    'Descarga el archivo.',
    'Pásalo al teléfono (cable, Google Drive, AirDrop o enviándotelo como documento) y guárdalo en la galería. Las fuentes sobre la función solo describen la creación en Android e iPhone.',
    ...IN_WHATSAPP,
  ],
};
