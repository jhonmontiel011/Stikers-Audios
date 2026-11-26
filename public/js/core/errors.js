const MESSAGES = {
  FILE_EMPTY: ['El archivo está vacío.', 'Elige otro video.'],
  FILE_TOO_BIG: ['El video es demasiado grande.', 'El máximo es 250 MB. Recórtalo o comprímelo antes de subirlo.'],
  VIDEO_TOO_LONG: ['El video es demasiado largo.', 'El máximo es 10 minutos. Recorta primero la parte que quieres usar.'],
  VIDEO_TOO_SHORT: ['El video es demasiado corto.', 'Necesita durar al menos medio segundo.'],
  NOT_VIDEO: ['Ese archivo no parece un video.', 'Usa un archivo MP4, MOV o WebM.'],
  UNSUPPORTED_FORMAT: ['Tu navegador no puede abrir este video.', 'El formato no es compatible o el archivo está dañado. Prueba con un MP4.'],
  CORRUPT_FILE: ['No se pudo leer el video.', 'El archivo parece dañado o incompleto.'],
  FILE_UNREADABLE: ['No se pudo acceder al archivo.', 'Vuelve a seleccionarlo. Si está en la nube, descárgalo primero al dispositivo.'],
  NO_AUDIO: ['Este video no tiene audio.', 'Elige "Otro audio" y sube un archivo de sonido, o continúa en silencio.'],
  AUDIO_UNSUPPORTED: ['No se pudo leer el audio.', 'El códec de audio no es compatible. Usa otro archivo de audio o continúa en silencio.'],
  BROWSER_UNSUPPORTED: ['Este navegador no puede crear el archivo.', 'Actualízalo o usa Chrome o Edge (Android, Windows, macOS) o Safari reciente (iPhone).'],
  OUT_OF_MEMORY: ['El dispositivo se quedó sin memoria.', 'Cierra otras aplicaciones o usa un video más pequeño.'],
  ENCODE_FAILED: ['Falló la conversión.', 'Vuelve a intentarlo. Si se repite, prueba con otro video.'],
  SERVER_FAILED: ['El servidor no pudo convertir el video.', 'Comprueba el archivo y vuelve a intentarlo.'],
  SERVER_BUSY: ['El servidor está ocupado.', 'Espera unos segundos y vuelve a intentarlo.'],
  NETWORK: ['No se pudo contactar con el servidor.', 'Revisa tu conexión.'],
  INTERRUPTED: ['El procesamiento se interrumpió.', 'Mantén esta pestaña abierta y la pantalla encendida, y vuelve a intentarlo.'],
  CANCELLED: ['Proceso cancelado.', 'Puedes ajustar el video y volver a crearlo.'],
  VALIDATION_FAILED: ['El archivo generado no superó las comprobaciones.', 'No se permite exportarlo. Vuelve a intentarlo.'],
  DOWNLOAD_FAILED: ['No se pudo descargar el archivo.', 'Mantén pulsada la vista previa para guardarlo, o prueba otro navegador.'],
  UNKNOWN: ['Ocurrió un error inesperado.', 'Vuelve a intentarlo.'],
};

export class AppError extends Error {
  constructor(code, detail = '') {
    const known = MESSAGES[code] ? code : 'UNKNOWN';
    super(MESSAGES[known][0]);
    this.name = 'AppError';
    this.code = known;
    this.hint = MESSAGES[known][1];
    this.detail = String(detail);
  }
}

export function toAppError(err, fallback = 'UNKNOWN') {
  if (err instanceof AppError) return err;
  const text = `${err?.name} ${err?.message}`;
  if (err?.name === 'AbortError') return new AppError('CANCELLED', text);
  if (err?.name === 'RangeError' || /memory|allocation|QuotaExceeded/i.test(text)) return new AppError('OUT_OF_MEMORY', text);
  if (err?.name === 'NotReadableError') return new AppError('FILE_UNREADABLE', text);
  return new AppError(fallback, text);
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw new AppError('CANCELLED');
}
