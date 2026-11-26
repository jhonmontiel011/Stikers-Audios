import { LIMITS } from './config.js';
import { AppError, toAppError, throwIfAborted } from './core/errors.js';
import { DEFAULT_VIEW, normalizeView } from './core/geometry.js';
import { checkVideoFile, openVideo, makeThumbnails, decodeAudio, renderSegment, audioContext, waitFor } from './media/source.js';
import { detectCapabilities, frameCount, encodeMp4, encodeWebp, encodeOgg } from './media/encoder.js';
import { serverAvailable, requestPreview, requestConversion } from './media/server-client.js';
import { validateMp4, validateWebp, validateOgg } from './media/validate.js';
import { $, showView, toast, button, formatSize, formatTime } from './ui/dom.js';
import { createTrimmer } from './ui/trimmer.js';
import { createFraming } from './ui/framing.js';
import { createPlayer } from './ui/player.js';
import { canShareFile, shareFile, downloadFile, detectPlatform, PLATFORM_STEPS, SHARE_UNAVAILABLE } from './ui/export.js';

const video = $('#source');
const state = {};
let capabilities;
let server;
let job = null;      // AbortController de la tarea en curso
let session = null;  // AbortController del video abierto

function freshState() {
  return {
    file: null, videoUrl: null, view: { ...DEFAULT_VIEW }, selection: { start: 0, duration: 1 },
    audioMode: 'original', volume: 1, audioStart: 0,
    original: { status: 'loading', buffer: null, error: null },
    extra: { status: 'empty', buffer: null, error: null, file: null },
    result: null,
    get audioSource() { return this.audioMode === 'file' ? this.extra : this.original; },
    get audioBuffer() { return this.audioMode === 'none' ? null : this.audioSource.buffer; },
  };
}
Object.defineProperties(state, Object.getOwnPropertyDescriptors(freshState()));

const player = createPlayer({
  video, canvas: $('#preview'), playButton: $('#play'), clock: $('#clock'), loopInput: $('#loop'), getState: () => state,
});
const trimmer = createTrimmer({
  root: $('#trimmer'), nudges: $('#nudges'), durations: $('#durations'),
  texts: { start: $('#t-start'), length: $('#t-length'), end: $('#t-end') },
  onChange(selection) {
    state.selection = selection;
    invalidateResult();
    updateSummary();
    if (state.file) player.refresh();
  },
});
createFraming($('#preview'), { getSource: () => video, getView: () => state.view, setView });

function setView(view) {
  state.view = normalizeView(view);
  $('#zoom').value = state.view.zoom;
  $('#zoom-out').textContent = `${Math.round(state.view.zoom * 100)} %`;
  for (const name of ['fit', 'background']) {
    $(`input[name="${name}"][value="${state.view[name]}"]`).checked = true;
  }
  invalidateResult();
  player.draw();
}

function invalidateResult() {
  if (state.result) URL.revokeObjectURL(state.result.url);
  state.result = null;
}

/* ---------- Capacidades ---------- */
const environment = Promise.all([detectCapabilities(), serverAvailable()]).then(([c, s]) => {
  capabilities = c;
  server = s;
  updateSummary();
});
const canEncodeLocally = () => capabilities?.h264 && (state.audioMode === 'none' || capabilities.aac);

function updateSummary() {
  if (!state.file) return;
  const seconds = state.selection.duration;
  const bits = LIMITS.videoBitrate + (state.audioMode === 'none' ? 0 : LIMITS.audioBitrate);
  let where = 'Comprobando compatibilidad…';
  if (capabilities) {
    if (canEncodeLocally()) where = 'Se crea en tu dispositivo.';
    else if (server) where = 'Tu navegador necesita el servidor para convertir (se pedirá permiso).';
    else where = 'Este navegador no puede crear el archivo: usa Chrome o Edge actualizado, o Safari reciente.';
  }
  const audio = { original: 'con audio original', file: 'con otro audio', none: 'sin sonido' }[state.audioMode];
  if (!globalThis.isSecureContext) where = 'Abre la página con HTTPS (o en localhost): sin él el navegador bloquea la conversión local y compartir.';
  $('#summary').textContent = `${formatTime(seconds)} · 512×512 · ${audio} · como máximo ≈ ${formatSize((bits * seconds) / 8)}. ${where}`;
}

