/**
 * Pruebas de extremo a extremo en Chrome real (requiere Playwright instalado y FFmpeg).
 * En Linux, Chrome no codifica AAC: la ruta local con audio usa un codificador de prueba
 * (FFmpeg) inyectado en la página; el resto del código es el real.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/server.js';
import { ff, ffprobe, makeFixture, eventTimes, adtsFrames } from '../helpers.js';
import { validateWebp, validateOgg } from '../../public/js/media/validate.js';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(out, { recursive: true });
const p = (n) => path.join(out, n);
const webm = ['-c:v', 'libvpx-vp9', '-c:a', 'libopus'];
const fixture = makeFixture(out, 'clip.mp4');
const fixtureWebm = makeFixture(out, 'clip.webm', { codec: webm });
const noAudio = makeFixture(out, 'mudo.webm', { audio: false, codec: webm });
const avi = makeFixture(out, 'viejo.avi', { codec: ['-c:v', 'mpeg4'] });
const short = makeFixture(out, 'corto.mp4', { seconds: 0.2 });
writeFileSync(p('roto.mp4'), Buffer.alloc(5000, 3));
writeFileSync(p('nota.txt'), 'hola');
ff('-f', 'lavfi', '-i', 'sine=f=600:d=3', p('tono.wav'));

const local = await createApp({ convertEnabled: false });
const full = await createApp();
const urls = [];
for (const app of [local, full]) {
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  urls.push(`http://127.0.0.1:${app.server.address().port}/`);
}
const [staticUrl, serverUrl] = urls;
const executablePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await playwright.chromium.launch({ executablePath });
const results = [];
const problems = [];

async function open(url, { shim = false, ...options } = {}) {
  const context = await browser.newContext({ acceptDownloads: true, locale: 'es-CO', ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) problems.push(m.text()); });
  if (shim) {
    await page.exposeFunction('testAac', (b64) => {
      writeFileSync(p('shim.pcm'), Buffer.from(b64, 'base64'));
      ff('-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', p('shim.pcm'), '-c:a', 'aac', '-b:a', '96k', p('shim.aac'));
      return adtsFrames(readFileSync(p('shim.aac'))).map((f) => Buffer.from(f).toString('base64'));
    });
    await page.addInitScript(() => {
      const Real = window.AudioEncoder;
      window.AudioEncoder = class {
        static async isConfigSupported(c) { return c.codec.startsWith('mp4a') ? { supported: true } : Real.isConfigSupported(c); }
        constructor(init) { this.init = init; this.state = 'unconfigured'; this.parts = []; }
        configure(c) { if (!c.codec.startsWith('mp4a')) { const r = new Real(this.init); r.configure(c); return Object.assign(this, { real: r }); } this.state = 'configured'; }
        encode(data) { if (this.real) return this.real.encode(data); const a = new Float32Array(data.numberOfFrames); data.copyTo(a, { planeIndex: 0 }); this.parts.push(a); }
        async flush() {
          if (this.real) return this.real.flush();
          const bytes = new Uint8Array(await new Blob(this.parts).arrayBuffer());
          let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
          for (const f of await window.testAac(btoa(s))) {
            const u = Uint8Array.from(atob(f), (c) => c.charCodeAt(0));
            this.init.output({ byteLength: u.length, duration: 21333, copyTo: (t) => t.set(u) }, {});
          }
        }
        close() { if (this.real) this.real.close(); this.state = 'closed'; }
      };
    });
  }
  await page.goto(url);
  return page;
}
const upload = (page, file) => page.setInputFiles('#video-input', file);
async function ready(page) {
  await page.waitForSelector('#view-editor:not([hidden])');
  await page.waitForFunction(() => !document.querySelector('#audio-status').textContent.includes('Leyendo'));
}
async function download(page, name, selector = '#download') {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  await d.saveAs(p(name));
  return p(name);
}
const noOverflow = async (page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'desbordamiento horizontal');
const errorTitle = async (page) => { await page.waitForSelector('#view-error:not([hidden])'); return page.textContent('#error-title'); };

async function check(name, fn) {
  try { await fn(); results.push(`OK    ${name}`); } catch (e) { results.push(`FALLO ${name}: ${e.message.split('\n')[0]}`); }
  for (const c of browser.contexts()) await c.close();
}

for (const [label, file] of [['MP4', fixture], ['WebM', fixtureWebm]]) {
  await check(`flujo local con audio desde ${label}, sincronía y descarga`, async () => {
    const page = await open(staticUrl, { shim: true });
    await upload(page, file);
    await ready(page);
    assert.match(await page.textContent('#file-meta'), /8\.0 s/);
    assert.equal(await page.textContent('#audio-status'), 'Audio original listo.');
    await page.click('#nudges [data-nudge="1"]');
    await page.click('#durations [data-duration="4"]');
    await page.click('#play');
    await page.waitForTimeout(1500);
    assert.notEqual(await page.textContent('#clock'), '0.0 s');
    await page.click('#create');
    await page.waitForSelector('#view-result:not([hidden])');
    assert.equal(await page.textContent('#r-duration'), '4.0 s');
    const file4 = await download(page, `local-${label}.mp4`);
    const info = ffprobe(file4);
    assert.deepEqual(info.streams.map((s) => s.codec_name), ['h264', 'aac']);
    assert.ok(Math.abs(Number(info.format.duration) - 4) < 0.05);
    const t = eventTimes(file4);
    results.push(`      (${label}: destello ${t.flash.toFixed(3)} s, pitido ${t.beep.toFixed(3)} s; esperado 1.000)`);
    assert.ok(Math.abs(t.flash - 1) <= 0.07 && Math.abs(t.beep - 1) <= 0.07);
    await page.click('#back');
    await page.waitForSelector('#view-editor:not([hidden])');
  });
}
await check('silencio: codificación 100 % real en el navegador, WebP y sin audio', async () => {
  const page = await open(staticUrl);
  await upload(page, fixture);
  await ready(page);
  await page.click('text=Silencio');
  await page.click('text=Video completo');
  await page.click('text=Difuminado');
  await page.click('#create');
  await page.waitForSelector('#view-result:not([hidden])');
  const info = ffprobe(await download(page, 'mudo-local.mp4'));
  assert.deepEqual(info.streams.map((s) => [s.codec_name, s.width, s.height]), [['h264', 512, 512]]);
  assert.match(await page.textContent('#r-status'), /No lleva sonido/);
  await page.click('text=Archivos avanzados');
  await page.click('#extras');
  await page.waitForSelector('#extras-list button');
  assert.ok(validateWebp(readFileSync(await download(page, 'extra.webp', '#extras-list >> text=WebP animado'))).passed);
});
await check('extras: audio Ogg Opus real del navegador', async () => {
  const page = await open(staticUrl, { shim: true });
  await upload(page, fixtureWebm);
  await ready(page);
  await page.click('#create');
  await page.waitForSelector('#view-result:not([hidden])');
  await page.click('text=Archivos avanzados');
  await page.click('#extras');
  await page.waitForSelector('#extras-list >> text=Audio Ogg');
  const ogg = await download(page, 'extra.ogg', 'text=Audio Ogg Opus (');
  const rep=validateOgg(readFileSync(ogg));assert.ok(rep.passed, JSON.stringify(rep));
  assert.ok(ff('-i', ogg, '-f', 's16le', '-').length > 400000);
});
await check('video sin audio: aviso, y se puede añadir otro audio', async () => {
  const page = await open(staticUrl, { shim: true });
  await upload(page, noAudio);
  await ready(page);
  assert.match(await page.textContent('#audio-status'), /no tiene audio/);
  await page.click('#create');
  await page.waitForSelector('#toast:not([hidden])');
  const chooser = page.waitForEvent('filechooser');
  await page.click('text=Otro audio');
  await (await chooser).setFiles(p('tono.wav'));
  await page.waitForFunction(() => document.querySelector('#audio-status').textContent.startsWith('Audio: tono.wav'));
  await page.click('#create');
  await page.waitForSelector('#view-result:not([hidden])');
  assert.ok(ff('-i', await download(page, 'otro.mp4'), '-vn', '-f', 's16le', '-').some((b) => b));
});
await check('sin AAC: pide permiso, convierte en el servidor y permite rechazar', async () => {
  const page = await open(serverUrl);
  await upload(page, fixture);
  await ready(page);
  await page.click('#create');
  await page.click('text=No enviar');
  await page.waitForSelector('#view-editor:not([hidden])');
  await page.click('#create');
  await page.click('text=Acepto, enviar');
  await page.waitForSelector('#view-result:not([hidden])');
  const t = eventTimes(await download(page, 'servidor.mp4'));
  assert.ok(Math.abs(t.flash - 2) <= 0.04 && Math.abs(t.beep - 2) <= 0.04);
});
await check('formato AVI: vista previa en servidor y creación', async () => {
  const page = await open(serverUrl);
  await upload(page, avi);
  assert.match(await errorTitle(page), /no puede abrir/);
  await page.click('text=Convertir en el servidor');
  await page.click('text=Acepto, enviar');
  await ready(page);
  await page.click('#create');
  await page.click('text=Acepto, enviar');
  await page.waitForSelector('#view-result:not([hidden])');
});
await check('navegador sin AAC y sin servidor: mensaje claro y reintento', async () => {
  const page = await open(staticUrl);
  await upload(page, fixture);
  await ready(page);
  await page.click('#create');
  assert.match(await errorTitle(page), /no puede crear/);
  await page.click('text=Volver al editor');
  await page.waitForSelector('#view-editor:not([hidden])');
});
await check('errores de archivo: corrupto, texto, vacío y demasiado corto', async () => {
  const page = await open(staticUrl);
  for (const [file, expected] of [[p('roto.mp4'), /no puede abrir|No se pudo leer/], [p('nota.txt'), /no parece un video/], [{ name: 'v.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(0) }, /vacío/], [short, /demasiado corto/]]) {
    await upload(page, file);
    assert.match(await errorTitle(page), expected);
  }
  await upload(page, fixture);
  await ready(page);
});
await check('cancelar el procesamiento, eliminar y cancelar selector', async () => {
  const page = await open(staticUrl);
  await upload(page, fixture);
  await ready(page);
  await page.click('text=Silencio');
  await page.click('#create');
  await page.waitForTimeout(250);
  await page.click('#cancel');
  await page.waitForSelector('#view-editor:not([hidden])');
  await page.waitForTimeout(1000);
  assert.ok(await page.isHidden('#view-result'));
  await page.click('#create'); // se puede volver a intentar
  await page.waitForSelector('#view-result:not([hidden])');
  await page.click('#back');
  await page.click('#remove');
  await page.waitForSelector('#view-home:not([hidden])');
  await page.dispatchEvent('#video-input', 'cancel');
  assert.match(await page.textContent('#toast'), /No seleccionaste/);
});
await check('duración no múltiplo de un cuadro (recorte con teclado)', async () => {
  const page = await open(staticUrl, { shim: true });
  await upload(page, fixture);
  await ready(page);
  await page.click('#durations [data-duration="2"]');
  await page.focus('.handle.end');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.click('#create');
  await page.waitForSelector('#view-result:not([hidden])');
  const d = Number(ffprobe(await download(page, 'teclado.mp4')).format.duration);
  assert.ok(Math.abs(d - 2.2) < 0.05, `duración ${d}`);
});
await check('arrastrar y soltar', async () => {
  const page = await open(staticUrl);
  const data = await page.evaluateHandle((b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'soltado.webm', { type: 'video/webm' }));
    return dt;
  }, readFileSync(fixtureWebm).toString('base64'));
  await page.dispatchEvent('#dropzone', 'drop', { dataTransfer: data });
  await ready(page);
  assert.equal(await page.textContent('#file-name'), 'soltado.webm');
});
await check('Web Share: botón visible, archivo MP4 y cancelación', async () => {
  const page = await open(staticUrl);
  await page.evaluate(() => {
    navigator.canShare = () => true;
    navigator.share = async ({ files }) => { if (window.shared) throw new DOMException('x', 'AbortError'); window.shared = [files[0].name, files[0].type]; };
  });
  await upload(page, fixture);
  await ready(page);
  await page.click('text=Silencio');
  await page.click('#create');
  await page.click('#share');
  assert.deepEqual(await page.evaluate(() => window.shared), ['sticker-con-sonido.mp4', 'video/mp4']);
  await page.click('#share');
  await page.waitForFunction(() => document.querySelector('#share-note').textContent === 'Cancelaste el envío.');
});
await check('sin Web Share: alternativa visible', async () => {
  const page = await open(staticUrl);
  await page.evaluate(() => { navigator.canShare = undefined; });
  await upload(page, fixture);
  await ready(page);
  await page.click('text=Silencio');
  await page.click('#create');
  await page.waitForSelector('#view-result:not([hidden])');
  assert.ok(await page.isHidden('#share'));
  assert.match(await page.textContent('#share-note'), /no permite compartir directamente/);
});
for (const [name, options] of [
  ['telefono-pequeno', { viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true }],
  ['iphone', playwright.devices['iPhone 13']], ['android', playwright.devices['Pixel 7']],
  ['escritorio', { viewport: { width: 1440, height: 900 } }],
]) {
  for (const scheme of ['light', 'dark']) {
    await check(`diseño ${name} ${scheme}: sin desbordes, controles grandes y táctiles`, async () => {
      const page = await open(staticUrl, { ...options, shim: true, colorScheme: scheme });
      await noOverflow(page);
      await page.screenshot({ path: p(`${name}-${scheme}-inicio.png`), fullPage: true });
      await upload(page, fixture);
      await ready(page);
      await page.waitForTimeout(800);
      await noOverflow(page);
      const small = await page.$$eval('#view-editor button, .segmented span', (els) => els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).map((e) => e.textContent));
      assert.deepEqual(small, []);
      if (options.hasTouch) {
        const before = await page.textContent('#t-start');
        await page.locator('#trimmer').evaluate((e) => e.scrollIntoView({ block: 'center' }));
        const box = await page.locator('.window').boundingBox();
        const cdp = await page.context().newCDPSession(page);
        const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: box.y + box.height / 2 }] });
        await touch('touchStart', box.x + box.width / 3);
        await touch('touchMove', box.x + box.width / 3 + 50);
        await touch('touchEnd');
        assert.notEqual(await page.textContent('#t-start'), before, 'el arrastre táctil no movió el recorte');
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: p(`${name}-${scheme}-editor.png`), fullPage: true });
      await page.click('#create');
      await page.waitForSelector('#view-result:not([hidden])');
      await noOverflow(page);
      await page.screenshot({ path: p(`${name}-${scheme}-resultado.png`), fullPage: true });
    });
  }
}

await browser.close();
for (const app of [local, full]) { app.server.closeAllConnections(); app.server.close(); }
console.log(results.join('\n'));
console.log('Errores de página:', problems.length ? problems : 'ninguno');
process.exit(results.some((r) => r.startsWith('FALLO')) || problems.length ? 1 : 0);
