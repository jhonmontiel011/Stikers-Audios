import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { muxMp4 } from '../../public/js/media/mp4-muxer.js';
import { muxAnimatedWebp } from '../../public/js/media/webp.js';
import { muxOggOpus, parseOggOpus } from '../../public/js/media/ogg.js';
import { validateMp4, validateWebp, validateOgg } from '../../public/js/media/validate.js';
import { containerHasAudio } from '../../public/js/media/source.js';
import { ff, ffprobe, adtsFrames, h264Samples, makeFixture } from '../helpers.js';

const dir = mkdtempSync(path.join(tmpdir(), 'ss-unit-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const p = (n) => path.join(dir, n);

function buildMp4({ size = 512, seconds = 2, audio = true } = {}) {
  ff('-f', 'lavfi', '-i', `testsrc2=s=${size}x${size}:r=30:d=${seconds}`, '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p', '-bsf:v', 'h264_mp4toannexb', p('v.h264'));
  ff('-f', 'lavfi', '-i', `sine=f=440:r=48000:d=${seconds}`, '-c:a', 'aac', '-ac', '1', p('a.aac'));
  const video = { width: size, height: size, ...h264Samples(p('v.h264')) };
  const track = audio ? { sampleRate: 48000, channels: 1, bitrate: 96000, priming: 1024, asc: Uint8Array.of(0x11, 0x88), samples: adtsFrames(readFileSync(p('a.aac'))) } : undefined;
  return muxMp4({ video, audio: track, duration: seconds });
}

test('MP4 propio: FFmpeg lo decodifica sin errores y el validador lo acepta', () => {
  const data = buildMp4();
  writeFileSync(p('out.mp4'), data);
  const decodeErrors = execFileSync('ffmpeg', ['-v', 'error', '-i', p('out.mp4'), '-f', 'null', '-'], { stdio: 'pipe' }).toString();
  assert.equal(decodeErrors, '');
  const info = ffprobe(p('out.mp4'));
  assert.deepEqual(info.streams.map((s) => s.codec_name), ['h264', 'aac']);
  assert.equal(info.streams[0].nb_frames, '60');
  assert.ok(Math.abs(Number(info.format.duration) - 2) < 0.03);
  const report = validateMp4(data, { expectAudio: true });
  assert.ok(report.passed, JSON.stringify(report.checks));
  assert.equal(containerHasAudio(data), true);
});
test('validador MP4: rechaza archivos dañados, grandes, largos o sin el audio esperado', () => {
  const good = buildMp4();
  assert.equal(validateMp4(good.slice(0, good.length - 500), { expectAudio: true }).passed, false);
  assert.equal(validateMp4(new Uint8Array(100), { expectAudio: true }).passed, false);
  assert.equal(validateMp4(buildMp4({ size: 320 }), { expectAudio: true }).passed, false);
  assert.equal(validateMp4(buildMp4({ seconds: 7 }), { expectAudio: true }).passed, false);
  const silent = buildMp4({ audio: false });
  assert.equal(validateMp4(silent, { expectAudio: true }).passed, false);
  assert.equal(validateMp4(silent, { expectAudio: false }).passed, true);
  assert.equal(containerHasAudio(silent), false);
});
test('MP4 de FFmpeg también se analiza (validador independiente del muxer)', () => {
  const file = makeFixture(dir, 'ref.mp4', { seconds: 3, codec: ['-movflags', '+faststart'] });
  const report = validateMp4(readFileSync(file), { expectAudio: true });
  assert.equal(report.checks.find((c) => c.label.startsWith('Todos los datos')).ok, true);
  assert.equal(report.passed, false); // 640×360
});
test('WebP animado: válido para Pillow y para el validador', () => {
  const frames = ['red', 'lime', 'blue'].map((color) => {
    ff('-f', 'lavfi', '-i', `color=${color}:s=512x512`, '-frames:v', '1', '-c:v', 'libwebp', p(`${color}.webp`));
    return { data: new Uint8Array(readFileSync(p(`${color}.webp`))), duration: 100 };
  });
  const data = muxAnimatedWebp(frames, 512, 512);
  writeFileSync(p('anim.webp'), data);
  const out = execFileSync('python3', ['-I', '-c', 'import sys\nfrom PIL import Image\ni=Image.open(sys.argv[1]);n=i.n_frames\nfor k in range(n):\n i.seek(k);i.load()\nprint(n,*i.size)', p('anim.webp')]).toString();
  assert.equal(out.trim(), '3 512 512');
  assert.ok(validateWebp(data).passed);
  assert.equal(validateWebp(data.slice(0, 40)).passed, false);
});
test('Ogg Opus: FFmpeg lo decodifica y se detectan daños', () => {
  ff('-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1', '-c:a', 'libopus', '-ac', '1', '-frame_duration', '20', '-page_duration', '20000', p('src.ogg'));
  // Extrae los paquetes de audio del Ogg de FFmpeg y vuelve a empaquetarlos.
  const src = readFileSync(p('src.ogg'));
  const packets = [];
  for (let o = 0, page = 0; o < src.length; page++) {
    const n = src[o + 26]; const table = src.subarray(o + 27, o + 27 + n);
    let at = o + 27 + n; let size = 0;
    for (const lace of table) { size += lace; if (lace < 255) { if (page > 1) packets.push({ data: src.subarray(at, at + size), samples: 960 }); at += size; size = 0; } }
    o = at;
  }
  const data = muxOggOpus({ packets, channels: 1, preSkip: 312, totalSamples: 48000 });
  writeFileSync(p('mine.ogg'), data);
  const pcm = ff('-i', p('mine.ogg'), '-f', 's16le', '-');
  assert.ok(Math.abs(pcm.length / 2 / 48000 - 1) < 0.05);
  assert.ok(Math.abs(parseOggOpus(data).duration - 1) < 0.05);
  assert.ok(validateOgg(data).passed);
  data[data.length - 3] ^= 1;
  assert.equal(validateOgg(data).passed, false);
});
