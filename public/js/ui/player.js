/** Vista previa en vivo: dibuja el video encuadrado y reproduce el audio recortado en bucle. */
import { drawFrame } from '../core/geometry.js';
import { seek, audioContext } from '../media/source.js';
import { formatTime, toast } from './dom.js';

export function createPlayer({ video, canvas, playButton, clock, loopInput, getState }) {
  const ctx = canvas.getContext('2d', { alpha: false });
  let playing = false;
  let busy = false;
  let node = null;
  let clockStart = 0;
  let raf = 0;
  let token = 0;

  function draw() {
    const { view } = getState();
    if (video.videoWidth && video.readyState >= 2) drawFrame(ctx, video, video.videoWidth, video.videoHeight, view, canvas.width);
  }

  function stopAudio() {
    try { node?.stop(); } catch { /* ya detenido */ }
    node?.disconnect();
    node = null;
  }

  function startAudio(offset) {
    stopAudio();
    const { selection, audioMode, audioBuffer, audioStart, volume } = getState();
    if (audioMode === 'none' || !audioBuffer) return;
    const context = audioContext();
    const from = (audioMode === 'file' ? audioStart : selection.start) + offset;
    clockStart = context.currentTime - offset;
    if (from >= audioBuffer.duration) return;
    const gain = context.createGain();
    gain.gain.value = volume;
    node = context.createBufferSource();
    node.buffer = audioBuffer;
    node.connect(gain).connect(context.destination);
    node.start(0, from, Math.max(0, selection.duration - offset));
  }

  function setPlaying(value) {
    playing = value;
    playButton.textContent = value ? '❚❚ Pausar' : '▶ Reproducir';
  }

  function pause() {
    token++;
    busy = false;
    setPlaying(false);
    cancelAnimationFrame(raf);
    video.pause();
    stopAudio();
  }

  async function start(offset) {
    const mine = ++token;
    busy = true;
    stopAudio();
    video.pause();
    const { selection } = getState();
    await seek(video, selection.start + offset);
    if (mine !== token) return;
    await video.play();
    if (mine !== token) return;
    startAudio(offset);
    busy = false;
  }

  function fail(error) {
    console.warn(error);
    pause();
    toast('No se pudo reproducir la vista previa. Toca Reproducir otra vez.');
  }

  function tick() {
    if (!playing) return;
    const { selection, audioBuffer, audioMode } = getState();
    const position = video.currentTime - selection.start;
    if (!busy) {
      if (position >= selection.duration - 0.02 || video.ended) {
        if (!loopInput.checked) { pause(); seek(video, selection.start).then(draw, () => {}); return; }
        start(0).catch(fail);
      } else if (node && audioMode !== 'none' && audioBuffer) {
        // Corrige la deriva si el video se atasca.
        const audioPosition = audioContext().currentTime - clockStart;
        if (Math.abs(audioPosition - position) > 0.15) startAudio(Math.max(0, position));
      }
    }
    draw();
    clock.textContent = `${formatTime(Math.min(selection.duration, Math.max(0, position)))}`;
    raf = requestAnimationFrame(tick);
  }

  playButton.addEventListener('click', () => {
    if (playing) return pause();
    // resume() debe ocurrir dentro del gesto del usuario (iOS).
    try { audioContext().resume(); } catch { /* sin Web Audio: solo imagen */ }
    setPlaying(true);
    start(0).catch(fail);
    raf = requestAnimationFrame(tick);
  });
  video.addEventListener('seeked', () => { if (!playing) draw(); });

  return {
    draw,
    pause,
    /** Tras cambiar el recorte o el audio. */
    refresh() {
      pause();
      clock.textContent = formatTime(0);
      seek(video, getState().selection.start).then(draw, () => {});
    },
  };
}
