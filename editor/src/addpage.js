// SPDX-License-Identifier: AGPL-3.0-or-later
// Flexible "Add page" / "Edit page" composer modal: mix, reorder and edit
// Text, Image and Table blocks on one page beside a live to-scale preview
// built from layout.js, with live image-grid hover preview and a centred
// check step for tables.

import { askConfirm, CUSTOM_TITLE, exerciseSelect, trapFocus } from './dialogs.js';
import { liveFont } from './hints.js';
import {
  CELL_INSET,
  cleanHeightFrac,
  defaultImageBlock,
  defaultTableBlock,
  defaultTextBlock,
  HEADER_H,
  IMG_GRID_MAX,
  imageHeightBounds,
  LABEL_MAX,
  LARGE_ROW_H,
  layoutPage,
  MARGIN,
  MAX_TABLE_ROWS,
  maxTableCols,
  nextBlockId,
  nextSeqId,
  normalizeSpec,
  normalizeTable,
  pageSize,
  ROW_H,
  TITLE_MAX,
  tableColWidths,
  toPct,
} from './layout.js';
import { GENERAL } from './state.js';
import { fitSize } from './text.js';
import { $ } from './util.js';

const CELL_TIP = 'Typed text becomes a fixed label on the page (leave blank for a fill-in box).';
const CELL_FULL_TIP = 'Cell is full. Shorten the text or make room.';

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const MINI_ICONS = {
  text: `<path ${STROKE} d="M4 2.5h6l3 3v10H4z"/><path ${STROKE} d="M6.2 8.5h4.6M6.2 11.2h4.6M6.2 13.8h3"/>`,
  image: `<path ${STROKE} d="M4 2.5h6l3 3v10H4z"/><path ${STROKE} d="M5.5 13.5l2.2-2.4 1.6 1.5 1.1-1 1.3 1.4"/><circle cx="7.4" cy="8.4" r="0.9" fill="currentColor"/>`,
  table: `<path ${STROKE} d="M4 2.5h6l3 3v10H4z"/><rect ${STROKE} x="5.8" y="8" width="5.4" height="5.4" rx="0.4"/><path ${STROKE} d="M5.8 10.2h5.4M8.5 8v5.4"/>`,
  up: `<path ${STROKE} d="M4.5 10.5 8 7l3.5 3.5"/>`,
  down: `<path ${STROKE} d="M4.5 6.5 8 10l3.5-3.5"/>`,
  close: `<path ${STROKE} d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>`,
  reset: `<path ${STROKE} d="M3.5 8a4.5 4.5 0 1 0 1.2-3.1L3.5 6.2"/><path ${STROKE} d="M3.5 3.2v3h3"/>`,
};

function miniIcon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = MINI_ICONS[name];
  return s;
}

const pctStyle = (box) => ({
  left: `${box.left}%`,
  top: `${box.top}%`,
  width: `${box.width}%`,
  height: `${box.height}%`,
});

const contentW = (st) => st.pageSize.width - 2 * MARGIN;
const resolvedTitle = (st) => (st.titleMode === 'custom' ? st.customTitle.trim() : st.selectEl?.value || st.exercise);
const layoutSpec = (st, blocks = st.blocks) => ({ exercise: resolvedTitle(st) || 'Custom title…', subtitle: st.subtitle, blocks });
const canFit = (st, blocks) => layoutPage(layoutSpec(st, blocks), st.pageSize).fits;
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

// Keep monotonic colIds / rowIds when resizing a table so cell bindings survive edits.
function resizeTableBlock(cur, patch) {
  const merged = { ...cur, ...patch };
  const nextCols = Math.max(1, Math.min(6, Math.trunc(Number(merged.cols ?? cur.cols))));
  const nextRows = Math.max(1, Math.min(MAX_TABLE_ROWS, Math.trunc(Number(merged.rows ?? cur.rows))));
  const colIds = [...(cur.colIds || [])];
  const rowIds = [...(cur.rowIds || [])];
  while (colIds.length < nextCols) colIds.push(nextSeqId(colIds));
  while (rowIds.length < nextRows) rowIds.push(nextSeqId(rowIds));
  const headers = [...(merged.headers || cur.headers || [])];
  while (headers.length < nextCols) headers.push('');
  const labels = Array.from({ length: nextRows }, (_r, r) => {
    const src = merged.labels?.[r] || cur.labels?.[r] || [];
    return Array.from({ length: nextCols }, (_c, c) => String(src[c] ?? ''));
  });
  return normalizeTable({
    ...merged,
    id: cur.id,
    cols: nextCols,
    rows: nextRows,
    colIds: colIds.slice(0, nextCols),
    rowIds: rowIds.slice(0, nextRows),
    headers: headers.slice(0, nextCols),
    labels,
  });
}

// Try adding a table of up to 4 rows, shrinking rows if space is tight.
function fitNewTable(st) {
  const id = nextBlockId(st.blocks);
  const cols = Math.min(3, maxTableCols(contentW(st)));
  for (let rows = 4; rows >= 1; rows--) {
    const candidate = defaultTableBlock({ id, cols, rows });
    if (canFit(st, [...st.blocks, candidate])) return candidate;
  }
  return null;
}

function blockSummary(block) {
  if (block.type === 'image') return `Images ${block.cols}×${block.rows}`;
  if (block.type === 'table') return `Table ${block.cols}×${block.rows}`;
  const sizeNames = { sm: 'Small', md: 'Medium', lg: 'Large' };
  const base = block.label?.trim() ? `Text · ${block.label.trim()}` : 'Text box';
  return `${base} (${sizeNames[block.size] || 'Medium'})`;
}

function syncSimpleDraftFromBlock(st, index, merged) {
  if (st.mode !== 'simple') return;
  if (st.simpleKind === 'text' && index === 0) st.simpleDrafts.text = merged;
  else if (st.simpleKind === 'image' && index === 0) st.simpleDrafts.image = merged;
  else if (st.simpleKind === 'image' && index === 1) st.simpleDrafts.imageNotes = merged;
  else if (st.simpleKind === 'table' && index < st.simpleTableCount) st.simpleDrafts.tables[index] = merged;
}

function updateBlock(st, index, patch, fullRender = true) {
  const cur = st.blocks[index];
  let merged;
  if (cur.type === 'table') {
    merged = resizeTableBlock(cur, patch);
  } else if (cur.type === 'image') {
    merged = defaultImageBlock({ ...cur, ...patch, id: cur.id });
  } else {
    merged = { ...cur, ...patch };
  }
  if (st.mode === 'simple' && st.simpleKind === 'table' && index < st.simpleTableCount) {
    const nextTables = st.simpleDrafts.tables.slice(0, st.simpleTableCount).map((t, i) => (i === index ? merged : t));
    if (!canFit(st, nextTables)) return false;
    st.simpleDrafts.tables[index] = merged;
    syncSimpleBlocks(st);
    if (fullRender) renderCompose(st);
    return true;
  }
  const next = st.blocks.map((b, i) => (i === index ? merged : b));
  if (!canFit(st, next)) return false;
  st.blocks = next;
  syncSimpleDraftFromBlock(st, index, merged);
  if (fullRender) renderCompose(st);
  return true;
}

function moveBlock(st, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= st.blocks.length) return;
  const next = [...st.blocks];
  [next[index], next[target]] = [next[target], next[index]];
  st.blocks = next;
  st.selected = target;
  renderCompose(st);
}

function removeBlock(st, index) {
  st.blocks = st.blocks.filter((_, i) => i !== index);
  st.selected = st.blocks.length ? Math.min(st.selected, st.blocks.length - 1) : -1;
  renderCompose(st);
}

function addBlock(st, block) {
  if (!block) return;
  const next = [...st.blocks, block];
  if (!canFit(st, next)) return;
  st.blocks = next;
  st.selected = next.length - 1;
  renderCompose(st);
}