function updateAudioUi() {
  const { audioMode } = state;
  const source = state.audioSource;
  let text = 'El sticker no tendrá sonido.';
  if (audioMode !== 'none') {
    if (source.status === 'loading') text = 'Leyendo el audio…';
    else if (source.status === 'ready') text = audioMode === 'file' ? `Audio: ${source.file.name} (${formatTime(source.buffer.duration)})` : 'Audio original listo.';
    else if (source.status === 'empty') text = 'Todavía no has elegido un archivo de audio.';
    else text = `${source.error.message} ${source.error.hint}`;
  }
  $('#audio-status').textContent = text;
  $('#audio-file-box').hidden = audioMode !== 'file';
  $('#volume-box').hidden = audioMode === 'none';
  const slider = $('#audio-start');
  slider.max = Math.max(0, (state.extra.buffer?.duration ?? 0) - LIMITS.minDuration).toFixed(1);
  slider.value = state.audioStart;
  $('#audio-start-out').textContent = formatTime(state.audioStart);
  $('#create').disabled = audioMode !== 'none' && source.status === 'loading';
  updateSummary();
}

async function loadAudio(slot, file, owner) {
  slot.status = 'loading';
  slot.file = file;
  slot.buffer = null;
  updateAudioUi();
  try {
    const buffer = await decodeAudio(file);
    if (slot.file !== file) return; // se eligió otro audio mientras tanto
    slot.buffer = buffer;
    slot.status = 'ready';
  } catch (error) {
    if (slot.file !== file) return;
    slot.error = toAppError(error, 'AUDIO_UNSUPPORTED');
    // Si no se puede decodificar aquí pero el servidor sí podrá, se permite continuar.
    slot.status = 'error';
  }
  if (owner !== session) return;
  updateAudioUi();
  if (slot.status === 'error') toast(`${slot.error.message} ${slot.error.hint}`);
}

/* ---------- Errores ---------- */
function showError(error, actions) {
  console.error(error.code, error.detail);
  player.pause();
  $('#error-title').textContent = error.message;
  $('#error-hint').textContent = error.hint;
  $('#error-detail').textContent = `${error.code}${error.detail ? `\n${error.detail.slice(-800)}` : ''}`;
  $('#error-actions').replaceChildren(...actions);
  showView('error');
  $('#error-title').focus();
}
const otherVideoButton = () => button('Elegir otro video', pickVideo);

/* ---------- Carga del video ---------- */
function pickVideo() {
  const input = $('#video-input');
  input.value = '';
  input.click();
}

function discardVideo() {
  session?.abort();
  session = null;
  player.pause();
  invalidateResult();
  $('#output').removeAttribute('src');
  video.removeAttribute('src');
  video.load();
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  Object.defineProperties(state, Object.getOwnPropertyDescriptors(freshState()));
}

async function askConsent(text, what) {
  const dialog = $('#consent');
  if (!dialog.showModal) return window.confirm(`${text}\nSe enviará: ${what}. Se borra al terminar. ¿Aceptas?`);
  $('#consent-text').textContent = text;
  $('#consent-what').textContent = what;
  dialog.returnValue = 'no';
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  return dialog.returnValue === 'yes';
}

/**
 * @param {File} file archivo original del usuario
 * @param {Blob} [preview] versión convertida por el servidor, si el navegador no abre el original
 */
