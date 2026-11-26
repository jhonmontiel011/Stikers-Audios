# Pruebas realizadas (26/11/2026)

Entorno: Linux, Node 22, FFmpeg 6.1.1, Google Chrome / Chromium mediante Playwright.

## Unitarias y de servidor: `npm test` (24 pruebas, todas correctas)
- Encuadre, reglas de recorte, validación de archivos, errores, volumen, compartir y detección de plataforma.
- MP4 propio decodificado por FFmpeg; el validador rechaza archivos truncados, de otro tamaño, largos o sin audio.
- WebP animado leído por Pillow; Ogg Opus decodificado por FFmpeg y daño detectado por CRC.
- Conversión real de MP4, MOV, WebM y AVI con sincronía imagen/sonido de ±40 ms.
- Encuadres, fondos, video girado, audio aparte, silencio, video sin audio y vista previa de AVI.
- Rechazo de corruptos, listas de reproducción, parámetros inválidos, cuerpos grandes y rutas fuera de la carpeta.
- Sin archivos temporales al terminar.

## Navegador: `npm run test:e2e` (22 escenarios, todos correctos)
- Flujo completo desde MP4 y WebM: destello a 1,000 s y pitido a 0,999 s en el archivo final.
- Silencio con codificación H.264 real del navegador; WebP y Ogg Opus.
- Video sin audio y audio añadido; servidor con consentimiento aceptado y rechazado; AVI.
- Navegador incompatible; archivo corrupto, texto, vacío y corto; cancelar, reintentar, eliminar.
- Duración ajustada con teclado; arrastrar y soltar; Web Share (simulada) y su ausencia.
- Anchos de 320 px, perfiles iPhone 13 y Pixel 7 y 1440 px, claro y oscuro: sin desborde horizontal,
  botones de al menos 44 px y arrastre táctil del recorte.

**Aviso:** Chrome en Linux no codifica AAC. En los escenarios locales con audio se sustituyó solo el
codificador AAC por uno de prueba basado en FFmpeg; el resto del código es el real.

## No probado (hazlo antes de publicar)
- [ ] Crear el sticker en WhatsApp para Android con una cuenta que tenga la función.
- [ ] Lo mismo en iPhone, incluyendo «Guardar video» desde el menú de compartir.
- [ ] Safari real en iPhone y macOS (los perfiles móviles se emularon con Chromium).
- [ ] Codificador AAC nativo en Chrome/Edge de Windows, macOS y Android.
- [ ] Firefox.
- [ ] Menú de compartir real del sistema.
- [ ] Videos grandes en teléfonos con poca memoria; interrupción por llamada o pantalla apagada.

No se simularon de forma automática: falta de memoria, fallo de descarga ni fallo interno del codificador.
