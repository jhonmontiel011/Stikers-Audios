import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, normalizeView } from '../../public/js/core/geometry.js';
import { moveStart, moveEnd, moveWindow, setDuration } from '../../public/js/core/trim.js';
import { toAppError } from '../../public/js/core/errors.js';
import { canShareFile, shareFile, detectPlatform } from '../../public/js/ui/export.js';
import { gainAndClamp, checkVideoFile, containerHasAudio } from '../../public/js/media/source.js';

test('encuadre: rellenar cubre el lienzo y respeta el desplazamiento', () => {
  const centered = computeLayout(1280, 720, { fit: 'cover' });
  assert.deepEqual(centered.dst, { x: 0, y: 0, w: 512, h: 512 });
  assert.ok(Math.abs(centered.src.x - 280) < 1e-6);
  assert.ok(computeLayout(1280, 720, { panX: 1 }).src.x < 1e-6);
  assert.ok(Math.abs(computeLayout(1280, 720, { panX: -1 }).src.x - 560) < 1e-6);
});
test('encuadre: completo deja bandas; los valores se acotan', () => {
  assert.deepEqual(computeLayout(1280, 720, { fit: 'contain' }).dst, { x: 0, y: 112, w: 512, h: 288 });
  assert.deepEqual(normalizeView({ zoom: 99, panX: -9, panY: NaN, background: 'x' }),
    { fit: 'cover', zoom: 4, panX: -1, panY: -1, background: 'black' });
});
test('recorte: siempre entre 0,5 y 5 s y dentro del video', () => {
  const sel = { start: 10, duration: 3 };
  assert.deepEqual(moveStart(sel, 2, 60), { start: 2, duration: 5 });
  assert.deepEqual(moveStart(sel, 99, 60), { start: 12.5, duration: 0.5 });
  assert.deepEqual(moveEnd(sel, 99, 60), { start: 55, duration: 5 });
  assert.deepEqual(moveEnd(sel, 0, 60), { start: 10, duration: 0.5 });
  assert.deepEqual(moveWindow(sel, 100, 60), { start: 57, duration: 3 });
  assert.deepEqual(setDuration({ start: 1.5, duration: 0.5 }, 5, 2), { start: 0, duration: 2 });
});
test('archivos: vacío, tipo incorrecto y demasiado grande', () => {
  const code = (f) => { try { checkVideoFile(f); return 'ok'; } catch (e) { return e.code; } };
  assert.equal(code({ size: 0, type: 'video/mp4', name: 'a.mp4' }), 'FILE_EMPTY');
  assert.equal(code({ size: 5, type: 'text/plain', name: 'a.txt' }), 'NOT_VIDEO');
  assert.equal(code({ size: 1e9, type: 'video/mp4', name: 'a.mp4' }), 'FILE_TOO_BIG');
  assert.equal(code({ size: 5, type: '', name: 'a.MOV' }), 'ok');
});
test('errores: memoria, cancelación y desconocidos', () => {
  assert.equal(toAppError(new RangeError('Array buffer allocation failed')).code, 'OUT_OF_MEMORY');
  assert.equal(toAppError({ name: 'AbortError' }).code, 'CANCELLED');
  assert.equal(toAppError(new Error('x'), 'ENCODE_FAILED').code, 'ENCODE_FAILED');
});
test('volumen: amplifica sin saturar y detecta silencio', () => {
  const s = Float32Array.of(0.8, -0.8);
  assert.equal(gainAndClamp(s, 2), 1);
  assert.deepEqual([...s], [1, -1]);
  assert.equal(gainAndClamp(Float32Array.of(0.5), 0), 0);
  assert.equal(containerHasAudio(Uint8Array.of(1, 2, 3)), null);
});
test('compartir: sin soporte, éxito, cancelación y fallo', async () => {
  const nav = (share) => ({ canShare: () => true, share });
  assert.equal(canShareFile({}, {}), false);
  assert.equal(await shareFile({}, {}), 'unsupported');
  assert.equal(await shareFile({}, nav(async () => {})), 'shared');
  assert.equal(await shareFile({}, nav(async () => { throw Object.assign(new Error(), { name: 'AbortError' }); })), 'cancelled');
  assert.equal(await shareFile({}, nav(async () => { throw new Error('no'); })), 'failed');
  assert.equal(detectPlatform('Mozilla (Linux; Android 15)', 5), 'android');
  assert.equal(detectPlatform('Mozilla (Macintosh)', 5), 'ios');
  assert.equal(detectPlatform('Mozilla (Windows NT 10.0)', 0), 'desktop');
});
