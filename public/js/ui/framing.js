import { computeLayout, normalizeView, ZOOM } from '../core/geometry.js';

/** Encuadre sobre el lienzo: arrastrar, pellizcar, rueda y teclado. */
export function createFraming(canvas, { getSource, getView, setView }) {
  const pointers = new Map();
  const slack = (view) => {
    const { videoWidth: w, videoHeight: h } = getSource();
    const { full } = computeLayout(w || 1, h || 1, view);
    return { x: Math.abs(canvas.width - full.w) / 2, y: Math.abs(canvas.height - full.h) / 2 };
  };
  const apply = (patch) => setView(normalizeView({ ...getView(), ...patch }));

  // panX/panY van de un borde al otro, así que la imagen siempre sigue al dedo.
  function panBy(dx, dy) {
    const view = getView();
    const room = slack(view);
    apply({
      panX: room.x > 0.5 ? view.panX + dx / room.x : 0,
      panY: room.y > 0.5 ? view.panY + dy / room.y : 0,
    });
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const next = { x: e.clientX, y: e.clientY };
    const scale = canvas.width / canvas.getBoundingClientRect().width;
    if (pointers.size === 1) panBy((next.x - prev.x) * scale, (next.y - prev.y) * scale);
    else if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      if (before > 0) apply({ zoom: getView().zoom * (Math.hypot(next.x - other.x, next.y - other.y) / before) });
    }
    pointers.set(e.pointerId, next);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, (e) => pointers.delete(e.pointerId));
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    apply({ zoom: Math.min(ZOOM.max, Math.max(ZOOM.min, getView().zoom * Math.exp(-e.deltaY * 0.0015))) });
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const moves = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
    if (moves[e.key]) panBy(...moves[e.key]);
    else if (e.key === '+' || e.key === '=') apply({ zoom: getView().zoom * 1.05 });
    else if (e.key === '-') apply({ zoom: getView().zoom / 1.05 });
    else return;
    e.preventDefault();
  });
}
