// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable block-editing UI primitives for the Add/Edit page composer:
// icons, title input, shared 3x6 image-grid picker, bounded image-height
// slider, steppers, check rows, and per-block control panels.
// Mode-agnostic: all mutations flow through callbacks on `ctx`.

import {
  cleanHeightFrac,
  defaultImageBlock,
  defaultTableBlock,
  defaultTextBlock,
  IMG_GRID_MAX,
  imageHeightBounds,
  LABEL_MAX,
  MAX_TABLE_ROWS,
  maxTableCols,
  nextBlockId,
  nextSeqId,
  normalizeTable,
} from './layout.js';
import { $ } from './util.js';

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

export function miniIcon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = MINI_ICONS[name];
  return s;
}

// Keep monotonic colIds / rowIds when resizing a table so cell bindings survive edits.
export function resizeTableBlock(cur, patch) {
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
export function fitNewTable(ctx) {
  const blocks = ctx.getBlocks();
  const id = nextBlockId(blocks);
  const cols = Math.min(3, maxTableCols(ctx.contentW()));
  for (let rows = 4; rows >= 1; rows--) {
    const candidate = defaultTableBlock({ id, cols, rows });
    if (ctx.canFit([...blocks, candidate])) return candidate;
  }
  return null;
}

export function blockSummary(block) {
  if (block.type === 'image') return `Images ${block.cols}×${block.rows}`;
  if (block.type === 'table') return `Table ${block.cols}×${block.rows}`;
  const sizeNames = { sm: 'Small', md: 'Medium', lg: 'Large' };
  const base = block.label?.trim() ? `Text · ${block.label.trim()}` : 'Text box';
  return `${base} (${sizeNames[block.size] || 'Medium'})`;
}

export function renderAddButtons(ctx) {
  const blocks = ctx.getBlocks();
  const nextId = nextBlockId(blocks);
  const textFits = ctx.canFit([...blocks, defaultTextBlock({ id: nextId })]);
  const imgFits = ctx.canFit([...blocks, defaultImageBlock({ id: nextId })]);
  const tblCandidate = fitNewTable(ctx);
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
    mk('lbAddBlockText', 'Text', 'text', !textFits, () => ctx.onAddBlock(defaultTextBlock({ id: nextBlockId(ctx.getBlocks()) }))),
    mk('lbAddBlockImage', 'Images', 'image', !imgFits, () => ctx.onAddBlock(defaultImageBlock({ id: nextBlockId(ctx.getBlocks()) }))),
    mk('lbAddBlockTable', 'Table', 'table', !tblCandidate, () => ctx.onAddBlock(tblCandidate)),
  );
}

export function renderLabelInput(ctx, block, index, placeholder, inputId = 'lbBlockLabel', labelText = 'Title (optional)') {
  const canStart = Boolean(block.label?.trim()) || ctx.canFitBlockPatch(index, (b) => ({ ...b, label: 'x' }));
  const optSuffix = ' (optional)';
  const ariaLabel = labelText.endsWith(optSuffix) ? labelText.slice(0, -optSuffix.length) : labelText;
  const input = $('input', {
    id: inputId,
    type: 'text',
    maxlength: String(LABEL_MAX),
    autocomplete: 'off',
    class: 'lb-text-input',
    value: block.label || '',
    placeholder,
    'aria-label': ariaLabel,
  });
  // Native title tooltips never show on a disabled input, so mirror the reason
  // onto the wrapping label (which still receives hover).
  const noTitleRoom = 'No room for a title. Make room on the page first.';
  if (!canStart) {
    input.disabled = true;
    input.title = noTitleRoom;
  }
  input.addEventListener('input', () => {
    const cur = ctx.getBlocks()[index];
    const hadLabel = Boolean(cur?.label?.trim());
    const val = input.value;
    const hasLabel = Boolean(val.trim());
    const ok = ctx.onUpdateBlock(index, { label: val }, false);
    if (!ok) {
      input.value = ctx.getBlocks()[index]?.label || '';
      return;
    }
    const updated = ctx.getBlocks()[index];
    const summaryEl = ctx.controlsEl.querySelector(`.lb-block-card[data-block-index="${index}"] .lb-block-title`);
    if (summaryEl && updated) summaryEl.textContent = blockSummary(updated);
    if (hadLabel !== hasLabel) {
      ctx.onRenderPreview();
    } else {
      const lbl = ctx.getPreviewEl()?.querySelector(`.lb-pv-label[data-block-index="${index}"]`);
      if (lbl) lbl.textContent = val.trim();
    }
  });
  return $('label', { class: 'lb-sub-field', ...(!canStart ? { title: noTitleRoom } : {}) }, $('span', {}, labelText), input);
}

