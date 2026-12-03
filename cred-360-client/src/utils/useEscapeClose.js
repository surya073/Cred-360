import { useEffect } from 'react';

// Esc closes the top-most dialog or side panel, app-wide. Every dialog here closes when its dark backdrop is
// clicked, so Esc just "clicks" the last (top-most) backdrop on the page; no per-dialog code is needed.
// The global search box handles its own Esc, and typing in a field is left alone for IME / autocomplete.
const BACKDROPS = '.modal-overlay, .eu-modal-backdrop, .sa-overlay, .offcanvas-backdrop.open, .eu-offcanvas-backdrop.open';

export default function useEscapeClose() {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('.gs-modal-backdrop')) return;
      const all = document.querySelectorAll(BACKDROPS);
      const top = all[all.length - 1];
      if (!top) return;
      e.preventDefault();
      top.click();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}