function renderAddButtons(st) {
  const nextId = nextBlockId(st.blocks);
  const textFits = canFit(st, [...st.blocks, defaultTextBlock({ id: nextId })]);
  const imgFits = canFit(st, [...st.blocks, defaultImageBlock({ id: nextId })]);
  const tblCandidate = fitNewTable(st);
  const mk = (id, label, ic, disabled, onclick) => {
    const b = $(
      'button',
      {
        id,
        type: 'button',
        class: 'lb-add-chip',
        title: disabled ? 'Not enough room left on this page' : `Add ${label.toLowerCase()} block`,
        onclick,
      },
      miniIcon(ic),
      $('span', {}, `+ ${label}`),
    );
    if (disabled) b.disabled = true;
    return b;
  };
  return $(
    'div',
    { class: 'lb-add-chips', role: 'group', 'aria-label': 'Add block' },
    mk('lbAddBlockText', 'Text', 'text', !textFits, () => addBlock(st, defaultTextBlock({ id: nextBlockId(st.blocks) }))),
    mk('lbAddBlockImage', 'Images', 'image', !imgFits, () => addBlock(st, defaultImageBlock({ id: nextBlockId(st.blocks) }))),
    mk('lbAddBlockTable', 'Table', 'table', !tblCandidate, () => addBlock(st, tblCandidate)),
  );
}

function renderLabelInput(st, block, index, placeholder, inputId = 'lbBlockLabel') {
  const canStart =
    Boolean(block.label?.trim()) ||
    canFit(
      st,
      st.blocks.map((b, i) => (i === index ? { ...b, label: 'x' } : b)),
    );
  const input = $('input', {
    id: inputId,
    type: 'text',
    maxlength: String(LABEL_MAX),
    autocomplete: 'off',
    class: 'lb-text-input',
    value: block.label || '',
    placeholder,
    'aria-label': 'Block title',
  });
  if (!canStart) {
    input.disabled = true;
    input.title = 'No room for a title. Make room on the page first.';
  }
  input.addEventListener('input', () => {
    const hadLabel = Boolean(st.blocks[index].label?.trim());
    const val = input.value;
    const hasLabel = Boolean(val.trim());
    const ok = updateBlock(st, index, { label: val }, false);
    if (!ok) {
      input.value = st.blocks[index].label || '';
      return;
    }
    const summaryEl = st.controlsEl.querySelector(`.lb-block-card[data-block-index="${index}"] .lb-block-title`);
    if (summaryEl) summaryEl.textContent = blockSummary(st.blocks[index]);
    if (hadLabel !== hasLabel) {
      renderPreviewPane(st, false);
    } else {
      const lbl = st.previewEl.querySelector(`.lb-pv-label[data-block-index="${index}"]`);
      if (lbl) lbl.textContent = val.trim();
    }
  });
  return $('label', { class: 'lb-sub-field' }, $('span', {}, 'Title (optional)'), input);
}

function renderTextControls(st, block, index) {
  const flexCount = st.blocks.filter((b) => b.type === 'text' || b.type === 'image').length;
  const sizes = [
    ['sm', 'Small'],
    ['md', 'Medium'],
    ['lg', 'Large'],
  ];
  const sizeGroup = $(
    'div',
    { class: 'lb-seg', role: 'group', 'aria-label': 'Text box height' },
    ...sizes.map(([key, label]) =>
      $(
        'button',
        {
          id: `lbTextSize_${key}`,
          type: 'button',
          class: `lb-seg-btn${block.size === key ? ' lb-on' : ''}`,
          'aria-pressed': String(block.size === key),
          onclick: () => updateBlock(st, index, { size: key }),
        },
        label,
      ),
    ),
  );
  return $(
    'div',
    { class: 'lb-block-body' },
    renderLabelInput(st, block, index, 'e.g. Observations, Calculations'),
    $(
      'div',
      { class: 'lb-sub-field' },
      $('span', {}, flexCount > 1 ? 'Share of space' : 'Height'),
      sizeGroup,
    ),
  );
}

// Live-preview an image grid hovered or focused in the picker, without
// changing the chosen grid until the student clicks.
function previewImageGrid(st, index, cols, rows) {
  const cur = st.blocks[index];
  if (cur?.type !== 'image') return;
  const trying = cols !== cur.cols || rows !== cur.rows;
  const previewBlocks = trying ? st.blocks.map((b, i) => (i === index ? { ...b, cols, rows } : b)) : st.blocks;
  renderPreviewPane(st, false, previewBlocks);
  const sheet = st.previewEl.querySelector('.lb-page-preview');
  sheet?.classList.toggle('lb-pv-trying', trying);
  if (trying && st.capEl) st.capEl.textContent = `Preview · ${cols} × ${rows}, click to choose`;
}

function renderImageHeightSlider(st, block, index) {
  const bounds = imageHeightBounds(layoutSpec(st), index, st.pageSize);
  if (!bounds) return null;
  const minPct = Math.ceil(bounds.minFrac * 100);
  const maxPct = Math.max(minPct, Math.floor(bounds.maxFrac * 100));
  const isPinned = cleanHeightFrac(block.heightFrac) !== null;
  const initPct = Math.max(minPct, Math.min(maxPct, Math.round((isPinned ? bounds.currentFrac : bounds.autoFrac) * 100)));
  const locked = maxPct <= minPct;

  const valSpan = $('span', { class: 'lb-height-val', id: 'lbImgHeightVal' }, `${initPct}%`);
  const autoBtn = $(
    'button',
    {
      id: 'lbImgHeightAuto',
      type: 'button',
      class: `lb-height-auto${isPinned ? '' : ' lb-on'}`,
      'aria-pressed': String(!isPinned),
      title: isPinned ? 'Switch back to automatic height' : 'Height is sized automatically',
      onclick: () => {
        if (cleanHeightFrac(st.blocks[index]?.heightFrac) !== null) {
          updateBlock(st, index, { heightFrac: null });
        }
      },
    },
    'Auto',
  );

  const trackWrap = $('div', { class: 'lb-height-track-wrap' });
  const setVars = (pct) => {
    trackWrap.style.setProperty('--min-pct', `${minPct}%`);
    trackWrap.style.setProperty('--max-pct', `${maxPct}%`);
    trackWrap.style.setProperty('--val-pct', `${pct}%`);
  };
  setVars(initPct);

  const slider = $('input', {
    id: 'lbImgHeightSlider',
    type: 'range',
    class: 'lb-height-slider',
    min: '0',
    max: '100',
    step: '1',
    value: String(initPct),
    'aria-label': 'Image block height (% of page)',
    ...(locked ? { disabled: '', title: 'No extra vertical room on this page' } : {}),
  });
  slider.addEventListener('input', () => {
    const clamped = Math.max(minPct, Math.min(maxPct, Math.round(Number(slider.value))));
    slider.value = String(clamped);
    setVars(clamped);
    valSpan.textContent = `${clamped}%`;
    autoBtn.classList.remove('lb-on');
    autoBtn.setAttribute('aria-pressed', 'false');
    autoBtn.title = 'Switch back to automatic height';
    updateBlock(st, index, { heightFrac: clamped / 100 }, false);
    renderPreviewPane(st, false);
  });

  const track = $(
    'div',
    { class: 'lb-height-track', 'aria-hidden': 'true' },
    $('div', { class: 'lb-height-avail' }),
    $('div', { class: 'lb-height-fill' }),
  );
  trackWrap.append(track, slider);

  return $(
    'div',
    { class: 'lb-sub-field lb-height-field' },
    $('div', { class: 'lb-height-head' }, $('span', {}, 'Block height'), valSpan),
    $('div', { class: 'lb-height-row' }, trackWrap, autoBtn),
  );
}

