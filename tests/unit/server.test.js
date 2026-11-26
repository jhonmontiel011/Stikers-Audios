import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../../server/server.js';
import { validateMp4 } from '../../public/js/media/validate.js';
import { ff, ffprobe, makeFixture, eventTimes } from '../helpers.js';

const dir = mkdtempSync(path.join(tmpdir(), 'ss-srv-'));
const p = (n) => path.join(dir, n);
const temps = () => readdirSync(tmpdir()).filter((n) => n.startsWith('stickersonoro-'));
let server; let base; let before;

test.before(async () => {
  before = temps().length;
  ({ server } = await createApp());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });

const post = (url, body, headers = { 'X-Consent': 'yes' }) => fetch(base + url, { method: 'POST', body, headers });
const save = async (res, name) => { const b = Buffer.from(await res.arrayBuffer()); writeFileSync(p(name), b); return b; };

for (const [name, codec] of [['in.mp4', []], ['in.mov', []], ['in.webm', ['-c:v', 'libvpx-vp9', '-c:a', 'libopus']], ['in.avi', ['-c:v', 'mpeg4', '-c:a', 'libmp3lame']]]) {
  test(`convierte ${name} y mantiene la sincronía`, async () => {
    const file = makeFixture(dir, name, { codec });
    const res = await post('/api/convert?start=1&duration=4', readFileSync(file));
    assert.equal(res.status, 200);
    const out = await save(res, 'out.mp4');
    const report = validateMp4(out, { expectAudio: true });
    assert.ok(report.passed, JSON.stringify(report.checks));
    const { flash, beep } = eventTimes(p('out.mp4'));
    assert.ok(Math.abs(flash - 1) <= 0.04 && Math.abs(beep - 1) <= 0.04, `destello ${flash} pitido ${beep}`);
  });
}
test('todos los encuadres y fondos producen 512×512', async () => {
  const body = readFileSync(makeFixture(dir, 'f.mp4'));
  for (const q of ['fit=cover&zoom=2.37&panX=0.8&panY=-1', 'fit=contain&background=blur', 'fit=contain&zoom=0.5&panX=-1&background=white', 'fit=cover&zoom=0.5']) {
    const res = await post(`/api/convert?duration=1&${q}`, body);
    assert.equal(res.status, 200, q);
    await save(res, 'v.mp4');
    const v = ffprobe(p('v.mp4')).streams[0];
    assert.deepEqual([v.width, v.height], [512, 512], q);
  }
});
test('video girado (vertical de teléfono)', async () => {
  const flat = makeFixture(dir, 'flat.mp4');
  ff('-display_rotation', '90', '-i', flat, '-c', 'copy', p('rot.mp4'));
  const res = await post('/api/convert?duration=1&fit=contain', readFileSync(p('rot.mp4')));
  assert.equal(res.status, 200);
});
test('audio aparte, volumen y silencio', async () => {
  const video = readFileSync(makeFixture(dir, 'mute.mp4', { audio: false }));
  ff('-f', 'lavfi', '-i', 'sine=f=500:r=44100:d=1', p('x.mp3'));
  const joined = Buffer.concat([video, readFileSync(p('x.mp3'))]);
  const res = await post(`/api/convert?duration=3&audio=file&volume=0.5&videoBytes=${video.length}`, joined);
  assert.equal(res.status, 200);
  assert.ok(validateMp4(await save(res, 'a.mp4'), { expectAudio: true }).passed);
  const silent = await post('/api/convert?duration=2&audio=none', video);
  assert.ok(validateMp4(await save(silent, 's.mp4'), { expectAudio: false }).passed);
  const missing = await post('/api/convert?duration=2', video);
  assert.equal((await missing.json()).code, 'NO_AUDIO');
});
test('vista previa de formatos no admitidos por el navegador', async () => {
  const res = await post('/api/preview', readFileSync(makeFixture(dir, 'p.avi', { codec: ['-c:v', 'mpeg4'] })));
  assert.equal(res.status, 200);
  await save(res, 'prev.mp4');
  assert.equal(ffprobe(p('prev.mp4')).streams[0].codec_name, 'h264');
});
test('rechaza corruptos, listas de reproducción y parámetros peligrosos', async () => {
  const status = async (url, body, headers) => (await post(url, body, headers)).status;
  assert.equal(await status('/api/convert', Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n')), 415);
  assert.equal(await status('/api/convert', Buffer.concat([Buffer.from('\0\0\0\x18ftypisom'), Buffer.alloc(500, 7)])), 422);
  assert.equal(await status('/api/convert?duration=60', Buffer.from('x')), 400);
  assert.equal(await status('/api/convert?volume=1;rm', Buffer.from('x')), 400);
  assert.equal(await status('/api/convert', Buffer.alloc(0)), 400);
  assert.equal(await status('/api/convert', Buffer.from('x'), {}), 403);
});
test('rechaza cuerpos declarados demasiado grandes', async () => {
  const status = await new Promise((resolve) => {
    const req = http.request(`${base}/api/convert`, { method: 'POST', headers: { 'X-Consent': 'yes', 'Content-Length': 9e9 } }, (r) => { resolve(r.statusCode); req.destroy(); });
    req.on('error', () => {});
    req.flushHeaders();
  });
  assert.equal(status, 413);
});
test('estáticos: cabeceras de seguridad y sin salir de la carpeta', async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  for (const url of ['/..%2fpackage.json', '/%2e%2e/server/server.js', '/js/%00', '/%']) {
    const res = await fetch(base + url);
    assert.ok([400, 404].includes(res.status), `${url} ${res.status}`);
  }
});
test('no quedan archivos temporales', async () => {
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(temps().length, before);
});
