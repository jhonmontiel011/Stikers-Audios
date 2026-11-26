/** Servidor sin dependencias: archivos estáticos y conversión opcional con FFmpeg. */
import { createServer } from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConvertError, convert, makePreview, parseParams, ffmpegAvailable } from './ffmpeg.js';
import { LIMITS } from '../public/js/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const TEMP_PREFIX = 'stickersonoro-';

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
const json = (res, status, data) => send(res, status, JSON.stringify(data), { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });

async function serveStatic(req, res, pathname, root) {
  let relative;
  try { relative = decodeURIComponent(pathname); } catch { return send(res, 400, 'Solicitud inválida'); }
  if (relative.endsWith('/')) relative += 'index.html';
  const file = path.join(root, path.normalize(relative));
  if (!file.startsWith(root + path.sep) || relative.includes('\0')) return send(res, 404, 'No encontrado');
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return send(res, 404, 'No encontrado');
  res.writeHead(200, {
    ...SECURITY_HEADERS, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Content-Length': info.size, 'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file), res);
}

/** Guarda el cuerpo en uno o dos archivos, respetando el tamaño máximo. */
async function receive(req, parts, maxBytes) {
  let total = 0;
  const [first, second] = parts;
  const outputs = parts.map((p) => createWriteStream(p.path, { mode: 0o600 }));
  let writeError;
  outputs.forEach((o) => o.on('error', (e) => { writeError = e; })); // p. ej. disco lleno
  const splitter = new Transform({
    transform(chunk, _enc, callback) {
      const before = total;
      total += chunk.length;
      if (total > maxBytes) return callback(new ConvertError('FILE_TOO_BIG', 'Archivo demasiado grande', 413));
      const cut = second ? Math.max(0, Math.min(chunk.length, first.bytes - before)) : chunk.length;
      if (second && cut < chunk.length) outputs[1].write(chunk.subarray(cut));
      callback(null, chunk.subarray(0, cut));
    },
  });
  try {
    await pipeline(req, splitter, outputs[0]);
    if (second) await new Promise((resolve) => { outputs[1].once('close', resolve); outputs[1].end(); });
    if (writeError) throw writeError;
  } finally { outputs.forEach((o) => o.destroy()); }
  if (!total || (second && total <= first.bytes)) throw new ConvertError('FILE_EMPTY', 'Cuerpo vacío o incompleto', 400);
}

export async function createApp({ root = path.join(ROOT, 'public'), convertEnabled = true, maxJobs = 2 } = {}) {
  const enabled = convertEnabled && (await ffmpegAvailable());
  let jobs = 0;

  async function handleJob(req, res, url) {
    // Una cabecera propia impide envíos desde otras webs (obliga a preflight CORS, que no se concede).
    if (req.headers['x-consent'] !== 'yes') return json(res, 403, { error: 'Falta el consentimiento' });
    if (jobs >= maxJobs) { res.setHeader('Connection', 'close'); return json(res, 429, { error: 'Servidor ocupado' }); }
    jobs++;
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    let dir;
    try {
      const isConvert = url.pathname === '/api/convert';
      const params = isConvert ? parseParams(url.searchParams) : null;
      const maxBytes = LIMITS.maxInputBytes + (params?.audio === 'file' ? LIMITS.maxAudioFileBytes : 0);
      if (Number(req.headers['content-length']) > maxBytes) throw new ConvertError('FILE_TOO_BIG', 'Archivo demasiado grande', 413);
      dir = await mkdtemp(path.join(tmpdir(), TEMP_PREFIX));
      const videoPath = path.join(dir, 'video');
      const audioPath = path.join(dir, 'audio');
      const outPath = path.join(dir, 'out.mp4');
      const parts = [{ path: videoPath }];
      if (params?.audio === 'file') {
        const bytes = Number(url.searchParams.get('videoBytes'));
        if (!Number.isInteger(bytes) || bytes <= 0) throw new ConvertError('SERVER_FAILED', 'Parámetro inválido: videoBytes', 400);
        parts[0].bytes = bytes;
        parts.push({ path: audioPath });
      }
      await receive(req, parts, maxBytes);
      if (isConvert) await convert({ videoPath, audioPath: parts[1]?.path, outPath, params, signal: abort.signal });
      else await makePreview({ videoPath, outPath, signal: abort.signal });
      const { size } = await stat(outPath);
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'video/mp4', 'Content-Length': size, 'Cache-Control': 'no-store' });
      await pipeline(createReadStream(outPath), res);
    } catch (error) {
      if (abort.signal.aborted || res.headersSent) return res.destroy();
      const known = error instanceof ConvertError;
      // No se registran nombres ni contenido de los archivos.
      console.error(`Conversión fallida: ${known ? error.code : error.name}`);
      res.setHeader('Connection', 'close');
      json(res, known ? error.status : 500, { code: known ? error.code : 'SERVER_FAILED', error: 'No se pudo convertir' });
    } finally {
      jobs--;
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/health') return json(res, 200, { convert: enabled });
      if (req.method === 'POST' && ['/api/convert', '/api/preview'].includes(url.pathname)) {
        return enabled ? await handleJob(req, res, url) : json(res, 404, { error: 'Conversión desactivada' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Método no permitido');
      await serveStatic(req, res, url.pathname, root);
    } catch (error) {
      console.error(error.message);
      if (res.headersSent) res.destroy(); else send(res, 500, 'Error interno');
    }
  });
  server.requestTimeout = 5 * 60_000;
  return { server, enabled };
}

/** Borra restos de conversiones interrumpidas por un cierre inesperado (más de 1 hora). */
async function cleanStale() {
  for (const name of await readdir(tmpdir())) {
    if (!name.startsWith(TEMP_PREFIX)) continue;
    const full = path.join(tmpdir(), name);
    const info = await stat(full).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 3600_000) await rm(full, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const rootArg = args.indexOf('--root');
  const root = path.resolve(ROOT, rootArg >= 0 ? args[rootArg + 1] : 'public');
  const convertEnabled = !args.includes('--no-convert');
  const port = Number(process.env.PORT) || 5173;
  const host = process.env.HOST || '127.0.0.1';
  await cleanStale();
  const { server, enabled } = await createApp({ root, convertEnabled });
  server.listen(port, host, () => {
    console.log(`StickerSonoro: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    console.log(enabled ? 'Conversión en servidor (FFmpeg): disponible' : 'Conversión en servidor: desactivada (todo se procesa en el navegador)');
  });
}