function renderImageControls(st, block, index) {
  const label = $('span', { class: 'lb-grid-label', id: 'lbImageGridLabel', 'aria-live': 'polite' });
  const grid = $('div', { class: 'lb-grid', id: 'lbAddImageGrid', role: 'grid', 'aria-label': 'Images in this block' });
  const show = (cols, rows, live = false) => {
    for (const cell of grid.children) {
      cell.classList.toggle('lb-on', +cell.dataset.c <= cols && +cell.dataset.r <= rows);
      cell.classList.toggle('lb-chosen', +cell.dataset.c === block.cols && +cell.dataset.r === block.rows);
    }
    const n = cols * rows;
    label.textContent = `${cols} × ${rows}: ${n} image${n > 1 ? 's' : ''}`;
    if (live) previewImageGrid(st, index, cols, rows);
  };
  for (let r = 1; r <= IMG_GRID_MAX.rows; r++) {
    for (let c = 1; c <= IMG_GRID_MAX.cols; c++) {
      const fits = canFit(
        st,
        st.blocks.map((b, i) => (i === index ? { ...b, cols: c, rows: r } : b)),
      );
      const cell = $('button', {
        type: 'button',
        class: 'lb-grid-cell',
        id: `lbGrid_${c}x${r}`,
        'data-c': c,
        'data-r': r,
        'aria-label': `${c} across, ${r} down`,
        ...(fits ? {} : { disabled: '', title: 'No room for this many rows on this page' }),
        onclick: () => updateBlock(st, index, { cols: c, rows: r }),
      });
      if (fits) {
        cell.addEventListener('mouseenter', () => show(c, r, true));
        cell.addEventListener('focus', () => show(c, r, true));
      }
      grid.append(cell);
    }
  }
  grid.addEventListener('mouseleave', () => show(block.cols, block.rows, true));
  grid.addEventListener('focusout', (e) => {
    if (!grid.contains(e.relatedTarget)) show(block.cols, block.rows, true);
  });
  show(block.cols, block.rows);
  return $(
    'div',
    { class: 'lb-block-body' },
    renderLabelInput(st, block, index, 'e.g. Setup photos'),
    $('div', { class: 'lb-sub-field' }, $('span', {}, 'Image grid'), $('div', { class: 'lb-grid-wrap' }, grid, label)),
    renderImageHeightSlider(st, block, index),
  );
}

function renderStepper({ label, valId, decId, incId, value, canDec, canInc, onStep }) {
  const dec = $('button', { id: decId, type: 'button', class: 'lb-step-btn', 'aria-label': `Fewer ${label.toLowerCase()}`, onclick: () => onStep(-1) }, '−');
  const inc = $('button', { id: incId, type: 'button', class: 'lb-step-btn', 'aria-label': `More ${label.toLowerCase()}`, onclick: () => onStep(1) }, '+');
  if (!canDec) dec.disabled = true;
  if (!canInc) inc.disabled = true;
  return $(
    'div',
    { class: 'lb-stepper' },
    $('span', { class: 'lb-step-label' }, label),
    $('div', { class: 'lb-step-controls' }, dec, $('span', { id: valId, class: 'lb-step-val' }, String(value)), inc),
  );
}

function renderCheckRow({ id, title, desc = '', checked, enabled, onChange }) {
  const cb = $('input', { id, type: 'checkbox' });
  cb.checked = Boolean(checked);
  if (!enabled) cb.disabled = true;
  cb.addEventListener('change', () => onChange(cb.checked));
  const text = desc
    ? $('span', { class: 'lb-check-text' }, $('strong', {}, title), $('span', {}, desc))
    : $('span', { class: 'lb-check-text' }, $('strong', {}, title));
  return $('label', { class: `lb-check-row${desc ? '' : ' lb-check-inline'}${enabled ? '' : ' lb-disabled'}` }, cb, text);
}

function renderTableControls(st, block, index, { showNumbered = true, idSuffix = '' } = {}) {
  const maxCols = maxTableCols(contentW(st), block.numbered);
  const canFitTableChange = (patch) => {
    if (st.mode === 'simple' && st.simpleKind === 'table' && index < st.simpleTableCount) {
      const candTables = st.simpleDrafts.tables
        .slice(0, st.simpleTableCount)
        .map((t, i) => (i === index ? resizeTableBlock(t, patch) : t));
      return canFit(st, candTables);
    }
    return canFit(
      st,
      st.blocks.map((b, i) => (i === index ? resizeTableBlock(b, patch) : b)),
    );
  };
  const canMoreCols = block.cols < maxCols && canFitTableChange({ cols: block.cols + 1 });
  const canMoreRows = block.rows < MAX_TABLE_ROWS && canFitTableChange({ rows: block.rows + 1 });
  const canLarge = block.largeRows || canFitTableChange({ largeRows: true });
  const canNumbered = showNumbered && (block.numbered || canFitTableChange({ numbered: true }));

  const children = [
    renderLabelInput(st, block, index, 'e.g. Sample measurements', `lbBlockLabel${idSuffix}`),
    $(
      'div',
      { class: 'lb-stepper-row' },
      renderStepper({
        label: 'Columns',
        valId: `lbTableColsVal${idSuffix}`,
        decId: `lbTableColsDec${idSuffix}`,
        incId: `lbTableColsInc${idSuffix}`,
        value: block.cols,
        canDec: block.cols > 1,
        canInc: canMoreCols,
        onStep: (d) => updateBlock(st, index, { cols: block.cols + d }),
      }),
      renderStepper({
        label: 'Rows',
        valId: `lbTableRowsVal${idSuffix}`,
        decId: `lbTableRowsDec${idSuffix}`,
        incId: `lbTableRowsInc${idSuffix}`,
        value: block.rows,
        canDec: block.rows > 1,
        canInc: canMoreRows,
        onStep: (d) => updateBlock(st, index, { rows: block.rows + d }),
      }),
    ),
  ];
  if (showNumbered) {
    children.push(
      renderCheckRow({
        id: `lbTableNumbered${idSuffix}`,
        title: 'Row numbers (#)',
        checked: block.numbered,
        enabled: canNumbered,
        onChange: (checked) => updateBlock(st, index, { numbered: checked }),
      }),
    );
  }
  children.push(
    renderCheckRow({
      id: `lbTableLargeRows${idSuffix}`,
      title: 'Large rows',
      checked: block.largeRows,
      enabled: canLarge,
      onChange: (checked) => updateBlock(st, index, { largeRows: checked }),
    }),
  );

  return $('div', { class: 'lb-block-body' }, ...children);
}

function renderBlockCard(st, block, index) {
  const selected = index === st.selected;
  const actionBtn = (act, title, ic, disabled, fn) => {
    const b = $(
      'button',
      {
        type: 'button',
        class: 'lb-icon-btn',
        'data-act': act,
        'aria-label': title,
        title,
        onclick: (e) => {
          e.stopPropagation();
          fn();
        },
      },
      miniIcon(ic),
    );
    if (disabled) b.disabled = true;
    return b;
  };
  const header = $(
    'div',
    { class: 'lb-block-head' },
    $(
      'button',
      {
        type: 'button',
        class: 'lb-block-select',
        'aria-expanded': String(selected),
        onclick: () => {
          st.selected = index;
          renderCompose(st);
        },
      },
      miniIcon(block.type),
      $('span', { class: 'lb-block-title' }, blockSummary(block)),
    ),
    $(
      'div',
      { class: 'lb-block-acts' },
      actionBtn('move-up', 'Move block up', 'up', index === 0, () => moveBlock(st, index, -1)),
      actionBtn('move-down', 'Move block down', 'down', index === st.blocks.length - 1, () => moveBlock(st, index, 1)),
      actionBtn('remove', 'Remove block', 'close', false, () => removeBlock(st, index)),
    ),
  );
  const card = $('div', { class: `lb-block-card${selected ? ' lb-selected' : ''}`, 'data-block-index': index }, header);
  if (selected) {
    if (block.type === 'text') card.append(renderTextControls(st, block, index));
    else if (block.type === 'image') card.append(renderImageControls(st, block, index));
    else card.append(renderTableControls(st, block, index));
  }
  return card;
}

