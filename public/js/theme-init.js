// Applies the saved theme before first paint (no light/dark flash).
try {
  var s = JSON.parse(localStorage.getItem('rt.settings') || '{}');
  if (s.theme === 'light' || s.theme === 'dark') document.documentElement.dataset.theme = s.theme;
} catch (e) { /* storage unavailable */ }