async function loadVideo(file, preview) {
  cancelJob();
  discardVideo();
  const mine = (session = new AbortController());
  showView('loading');
  $('#loading-text').textContent = 'Preparando video...';
  try {
    checkVideoFile(file);
    await environment;
    const media = preview ?? file;
    const url = URL.createObjectURL(media);
    state.videoUrl = url;
    await openVideo(video, url);
    throwIfAborted(mine.signal);
    state.file = file;
    state.media = media;
    $('#file-name').textContent = file.name;
    $('#file-meta').textContent = `${formatTime(video.duration)} · ${formatSize(file.size)} · ${video.videoWidth}×${video.videoHeight}`;
    $('input[name="audio"][value="original"]').checked = true;
    $('#volume').value = 1;
    $('#volume-out').textContent = '100 %';
    setView({ ...DEFAULT_VIEW });
    showView('editor');
    trimmer.reset(video.duration);
    if (video.duration > LIMITS.maxDuration) toast(`Tu video dura ${formatTime(video.duration)}. Elige los ${LIMITS.maxDuration} segundos que quieres usar.`);
    makeThumbnails(url, 8, (i, c) => { if (mine === session) trimmer.setThumb(i, c); }, mine.signal)
      .catch((e) => console.warn('Sin miniaturas', e));
    loadAudio(state.original, media, mine);
  } catch (raw) {
    if (mine !== session) return; // se canceló o se eligió otro archivo
    const error = toAppError(raw, 'CORRUPT_FILE');
    const actions = [otherVideoButton()];
    if (!preview && server && ['UNSUPPORTED_FORMAT', 'CORRUPT_FILE'].includes(error.code)) {
      actions.unshift(button('Convertir en el servidor', () => convertForPreview(file), 'primary'));
    }
    if (error.code === 'FILE_UNREADABLE' || error.code === 'CORRUPT_FILE') actions.push(button('Reintentar', () => loadVideo(file, preview)));
    discardVideo();
    showError(error, actions);
  }
}

async function convertForPreview(file) {
  if (!(await askConsent('Tu navegador no puede abrir este formato.', 'el video completo'))) return;
  discardVideo();
  const mine = (session = new AbortController());
  showView('loading');
  $('#loading-text').textContent = 'Convirtiendo el video en el servidor...';
  try {
    const bytes = await requestPreview(file, mine.signal);
    if (mine === session) await loadVideo(file, new Blob([bytes], { type: 'video/mp4' }));
  } catch (raw) {
    if (mine !== session) return;
    showError(toAppError(raw, 'SERVER_FAILED'), [button('Reintentar', () => convertForPreview(file), 'primary'), otherVideoButton()]);
  }
}

/* ---------- Creación ---------- */
const PHASES = {
  prepare: ['Preparando video...', 0, 0.05],
  audio: ['Procesando audio...', 0.05, 0.15],
  video: ['Generando sticker...', 0.15, 0.9],
  server: ['Generando sticker...', 0.15, 0.9],
  verify: ['Verificando compatibilidad...', 0.9, 0.99],
  done: ['Sticker listo.', 1, 1],
};
function setProgress(phase, fraction = 0) {
  const [text, from, to] = PHASES[phase];
  const value = from + (to - from) * fraction;
  if ($('#progress-text').textContent !== text) $('#progress-text').textContent = text;
  if (phase === 'server') {
    $('#progress').removeAttribute('value'); // el servidor no informa del avance
    $('#progress-percent').textContent = 'Subiendo y convirtiendo…';
  } else {
    $('#progress').value = value;
    $('#progress-percent').textContent = `${Math.round(value * 100)} %`;
  }
}

async function convertOnServer(settings, signal) {
  const withFile = settings.audioMode === 'file';
  const what = `el video completo${withFile ? ' y el archivo de audio elegido' : ''}, y los ajustes de recorte`;
  if (!(await askConsent('Para crear el archivo hace falta convertirlo en el servidor.', what))) throw new AppError('CANCELLED');
  throwIfAborted(signal);
  setProgress('server');
  const { selection, view, volume, audioStart, audioMode } = settings;
  return requestConversion({
    video: state.file, audioFile: withFile ? state.extra.file : null, signal,
    params: { start: selection.start.toFixed(3), duration: selection.duration.toFixed(3), volume, audioStart, audio: audioMode, ...view },
  });
}

/** Comprueba que el navegador reproduce de verdad el resultado. */
async function playbackCheck(url, signal) {
  const probe = document.createElement('video');
  if (!probe.canPlayType('video/mp4; codecs="avc1.42E01F, mp4a.40.2"')) {
    return { label: 'Este navegador no puede probar la reproducción de H.264/AAC', ok: false, level: 'warning' };
  }
  try {
    probe.preload = 'auto';
    probe.muted = true;
    const ready = waitFor(probe, 'loadeddata', { signal });
    probe.src = url;
    probe.load();
    await ready;
    return { label: 'Reproducción comprobada en este navegador', ok: probe.videoWidth === LIMITS.size, level: 'error' };
  } catch (error) {
    throwIfAborted(signal);
    return { label: 'El archivo no se pudo reproducir', ok: false, level: 'error' };
  } finally {
    probe.removeAttribute('src');
    probe.load();
  }
}