function showCellTip(st, sheet, cellEl, msg = CELL_TIP) {
  sheet.querySelector('.lb-pv-cell-hint')?.remove();
  if (!cellEl || st.checking) return;
  const tip = $('div', { class: 'lb-pv-cell-hint', role: 'status' }, msg);
  const z = st.pvZoom || 1;
  const cr = cellEl.getBoundingClientRect();
  const sr = sheet.getBoundingClientRect();
  const sw = sr.width / z;
  const sh = sr.height / z;
  const left = Math.max(4, Math.min(sw - 170, (cr.left - sr.left) / z));
  const below = (cr.bottom - sr.top) / z + 4;
  const above = (cr.top - sr.top) / z - 4;
  tip.style.left = `${left}px`;
  if (below + 34 <= sh) tip.style.top = `${below}px`;
  else tip.style.bottom = `${Math.max(4, sh - above)}px`;
  sheet.append(tip);
}

// Update only the horizontal cell positions of one table when labels widen a column,
// keeping input focus undisturbed.
function syncTableColumns(st, blockIndex) {
  const lay = layoutPage(layoutSpec(st), st.pageSize);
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

function renderPreviewText(st, lay, item, checkMode) {
  const box = $('div', { class: `lb-pv-box lb-pv-text${!checkMode && item.index === st.selected ? ' lb-pv-selected' : ''}`, 'data-block-index': item.index });
  Object.assign(box.style, pctStyle(toPct(item.rect, lay.W, lay.H)));
  if (!checkMode) {
    box.append($('span', { class: 'lb-pv-placeholder' }, item.label ? `${item.label} (text)` : 'Type here'));
    box.addEventListener('click', () => selectPreviewBlock(st, item.index));
  }
  return box;
}

function renderPreviewImage(st, lay, item, checkMode) {
  const frag = document.createDocumentFragment();
  const sel = !checkMode && item.index === st.selected;
  for (const cell of item.cells) {
    const slot = $('div', { class: `lb-pv-box lb-pv-img${sel ? ' lb-pv-selected' : ''}`, 'data-block-index': item.index });
    Object.assign(slot.style, pctStyle(toPct(cell.rect, lay.W, lay.H)));
    slot.append($('span', { class: 'lb-pv-placeholder' }, 'Insert image'));
    if (!checkMode) {
      slot.addEventListener('click', () => selectPreviewBlock(st, item.index));
    }
    frag.append(slot);
  }
  return frag;
}

function selectPreviewBlock(st, blockIndex) {
  if (st.selected === blockIndex) return;
  st.selected = blockIndex;
  renderControlsPane(st);
  markPreviewSelection(st);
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

function applyTableCellInput(st, sheet, cell, inp, ref, stateRef, raw) {
  if (!inp.isConnected) return;
  const { blockIndex, isHeader, r, c, setVal } = ref;
  let val = raw;
  const pending = st.font?.ensureFor(val, () => {
    if (inp.isConnected) applyTableCellInput(st, sheet, cell, inp, ref, stateRef, inp.value);
  });
  const cw = contentW(st);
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
  syncTableColumns(st, blockIndex);
  if (document.activeElement === inp) showCellTip(st, sheet, cell, full ? CELL_FULL_TIP : CELL_TIP);
}

function wireTableCellInput(st, sheet, cell, inp, { blockIndex, isHeader, r, c, initialText }) {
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
    st.blocks = st.blocks.map((b, i) => (i === blockIndex ? assign(b, val) : b));
    if (st.mode === 'simple' && st.simpleKind === 'table' && blockIndex < st.simpleTableCount) {
      st.simpleDrafts.tables[blockIndex] = st.blocks[blockIndex];
    }
  };
  const stateRef = { lastValid: initialText };
  const ref = { blockIndex, isHeader, r, c, setVal };

  inp.addEventListener('focus', () => {
    selectPreviewBlock(st, blockIndex);
    showCellTip(st, sheet, cell, CELL_TIP);
  });
  inp.addEventListener('blur', (e) => {
    if (!e.relatedTarget?.closest?.('.lb-pv-table')) sheet.querySelector('.lb-pv-cell-hint')?.remove();
  });
  inp.addEventListener('input', () => applyTableCellInput(st, sheet, cell, inp, ref, stateRef, inp.value));
}

function renderPreviewHeaderCell(st, sheet, lay, item, hc, checkMode) {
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
  wireTableCellInput(st, sheet, cell, inp, { blockIndex: item.index, isHeader: true, r: 0, c: hc.c, initialText: hc.text });
  cell.append(inp);
  return cell;
}

function renderPreviewBodyCell(st, sheet, lay, item, bc, checkMode) {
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
  wireTableCellInput(st, sheet, cell, inp, { blockIndex: item.index, isHeader: false, r: bc.r, c: bc.c, initialText: bc.text });
  cell.append(inp);
  return cell;
}

function renderPreviewTable(st, sheet, lay, item, checkMode) {
  const wrap = $('div', {
    class: `lb-pv-table${!checkMode && item.index === st.selected ? ' lb-pv-selected' : ''}`,
    'data-block-index': item.index,
    ...(item.largeRows ? { 'data-big': '1' } : {}),
  });
  const frame = $('div', { class: 'lb-pv-table-frame' });
  Object.assign(frame.style, pctStyle(toPct(item.rect, lay.W, lay.H)));
  wrap.append(frame);
  for (const hc of item.headerCells) wrap.append(renderPreviewHeaderCell(st, sheet, lay, item, hc, checkMode));
  for (const bc of item.bodyCells) wrap.append(renderPreviewBodyCell(st, sheet, lay, item, bc, checkMode));
  return wrap;
}

function markPreviewSelection(st) {
  st.previewEl.querySelectorAll('[data-block-index]').forEach((el) => {
    const isSel = Number(el.dataset.blockIndex) === st.selected;
    if (el.classList.contains('lb-pv-box') || el.classList.contains('lb-pv-table')) el.classList.toggle('lb-pv-selected', isSel);
  });
}

function appendPreviewItem(st, sheet, lay, item, checkMode) {
  if (item.label && item.labelY !== null) {
    const lbl = $('div', { class: 'lb-pv-label', 'data-block-index': item.index }, item.label);
    Object.assign(lbl.style, {
      left: `${(item.rect[0] / lay.W) * 100}%`,
      width: `${((item.rect[2] - item.rect[0]) / lay.W) * 100}%`,
      top: `${((lay.H - item.labelY - 10) / lay.H) * 100}%`,
    });
    sheet.append(lbl);
  }
  if (item.type === 'text') sheet.append(renderPreviewText(st, lay, item, checkMode));
  else if (item.type === 'image') sheet.append(renderPreviewImage(st, lay, item, checkMode));
  else sheet.append(renderPreviewTable(st, sheet, lay, item, checkMode));
}

function updatePreviewMeta(st, checkMode) {
  if (!st.capEl) return;
  if (checkMode) st.capEl.textContent = 'Final check · fixed labels are shown as text';
  else if (st.isEdit) st.capEl.textContent = `Preview · editing page ${st.pageNumber}`;
  else st.capEl.textContent = 'Preview · added after the last page';
}

const PV_ZOOM_MIN = 1;
const PV_ZOOM_MAX = 3;
const PV_ZOOM_STEP = 0.25;

function applyPreviewTransform(st) {
  st.pvZoom = Math.max(PV_ZOOM_MIN, Math.min(PV_ZOOM_MAX, Math.round(st.pvZoom * 100) / 100));
  if (st.pvZoom <= PV_ZOOM_MIN) {
    st.pvPanX = 0;
    st.pvPanY = 0;
  } else {
    const r = st.previewStageEl.getBoundingClientRect();
    const maxX = ((st.pvZoom - 1) * r.width) / 2 + 24;
    const maxY = ((st.pvZoom - 1) * r.height) / 2 + 24;
    st.pvPanX = Math.max(-maxX, Math.min(maxX, st.pvPanX));
    st.pvPanY = Math.max(-maxY, Math.min(maxY, st.pvPanY));
  }
  const zoomed = st.pvZoom > PV_ZOOM_MIN;
  st.previewStageEl.classList.toggle('lb-pv-zoomed', zoomed);
  st.pvPanEl.style.transform = zoomed ? `translate3d(${st.pvPanX}px, ${st.pvPanY}px, 0) scale(${st.pvZoom})` : '';
  if (st.pvZoomValEl) st.pvZoomValEl.textContent = `${Math.round(st.pvZoom * 100)}%`;
  if (st.pvZoomOutBtn) st.pvZoomOutBtn.disabled = st.pvZoom <= PV_ZOOM_MIN;
  if (st.pvZoomInBtn) st.pvZoomInBtn.disabled = st.pvZoom >= PV_ZOOM_MAX;
  if (st.pvZoomResetBtn) st.pvZoomResetBtn.disabled = !zoomed;
}

function setPreviewZoom(st, nextZoom) {
  st.pvZoom = nextZoom;
  applyPreviewTransform(st);
}

function buildPreviewZoomBar(st) {
  const outBtn = $(
    'button',
    {
      id: 'lbPvZoomOut',
      type: 'button',
      class: 'lb-pv-zoom-btn',
      'aria-label': 'Zoom out preview',
      title: 'Zoom out',
      onclick: () => setPreviewZoom(st, st.pvZoom - PV_ZOOM_STEP),
    },
    '−',
  );
  const resetBtn = $(
    'button',
    {
      id: 'lbPvZoomReset',
      type: 'button',
      class: 'lb-pv-zoom-val',
      'aria-label': 'Reset preview zoom',
      title: 'Reset zoom (100%)',
      onclick: () => setPreviewZoom(st, PV_ZOOM_MIN),
    },
    '100%',
  );
  const inBtn = $(
    'button',
    {
      id: 'lbPvZoomIn',
      type: 'button',
      class: 'lb-pv-zoom-btn',
      'aria-label': 'Zoom in preview',
      title: 'Zoom in',
      onclick: () => setPreviewZoom(st, st.pvZoom + PV_ZOOM_STEP),
    },
    '+',
  );
  st.pvZoomOutBtn = outBtn;
  st.pvZoomResetBtn = resetBtn;
  st.pvZoomValEl = resetBtn;
  st.pvZoomInBtn = inBtn;
  return $('div', { class: 'lb-pv-zoom', role: 'group', 'aria-label': 'Preview zoom' }, outBtn, resetBtn, inBtn);
}

function wirePreviewPanZoom(st) {
  const stage = st.previewStageEl;
  stage.addEventListener(
    'click',
    (e) => {
      if (performance.now() < st.pvSuppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || st.pvZoom <= PV_ZOOM_MIN) return;
    if (e.target.closest('input, textarea, button')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = st.pvPanX;
    const origY = st.pvPanY;
    let moved = false;
    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) {
        moved = true;
        stage.classList.add('lb-pv-panning');
      }
      if (!moved) return;
      ev.preventDefault();
      st.pvPanX = origX + dx;
      st.pvPanY = origY + dy;
      applyPreviewTransform(st);
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      stage.classList.remove('lb-pv-panning');
      if (moved) st.pvSuppressClickUntil = performance.now() + 80;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  });
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? PV_ZOOM_STEP : -PV_ZOOM_STEP;
      setPreviewZoom(st, st.pvZoom + delta);
    },
    { passive: false },
  );
  stage.addEventListener('dblclick', (e) => {
    if (e.target.closest('input, textarea, button')) return;
    if (st.pvZoom > PV_ZOOM_MIN) setPreviewZoom(st, PV_ZOOM_MIN);
  });
}

