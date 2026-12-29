(function () {
  try {
    var saved = localStorage.getItem('omni-theme') || 'system';
    var sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = saved === 'system' ? (sysDark ? 'dark' : 'light') : saved;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.classList.toggle('dark', resolved === 'dark');
  } catch (e) {}
})();