async function create({ forceServer = false } = {}) {
  if (job) return;
  player.pause();
  const settings = {
    selection: { ...state.selection }, view: { ...state.view }, volume: state.volume,
    audioStart: state.audioStart, audioMode: state.audioMode,
  };
  const source = state.audioSource;
  if (settings.audioMode !== 'none') {
    if (source.status === 'empty') return toast('Elige un archivo de audio o cambia a «Original» o «Silencio».');
    if (source.status === 'loading') return toast('El audio todavía se está leyendo.');
    // Un audio que el navegador no decodifica solo puede resolverlo el servidor.
    if (source.status === 'error' && !(server && source.error.code === 'AUDIO_UNSUPPORTED')) {
      return toast(`${source.error.message} ${source.error.hint}`);
    }
  }
  const controller = (job = new AbortController());
  const { signal } = controller;
  let usedServer = false;
  let wakeLock;
  showView('processing');
  setProgress('prepare');
  try {
    await environment;
    wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
    const local = !forceServer && canEncodeLocally() && (settings.audioMode === 'none' || source.status === 'ready');
    let bytes;
    let silent = false;
    if (local) {
      let audio = null;
      if (settings.audioMode !== 'none') {
        setProgress('audio');
        const offset = settings.audioMode === 'file' ? settings.audioStart : settings.selection.start;
        const length = frameCount(settings.selection.duration, LIMITS.fps) / LIMITS.fps;
        const segment = await renderSegment(source.buffer, offset, length, settings.volume);
        audio = segment.samples;
        silent = segment.peak < 0.001;
      }
      await seekGuard();
      bytes = await encodeMp4({
        video, view: settings.view, start: settings.selection.start, duration: settings.selection.duration,
        audio, signal, onProgress: setProgress,
      });
    } else {
      if (!server) throw new AppError('BROWSER_UNSUPPORTED');
      usedServer = true;
      bytes = await convertOnServer(settings, signal);
    }
    throwIfAborted(signal);
    setProgress('verify');
    const report = validateMp4(bytes, { expectAudio: settings.audioMode !== 'none' });
    const file = new File([bytes], 'sticker-con-sonido.mp4', { type: 'video/mp4' });
    const url = URL.createObjectURL(file);
    const playback = await playbackCheck(url, signal);
    report.checks.push(playback);
    report.passed &&= playback.ok || playback.level !== 'error';
    if (silent) report.checks.push({ label: 'El audio elegido está en silencio', ok: false, level: 'warning' });
    if (!report.passed) {
      URL.revokeObjectURL(url);
      throw new AppError('VALIDATION_FAILED', report.checks.filter((c) => !c.ok).map((c) => c.label).join('\n'));
    }
    setProgress('done');
    invalidateResult();
    state.result = { file, url, report };
    showResult();
  } catch (raw) {
    const error = signal.aborted ? new AppError('CANCELLED') : toAppError(raw, 'ENCODE_FAILED');
    if (job !== controller) return;
    if (error.code === 'CANCELLED') { showView('editor'); player.refresh(); toast(error.message); return; }
    const actions = [button('Reintentar', () => create({ forceServer }), 'primary')];
    if (!usedServer && server) actions.push(button('Convertir en el servidor', () => create({ forceServer: true })));
    actions.push(button('Volver al editor', () => { showView('editor'); player.refresh(); }), otherVideoButton());
    showError(error, actions);
  } finally {
    wakeLock?.release().catch(() => {});
    if (job === controller) job = null;
  }
}

/** Si el sistema descargó el video de memoria mientras la pestaña estaba oculta, lo recarga. */
async function seekGuard() {
  if (video.error || video.readyState === 0) await openVideo(video, state.videoUrl);
}

