/**
 * Límites en un solo lugar.
 * OFICIAL  = documentado por WhatsApp (repositorio github.com/WhatsApp/stickers).
 * REPORTADO = observado por prensa/terceros en la beta de stickers con sonido (nov. 2026).
 * PROPIO   = decisión de esta aplicación.
 */
export const LIMITS = Object.freeze({
  size: 512,                       // OFICIAL (stickers). PROPIO para el video.
  minDuration: 0.5,                // PROPIO
  maxDuration: 5,                  // REPORTADO: hasta 5 s de audio original de un video
  fps: 30,                         // PROPIO
  videoBitrate: 1_200_000,         // PROPIO
  audioBitrate: 96_000,            // PROPIO
  sampleRate: 48_000,              // PROPIO
  mp4MaxBytes: 16 * 1024 * 1024,   // límite de video de la plataforma WhatsApp (conservador)
  webpMaxBytes: 500 * 1024,        // OFICIAL: sticker animado
  webpMaxDuration: 10,             // OFICIAL
  webpMinFrameMs: 8,               // OFICIAL
  maxInputBytes: 250 * 1024 * 1024,// PROPIO: evita agotar la memoria del teléfono
  maxInputDuration: 10 * 60,       // PROPIO
  maxAudioFileBytes: 30 * 1024 * 1024,
});
