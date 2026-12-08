// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable pan/zoom viewport controller and minimalistic floating zoom bar.
// Layout-scaled zoom: sets CSS custom property --pv-zoom inside an overflow:auto
// container-query stage so text re-renders as crisp vectors at every zoom level
// instead of being bitmap-stretched by a transform. Panning is native 2D
// scrolling (wheel/trackpad plus drag-to-pan via scrollLeft/scrollTop).

import { $ } from './util.js';

export function createPanZoom({ stageEl, contentEl, min = 1, max = 3, step = 0.25, ignoreSelector = 'input, textarea, button' } = {}) {
  let zoom = min;
  let suppressClickUntil = 0;
  let hovered = false;
  let outBtn = null;
  let resetBtn = null;
  let inBtn = null;

  function syncScale() {
    // Clear legacy transform/width so zoom scales .lb-page-preview via --pv-zoom
    // (crisp vector text + true 2D overflow without drifting sideways).
    contentEl.style.transform = '';
    contentEl.style.width = '';
    contentEl.style.setProperty('--pv-zoom', String(zoom));
  }

  function apply() {
    zoom = Math.max(min, Math.min(max, Math.round(zoom * 100) / 100));
    syncScale();
    const zoomed = zoom > min;
    stageEl.classList.toggle('lb-pv-zoomed', zoomed);
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(zoom * 100)}%`;
      resetBtn.disabled = !zoomed;
    }
    if (outBtn) outBtn.disabled = zoom <= min;
    if (inBtn) inBtn.disabled = zoom >= max;
  }

  // Keep the fractional scroll-anchor (default: viewport centre; cursor on
  // Ctrl+wheel) stable under the same viewport coordinate across a zoom step.
  function setZoom(nextZoom, anchor = null) {
    const target = Math.max(min, Math.min(max, Math.round(nextZoom * 100) / 100));
    const sw = stageEl.scrollWidth || 1;
    const sh = stageEl.scrollHeight || 1;
    const viewX = anchor?.viewX ?? stageEl.clientWidth / 2;
    const viewY = anchor?.viewY ?? stageEl.clientHeight / 2;
    const ax = anchor?.x ?? (stageEl.scrollLeft + viewX) / sw;
    const ay = anchor?.y ?? (stageEl.scrollTop + viewY) / sh;
    zoom = target;
    apply();
    const nsw = stageEl.scrollWidth || 1;
    const nsh = stageEl.scrollHeight || 1;
    stageEl.scrollLeft = ax * nsw - viewX;
    stageEl.scrollTop = ay * nsh - viewY;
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
      globalThis.removeEventListener('pointermove', onMove);
      globalThis.removeEventListener('pointerup', onEnd);
      globalThis.removeEventListener('pointercancel', onEnd);
      stageEl.classList.remove('lb-pv-panning');
      if (moved) suppressClickUntil = performance.now() + 80;
    };
    globalThis.addEventListener('pointermove', onMove);
    globalThis.addEventListener('pointerup', onEnd);
    globalThis.addEventListener('pointercancel', onEnd);
  });

  // Ctrl/Cmd+wheel zooms (anchored under the cursor); a plain wheel/trackpad
  // scroll is left to the browser so the zoomed stage pans natively in 2D.
  stageEl.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = stageEl.getBoundingClientRect();
      const sw = stageEl.scrollWidth || 1;
      const sh = stageEl.scrollHeight || 1;
      const viewX = e.clientX - r.left;
      const viewY = e.clientY - r.top;
      const anchor = {
        x: (viewX + stageEl.scrollLeft) / sw,
        y: (viewY + stageEl.scrollTop) / sh,
        viewX,
        viewY,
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

  // Track hover so Ctrl/Cmd + '+' / '-' / '0' zooms the preview itself instead
  // of zooming the surrounding browser UI when hovering or focused on it.
  stageEl.addEventListener('pointerenter', () => {
    hovered = true;
  });
  stageEl.addEventListener('pointerleave', () => {
    hovered = false;
  });

  const onKeyDown = (e) => {
    if (!stageEl.isConnected) {
      globalThis.removeEventListener?.('keydown', onKeyDown, true);
      return;
    }
    if ((!e.ctrlKey && !e.metaKey) || e.altKey) return;
    const focused = typeof document !== 'undefined' && document.activeElement && stageEl.contains(document.activeElement);
    if (!hovered && !focused) return;
    if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
      e.preventDefault();
      e.stopImmediatePropagation();
      setZoom(zoom + step);
    } else if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
      e.preventDefault();
      e.stopImmediatePropagation();
      setZoom(zoom - step);
    } else if (e.key === '0' || e.code === 'Numpad0') {
      e.preventDefault();
      e.stopImmediatePropagation();
      reset();
    }
  };
  globalThis.addEventListener?.('keydown', onKeyDown, true);

  function buildZoomBar({ outId = 'lbPvZoomOut', resetId = 'lbPvZoomReset', inId = 'lbPvZoomIn', ariaLabel = 'Preview zoom' } = {}) {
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

  function destroy() {
    globalThis.removeEventListener?.('keydown', onKeyDown, true);
  }

  return {
    get zoom() {
      return zoom;
    },
    apply,
    setZoom,
    reset,
    destroy,
    buildZoomBar,
  };
}
