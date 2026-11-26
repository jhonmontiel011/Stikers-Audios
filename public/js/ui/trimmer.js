import { moveStart, moveEnd, moveWindow, setDuration, maxClip } from '../core/trim.js';
import { formatTime } from './dom.js';

/** Selector de inicio y final, táctil y con teclado. */
export function createTrimmer({ root, nudges, durations, texts, onChange }) {
  const el = (s) => root.querySelector(s);
  const parts = { start: el('.handle.start'), end: el('.handle.end'), window: el('.window'), left: el('.shade.left'), right: el('.shade.right'), thumbs: el('.thumbs') };
  let total = 1;
  let sel = { start: 0, duration: 1 };
  let drag = null;

  function render() {
    const a = (sel.start / total) * 100;
    const b = ((sel.start + sel.duration) / total) * 100;
    parts.start.style.left = `${a}%`;
    parts.end.style.left = `${b}%`;
    Object.assign(parts.window.style, { left: `${a}%`, width: `${b - a}%` });
    parts.left.style.width = `${a}%`;
    parts.right.style.width = `${100 - b}%`;
    for (const [handle, value] of [[parts.start, sel.start], [parts.end, sel.start + sel.duration]]) {
      handle.setAttribute('aria-valuemin', '0');
      handle.setAttribute('aria-valuemax', total.toFixed(1));
      handle.setAttribute('aria-valuenow', value.toFixed(1));
      handle.setAttribute('aria-valuetext', formatTime(value));
    }
    texts.start.textContent = `Inicio ${formatTime(sel.start)}`;
    texts.length.textContent = formatTime(sel.duration);
    texts.end.textContent = `Fin ${formatTime(sel.start + sel.duration)}`;
    for (const b2 of durations.children) {
      const d = Number(b2.dataset.duration);
      b2.disabled = d > maxClip(total) + 0.05;
      b2.setAttribute('aria-pressed', String(Math.abs(d - sel.duration) < 0.05));
    }
  }
  function update(next) { sel = next; render(); onChange(sel); }

  const timeAt = (x) => { const r = root.getBoundingClientRect(); return ((x - r.left) / r.width) * total; };
  root.addEventListener('pointerdown', (e) => {
    if (drag) return;
    const t = timeAt(e.clientX);
    let kind = e.target === parts.start ? 'start' : e.target === parts.end ? 'end' : 'window';
    if (e.target !== parts.window && kind === 'window') update(moveWindow(sel, t - sel.duration / 2, total));
    const anchor = kind === 'start' ? sel.start : kind === 'end' ? sel.start + sel.duration : sel.start;
    drag = { kind, id: e.pointerId, offset: anchor - t };
    root.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  root.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    const t = timeAt(e.clientX) + drag.offset;
    const move = { start: moveStart, end: moveEnd, window: moveWindow }[drag.kind];
    update(move(sel, t, total));
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, () => { drag = null; });

  root.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -0.1, ArrowRight: 0.1, PageDown: -1, PageUp: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    if (e.target === parts.start) update(moveStart(sel, sel.start + step, total));
    else if (e.target === parts.end) update(moveEnd(sel, sel.start + sel.duration + step, total));
  });
  nudges.addEventListener('click', (e) => {
    const step = Number(e.target.dataset.nudge);
    if (step) update(moveWindow(sel, sel.start + step, total));
  });
  durations.addEventListener('click', (e) => {
    const d = Number(e.target.dataset.duration);
    if (d) update(setDuration(sel, d, total));
  });

  return {
    reset(videoDuration) {
      total = videoDuration;
      parts.thumbs.replaceChildren(...Array.from({ length: 8 }, () => document.createElement('canvas')));
      update({ start: 0, duration: maxClip(total) });
    },
    setThumb(i, canvas) { parts.thumbs.children[i]?.replaceWith(canvas); },
  };
}
