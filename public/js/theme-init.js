// Se carga antes de pintar para evitar un destello del tema equivocado.
(() => {
  let theme;
  try { theme = localStorage.getItem('theme'); } catch { /* almacenamiento bloqueado */ }
  theme ||= matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
})();