function renderPreviewPane(st, checkMode, blocksOverride = null) {
  const blocks = blocksOverride || st.blocks;
  const lay = layoutPage(layoutSpec(st, blocks), st.pageSize);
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
  for (const item of lay.items) appendPreviewItem(st, sheet, lay, item, checkMode);
  st.pvPanEl.replaceChildren(sheet);
  applyPreviewTransform(st);
  updatePreviewMeta(st, checkMode);
}

function isSimpleCompatible(blocks) {
  if (!Array.isArray(blocks) || !blocks.length) return false;
  if (blocks.length === 1) {
    const b = blocks[0];
    if (b.type === 'text') return b.size === 'md';
    if (b.type === 'image') return cleanHeightFrac(b.heightFrac) === null;
    return false;
  }
  if (blocks.length === 2) {
    const [a, b] = blocks;
    if (a.type === 'image' && cleanHeightFrac(a.heightFrac) === null && b.type === 'text' && b.size === 'sm') return true;
  }
  // 1-3 unnumbered tables followed by an auto-fill md text box (or 2-3 tables filling the page).
  const lastIsMdText = blocks.at(-1).type === 'text' && blocks.at(-1).size === 'md';
  const tbls = lastIsMdText ? blocks.slice(0, -1) : blocks;
  if (tbls.length >= 1 && tbls.length <= 3 && tbls.every((b) => b.type === 'table' && !b.numbered)) {
    return lastIsMdText || tbls.length >= 2;
  }
  return false;
}

function makeDefaultSimpleTable(st, id, existingTables = []) {
  const cols = Math.min(3, maxTableCols(contentW(st)));
  for (let rows = 4; rows >= 1; rows--) {
    const cand = defaultTableBlock({ id, cols, rows, numbered: false });
    if (canFit(st, [...existingTables, cand])) return cand;
  }
  return defaultTableBlock({ id, cols, rows: 1, numbered: false });
}

function freshSimpleDrafts(st) {
  const cols = Math.min(3, maxTableCols(contentW(st)));
  return {
    text: defaultTextBlock({ id: '0', label: '', size: 'md' }),
    image: defaultImageBlock({ id: '0', label: '', cols: 1, rows: 1 }),
    imageNotes: defaultTextBlock({ id: '1', label: 'Notes', size: 'sm' }),
    tables: [defaultTableBlock({ id: '0', cols, rows: 4, numbered: false })],
    tableNotes: defaultTextBlock({ id: '3', label: '', size: 'md' }),
  };
}

function seedSimpleFromBlocks(st, blocks) {
  const drafts = freshSimpleDrafts(st);
  const firstText = blocks.find((b) => b.type === 'text');
  const firstImg = blocks.find((b) => b.type === 'image');
  const allTables = blocks.filter((b) => b.type === 'table').slice(0, 3);

  if (firstText) drafts.text = defaultTextBlock({ ...firstText, size: 'md' });
  if (firstImg) drafts.image = defaultImageBlock({ ...firstImg, heightFrac: null });
  if (allTables.length) {
    drafts.tables = allTables.map((t, i) => ({ ...structuredClone(t), id: String(i), numbered: false }));
  }

  const imgWithNotes = blocks.length === 2 && blocks[0].type === 'image' && blocks[1].type === 'text';
  if (imgWithNotes) drafts.imageNotes = defaultTextBlock({ ...blocks[1], size: 'sm' });

  const trailingTableText = allTables.length > 0 && blocks.at(-1)?.type === 'text';
  if (trailingTableText) drafts.tableNotes = defaultTextBlock({ ...blocks.at(-1), id: '3', size: 'md' });

  st.simpleDrafts = drafts;
  st.simpleKind = blocks[0]?.type || 'text';
  st.simpleIncludeText = imgWithNotes;
  st.simpleTableCount = Math.max(1, Math.min(3, allTables.length || 1));
}

