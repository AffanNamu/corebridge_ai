// ARO layer for the Video Studio editor (LYRICS Studio). Copied next to the editor by tool/sync_video_studio.sh and
// loaded in <head>, before the editor's own scripts. It makes the editor look and behave like part of ARO AI:
//  - the theme follows the app (?theme=dark|light in the app; the page's data-theme on the web, live);
//  - it is called "Video Studio", and ARO's own header replaces the editor's;
//  - no text selection or long-press menus on controls, no pinch zoom.
(() => {
  const root = document.documentElement;
  const params = new URLSearchParams(location.search);
  const host = (() => { try { return window.parent !== window ? window.parent.document.documentElement : null; } catch { return null; } })();

  root.dataset.aroEmbedded = params.get('host') || (host ? 'web' : 'app');

  function setTheme(t) {
    if (t === 'light' || t === 'dark') root.dataset.aroTheme = t;
  }
  setTheme(params.get('theme') || (host && host.dataset.theme) || 'dark');
  // The web app can switch theme while the editor is open.
  if (host) new MutationObserver(() => setTheme(host.dataset.theme)).observe(host, { attributes: true, attributeFilter: ['data-theme'] });
  // The phone app switches it with AroStudio.setTheme('light').
  window.AroStudio = Object.assign(window.AroStudio || {}, { setTheme });

  // Its name in ARO AI.
  const NAME = 'Video Studio';
  const rename = (s) => s.replace(/LYRICS Studio/g, NAME);
  document.title = NAME;
  new MutationObserver(() => {
    if (document.title.includes('LYRICS')) document.title = rename(document.title);
  }).observe(document.querySelector('title') || root, { childList: true, subtree: true, characterData: true });

  // No pinch zoom, no long-press menus outside text fields.
  const vp = document.querySelector('meta[name=viewport]');
  if (vp) vp.content = 'width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover';
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('input,textarea,[contenteditable]')) e.preventDefault();
  });
  document.addEventListener('gesturestart', (e) => e.preventDefault());
})();
