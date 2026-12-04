// SPDX-License-Identifier: AGPL-3.0-or-later

import { app } from './state.js';
import { boxOf, fitsAt, LEAD, loadFieldFont, loadNotoRegular, notoHas, PAD, splitPoint, startSize, wrapLines } from './text.js';
import { $ } from './util.js';

// -------------------------------------------------------------- live hints
// While typing, measure with the same font and fitting rules as the export:
// single-line boxes stop at what fits at 6 pt; every box shows "~N characters
// left" from 10 left (about: the count depends on how wide the letters are);
// multi-line text that will not fit is marked yellow (unless DoNotScroll is set,
// in which case input stops at what fits).
const HINT_FROM = 10;
const DO_NOT_SCROLL = 1 << 23;
let measurer = null;

function findCmapTable(v) {
  const numTables = v.getUint16(4);
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (v.getUint32(off) === 0x636d6170) return v.getUint32(off + 8);
  }
  return 0;
}

function searchCmap12(v, sub, cp) {
  const n = v.getUint32(sub + 12);
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const g = sub + 16 + mid * 12;
    const start = v.getUint32(g);
    const end = v.getUint32(g + 4);
    if (cp < start) hi = mid - 1;
    else if (cp > end) lo = mid + 1;
    else return true;
  }
  return false;
}

function searchCmap4(v, sub, cp) {
  if (cp > 0xffff) return false;
  const segCount = v.getUint16(sub + 6) >> 1;
  const endBase = sub + 14;
  const startBase = endBase + segCount * 2 + 2;
  const deltaBase = startBase + segCount * 2;
  const rangeBase = deltaBase + segCount * 2;
  let lo = 0;
  let hi = segCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp > v.getUint16(endBase + mid * 2)) {
      lo = mid + 1;
      continue;
    }
    const start = v.getUint16(startBase + mid * 2);
    if (cp < start) {
      hi = mid - 1;
      continue;
    }
    const ro = v.getUint16(rangeBase + mid * 2);
    if (ro === 0) return ((cp + v.getInt16(deltaBase + mid * 2)) & 0xffff) !== 0;
    return v.getUint16(rangeBase + mid * 2 + ro + (cp - start) * 2) !== 0;
  }
  return false;
}

// Reads a TTF/OTF cmap table directly so liveFont() knows exact glyph support
// without browser 2D canvas OS-font fallback masking missing glyphs.
function sfntHasGlyph(buf) {
  const v = new DataView(buf);
  const cmapOff = findCmapTable(v);
  if (!cmapOff) return () => false;
  const subCount = v.getUint16(cmapOff + 2);
  let f12 = 0;
  let f4 = 0;
  for (let i = 0; i < subCount; i++) {
    const rec = cmapOff + 4 + i * 8;
    const pid = v.getUint16(rec);
    const eid = v.getUint16(rec + 2);
    const sub = cmapOff + v.getUint32(rec + 4);
    const fmt = v.getUint16(sub);
    if (fmt === 12 && ((pid === 3 && eid === 10) || pid === 0)) f12 = sub;
    else if (fmt === 4 && ((pid === 3 && eid === 1) || pid === 0)) f4 ||= sub;
  }
  if (f12) return (cp) => searchCmap12(v, f12, cp);
  if (f4) return (cp) => searchCmap4(v, f4, cp);
  return () => false;
}