/* ---------- Resultado ---------- */
function showResult() {
  const { file, url, report } = state.result;
  const warnings = report.checks.filter((c) => !c.ok);
  $('#output').src = url;
  $('#r-duration').textContent = formatTime(report.info.duration);
  $('#r-size').textContent = formatSize(file.size);
  $('#r-format').textContent = `MP4 · H.264${report.info.hasAudio ? ' + AAC' : ', sin audio'} · ${report.info.width}×${report.info.height}`;
  $('#r-status').textContent = warnings.length
    ? `Con avisos: ${warnings.map((w) => w.label).join('. ')}`
    : 'Video verificado para el editor de WhatsApp. El sticker se crea dentro de WhatsApp.';
  $('#r-checks').replaceChildren(...report.checks.map((c) => {
    const li = document.createElement('li');
    li.textContent = c.label;
    if (!c.ok) li.className = c.level;
    return li;
  }));
  const shareable = canShareFile(file);
  $('#share').hidden = !shareable;
  $('#download').classList.toggle('primary', !shareable);
  $('#share-note').textContent = shareable
    ? 'Se abrirá el menú de tu sistema: elige WhatsApp (se envía como video) o guárdalo en la galería para crear el sticker.'
    : SHARE_UNAVAILABLE;
  setPlatform(detectPlatform());
  $('#extras-list').replaceChildren();
  $('#extras-status').textContent = '';
  showView('result');
  $('#result-title').focus({ preventScroll: true });
}

function setPlatform(platform) {
  $(`input[name="platform"][value="${platform}"]`).checked = true;
  $('#steps').replaceChildren(...PLATFORM_STEPS[platform].map((text) => Object.assign(document.createElement('li'), { textContent: text })));
}

function safeDownload(file) {
  try {
    downloadFile(file);
    toast('Descarga iniciada. Revisa tu carpeta de Descargas.');
  } catch (error) {
    toast(`${error.message} ${error.hint}`);
  }
}

async function createExtras() {
  if (job || !state.result) return;
  const controller = (job = new AbortController());
  const { signal } = controller;
  const trigger = $('#extras');
  const status = $('#extras-status');
  const list = $('#extras-list');
  trigger.disabled = true;
  list.replaceChildren();
  const notes = [];
  const add = (label, bytes, name, type, report) => {
    if (!report.passed) return notes.push(`${label}: no superó las comprobaciones.`);
    const file = new File([bytes], name, { type });
    list.append(button(`${label} (${formatSize(file.size)})`, () => safeDownload(file)));
  };
  const { selection, view } = state;
  try {
    if (!capabilities.webp) notes.push('Este navegador no puede crear WebP (usa Chrome, Edge o Firefox).');
    else {
      try {
        await seekGuard();
        const bytes = await encodeWebp({
          video, view, start: selection.start, duration: selection.duration, signal,
          onProgress: (f) => { status.textContent = `Generando WebP… ${Math.round(f * 100)} %`; },
        });
        add('WebP animado', bytes, 'sticker.webp', 'image/webp', validateWebp(bytes));
      } catch (e) {
        throwIfAborted(signal);
        const error = toAppError(e, 'ENCODE_FAILED');
        notes.push(`WebP: ${error.message} ${error.detail}`);
      }
    }
    const source = state.audioSource;
    if (state.audioMode !== 'none') {
      if (!capabilities.opus || source.status !== 'ready') notes.push('El audio Ogg Opus no está disponible en este navegador.');
      else {
        status.textContent = 'Procesando audio…';
        try {
          const offset = state.audioMode === 'file' ? state.audioStart : selection.start;
          const { samples } = await renderSegment(source.buffer, offset, selection.duration, state.volume);
          const bytes = await encodeOgg(samples, signal);
          add('Audio Ogg Opus', bytes, 'sonido.ogg', 'audio/ogg', validateOgg(bytes));
        } catch (e) {
          throwIfAborted(signal);
          notes.push(`Audio: ${toAppError(e, 'ENCODE_FAILED').message}`);
        }
      }
    }
    status.textContent = notes.join(' ') || 'Archivos listos.';
  } catch (e) {
    status.textContent = toAppError(e, 'ENCODE_FAILED').message;
  } finally {
    trigger.disabled = false;
    if (job === controller) job = null;
  }
}

function cancelJob() {
  job?.abort();
  job = null;
}

