export const $ = (selector) => document.querySelector(selector);

export const formatSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

export function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = (seconds - m * 60).toFixed(1);
  return m ? `${m}:${s.padStart(4, '0')}` : `${s} s`;
}

const VIEWS = ['home', 'loading', 'editor', 'processing', 'result', 'error'];
export function showView(name) {
  $('#toast').hidden = true;
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== name;
  window.scrollTo(0, 0);
}

let toastTimer;
export function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

export function button(label, onClick, className = '') {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `btn ${className}`.trim();
  el.textContent = label;
  el.addEventListener('click', onClick);
  return el;
}