function syncSimpleBlocks(st) {
  if (st.mode !== 'simple') return;
  if (st.simpleKind === 'text') {
    st.blocks = [st.simpleDrafts.text];
  } else if (st.simpleKind === 'image') {
    st.blocks = st.simpleIncludeText ? [st.simpleDrafts.image, st.simpleDrafts.imageNotes] : [st.simpleDrafts.image];
  } else {
    const tables = st.simpleDrafts.tables.slice(0, st.simpleTableCount);
    const withNotes = [...tables, st.simpleDrafts.tableNotes];
    st.blocks = canFit(st, withNotes) ? withNotes : tables;
  }
  st.selected = 0;
}

function clearSimpleActiveTemplate(st) {
  if (st.simpleKind === 'text') {
    st.simpleDrafts.text = defaultTextBlock({ id: st.simpleDrafts.text.id, label: '', size: 'md' });
  } else if (st.simpleKind === 'image') {
    st.simpleDrafts.image = defaultImageBlock({ id: st.simpleDrafts.image.id, label: '', cols: 1, rows: 1 });
    st.simpleIncludeText = false;
    st.simpleDrafts.imageNotes = defaultTextBlock({ id: st.simpleDrafts.imageNotes.id, label: 'Notes', size: 'sm' });
  } else {
    const cols = Math.min(3, maxTableCols(contentW(st)));
    st.simpleTableCount = 1;
    st.simpleDrafts.tables = [defaultTableBlock({ id: '0', cols, rows: 4, numbered: false })];
    st.simpleDrafts.tableNotes = defaultTextBlock({ id: '3', label: '', size: 'md' });
  }
  syncSimpleBlocks(st);
  renderCompose(st);
}

async function switchMode(st, nextMode) {
  if (nextMode === st.mode) return;
  if (nextMode === 'advanced') {
    if (st.simpleOverride && st.advancedSnapshot) {
      st.blocks = structuredClone(st.advancedSnapshot.blocks);
      st.simpleOverride = false;
      st.advancedSnapshot = null;
    } else {
      st.blocks = structuredClone(st.blocks);
    }
    st.selected = st.blocks.length ? 0 : -1;
    st.mode = 'advanced';
    renderCompose(st, '#lbModeAdvanced');
    return;
  }

  if (!isSimpleCompatible(st.blocks)) {
    const ok = await askConfirm(
      'Switch to Simple mode?',
      'Your current Advanced layout will be kept in the background. You can switch back to Advanced anytime to restore it.',
      'Switch to Simple',
      false,
    );
    if (!ok || st.closed) return;
    st.advancedSnapshot = { blocks: structuredClone(st.blocks) };
    st.simpleOverride = true;
  } else {
    st.advancedSnapshot = null;
    st.simpleOverride = false;
  }
  seedSimpleFromBlocks(st, st.blocks);
  st.mode = 'simple';
  syncSimpleBlocks(st);
  renderCompose(st, '#lbModeSimple');
}

function renderModeSwitch(st) {
  const toggle = () => void switchMode(st, st.mode === 'simple' ? 'advanced' : 'simple');
  const mk = (id, mode, label) =>
    $(
      'button',
      {
        id,
        type: 'button',
        class: `lb-mode-btn${st.mode === mode ? ' lb-on' : ''}`,
        'aria-pressed': String(st.mode === mode),
        onclick: toggle,
      },
      label,
    );
  return $(
    'div',
    {
      class: 'lb-mode-switch',
      role: 'group',
      'aria-label': 'Composer mode',
      title: 'Click to switch between Simple and Advanced mode',
    },
    mk('lbModeSimple', 'simple', 'Simple'),
    mk('lbModeAdvanced', 'advanced', 'Advanced'),
  );
}

function renderSimpleImageControls(st) {
  const block = st.simpleDrafts.image;
  const label = $('span', { class: 'lb-grid-label', id: 'lbImageGridLabel', 'aria-live': 'polite' });
  const grid = $('div', { class: 'lb-grid', id: 'lbAddImageGrid', role: 'grid', 'aria-label': 'Images on this page' });
  const show = (cols, rows, live = false) => {
    for (const cell of grid.children) {
      cell.classList.toggle('lb-on', +cell.dataset.c <= cols && +cell.dataset.r <= rows);
      cell.classList.toggle('lb-chosen', +cell.dataset.c === block.cols && +cell.dataset.r === block.rows);
    }
    const n = cols * rows;
    label.textContent = `${cols} × ${rows}: ${n} image${n > 1 ? 's' : ''}`;
    if (live) previewImageGrid(st, 0, cols, rows);
  };
  for (let r = 1; r <= IMG_GRID_MAX.rows; r++) {
    for (let c = 1; c <= IMG_GRID_MAX.cols; c++) {
      const cand = st.blocks.map((b, i) => (i === 0 ? { ...b, cols: c, rows: r } : b));
      const fits = canFit(st, cand);
      const cell = $('button', {
        type: 'button',
        class: 'lb-grid-cell',
        id: `lbGrid_${c}x${r}`,
        'data-c': c,
        'data-r': r,
        'aria-label': `${c} across, ${r} down`,
        ...(fits ? {} : { disabled: '', title: 'No room for this many rows on this page' }),
        onclick: () => updateBlock(st, 0, { cols: c, rows: r }),
      });
      if (fits) {
        cell.addEventListener('mouseenter', () => show(c, r, true));
        cell.addEventListener('focus', () => show(c, r, true));
      }
      grid.append(cell);
    }
  }
  grid.addEventListener('mouseleave', () => show(block.cols, block.rows, true));
  grid.addEventListener('focusout', (e) => {
    if (!grid.contains(e.relatedTarget)) show(block.cols, block.rows, true);
  });
  show(block.cols, block.rows);

  const canAddNotes = st.simpleIncludeText || canFit(st, [st.simpleDrafts.image, st.simpleDrafts.imageNotes]);
  const notesRow = renderCheckRow({
    id: 'lbSimpleIncludeText',
    title: 'Include text box',
    checked: st.simpleIncludeText,
    enabled: canAddNotes,
    onChange: (checked) => {
      st.simpleIncludeText = checked;
      syncSimpleBlocks(st);
      renderCompose(st);
    },
  });

  return $(
    'div',
    { class: 'lb-simple-fields' },
    $('div', { class: 'lb-sub-field' }, $('span', {}, 'Image grid'), $('div', { class: 'lb-grid-wrap' }, grid, label)),
    renderLabelInput(st, block, 0, 'e.g. Setup photos'),
    notesRow,
  );
}

function setSimpleTableCount(st, count) {
  const nextCount = Math.max(1, Math.min(3, count));
  const tables = [...st.simpleDrafts.tables];
  while (tables.length < nextCount) {
    tables.push(makeDefaultSimpleTable(st, String(tables.length), tables));
  }
  if (!canFit(st, tables.slice(0, nextCount))) return;
  st.simpleDrafts.tables = tables;
  st.simpleTableCount = nextCount;
  syncSimpleBlocks(st);
  renderCompose(st);
}

function canFitSimpleTableCount(st, count) {
  if (count <= st.simpleTableCount) return true;
  const tables = [...st.simpleDrafts.tables];
  while (tables.length < count) {
    tables.push(makeDefaultSimpleTable(st, String(tables.length), tables));
  }
  return canFit(st, tables.slice(0, count));
}

