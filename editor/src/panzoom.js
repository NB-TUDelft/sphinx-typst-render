// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable pan/zoom viewport controller and minimalistic floating zoom bar.
// Layout-scaled zoom: the content is sized wider (width = zoom * 100%) inside
// an overflow:auto stage, so text re-renders as crisp vectors at every zoom
// level instead of being bitmap-stretched by a transform. Panning is native
// 2D scrolling (wheel/trackpad plus drag-to-pan via scrollLeft/scrollTop).

import { $ } from './util.js';

export function createPanZoom({
  stageEl,
  contentEl,
  min = 1,
  max = 3,
  step = 0.25,
  ignoreSelector = 'input, textarea, button',
} = {}) {
  let zoom = min;
  let suppressClickUntil = 0;
  let outBtn = null;
  let resetBtn = null;
  let inBtn = null;

  function syncWidth() {
    // Clear any legacy transform so zoom is purely layout-driven (crisp text).
    contentEl.style.transform = '';
    if (zoom > min) contentEl.style.width = `${zoom * 100}%`;
    else contentEl.style.width = '';
  }

  function apply() {
    zoom = Math.max(min, Math.min(max, Math.round(zoom * 100) / 100));
    syncWidth();
    const zoomed = zoom > min;
    stageEl.classList.toggle('lb-pv-zoomed', zoomed);
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(zoom * 100)}%`;
      resetBtn.disabled = !zoomed;
    }
    if (outBtn) outBtn.disabled = zoom <= min;
    if (inBtn) inBtn.disabled = zoom >= max;
  }

  // Keep the fractional scroll-anchor (default: viewport centre) stable
  // across a zoom step so zooming does not jump to the top-left corner.
  function setZoom(nextZoom, anchor = null) {
    const target = Math.max(min, Math.min(max, Math.round(nextZoom * 100) / 100));
    const sw = stageEl.scrollWidth || 1;
    const sh = stageEl.scrollHeight || 1;
    const ax = anchor?.x ?? (stageEl.scrollLeft + stageEl.clientWidth / 2) / sw;
    const ay = anchor?.y ?? (stageEl.scrollTop + stageEl.clientHeight / 2) / sh;
    zoom = target;
    apply();
    const nsw = stageEl.scrollWidth || 1;
    const nsh = stageEl.scrollHeight || 1;
    stageEl.scrollLeft = ax * nsw - stageEl.clientWidth / 2;
    stageEl.scrollTop = ay * nsh - stageEl.clientHeight / 2;
  }

  function reset() {
    zoom = min;
    apply();
    stageEl.scrollLeft = 0;
    stageEl.scrollTop = 0;
  }

  stageEl.addEventListener(
    'click',
    (e) => {
      if (performance.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );

  stageEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || zoom <= min) return;
    if (e.target.closest(ignoreSelector)) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = stageEl.scrollLeft;
    const origTop = stageEl.scrollTop;
    let moved = false;
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        stageEl.classList.add('lb-pv-panning');
      }
      if (!moved) return;
      ev.preventDefault();
      stageEl.scrollLeft = origLeft - dx;
      stageEl.scrollTop = origTop - dy;
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      stageEl.classList.remove('lb-pv-panning');
      if (moved) suppressClickUntil = performance.now() + 80;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  });

  // Ctrl/Cmd+wheel zooms (anchored at the cursor); a plain wheel/trackpad
  // scroll is left to the browser so the zoomed stage pans natively in 2D.
  stageEl.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = stageEl.getBoundingClientRect();
      const sw = stageEl.scrollWidth || 1;
      const sh = stageEl.scrollHeight || 1;
      const anchor = {
        x: (e.clientX - r.left + stageEl.scrollLeft) / sw,
        y: (e.clientY - r.top + stageEl.scrollTop) / sh,
      };
      const delta = e.deltaY < 0 ? step : -step;
      setZoom(zoom + delta, anchor);
    },
    { passive: false },
  );

  stageEl.addEventListener('dblclick', (e) => {
    if (e.target.closest(ignoreSelector)) return;
    if (zoom > min) setZoom(min);
  });

  function buildZoomBar({
    outId = 'lbPvZoomOut',
    resetId = 'lbPvZoomReset',
    inId = 'lbPvZoomIn',
    ariaLabel = 'Preview zoom',
  } = {}) {
    outBtn = $(
      'button',
      {
        id: outId,
        type: 'button',
        class: 'lb-pv-zoom-btn',
        'aria-label': 'Zoom out preview',
        title: 'Zoom out',
        onclick: () => setZoom(zoom - step),
      },
      '−',
    );
    resetBtn = $(
      'button',
      {
        id: resetId,
        type: 'button',
        class: 'lb-pv-zoom-val',
        'aria-label': 'Reset preview zoom',
        title: 'Reset zoom (100%)',
        onclick: () => setZoom(min),
      },
      '100%',
    );
    inBtn = $(
      'button',
      {
        id: inId,
        type: 'button',
        class: 'lb-pv-zoom-btn',
        'aria-label': 'Zoom in preview',
        title: 'Zoom in',
        onclick: () => setZoom(zoom + step),
      },
      '+',
    );
    apply();
    return $('div', { class: 'lb-pv-zoom', role: 'group', 'aria-label': ariaLabel }, outBtn, resetBtn, inBtn);
  }

  return {
    get zoom() {
      return zoom;
    },
    apply,
    setZoom,
    reset,
    buildZoomBar,
  };
}
