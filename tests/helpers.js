import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const ff = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1 << 27 });
export const ffprobe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));

/** Video de prueba: destello blanco y pitido simultáneos en el segundo 2. */
export function makeFixture(dir, name, { seconds = 8, audio = true, codec = [] } = {}) {
  const file = path.join(dir, name);
  ff('-f', 'lavfi', '-i', `color=c=0x202060:s=640x360:r=30:d=${seconds},drawbox=c=white:t=fill:enable='between(t,2,2.2)'`,
    ...(audio ? ['-f', 'lavfi', '-i', `aevalsrc='if(between(t,2,2.2),0.7*sin(2*PI*1000*t),0)':s=48000:d=${seconds}`] : []),
    '-pix_fmt', 'yuv420p', ...codec, file);
  return file;
}

/** Instante (s) del primer destello y del primer sonido de un archivo. */
export function eventTimes(file) {
  const gray = ff('-i', file, '-map', '0:v:0', '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', '-');
  const pcm = ff('-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-');
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
  return { flash: gray.findIndex((v) => v > 180) / 30, beep: samples.findIndex((v) => Math.abs(v) > 0.2) / 48000 };
}

export function adtsFrames(buffer) {
  const frames = [];
  for (let o = 0; o + 7 <= buffer.length;) {
    const length = ((buffer[o + 3] & 3) << 11) | (buffer[o + 4] << 3) | (buffer[o + 5] >> 5);
    const header = buffer[o + 1] & 1 ? 7 : 9;
    frames.push(new Uint8Array(buffer.subarray(o + header, o + length)));
    o += length;
  }
  return frames;
}

/** Convierte un flujo H.264 Annex B en muestras AVCC + avcC (para probar el muxer). */
export function h264Samples(file) {
  const data = readFileSync(file);
  const starts = [];
  for (let i = 0; i + 3 <= data.length; i++) if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) { starts.push(i + 3); i += 2; }
  const nals = starts.map((s, i) => {
    let end = i + 1 < starts.length ? starts[i + 1] - 3 : data.length;
    while (data[end - 1] === 0) end--;
    return data.subarray(s, end);
  });
  let sps; let pps;
  const samples = [];
  for (const nal of nals) {
    const type = nal[0] & 31;
    if (type === 7) sps = nal;
    else if (type === 8) pps = nal;
    else if (type === 1 || type === 5) {
      const len = Buffer.alloc(4); len.writeUInt32BE(nal.length);
      samples.push({ data: Buffer.concat([len, nal]), isKey: type === 5, duration: 3000 });
    }
  }
  const u16 = (n) => [n >> 8, n & 255];
  const avcC = Uint8Array.from([1, sps[1], sps[2], sps[3], 255, 0xe1, ...u16(sps.length), ...sps, 1, ...u16(pps.length), ...pps]);
  return { samples, avcC };
}