function renderSimpleTableControls(st) {
  const countGroup = $(
    'div',
    { class: 'lb-seg lb-seg-compact', role: 'group', 'aria-label': 'Number of tables' },
    ...[1, 2, 3].map((n) => {
      const fits = canFitSimpleTableCount(st, n);
      const btn = $(
        'button',
        {
          id: `lbSimpleTableCount_${n}`,
          type: 'button',
          class: `lb-seg-btn${st.simpleTableCount === n ? ' lb-on' : ''}`,
          'aria-pressed': String(st.simpleTableCount === n),
          'aria-label': n === 1 ? '1 table' : `${n} tables`,
          onclick: () => setSimpleTableCount(st, n),
        },
        String(n),
      );
      if (!fits) {
        btn.disabled = true;
        btn.title = 'Not enough room on this page';
      }
      return btn;
    }),
  );

  const countBar = $('div', { class: 'lb-simple-table-bar' }, $('span', { class: 'lb-simple-table-label' }, 'Tables'), countGroup);

  const sections = [];
  for (let i = 0; i < st.simpleTableCount; i++) {
    const tbl = st.simpleDrafts.tables[i];
    const suffix = i === 0 ? '' : `_${i + 1}`;
    const body = renderTableControls(st, tbl, i, { showNumbered: false, idSuffix: suffix });
    if (st.simpleTableCount > 1) {
      sections.push($('div', { class: 'lb-simple-table-sec' }, $('div', { class: 'lb-simple-table-title' }, `Table ${i + 1}`), body));
    } else {
      sections.push(body);
    }
  }

  return $('div', { class: 'lb-simple-table-wrap' }, countBar, ...sections);
}

function renderSimpleControls(st) {
  const cards = [
    ['text', 'lbSimpleCardText', 'Text', 'text'],
    ['image', 'lbSimpleCardImage', 'Image(s)', 'image'],
    ['table', 'lbSimpleCardTable', 'Table', 'table'],
  ];
  const cardRow = $(
    'div',
    { class: 'lb-simple-cards', role: 'radiogroup', 'aria-label': 'Page type' },
    ...cards.map(([kind, id, title, icon]) =>
      $(
        'button',
        {
          id,
          type: 'button',
          role: 'radio',
          'aria-checked': String(st.simpleKind === kind),
          class: `lb-simple-card${st.simpleKind === kind ? ' lb-on' : ''}`,
          onclick: () => {
            if (st.simpleKind === kind) return;
            st.simpleKind = kind;
            syncSimpleBlocks(st);
            renderCompose(st);
          },
        },
        miniIcon(icon),
        $('strong', {}, title),
      ),
    ),
  );

  let panelBody;
  if (st.simpleKind === 'text') {
    panelBody = $('div', { class: 'lb-simple-fields' }, renderLabelInput(st, st.simpleDrafts.text, 0, 'e.g. Observations, Calculations'));
  } else if (st.simpleKind === 'image') {
    panelBody = renderSimpleImageControls(st);
  } else {
    panelBody = renderSimpleTableControls(st);
  }

  const clearBtn = $(
    'button',
    {
      id: 'lbSimpleClear',
      type: 'button',
      class: 'lb-simple-clear',
      title: 'Reset to default',
      onclick: () => clearSimpleActiveTemplate(st),
    },
    miniIcon('reset'),
    $('span', {}, 'Reset to default'),
  );

  const panelTitle = st.simpleKind === 'text' ? 'Text page' : st.simpleKind === 'image' ? 'Image page' : 'Table page';
  const panel = $(
    'div',
    { class: 'lb-simple-panel' },
    $('div', { class: 'lb-simple-panel-head' }, $('span', {}, panelTitle), clearBtn),
    panelBody,
  );

  const note =
    st.simpleOverride && st.advancedSnapshot
      ? $('p', { class: 'lb-simple-stash-note' }, 'Your Advanced layout is saved — switch back to Advanced anytime to restore it.')
      : null;

  st.controlsEl.replaceChildren(...[cardRow, panel, note].filter(Boolean));
}

function renderControlsPane(st) {
  if (st.mode === 'simple') {
    renderSimpleControls(st);
    return;
  }
  const body = st.blocks.length
    ? $('div', { class: 'lb-block-list' }, ...st.blocks.map((b, i) => renderBlockCard(st, b, i)))
    : $('p', { class: 'lb-empty-blocks' }, 'No blocks yet. Add a Text, Images, or Table block above.');
  st.controlsEl.replaceChildren(renderAddButtons(st), body);
}

function submitBlockReason(st) {
  if (!st.blocks.length) return 'Add at least one block first';
  if (st.titleMode === 'custom' && !st.customTitle.trim()) return 'Enter a custom page title';
  return null;
}

function syncOkButton(st) {
  const btn = st.okBtn;
  if (!btn) return;
  const reason = submitBlockReason(st);
  btn.disabled = Boolean(reason);
  btn.title = reason || '';
}

async function ensureTableLabelsFont(st, out) {
  const tables = out.blocks.filter((b) => b.type === 'table');
  if (!tables.length) return;
  st.font ||= await liveFont().catch(() => null);
  if (st.closed || !st.font) return;
  const allLabels = tables.flatMap((t) => [...t.headers, ...t.labels.flat()]).join('');
  await new Promise((done) => {
    if (!st.font.ensureFor(allLabels, done)) done();
  });
}

async function submitComposer(st) {
  if (st.submitting || st.closed || submitBlockReason(st)) return;
  st.submitting = true;
  try {
    const out = normalizeSpec({
      exercise: resolvedTitle(st),
      subtitle: st.subtitle,
      blocks: structuredClone(st.blocks),
    });
    await ensureTableLabelsFont(st, out);
    if (st.closed) return;
    if (st.checkLoss) {
      const msg = st.checkLoss(out);
      const confirmLabel = st.isEdit ? 'Save changes' : 'Add page';
      if (msg && !(await askConfirm('Some content on this page will be removed', msg, confirmLabel, true))) return;
      if (st.closed) return;
    }
    st.close(out);
  } finally {
    st.submitting = false;
  }
}

function composeOkLabel(hasTable, isEdit) {
  if (hasTable) return 'Continue';
  return isEdit ? 'Save changes' : 'Add page';
}

function renderCompose(st, focusSel = null) {
  const prevEl = st.dlg?.contains(document.activeElement) ? document.activeElement : null;
  const prevFocusId = prevEl?.id || '';
  st.checking = false;
  st.modeWrapEl.replaceChildren(renderModeSwitch(st));
  st.dlg.classList.remove('lb-check-mode');
  st.topRowEl.hidden = false;
  st.controlsEl.hidden = false;
  st.actionsEl.hidden = false;
  st.chkHeadEl.hidden = true;
  st.chkBarEl.hidden = true;
  renderControlsPane(st);
  renderPreviewPane(st, false);

  const hasTable = st.blocks.some((b) => b.type === 'table');
  const okLabel = composeOkLabel(hasTable, st.isEdit);
  const okBtn = $(
    'button',
    {
      id: 'lbAddOk',
      type: 'button',
      class: 'lb-btn lb-primary',
      onclick: () => {
        if (submitBlockReason(st)) return;
        if (st.blocks.some((b) => b.type === 'table')) renderCheck(st);
        else void submitComposer(st);
      },
    },
    okLabel,
  );
  st.okBtn = okBtn;
  syncOkButton(st);
  st.actionsEl.replaceChildren($('button', { id: 'lbAddCancel', type: 'button', class: 'lb-btn', onclick: () => st.close(null) }, 'Cancel'), okBtn);
  st.chkBarEl.replaceChildren();

  const target =
    (focusSel && st.dlg.querySelector(`${focusSel}:not(:disabled)`)) ||
    (prevFocusId && st.dlg.querySelector(`#${CSS.escape(prevFocusId)}:not(:disabled)`)) ||
    (prevEl && !st.dlg.contains(document.activeElement) ? st.dlg : null);
  target?.focus?.({ preventScroll: true });
}

