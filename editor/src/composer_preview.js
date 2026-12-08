// SPDX-License-Identifier: AGPL-3.0-or-later
// To-scale HTML preview renderer and live inline table-cell editor for the
// Add/Edit page composer. Computes geometry via layout.js, clamps table-cell
// text with live font metrics, and delegates state mutations through `ctx`.

import { CELL_INSET, HEADER_H, LARGE_ROW_H, layoutPage, MARGIN, ROW_H, tableColWidths, toPct } from './layout.js';
import { fitSize } from './text.js';
import { $ } from './util.js';

const CELL_TIP = 'Typed text becomes a fixed label on the page (leave blank for a fill-in box).';
const CELL_FULL_TIP = 'Cell is full. Shorten the text or make room.';

const pctStyle = (box) => ({
  left: `${box.left}%`,
  top: `${box.top}%`,
  width: `${box.width}%`,
  height: `${box.height}%`,
});

const boldMeasurer = (font) => ({ widthOfTextAtSize: (s, size) => font.widthOfTextAtSize(s, size, true) });

function cellFits(t, dataWidths, font, isHeader, r, c) {
  const boxW = dataWidths[c] - 2 * CELL_INSET;
  if (isHeader) {
    const hText = String(t.headers[c] ?? '').replace(/\r\n?/g, '\n');
    return !hText.trim() || fitSize(boldMeasurer(font), hText.replaceAll('\n', ' '), false, boxW, HEADER_H - 2 * CELL_INSET, 9) !== null;
  }
  const lText = String(t.labels[r]?.[c] ?? '').replace(/\r\n?/g, '\n');
  if (!lText.trim()) return true;
  const bodyH = (t.largeRows ? LARGE_ROW_H : ROW_H) - 2 * CELL_INSET;
  return fitSize(font, t.largeRows ? lText : lText.replaceAll('\n', ' '), t.largeRows, boxW, bodyH, 9, { maxLines: t.largeRows ? 2 : 0 }) !== null;
}

const dataWidthsOf = (t, cw) => {
  const all = tableColWidths(t, cw);
  return t.numbered ? all.slice(1) : all;
};

function tableLabelsFit(t, dataWidths, font, skip = null) {
  if (!font) return true;
  for (let c = 0; c < t.cols; c++) {
    if (!skip?.has(`h:${c}`) && !cellFits(t, dataWidths, font, true, 0, c)) return false;
    for (let r = 0; r < t.rows; r++) {
      if (!skip?.has(`${r}:${c}`) && !cellFits(t, dataWidths, font, false, r, c)) return false;
    }
  }
  return true;
}

function snapshotOverflowing(t, font, selfIsHeader, selfR, selfC, cw) {
  const skip = new Set();
  if (!font) return skip;
  const widths = dataWidthsOf(t, cw);
  for (let c = 0; c < t.cols; c++) {
    if (!(selfIsHeader && c === selfC) && !cellFits(t, widths, font, true, 0, c)) skip.add(`h:${c}`);
    for (let r = 0; r < t.rows; r++) {
      if (!(!selfIsHeader && r === selfR && c === selfC) && !cellFits(t, widths, font, false, r, c)) skip.add(`${r}:${c}`);
    }
  }
  return skip;
}

