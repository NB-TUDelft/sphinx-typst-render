// SPDX-License-Identifier: AGPL-3.0-or-later

import { app } from './state.js';
import { boxOf, DO_NOT_SCROLL, fitPrefix, fitsAt, LEAD, loadFieldFont, PAD, splitPoint, startSize, wrapLines } from './text.js';
import { $ } from './util.js';

// -------------------------------------------------------------- live hints
// While typing, measure with the same font and fitting rules as the export:
// single-line boxes stop at what fits at 6 pt; every box shows "~N characters
// left" from 10 left (about: the count depends on how wide the letters are);
// multi-line text that will not fit is marked yellow.
const HINT_FROM = 10;
let measurer = null;
async function liveFont() {
  if (measurer) return measurer;
  const bytes = await loadFieldFont();
  const face = new FontFace('LbLiberation', bytes.slice(0));
  await face.load();
  document.fonts.add(face);
  const cx = document.createElement('canvas').getContext('2d');
  // pt and px scale alike, so a width at "size px" is the width at size pt.
  measurer = {
    widthOfTextAtSize: (s, size) => {
      cx.font = `${size}px LbLiberation`;
      return cx.measureText(s).width;
    },
  };
  measurer.avg = (size) => measurer.widthOfTextAtSize('etaoinshrdlucmfwyp ', size) / 19;
  return measurer;
}
// pdf.js hides the form layer for a moment while it redraws at a new zoom,
// which takes the cursor out of the box being typed in. Put it back, with
// the same selection, once the box is shown again (unless the student has
// clicked somewhere else by then). Its hint then comes back with it.
export const MAX_ZOOM = 4;
// Watched until the student clicks or types somewhere else (or 10 s pass):
// pdf.js can redraw, and drop the cursor, a while after the zoom itself.
let zoomFocus = null;
export function keepFocusThroughZoom() {
  const el = document.activeElement;
  if (el?.closest?.('.annotationLayer') && 'selectionStart' in el) zoomFocus = { el, start: el.selectionStart, end: el.selectionEnd, scroll: el.scrollTop };
  if (!zoomFocus) return;
  const z = zoomFocus,
    running = !!z.until;
  z.until = performance.now() + 10000;
  if (running) return;
  const elsewhere = (e) => {
    if (!z.el.contains(e.target) && !e.ctrlKey && !e.metaKey && e.key !== 'Control') stop();
  };
  const stop = () => {
    if (zoomFocus === z) zoomFocus = null;
    document.removeEventListener('pointerdown', elsewhere, true);
    document.removeEventListener('keydown', elsewhere, true);
  };
  document.addEventListener('pointerdown', elsewhere, true);
  document.addEventListener('keydown', elsewhere, true);
  const watch = () => {
    if (zoomFocus !== z) {
      stop();
      return;
    }
    const active = document.activeElement;
    if (performance.now() > z.until || !z.el.isConnected || (active !== document.body && active !== z.el)) {
      stop();
      return;
    }
    if (active === z.el) {
      // keep the latest selection
      z.start = z.el.selectionStart;
      z.end = z.el.selectionEnd;
      z.scroll = z.el.scrollTop;
    } else if (z.el.offsetParent && getComputedStyle(z.el).visibility !== 'hidden') {
      z.el.focus({ preventScroll: true });
      try {
        z.el.setSelectionRange(z.start, z.end);
      } catch (_) {}
      z.el.scrollTop = z.scroll;
    }
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
}

// Every live box's update(). The yellow mark copies the box's font and padding
// in px, so it is redrawn after each zoom (onZoom).
const liveUpdates = new Set();
let zoomFrame = 0;
export const onZoom = () => {
  cancelAnimationFrame(zoomFrame);
  zoomFrame = requestAnimationFrame(() => {
    for (const u of liveUpdates) u();
  });
};
// pdfDocument -> {pageNumber -> Promise<[{id, rect, multi, start}]>}. Kept per
// document, because the document changes under the same page numbers: an
// export opens flattened, with no fields, before its editable layer is put
// back, and every page added or deleted reopens it.
const fieldsByDoc = new WeakMap();
function pageFields(pageNumber) {
  const doc = app().pdfDocument;
  if (!fieldsByDoc.has(doc)) fieldsByDoc.set(doc, {});
  const fieldsByPage = fieldsByDoc.get(doc);
  if (!fieldsByPage[pageNumber]) {
    fieldsByPage[pageNumber] = doc
      .getPage(pageNumber)
      .then((p) => p.getAnnotations())
      .then((list) =>
        list
          .filter((x) => x.fieldType === 'Tx' && !x.readOnly && !(x.fieldFlags & 8192) && !String(x.fieldName).startsWith('img_'))
          .map((x) => {
            const b = boxOf(x.rect),
              multi = !!x.multiLine,
              noScroll = Boolean(x.doNotScroll || x.fieldFlags & DO_NOT_SCROLL);
            return { id: x.id, rect: x.rect, multi, noScroll, b, start: startSize(multi ? 4096 : 0, x.defaultAppearanceData?.fontSize || 0, b.h) };
          }),
      );
  }
  return fieldsByPage[pageNumber];
}
// What fits, for one box and its current text.
// Measured at the box's own size: text is not shrunk while typing.
function measure(f, font, text) {
  const { w, h } = f.b,
    avail = w - 2 * PAD,
    size = f.start,
    avgS = font.avg(size);
  if (!f.multi) {
    const used = font.widthOfTextAtSize(text.replaceAll('\n', ' '), size);
    return { left: Math.floor((avail - used) / avgS) };
  }
  if (fitsAt(font, text, true, w, h, size)) {
    const lines = text ? wrapLines(text, font, size, avail) : [''];
    const room = Math.floor((h - 2 * PAD) / (size * LEAD));
    const last = font.widthOfTextAtSize(lines.at(-1), size);
    return { left: Math.floor((avail - last) / avgS) + (room - lines.length) * Math.floor(avail / avgS) };
  }
  const cut = splitPoint(font, text, w, h, size, 1);
  return { left: 0, cut, moved: text.length - cut };
}
export function attachHints(pageNumber) {
  const pv = app().pdfViewer.getPageView(pageNumber - 1);
  if (!pv?.div) return;
  Promise.all([pageFields(pageNumber), liveFont()])
    .then(([fields, font]) => {
      for (const f of fields) {
        const el = pv.div.querySelector(`.annotationLayer [data-element-id="${f.id}"]`);
        if (el && !el.dataset.lbHint) hintBox(pv, f, font, el);
      }
    })
    .catch((err) => console.warn('[typst-editor] live hints', err));
}

// Sizes and positions as calc(... * var(--total-scale-factor)), like pdf.js's
// own, so they follow the zoom without being set again.
const scaled = (px) => `calc(${px}px * var(--total-scale-factor))`;
const MIRRORED = ['font', 'letterSpacing', 'lineHeight', 'padding', 'textAlign', 'borderWidth', 'borderStyle', 'boxSizing'];

// Live hints on one box, kept up to date as the student types, focuses and zooms.
function hintBox(pv, f, font, el) {
  el.dataset.lbHint = '1';
  const box = { el, pv, mirror: null, hint: null, sbWidth: 0 };
  const place = () => {
    const v = pv.viewport;
    const [ax, ay] = v.convertToViewportPoint(f.b.x1, f.b.y1);
    const [bx, by] = v.convertToViewportPoint(f.b.x2, f.b.y2);
    return { left: scaled(Math.min(ax, bx) / v.scale), top: scaled((Math.max(ay, by) + 3) / v.scale) };
  };
  const update = () => {
    if (!el.isConnected) {
      liveUpdates.delete(update);
      return;
    }
    const text = el.value.replace(/\r\n?/g, '\n');
    el.style.fontSize = scaled(f.start); // always the box's own size; shrinking is an export choice
    if (f.multi && f.noScroll) {
      enforceNoScroll(el, text, f, font);
      return;
    }
    const m = measure(f, font, text);
    if (!f.multi) capLength(el, text, m);
    markMoving(box, text, f.multi ? m.cut : undefined); // yellow mark on the part that moves
    // the hint, only while this box has focus, and one at a time
    const focused = document.activeElement === el;
    if (focused) removeOtherHints(box.hint);
    showHint(box, focused ? hintMessage(m) : null, m.moved || m.left <= 0, place);
  };
  liveUpdates.add(update);
  el.addEventListener('input', update);
  el.addEventListener('focus', update);
  el.addEventListener('blur', update);
  el.addEventListener('scroll', () => {
    if (box.mirror) box.mirror.scrollTop = el.scrollTop;
  });
  update();
}

// A multi-line DoNotScroll box (such as a large table cell) wraps but stops
// accepting characters once full, without showing a characters-left hint.
function enforceNoScroll(el, text, f, font) {
  if (fitsAt(font, text, true, f.b.w, f.b.h, f.start)) return;
  const kept = text.slice(0, fitPrefix(font, text, f.b.w, f.b.h, f.start));
  el.value = kept;
  if (document.activeElement === el) el.setSelectionRange(kept.length, kept.length);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

// A single-line box takes no more characters than fit, nor more than its own cap.
function capLength(el, text, m) {
  if (el.dataset.lbOwnMax === undefined) el.dataset.lbOwnMax = String(el.maxLength > 0 ? el.maxLength : Infinity);
  el.maxLength = Math.min(+el.dataset.lbOwnMax, text.length + Math.max(0, m.left));
}

// A mirror of the box behind it, with the text from `cut` on marked; removed
// when nothing is cut.
function markMoving(box, text, cut) {
  const { el } = box;
  if (cut === undefined) {
    box.mirror?.remove();
    box.mirror = null;
    return;
  }
  if (!box.mirror) {
    box.mirror = $('div', { class: 'lb-mirror', 'aria-hidden': 'true' });
    el.before(box.mirror);
  }
  const mirror = box.mirror,
    cs = getComputedStyle(el);
  for (const p of MIRRORED) mirror.style[p] = cs[p];
  mirror.style.borderColor = 'transparent';
  mirror.style.right = 'auto';
  // As wide as the box minus its scrollbar, so lines wrap where the box wraps them.
  // Measured only while the box is shown: pdf.js hides the layer for a moment on zoom.
  if (el.offsetWidth) box.sbWidth = el.offsetWidth - el.clientWidth - Number.parseFloat(cs.borderLeftWidth) - Number.parseFloat(cs.borderRightWidth);
  mirror.style.width = `calc(100% - ${box.sbWidth}px)`;
  mirror.replaceChildren(document.createTextNode(text.slice(0, cut)), $('mark', {}, text.slice(cut) || ' '));
  mirror.scrollTop = el.scrollTop;
}

// What the hint says about a measured answer, or null for no hint.
function hintMessage(m) {
  if (m.moved) return 'Too long for this box. When you export, the yellow part moves to an extra page, after a full stop or a new line.';
  if (m.left <= 0) return 'This box is full. To write more, use Add page.';
  if (m.left <= HINT_FROM) return `~${m.left} characters left`;
  return null;
}

function removeOtherHints(mine) {
  for (const other of document.querySelectorAll('.lb-hint')) {
    if (other !== mine) other.remove();
  }
}

// The box's hint, placed under it, or none when `msg` is null.
function showHint(box, msg, warn, place) {
  if (!msg) {
    box.hint?.remove();
    box.hint = null;
    return;
  }
  if (!box.hint?.isConnected) {
    box.hint = $('div', { class: 'lb-hint', role: 'status' });
    box.pv.div.append(box.hint);
  }
  box.hint.className = `lb-hint${warn ? ' lb-warn' : ''}`;
  box.hint.textContent = msg;
  Object.assign(box.hint.style, place());
}
