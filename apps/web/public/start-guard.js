// Puts a message and a reload button on screen when the app can't: its files didn't load, it never
// finished starting, or an error took down all of it. Outside the bundle, so it works without it.
(() => {
  const SLOW_MS = 20_000;
  const EMPTY_MS = 2_000;
  const root = document.getElementById('root');
  const texts = JSON.parse(document.getElementById('start-guard-texts').textContent);
  let language = navigator.language;
  try {
    language = localStorage.getItem('wz_language') || language;
  } catch {
    // Storage is blocked
  }
  // zh-CN and zh read the zh-Hans texts
  const withScript = () => {
    try {
      const locale = new Intl.Locale(language).maximize();
      return `${locale.language}-${locale.script}`;
    } catch {
      return '';
    }
  };
  const text = texts[language.slice(0, 2)] || texts[withScript()] || texts.en;
  let reason = '';
  let panel = null;
  let emptyTimer;

  const starting = () => document.getElementById('loading-shell') !== null;
  const add = (parent, tag, style, content) => {
    const element = document.createElement(tag);
    Object.assign(element.style, style);
    if (content) element.textContent = content;
    parent.append(element);
    return element;
  };

  const show = (title) => {
    panel?.remove();
    panel = add(document.body, 'div', {
      position: 'fixed',
      inset: '0',
      zIndex: '100000',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '16px',
      padding: '2rem',
      background: '#1a1b1e',
      color: '#f2f3f5',
      font: '16px system-ui, sans-serif',
      textAlign: 'center',
    });
    panel.setAttribute('role', 'alert');
    // The window has no title bar of its own to move it by
    panel.setAttribute('data-tauri-drag-region', '');
    add(panel, 'div', { fontWeight: '600' }, title);
    if (reason) {
      const details = {
        maxWidth: '480px',
        color: '#b5bac1',
        font: '13px ui-monospace, monospace',
        overflowWrap: 'anywhere',
      };
      add(panel, 'div', details, reason.slice(0, 300));
    }
    const reload = add(
      panel,
      'button',
      {
        padding: '8px 20px',
        border: '0',
        borderRadius: '8px',
        background: '#f2f3f5',
        color: '#1a1b1e',
        font: '600 14px system-ui, sans-serif',
        cursor: 'pointer',
      },
      text.reload
    );
    reload.type = 'button';
    reload.addEventListener('click', () => location.reload());
  };

  window.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLScriptElement) {
        reason = event.target.src;
        if (starting()) show(text.failed);
        return;
      }
      if (event.message) reason = event.message;
    },
    true
  );
  window.addEventListener('unhandledrejection', (event) => {
    if (starting()) reason = String(event.reason?.message ?? event.reason);
  });

  setTimeout(() => {
    if (starting() && !panel) show(reason ? text.failed : text.slow);
  }, SLOW_MS);

  new MutationObserver(() => {
    clearTimeout(emptyTimer);
    if (root.childElementCount > 0) {
      if (!starting()) {
        panel?.remove();
        panel = null;
        reason = '';
      }
      return;
    }
    emptyTimer = setTimeout(() => show(text.failed), EMPTY_MS);
  }).observe(root, { childList: true });
})();