/* ---------- Eventos ---------- */
$('#start').addEventListener('click', pickVideo);
$('#upload').addEventListener('click', pickVideo);
$('#change').addEventListener('click', pickVideo);
$('#video-input').addEventListener('change', (e) => { const [file] = e.target.files; if (file) loadVideo(file); });
$('#video-input').addEventListener('cancel', () => toast('No seleccionaste ningún video.'));
$('#remove').addEventListener('click', () => { discardVideo(); showView('home'); toast('Video eliminado.'); });
$('#loading-cancel').addEventListener('click', () => { discardVideo(); showView('home'); });

const dropzone = $('#dropzone');
addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  dropzone.classList.add('over');
});
addEventListener('dragleave', (e) => { if (!e.relatedTarget) dropzone.classList.remove('over'); });
addEventListener('drop', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault(); // evita que el navegador abra el archivo y se pierda el trabajo
  dropzone.classList.remove('over');
  if (job) return toast('Cancela el proceso actual antes de cargar otro video.');
  const [file, ...rest] = e.dataTransfer.files;
  if (!file) return;
  if (rest.length) toast('Se usará solo el primer archivo.');
  loadVideo(file);
});

for (const name of ['fit', 'background']) {
  $(`#${name}`).addEventListener('change', (e) => setView({ ...state.view, [name]: e.target.value, ...(name === 'fit' ? { zoom: 1, panX: 0, panY: 0 } : {}) }));
}
$('#zoom').addEventListener('input', (e) => setView({ ...state.view, zoom: Number(e.target.value) }));
$('#reset-view').addEventListener('click', () => setView({ ...DEFAULT_VIEW }));

$('#audio-mode').addEventListener('change', (e) => {
  player.pause();
  state.audioMode = e.target.value;
  invalidateResult();
  updateAudioUi();
  if (state.audioMode === 'file' && state.extra.status === 'empty') { $('#audio-input').value = ''; $('#audio-input').click(); }
});
$('#pick-audio').addEventListener('click', () => { $('#audio-input').value = ''; $('#audio-input').click(); });
$('#audio-input').addEventListener('change', (e) => {
  const [file] = e.target.files;
  if (!file) return;
  if (!file.size || file.size > LIMITS.maxAudioFileBytes) return toast('El archivo de audio está vacío o supera 30 MB.');
  player.pause();
  state.audioStart = 0;
  invalidateResult();
  loadAudio(state.extra, file, session);
});
$('#audio-start').addEventListener('input', (e) => {
  player.pause();
  state.audioStart = Number(e.target.value);
  invalidateResult();
  updateAudioUi();
});
$('#volume').addEventListener('input', (e) => {
  player.pause();
  state.volume = Number(e.target.value);
  $('#volume-out').textContent = `${Math.round(state.volume * 100)} %`;
  invalidateResult();
});

$('#create').addEventListener('click', () => { try { audioContext().resume(); } catch { /* sin Web Audio */ } create(); });
$('#cancel').addEventListener('click', () => {
  const dialog = $('#consent');
  if (dialog.open) dialog.close('no');
  cancelJob();
  showView('editor');
  player.refresh();
  toast('Proceso cancelado.');
});

$('#share').addEventListener('click', async () => {
  if (!state.result) return;
  const outcome = await shareFile(state.result.file);
  const message = {
    shared: 'Archivo compartido.',
    cancelled: 'Cancelaste el envío.',
    unsupported: SHARE_UNAVAILABLE,
    failed: `No se pudo compartir. ${SHARE_UNAVAILABLE}`,
  }[outcome];
  $('#share-note').textContent = message;
  toast(message);
});
$('#download').addEventListener('click', () => { if (state.result) safeDownload(state.result.file); });
$('#platform').addEventListener('change', (e) => setPlatform(e.target.value));
$('#extras').addEventListener('click', createExtras);
$('#back').addEventListener('click', () => { cancelJob(); $('#output').pause(); showView('editor'); player.refresh(); });
$('#again').addEventListener('click', () => { cancelJob(); discardVideo(); showView('home'); pickVideo(); });

$('#theme').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch { /* almacenamiento bloqueado */ }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) player.pause();
  else if (job) toast('Sigue en esta pestaña: en segundo plano el proceso puede interrumpirse.');
});
addEventListener('beforeunload', (e) => { if (job) e.preventDefault(); });
addEventListener('unhandledrejection', (e) => { console.error(e.reason); toast(toAppError(e.reason).message); });