export async function liveFont() {
  if (measurer) return measurer;
  const bytes = await loadFieldFont();
  const face = new FontFace('LbLiberation', bytes.slice(0));
  await face.load();
  document.fonts.add(face);
  const cx = document.createElement('canvas').getContext('2d');
  const libHas = sfntHasGlyph(bytes);
  const pendingCallbacks = new Set();
  let notoState = 'idle'; // 'idle' | 'loading' | 'loaded' | 'failed'
  let notoPromise = null;

  const loadNoto = (onLoaded) => {
    if (notoState === 'loaded' || notoState === 'failed') return false;
    if (onLoaded) pendingCallbacks.add(onLoaded);
    if (!notoPromise) {
      notoState = 'loading';
      notoPromise = loadNotoRegular()
        .then(async (buf) => {
          const f = new FontFace('LbNoto', buf.slice(0));
          await f.load();
          document.fonts.add(f);
          notoState = 'loaded';
        })
        .catch((err) => {
          notoState = 'failed';
          console.warn('[typst-editor] fallback font LbNoto', err);
        })
        .finally(() => {
          for (const cb of [...pendingCallbacks]) cb();
          pendingCallbacks.clear();
          notoPromise = null;
        });
    }
    return true;
  };

  // pt and px scale alike, so a width at "size px" is the width at size pt.
  measurer = {
    widthOfTextAtSize: (s, size, bold = false) => {
      cx.font = `${bold ? 'bold ' : ''}${size}px LbLiberation, LbNoto`;
      return cx.measureText(s).width;
    },
    ensureFor: (text, onLoaded) => {
      if (notoState === 'loaded' || notoState === 'failed') return false;
      for (const ch of String(text || '')) {
        const cp = ch.codePointAt(0);
        if (cp <= 0x7e || ch === '\n' || ch === '\r' || libHas(cp) || !notoHas(cp)) continue;
        return loadNoto(onLoaded);
      }
      return false;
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
export const clearLiveUpdates = () => liveUpdates.clear();
let zoomFrame = 0;
export const onZoom = () => {
  cancelAnimationFrame(zoomFrame);
  zoomFrame = requestAnimationFrame(() => {
    for (const u of liveUpdates) u();
  });
};
// pdfDocument -> {pageNumber -> Promise<[{id, rect, multi, doNotScroll, start}]>}. Kept per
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
              doNotScroll = !!(x.fieldFlags & DO_NOT_SCROLL);
            return { id: x.id, rect: x.rect, multi, doNotScroll, b, start: startSize(multi ? 4096 : 0, x.defaultAppearanceData?.fontSize || 0, b.h) };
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
  const cut = splitPoint(font, text, w, h, size, f.doNotScroll ? 0 : 1);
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
  const enforceDoNotScroll = (text, pending) => {
    if (!f.doNotScroll || pending) return text;
    const target = f.multi ? text : text.replaceAll('\n', ' ');
    const overflowsDom = f.multi && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1;
    if (fitsAt(font, target, f.multi, f.b.w, f.b.h, f.start) && !overflowsDom) return target;
    const origSel = el.selectionStart;
    const chars = [...target];
    let lo = 0;
    let hi = chars.length;
    let trimmed = '';
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const cand = chars.slice(0, mid).join('').trimEnd();
      let ok = fitsAt(font, cand, f.multi, f.b.w, f.b.h, f.start);
      if (ok && f.multi && el.clientHeight > 0) {
        el.value = cand;
        ok = el.scrollHeight <= el.clientHeight + 1;
      }
      if (ok) {
        trimmed = cand;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const pos = Math.min(origSel ?? trimmed.length, trimmed.length);
    el.value = trimmed;
    if (document.activeElement === el) {
      try {
        el.setSelectionRange(pos, pos);
      } catch (_) {}
    }
    el.dataset.lbTruncating = '1';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    delete el.dataset.lbTruncating;
    return trimmed;
  };
  const update = (fromInput = false) => {
    if (!el.isConnected) {
      liveUpdates.delete(update);
      return;
    }
    if (el.dataset.lbTruncating) return;
    el.style.fontSize = scaled(f.start); // always the box's own size; shrinking is an export choice
    if (f.multi && f.doNotScroll) {
      el.style.fontFamily = 'LbLiberation, LbNoto, sans-serif';
      el.style.lineHeight = String(LEAD);
      el.style.padding = scaled(PAD);
      el.style.overflow = 'hidden';
    }
    let text = el.value.replace(/\r\n?/g, '\n');
    const pending = font.ensureFor(text, () => update(fromInput));
    if (fromInput) text = enforceDoNotScroll(text, pending);
    const m = measure(f, font, text);
    if (!f.multi && !f.doNotScroll) capLength(el, text, m);
    markMoving(box, text, f.multi && !f.doNotScroll ? m.cut : undefined); // yellow mark on the part that moves
    // the hint, only while this box has focus, and one at a time
    const focused = document.activeElement === el;
    if (focused) removeOtherHints(box.hint);
    const msg = focused ? hintMessage(m, f.doNotScroll) : null;
    showHint(box, msg, (!f.doNotScroll && m.moved) || m.left <= 0, place);
  };
  liveUpdates.add(update);
  el.addEventListener('input', () => update(true));
  el.addEventListener('focus', () => update(false));
  el.addEventListener('blur', () => update(false));
  el.addEventListener('scroll', () => {
    if (box.mirror) box.mirror.scrollTop = el.scrollTop;
  });
  update(false);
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
function hintMessage(m, doNotScroll = false) {
  if (!doNotScroll && m.moved) return 'Too long for this box. When you export, the yellow part moves to an extra page, after a full stop or a new line.';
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