export function renderTextControls(ctx, block, index) {
  const flexCount = ctx.getBlocks().filter((b) => b.type === 'text' || b.type === 'image').length;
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
          onclick: () => ctx.onUpdateBlock(index, { size: key }),
        },
        label,
      ),
    ),
  );
  return $(
    'div',
    { class: 'lb-block-body' },
    renderLabelInput(ctx, block, index, 'e.g. Observations, Calculations'),
    $('div', { class: 'lb-sub-field' }, $('span', {}, flexCount > 1 ? 'Share of space' : 'Height'), sizeGroup),
  );
}

// Shared 3x6 image-grid picker used by both Advanced and Simple image controls.
export function renderImageGridPicker(ctx, block, index, { ariaLabel = 'Images in this block' } = {}) {
  const label = $('span', { class: 'lb-grid-label', id: 'lbImageGridLabel', 'aria-live': 'polite' });
  const grid = $('div', { class: 'lb-grid', id: 'lbAddImageGrid', role: 'grid', 'aria-label': ariaLabel });
  const show = (cols, rows, live = false) => {
    for (const cell of grid.children) {
      cell.classList.toggle('lb-on', +cell.dataset.c <= cols && +cell.dataset.r <= rows);
      cell.classList.toggle('lb-chosen', +cell.dataset.c === block.cols && +cell.dataset.r === block.rows);
    }
    const n = cols * rows;
    label.textContent = `${cols} × ${rows}: ${n} image${n > 1 ? 's' : ''}`;
    if (live) ctx.onPreviewImageGrid(index, cols, rows);
  };
  for (let r = 1; r <= IMG_GRID_MAX.rows; r++) {
    for (let c = 1; c <= IMG_GRID_MAX.cols; c++) {
      const fits = ctx.canFitBlockPatch(index, (b) => ({ ...b, cols: c, rows: r }));
      const cell = $('button', {
        type: 'button',
        class: 'lb-grid-cell',
        id: `lbGrid_${c}x${r}`,
        'data-c': c,
        'data-r': r,
        'aria-label': `${c} across, ${r} down`,
        ...(fits ? {} : { disabled: '', title: 'No room for this many rows on this page' }),
        onclick: () => ctx.onUpdateBlock(index, { cols: c, rows: r }),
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
  return $('div', { class: 'lb-sub-field' }, $('span', {}, 'Image grid'), $('div', { class: 'lb-grid-wrap' }, grid, label));
}

export function renderImageHeightSlider(ctx, block, index) {
  const bounds = imageHeightBounds(ctx.layoutSpec(), index, ctx.pageSize);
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
        if (cleanHeightFrac(ctx.getBlocks()[index]?.heightFrac) !== null) {
          ctx.onUpdateBlock(index, { heightFrac: null });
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
  // While dragging, suppress text selection across the modal (cleared on release anywhere).
  slider.addEventListener('pointerdown', () => {
    const modal = slider.closest('.lb-modal');
    if (!modal) return;
    modal.classList.add('lb-height-dragging');
    const endDrag = () => modal.classList.remove('lb-height-dragging');
    globalThis.addEventListener('pointerup', endDrag, { once: true });
    globalThis.addEventListener('pointercancel', endDrag, { once: true });
  });
  slider.addEventListener('input', () => {
    const clamped = Math.max(minPct, Math.min(maxPct, Math.round(Number(slider.value))));
    slider.value = String(clamped);
    setVars(clamped);
    valSpan.textContent = `${clamped}%`;
    autoBtn.classList.remove('lb-on');
    autoBtn.setAttribute('aria-pressed', 'false');
    autoBtn.title = 'Switch back to automatic height';
    ctx.onUpdateBlock(index, { heightFrac: clamped / 100 }, false);
    ctx.onRenderPreview();
  });

  const track = $('div', { class: 'lb-height-track', 'aria-hidden': 'true' }, $('div', { class: 'lb-height-avail' }), $('div', { class: 'lb-height-fill' }));
  trackWrap.append(track, slider);

  return $('div', { class: 'lb-sub-field lb-height-field' }, $('div', { class: 'lb-height-head' }, $('span', {}, 'Block height'), valSpan), $('div', { class: 'lb-height-row' }, trackWrap, autoBtn));
}

export function renderImageControls(ctx, block, index) {
  return $(
    'div',
    { class: 'lb-block-body' },
    renderLabelInput(ctx, block, index, 'e.g. Setup photos'),
    renderImageGridPicker(ctx, block, index, { ariaLabel: 'Images in this block' }),
    renderImageHeightSlider(ctx, block, index),
  );
}

export function renderStepper({ label, valId, decId, incId, value, canDec, canInc, onStep }) {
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

export function renderCheckRow({ id, title, desc = '', checked, enabled, onChange, disabledTitle = '' }) {
  const cb = $('input', { id, type: 'checkbox' });
  cb.checked = Boolean(checked);
  if (!enabled) cb.disabled = true;
  cb.addEventListener('change', () => onChange(cb.checked));
  const text = desc ? $('span', { class: 'lb-check-text' }, $('strong', {}, title), $('span', {}, desc)) : $('span', { class: 'lb-check-text' }, $('strong', {}, title));
  // Native title tooltips never show on a disabled checkbox, so put the reason
  // on the wrapping label (which still receives hover).
  const labelAttrs = { class: `lb-check-row${desc ? '' : ' lb-check-inline'}${enabled ? '' : ' lb-disabled'}` };
  if (!enabled && disabledTitle) labelAttrs.title = disabledTitle;
  return $('label', labelAttrs, cb, text);
}

export function renderTableControls(ctx, block, index, { showNumbered = true, showHint = true, idSuffix = '', canFitPatch = null } = {}) {
  const maxCols = maxTableCols(ctx.contentW(), block.numbered);
  const canFitTableChange = canFitPatch || ((patch) => ctx.canFitBlockPatch(index, (b) => resizeTableBlock(b, patch)));
  const canMoreCols = block.cols < maxCols && canFitTableChange({ cols: block.cols + 1 });
  const canMoreRows = block.rows < MAX_TABLE_ROWS && canFitTableChange({ rows: block.rows + 1 });
  const canLarge = block.largeRows || canFitTableChange({ largeRows: true });
  const canNumbered = showNumbered && (block.numbered || canFitTableChange({ numbered: true }));

  const children = [
    renderLabelInput(ctx, block, index, 'e.g. Sample measurements', `lbBlockLabel${idSuffix}`),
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
        onStep: (d) => ctx.onUpdateBlock(index, { cols: block.cols + d }),
      }),
      renderStepper({
        label: 'Rows',
        valId: `lbTableRowsVal${idSuffix}`,
        decId: `lbTableRowsDec${idSuffix}`,
        incId: `lbTableRowsInc${idSuffix}`,
        value: block.rows,
        canDec: block.rows > 1,
        canInc: canMoreRows,
        onStep: (d) => ctx.onUpdateBlock(index, { rows: block.rows + d }),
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
        disabledTitle: 'No room for row numbers. Make room on the page first.',
        onChange: (checked) => ctx.onUpdateBlock(index, { numbered: checked }),
      }),
    );
  }
  children.push(
    renderCheckRow({
      id: `lbTableLargeRows${idSuffix}`,
      title: 'Large rows',
      checked: block.largeRows,
      enabled: canLarge,
      disabledTitle: 'No room for large rows. Make room on the page first.',
      onChange: (checked) => ctx.onUpdateBlock(index, { largeRows: checked }),
    }),
  );
  if (showHint) {
    children.push($('p', { class: 'lb-sub-hint' }, 'Click any cell on the preview to type a fixed heading or label. Blank cells stay fillable.'));
  }

  return $('div', { class: 'lb-block-body' }, ...children);
}

export function renderBlockCard(ctx, block, index) {
  const blocks = ctx.getBlocks();
  const selected = index === ctx.getSelected();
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
        onclick: () => ctx.onSelectBlock(index),
      },
      miniIcon(block.type),
      $('span', { class: 'lb-block-title' }, blockSummary(block)),
    ),
    $(
      'div',
      { class: 'lb-block-acts' },
      actionBtn('move-up', 'Move block up', 'up', index === 0, () => ctx.onMoveBlock(index, -1)),
      actionBtn('move-down', 'Move block down', 'down', index === blocks.length - 1, () => ctx.onMoveBlock(index, 1)),
      actionBtn('remove', 'Remove block', 'close', false, () => ctx.onRemoveBlock(index)),
    ),
  );
  const card = $('div', { class: `lb-block-card${selected ? ' lb-selected' : ''}`, 'data-block-index': index }, header);
  if (selected) {
    if (block.type === 'text') card.append(renderTextControls(ctx, block, index));
    else if (block.type === 'image') card.append(renderImageControls(ctx, block, index));
    else card.append(renderTableControls(ctx, block, index));
  }
  return card;
}