function renderCheck(st) {
  st.checking = true;
  st.pvZoom = PV_ZOOM_MIN;
  st.pvPanX = 0;
  st.pvPanY = 0;
  st.dlg.classList.add('lb-check-mode');
  st.topRowEl.hidden = true;
  st.controlsEl.hidden = true;
  st.actionsEl.hidden = true;
  st.chkHeadEl.hidden = false;
  st.chkBarEl.hidden = false;
  renderPreviewPane(st, true);
  st.chkBarEl.replaceChildren(
    $('button', { id: 'lbAddBack', type: 'button', class: 'lb-btn', onclick: () => renderCompose(st, '#lbAddOk') }, 'Go back'),
    $(
      'button',
      {
        id: 'lbAddConfirm',
        type: 'button',
        class: 'lb-btn lb-primary',
        onclick: () => void submitComposer(st),
      },
      st.isEdit ? 'Apply changes' : 'Insert page',
    ),
  );
  document.getElementById('lbAddConfirm')?.focus();
}

function applyHeaderInput(st, input, key) {
  const prev = st[key];
  const prevLay = layoutPage(layoutSpec(st), st.pageSize);
  st[key] = input.value;
  const nextLay = layoutPage(layoutSpec(st), st.pageSize);
  const grew = nextLay.heading.lines > prevLay.heading.lines || nextLay.heading.subLines > prevLay.heading.subLines;
  if (grew && st.blocks.length > 0 && !nextLay.fits) {
    st[key] = prev;
    input.value = prev;
    return;
  }
  renderControlsPane(st);
  renderPreviewPane(st, false);
  syncOkButton(st);
}

function buildHeaderRow(st, initialTitle) {
  const select = exerciseSelect(initialTitle, { allowCustom: true });
  select.id = 'lbAddExercise';
  select.setAttribute('aria-label', 'Page title');
  st.selectEl = select;
  st.titleMode = select.value === CUSTOM_TITLE ? 'custom' : 'premade';
  st.customTitle = st.titleMode === 'custom' ? initialTitle : '';
  if (st.titleMode === 'premade') st.exercise = select.value;

  const customInput = $('input', {
    id: 'lbAddTitleCustom',
    type: 'text',
    class: 'lb-text-input',
    maxlength: String(TITLE_MAX),
    autocomplete: 'off',
    value: st.customTitle,
    placeholder: 'Enter custom page title',
    'aria-label': 'Custom page title',
  });
  customInput.hidden = st.titleMode !== 'custom';
  customInput.addEventListener('input', () => applyHeaderInput(st, customInput, 'customTitle'));

  select.addEventListener('change', () => {
    st.titleMode = select.value === CUSTOM_TITLE ? 'custom' : 'premade';
    if (st.titleMode === 'premade') st.exercise = select.value;
    customInput.hidden = st.titleMode !== 'custom';
    renderControlsPane(st);
    renderPreviewPane(st, false);
    syncOkButton(st);
    if (st.titleMode === 'custom') customInput.focus();
  });

  return $(
    'div',
    { class: 'lb-add-topbar' },
    $('div', { class: 'lb-add-title' }, select, customInput),
    st.modeWrapEl,
  );
}

// Opens the flexible Add/Edit page composer modal.
// Accepts { preselect, initial, pageNumber, checkLoss, pageSize }.
export function askAddPage({ preselect, initial = null, pageNumber = null, checkLoss = null, pageSize: size = null } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const isEdit = Boolean(initial);
    const resolvedSize = pageSize(size?.width, size?.height);
    const initSpec = initial ? normalizeSpec({ ...initial, exercise: initial.exercise || preselect }) : null;
    const initialTitle = initSpec?.exercise || preselect || GENERAL;

    const openInSimple = !isEdit || isSimpleCompatible(initSpec.blocks);
    const st = {
      exercise: initialTitle,
      titleMode: 'premade',
      customTitle: '',
      subtitle: initSpec?.subtitle || '',
      blocks: initSpec ? structuredClone(initSpec.blocks) : [],
      selected: initSpec ? 0 : -1,
      mode: openInSimple ? 'simple' : 'advanced',
      simpleOverride: false,
      advancedSnapshot: null,
      simpleKind: 'text',
      simpleIncludeText: false,
      simpleTableCount: 1,
      simpleDrafts: null,
      isEdit,
      pageNumber,
      checkLoss,
      checking: false,
      closed: false,
      submitting: false,
      font: null,
      pageSize: resolvedSize,
      pvZoom: PV_ZOOM_MIN,
      pvPanX: 0,
      pvPanY: 0,
      pvSuppressClickUntil: 0,
      pvZoomOutBtn: null,
      pvZoomResetBtn: null,
      pvZoomValEl: null,
      pvZoomInBtn: null,
      close: null,
      dlg: null,
      okBtn: null,
      modeWrapEl: $('div', { class: 'lb-add-mode-wrap' }),
      topRowEl: null,
      controlsEl: $('div', { class: 'lb-add-controls' }),
      pvPanEl: $('div', { class: 'lb-add-preview-pan' }),
      previewStageEl: $('div', { class: 'lb-add-preview-stage' }),
      capEl: $('div', { class: 'lb-add-cap' }),
      chkHeadEl: $(
        'div',
        { class: 'lb-chkhd', hidden: '' },
        $('h2', {}, isEdit ? `Check page ${pageNumber} before applying` : 'Check the new page before inserting'),
        $('p', {}, 'This is how the page will look. Fixed headings and labels stay as printed text; empty boxes stay fillable for the student.'),
      ),
      chkBarEl: $('div', { class: 'lb-chkbar', hidden: '' }),
      previewEl: null,
      actionsEl: $('div', { class: 'lb-modal-actions' }),
    };

    st.topRowEl = buildHeaderRow(st, initialTitle);
    st.simpleDrafts = freshSimpleDrafts(st);
    if (isEdit && openInSimple) {
      seedSimpleFromBlocks(st, initSpec.blocks);
    }
    if (st.mode === 'simple') syncSimpleBlocks(st);
    st.previewStageEl.append(st.pvPanEl);
    wirePreviewPanZoom(st);
    const zoomBar = buildPreviewZoomBar(st);
    st.previewEl = $('div', { class: 'lb-add-preview-wrap' }, zoomBar, st.chkHeadEl, st.previewStageEl, st.capEl, st.chkBarEl);
    const body = $('div', { class: 'lb-add-body' }, st.controlsEl, st.previewEl);
    const scroll = $('div', { class: 'lb-add-scroll' }, st.topRowEl, body);
    st.dlg = $('div', { class: 'lb-modal lb-add-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': isEdit ? 'Edit page' : 'Add page', tabindex: '-1' }, scroll, st.actionsEl);

    const overlay = $(
      'div',
      {
        class: 'lb-modal-backdrop',
        onclick: (e) => {
          if (e.target === overlay) st.close(null);
        },
      },
      st.dlg,
    );

    const onKey = (e) => {
      if ([...document.querySelectorAll('.lb-modal-backdrop')].at(-1) !== overlay) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (st.checking) renderCompose(st, '#lbAddOk');
        else st.close(null);
      } else {
        trapFocus(st.dlg, e);
      }
    };
    document.addEventListener('keydown', onKey, true);

    st.close = (val) => {
      if (st.closed) return;
      st.closed = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      prev?.focus?.();
      resolve(val);
    };

    liveFont()
      .then((m) => {
        st.font = m;
      })
      .catch(() => {
        /* fallback: preview still renders without live font metrics */
      });

    renderCompose(st);
    document.body.append(overlay);
    st.selectEl.focus();
  });
}