function fitLabelPrefix(t, assign, text, font, skip, cw) {
  const chars = [...text];
  let lo = 0;
  let hi = chars.length;
  let best = '';
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = chars.slice(0, mid).join('');
    assign(candidate);
    if (tableLabelsFit(t, dataWidthsOf(t, cw), font, skip)) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function showCellTip(st, sheet, cellEl, msg = CELL_TIP) {
  sheet.querySelector('.lb-pv-cell-hint')?.remove();
  if (!cellEl || st.checking) return;
  const tip = $('div', { class: 'lb-pv-cell-hint', role: 'status' }, msg);
  // Zoom is layout-driven (the sheet itself is sized up), so rects are
  // already in the sheet's own CSS pixels: no zoom compensation needed.
  const cr = cellEl.getBoundingClientRect();
  const sr = sheet.getBoundingClientRect();
  const sw = sr.width;
  const sh = sr.height;
  const left = Math.max(4, Math.min(sw - 170, cr.left - sr.left));
  const below = cr.bottom - sr.top + 4;
  const above = cr.top - sr.top - 4;
  tip.style.left = `${left}px`;
  if (below + 34 <= sh) tip.style.top = `${below}px`;
  else tip.style.bottom = `${Math.max(4, sh - above)}px`;
  sheet.append(tip);
}

// Update only the horizontal cell positions of one table when labels widen a column,
// keeping input focus undisturbed.
function syncTableColumns(st, ctx, blockIndex) {
  const lay = layoutPage(ctx.layoutSpec(), st.pageSize);
  const item = lay.items[blockIndex];
  if (item?.type !== 'table') return;
  const wrap = st.previewEl.querySelector(`.lb-pv-table[data-block-index="${blockIndex}"]`);
  if (!wrap) return;
  for (const hc of item.headerCells) {
    const el = wrap.querySelector(`.lb-pv-hcell[data-col="${hc.c}"]`);
    if (el) Object.assign(el.style, pctStyle(toPct(hc.rect, lay.W, lay.H)));
  }
  for (const bc of item.bodyCells) {
    const el = wrap.querySelector(`.lb-pv-bcell[data-row="${bc.r}"][data-col="${bc.c}"]`);
    if (el) Object.assign(el.style, pctStyle(toPct(bc.rect, lay.W, lay.H)));
  }
}

function renderPreviewText(st, ctx, lay, item, checkMode) {
  const box = $('div', { class: `lb-pv-box lb-pv-text${!checkMode && item.index === st.selected ? ' lb-pv-selected' : ''}`, 'data-block-index': item.index });
  Object.assign(box.style, pctStyle(toPct(item.rect, lay.W, lay.H)));
  if (!checkMode) {
    box.append($('span', { class: 'lb-pv-placeholder' }, item.label ? `${item.label} (text)` : 'Type here'));
    box.addEventListener('click', () => ctx.onPreviewSelect(item.index));
  }
  return box;
}

function renderPreviewImage(st, ctx, lay, item, checkMode) {
  const frag = document.createDocumentFragment();
  const sel = !checkMode && item.index === st.selected;
  for (const cell of item.cells) {
    const slot = $('div', { class: `lb-pv-box lb-pv-img${sel ? ' lb-pv-selected' : ''}`, 'data-block-index': item.index });
    Object.assign(slot.style, pctStyle(toPct(cell.rect, lay.W, lay.H)));
    slot.append($('span', { class: 'lb-pv-placeholder' }, 'Insert image'));
    if (!checkMode) {
      slot.addEventListener('click', () => ctx.onPreviewSelect(item.index));
    }
    frag.append(slot);
  }
  return frag;
}

function setInputValueKeepCaret(inp, val) {
  const pos = Math.min(inp.selectionStart ?? val.length, val.length);
  inp.value = val;
  if (document.activeElement !== inp) return;
  try {
    inp.setSelectionRange(pos, pos);
  } catch {
    /* selection range unavailable on detached or unsupported inputs */
  }
}

function clampTableCellValue(probe, { isHeader, r, c }, val, lastValid, font, skip, cw) {
  const mutAssign = (v) => {
    if (isHeader) probe.headers[c] = v;
    else probe.labels[r][c] = v;
  };
  if ([...val].length <= [...lastValid].length + 2) {
    mutAssign(lastValid);
    if (tableLabelsFit(probe, dataWidthsOf(probe, cw), font, skip)) return lastValid;
  }
  return fitLabelPrefix(probe, mutAssign, val, font, skip, cw);
}

function applyTableCellInput(st, ctx, dom, ref, stateRef, raw) {
  const { sheet, cell, inp } = dom;
  if (!inp.isConnected) return;
  const { blockIndex, isHeader, r, c, setVal } = ref;
  let val = raw;
  const pending = st.font?.ensureFor(val, () => {
    if (inp.isConnected) applyTableCellInput(st, ctx, dom, ref, stateRef, inp.value);
  });
  const cw = ctx.contentW();
  const curBlk = st.blocks[blockIndex];
  if (curBlk?.type !== 'table') return;
  const skip = snapshotOverflowing(curBlk, st.font, isHeader, r, c, cw);
  setVal(val);
  let full = false;
  const probe = structuredClone(st.blocks[blockIndex]);
  if (!pending && st.font && !tableLabelsFit(probe, dataWidthsOf(probe, cw), st.font, skip)) {
    full = true;
    val = clampTableCellValue(probe, ref, val, stateRef.lastValid, st.font, skip, cw);
    setVal(val);
    setInputValueKeepCaret(inp, val);
  }
  stateRef.lastValid = val;
  const filled = val.trim().length > 0;
  cell.classList.toggle('lb-pv-label-cell', filled);
  cell.classList.toggle('lb-pv-blank-cell', !filled);
  syncTableColumns(st, ctx, blockIndex);
  if (document.activeElement === inp) showCellTip(st, sheet, cell, full ? CELL_FULL_TIP : CELL_TIP);
}

function wireTableCellInput(st, ctx, sheet, cell, inp, { blockIndex, isHeader, r, c, initialText }) {
  const assign = (blk, val) => {
    if (isHeader) {
      const headers = [...blk.headers];
      headers[c] = val;
      return { ...blk, headers };
    }
    const labels = blk.labels.map((row, ri) => (ri === r ? row.map((v, ci) => (ci === c ? val : v)) : row));
    return { ...blk, labels };
  };
  const setVal = (val) => {
    const cur = st.blocks[blockIndex];
    if (!cur) return;
    ctx.onReplaceBlock(blockIndex, assign(cur, val));
  };
  const dom = { sheet, cell, inp };
  const stateRef = { lastValid: initialText };
  const ref = { blockIndex, isHeader, r, c, setVal };

  inp.addEventListener('focus', () => {
    ctx.onPreviewSelect(blockIndex);
    showCellTip(st, sheet, cell, CELL_TIP);
  });
  inp.addEventListener('blur', (e) => {
    if (!e.relatedTarget?.closest?.('.lb-pv-table')) sheet.querySelector('.lb-pv-cell-hint')?.remove();
  });
  inp.addEventListener('input', () => applyTableCellInput(st, ctx, dom, ref, stateRef, inp.value));
}

function renderPreviewHeaderCell(st, ctx, sheet, lay, item, hc, checkMode) {
  const filled = hc.text.trim().length > 0;
  const cell = $('div', {
    class: `lb-pv-hcell${filled ? ' lb-pv-label-cell' : ' lb-pv-blank-cell'}`,
    'data-col': hc.c,
    'data-r': 'h',
    'data-c': hc.c,
  });
  Object.assign(cell.style, pctStyle(toPct(hc.rect, lay.W, lay.H)));
  if (hc.isNumber) {
    cell.append($('span', { class: 'lb-pv-fixed-hdr lb-pv-num' }, '#'));
    return cell;
  }
  if (checkMode) {
    if (filled) cell.append($('span', { class: 'lb-pv-fixed-hdr' }, hc.text.trim()));
    else cell.append($('div', { class: 'lb-pv-fill-inner' }));
    return cell;
  }
  const inp = $('input', {
    type: 'text',
    class: 'lb-pv-input lb-pv-hdr-input',
    value: hc.text,
    placeholder: `Col ${hc.c + 1}`,
    title: CELL_TIP,
    'data-block': item.index,
    'data-col': hc.c,
    'aria-label': `Table ${item.index + 1} column ${hc.c + 1} heading`,
  });
  wireTableCellInput(st, ctx, sheet, cell, inp, { blockIndex: item.index, isHeader: true, r: 0, c: hc.c, initialText: hc.text });
  cell.append(inp);
  return cell;
}

function renderPreviewBodyCell(st, ctx, sheet, lay, item, bc, checkMode) {
  const filled = bc.text.trim().length > 0;
  const cell = $('div', {
    class: `lb-pv-bcell${filled ? ' lb-pv-label-cell' : ' lb-pv-blank-cell'}`,
    'data-row': bc.r,
    'data-col': bc.c,
    'data-r': bc.r,
    'data-c': bc.c,
  });
  Object.assign(cell.style, pctStyle(toPct(bc.rect, lay.W, lay.H)));
  if (bc.isNumber) {
    cell.append($('span', { class: 'lb-pv-fixed-lbl lb-pv-num' }, bc.text));
    return cell;
  }
  if (checkMode) {
    if (bc.isLabel) cell.append($('span', { class: 'lb-pv-fixed-lbl' }, bc.text.trim()));
    else cell.append($('div', { class: 'lb-pv-fill-inner' }));
    return cell;
  }
  const tag = item.largeRows ? 'textarea' : 'input';
  const attrs = {
    class: `lb-pv-input${bc.c === 0 ? ' lb-pv-row-input' : ' lb-pv-cell-input'}`,
    title: CELL_TIP,
    'data-block': item.index,
    'data-row': bc.r,
    'data-col': bc.c,
    'aria-label': `Table ${item.index + 1} row ${bc.r + 1} column ${bc.c + 1}`,
    ...(bc.c === 0 ? { placeholder: 'Row label' } : {}),
    ...(tag === 'input' ? { type: 'text', value: bc.text } : { rows: '2' }),
  };
  const inp = $(tag, attrs);
  if (tag === 'textarea') inp.value = bc.text;
  wireTableCellInput(st, ctx, sheet, cell, inp, { blockIndex: item.index, isHeader: false, r: bc.r, c: bc.c, initialText: bc.text });
  cell.append(inp);
  return cell;
}

function renderPreviewTable(st, ctx, sheet, lay, item, checkMode) {
  const wrap = $('div', {
    class: `lb-pv-table${!checkMode && item.index === st.selected ? ' lb-pv-selected' : ''}`,
    'data-block-index': item.index,
    ...(item.largeRows ? { 'data-big': '1' } : {}),
  });
  const frame = $('div', { class: 'lb-pv-table-frame' });
  Object.assign(frame.style, pctStyle(toPct(item.rect, lay.W, lay.H)));
  wrap.append(frame);
  for (const hc of item.headerCells) wrap.append(renderPreviewHeaderCell(st, ctx, sheet, lay, item, hc, checkMode));
  for (const bc of item.bodyCells) wrap.append(renderPreviewBodyCell(st, ctx, sheet, lay, item, bc, checkMode));
  return wrap;
}

export function markPreviewSelection(st) {
  st.previewEl.querySelectorAll('[data-block-index]').forEach((el) => {
    const isSel = Number(el.dataset.blockIndex) === st.selected;
    if (el.classList.contains('lb-pv-box') || el.classList.contains('lb-pv-table')) el.classList.toggle('lb-pv-selected', isSel);
  });
}

function appendPreviewItem(st, ctx, sheet, lay, item, checkMode) {
  if (item.label && item.labelY !== null) {
    const lbl = $('div', { class: 'lb-pv-label', 'data-block-index': item.index }, item.label);
    Object.assign(lbl.style, {
      left: `${(item.rect[0] / lay.W) * 100}%`,
      width: `${((item.rect[2] - item.rect[0]) / lay.W) * 100}%`,
      top: `${((lay.H - item.labelY - 10) / lay.H) * 100}%`,
    });
    sheet.append(lbl);
  }
  if (item.type === 'text') sheet.append(renderPreviewText(st, ctx, lay, item, checkMode));
  else if (item.type === 'image') sheet.append(renderPreviewImage(st, ctx, lay, item, checkMode));
  else sheet.append(renderPreviewTable(st, ctx, sheet, lay, item, checkMode));
}

export function updatePreviewMeta(st, checkMode) {
  if (!st.capEl) return;
  if (checkMode) st.capEl.textContent = 'Final check · fixed labels are shown as text';
  else if (st.isEdit) st.capEl.textContent = `Preview · editing page ${st.pageNumber}`;
  else st.capEl.textContent = 'Preview · added after the last page';
}

export function renderPreviewPane(st, ctx, checkMode, blocksOverride = null) {
  const blocks = blocksOverride || st.blocks;
  const lay = layoutPage(ctx.layoutSpec(blocks), st.pageSize);
  const sheet = $('div', { id: 'lbAddPagePreview', class: `lb-page-preview${checkMode ? ' lb-pv-check' : ''}`, 'data-mode': checkMode ? 'check' : 'edit' });
  sheet.style.aspectRatio = `${lay.W} / ${lay.H}`;
  sheet.style.setProperty('--pv-w', String(lay.W));
  sheet.style.setProperty('--pv-ar', String(lay.W / lay.H));

  const missingCustom = st.titleMode === 'custom' && !st.customTitle.trim();
  const head = $('div', { class: `lb-pv-heading${missingCustom ? ' lb-pv-heading-empty' : ''}` }, missingCustom ? 'Custom title…' : lay.title);
  Object.assign(head.style, {
    left: `${(lay.heading.x / lay.W) * 100}%`,
    right: `${(lay.heading.x / lay.W) * 100}%`,
    top: `${((lay.H - lay.heading.yTop - 12) / lay.H) * 100}%`,
  });
  sheet.append(head);
  if (lay.subtitle) {
    const sub = $('div', { class: 'lb-pv-sub' }, lay.subtitle);
    Object.assign(sub.style, {
      left: `${(lay.heading.x / lay.W) * 100}%`,
      right: `${(lay.heading.x / lay.W) * 100}%`,
      top: `${((lay.H - lay.heading.subY - 8) / lay.H) * 100}%`,
    });
    sheet.append(sub);
  }
  if (!blocks.length) {
    const empty = $('div', { class: 'lb-pv-empty' }, 'Empty page — add blocks on the left');
    Object.assign(empty.style, pctStyle(toPct([MARGIN, lay.contentBottom, lay.W - MARGIN, lay.contentTop], lay.W, lay.H)));
    sheet.append(empty);
  }
  for (const item of lay.items) appendPreviewItem(st, ctx, sheet, lay, item, checkMode);
  st.pvPanEl.replaceChildren(sheet);
  st.panZoom.apply();
  updatePreviewMeta(st, checkMode);
}

// Live-preview an image grid hovered or focused in the picker, without
// changing the chosen grid until the student clicks.
export function previewImageGrid(st, ctx, index, cols, rows) {
  const cur = st.blocks[index];
  if (cur?.type !== 'image') return;
  const trying = cols !== cur.cols || rows !== cur.rows;
  const previewBlocks = trying ? st.blocks.map((b, i) => (i === index ? { ...b, cols, rows } : b)) : st.blocks;
  renderPreviewPane(st, ctx, false, previewBlocks);
  const sheet = st.previewEl.querySelector('.lb-page-preview');
  sheet?.classList.toggle('lb-pv-trying', trying);
  if (trying && st.capEl) st.capEl.textContent = `Preview · ${cols} × ${rows}, click to choose`;
}
