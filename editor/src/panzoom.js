// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable pan/zoom viewport controller and minimalistic floating zoom bar.
// Manages zoom clamping, drag-to-pan (ignoring interactive descendants),
// Ctrl/Cmd+wheel zoom, double-click reset, and post-drag click suppression.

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
  let panX = 0;
  let panY = 0;
  let suppressClickUntil = 0;
  let outBtn = null;
  let resetBtn = null;
  let inBtn = null;

  function apply() {
    zoom = Math.max(min, Math.min(max, Math.round(zoom * 100) / 100));
    if (zoom <= min) {
      panX = 0;
      panY = 0;
    } else {
      const r = stageEl.getBoundingClientRect();
      const maxX = ((zoom - 1) * r.width) / 2 + 24;
      const maxY = ((zoom - 1) * r.height) / 2 + 24;
      panX = Math.max(-maxX, Math.min(maxX, panX));
      panY = Math.max(-maxY, Math.min(maxY, panY));
    }
    const zoomed = zoom > min;
    stageEl.classList.toggle('lb-pv-zoomed', zoomed);
    contentEl.style.transform = zoomed ? `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})` : '';
    if (resetBtn) {
      resetBtn.textContent = `${Math.round(zoom * 100)}%`;
      resetBtn.disabled = !zoomed;
    }
    if (outBtn) outBtn.disabled = zoom <= min;
    if (inBtn) inBtn.disabled = zoom >= max;
  }

  function setZoom(nextZoom) {
    zoom = nextZoom;
    apply();
  }

  function reset() {
    zoom = min;
    panX = 0;
    panY = 0;
    apply();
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
    const origX = panX;
    const origY = panY;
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
      panX = origX + dx;
      panY = origY + dy;
      apply();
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

  stageEl.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? step : -step;
      setZoom(zoom + delta);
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
