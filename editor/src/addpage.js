// SPDX-License-Identifier: AGPL-3.0-or-later
// Flexible "Add page" composer modal: mix and arrange Text, Image and Table
// blocks on one page beside a live to-scale preview built from layout.js.

import { exerciseSelect, openOverlay } from './dialogs.js';
import { defaultImageBlock, defaultTableBlock, defaultTextBlock, IMG_GRID_MAX, layoutPage, MAX_TABLE_ROWS, maxTableCols, normalizeTable, presetBlocks, toPct } from './layout.js';
import { GENERAL } from './state.js';
import { $ } from './util.js';

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const MINI_ICONS = {
  text: `<path ${STROKE} d="M4 2.5h6l3 3v10H4z"/><path ${STROKE} d="M6.2 8.5h4.6M6.2 11.2h4.6M6.2 13.8h3"/>`,
  image: `<path ${STROKE} d="M4 2.5h6l3 3v10H4z"/><path ${STROKE} d="M5.5 13.5l2.2-2.4 1.6 1.5 1.1-1 1.3 1.4"/><circle cx="7.4" cy="8.4" r="0.9" fill="currentColor"/>`,
  table: `<path ${STROKE} d="M4 2.5h6l3 3v10H4z"/><rect ${STROKE} x="5.8" y="8" width="5.4" height="5.4" rx="0.4"/><path ${STROKE} d="M5.8 10.2h5.4M8.5 8v5.4"/>`,
  up: `<path ${STROKE} d="M4.5 10.5 8 7l3.5 3.5"/>`,
  down: `<path ${STROKE} d="M4.5 6.5 8 10l3.5-3.5"/>`,
  close: `<path ${STROKE} d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>`,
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

const canFit = (st, blocks) => layoutPage({ exercise: st.exercise, blocks }, st.pageSize).fits;

// Try adding a table of up to 4 rows, shrinking rows if space is tight.
function fitNewTable(st) {
  const cols = Math.min(3, maxTableCols((st.pageSize?.width || 595.28) - 80));
  for (let rows = 4; rows >= 1; rows--) {
    const candidate = defaultTableBlock({ cols, rows });
    if (canFit(st, [...st.blocks, candidate])) return candidate;
  }
  return null;
}

// Pick a preset layout that is guaranteed to fit even on small page sizes.
function fitPreset(st, kind) {
  const blocks = presetBlocks(kind);
  if (canFit(st, blocks)) return blocks;
  if (kind === 'table') {
    for (let rows = 3; rows >= 1; rows--) {
      const smaller = [defaultTableBlock({ cols: 3, rows }), defaultTextBlock({ label: 'Notes', size: 'sm' })];
      if (canFit(st, smaller)) return smaller;
    }
    return [defaultTableBlock({ cols: 3, rows: 2 })];
  }
  return [blocks[0]];
}

function blockSummary(block) {
  if (block.type === 'image') return `Images ${block.cols}×${block.rows}`;
  if (block.type === 'table') return `Table ${block.cols}×${block.rows}`;
  const sizeNames = { sm: 'Small', md: 'Medium', lg: 'Large' };
  const base = block.label?.trim() ? `Text · ${block.label.trim()}` : 'Text box';
  return `${base} (${sizeNames[block.size] || 'Medium'})`;
}

function activePreset(blocks) {
  if (blocks.length === 1 && blocks[0].type === 'text' && !blocks[0].label) return 'text';
  if (blocks.length === 2 && blocks[0].type === 'image' && blocks[1].type === 'text') return 'image';
  if (blocks.length === 2 && blocks[0].type === 'table' && blocks[1].type === 'text') return 'table';
  return null;
}

function updateBlock(st, index, patch, fullRender = true) {
  const cur = st.blocks[index];
  const merged = cur.type === 'table' ? normalizeTable({ ...cur, ...patch }) : { ...cur, ...patch };
  const next = st.blocks.map((b, i) => (i === index ? merged : b));
  if (!canFit(st, next)) return false;
  st.blocks = next;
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
  if (st.blocks.length <= 1) return;
  st.blocks = st.blocks.filter((_, i) => i !== index);
  st.selected = Math.min(st.selected, st.blocks.length - 1);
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

function renderPresets(st) {
  const cur = activePreset(st.blocks);
  const defs = [
    ['text', 'lbPresetText', 'Text', 'text'],
    ['image', 'lbPresetImage', 'Images', 'image'],
    ['table', 'lbPresetTable', 'Table', 'table'],
  ];
  return $(
    'div',
    { class: 'lb-presets', role: 'group', 'aria-label': 'Quick layouts' },
    ...defs.map(([key, id, label, ic]) =>
      $(
        'button',
        {
          id,
          type: 'button',
          class: `lb-preset-btn${cur === key ? ' lb-on' : ''}`,
          'aria-pressed': String(cur === key),
          onclick: () => {
            st.blocks = fitPreset(st, key);
            st.selected = 0;
            renderCompose(st);
          },
        },
        miniIcon(ic),
        $('span', {}, label),
      ),
    ),
  );
}

function renderAddButtons(st) {
  const textFits = canFit(st, [...st.blocks, defaultTextBlock()]);
  const imgFits = canFit(st, [...st.blocks, defaultImageBlock()]);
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
    { class: 'lb-add-row' },
    $('span', { class: 'lb-add-row-label' }, 'Add block'),
    $(
      'div',
      { class: 'lb-add-chips' },
      mk('lbAddBlockText', 'Text', 'text', !textFits, () => addBlock(st, defaultTextBlock())),
      mk('lbAddBlockImage', 'Images', 'image', !imgFits, () => addBlock(st, defaultImageBlock())),
      mk('lbAddBlockTable', 'Table', 'table', !tblCandidate, () => addBlock(st, tblCandidate)),
    ),
  );
}

function renderLabelInput(st, block, index, placeholder) {
  const input = $('input', {
    id: 'lbBlockLabel',
    type: 'text',
    class: 'lb-text-input',
    value: block.label || '',
    placeholder,
    'aria-label': 'Block heading',
  });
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
  return $('label', { class: 'lb-sub-field' }, $('span', {}, 'Heading (optional)'), input);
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
    renderLabelInput(st, block, index, 'e.g. Notes, Observations'),
    $(
      'div',
      { class: 'lb-sub-field' },
      $('span', {}, flexCount > 1 ? 'Share of space' : 'Height'),
      sizeGroup,
      flexCount === 1 ? $('span', { class: 'lb-sub-hint' }, 'Fills the rest of the page.') : null,
    ),
  );
}

function renderImageControls(st, block, index) {
  const label = $('span', { class: 'lb-grid-label', 'aria-live': 'polite' });
  const grid = $('div', { class: 'lb-grid', role: 'grid', 'aria-label': 'Images in this block' });
  const show = (cols, rows) => {
    for (const cell of grid.children) {
      cell.classList.toggle('lb-on', +cell.dataset.c <= cols && +cell.dataset.r <= rows);
      cell.classList.toggle('lb-chosen', +cell.dataset.c === block.cols && +cell.dataset.r === block.rows);
    }
    const n = cols * rows;
    label.textContent = `${cols} × ${rows}: ${n} image${n > 1 ? 's' : ''}`;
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
        onclick: () => updateBlock(st, index, { cols: c, rows: r }),
      });
      if (!fits) cell.disabled = true;
      else {
        cell.addEventListener('mouseenter', () => show(c, r));
        cell.addEventListener('focus', () => show(c, r));
      }
      grid.append(cell);
    }
  }
  grid.addEventListener('mouseleave', () => show(block.cols, block.rows));
  show(block.cols, block.rows);
  return $(
    'div',
    { class: 'lb-block-body' },
    renderLabelInput(st, block, index, 'e.g. Setup photos'),
    $('div', { class: 'lb-sub-field' }, $('span', {}, 'Image grid'), $('div', { class: 'lb-grid-wrap' }, grid, label)),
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

function renderCheckRow({ id, title, desc, checked, enabled, onChange }) {
  const cb = $('input', { id, type: 'checkbox' });
  cb.checked = Boolean(checked);
  if (!enabled) cb.disabled = true;
  cb.addEventListener('change', () => onChange(cb.checked));
  return $('label', { class: `lb-check-row${enabled ? '' : ' lb-disabled'}` }, cb, $('span', { class: 'lb-check-text' }, $('strong', {}, title), $('span', {}, desc)));
}

function renderTableControls(st, block, index) {
  const maxCols = maxTableCols((st.pageSize?.width || 595.28) - 80, block.numbered);
  const canMoreCols =
    block.cols < maxCols &&
    canFit(
      st,
      st.blocks.map((b, i) => (i === index ? normalizeTable({ ...b, cols: b.cols + 1 }) : b)),
    );
  const canMoreRows =
    block.rows < MAX_TABLE_ROWS &&
    canFit(
      st,
      st.blocks.map((b, i) => (i === index ? normalizeTable({ ...b, rows: b.rows + 1 }) : b)),
    );
  const canLarge =
    block.largeRows ||
    canFit(
      st,
      st.blocks.map((b, i) => (i === index ? normalizeTable({ ...b, largeRows: true }) : b)),
    );
  const canNumbered =
    block.numbered ||
    canFit(
      st,
      st.blocks.map((b, i) => (i === index ? normalizeTable({ ...b, numbered: true }) : b)),
    );

  return $(
    'div',
    { class: 'lb-block-body' },
    renderLabelInput(st, block, index, 'e.g. Sample measurements'),
    $(
      'div',
      { class: 'lb-stepper-row' },
      renderStepper({
        label: 'Columns',
        valId: 'lbTableColsVal',
        decId: 'lbTableColsDec',
        incId: 'lbTableColsInc',
        value: block.cols,
        canDec: block.cols > 1,
        canInc: canMoreCols,
        onStep: (d) => updateBlock(st, index, { cols: block.cols + d }),
      }),
      renderStepper({
        label: 'Data rows',
        valId: 'lbTableRowsVal',
        decId: 'lbTableRowsDec',
        incId: 'lbTableRowsInc',
        value: block.rows,
        canDec: block.rows > 1,
        canInc: canMoreRows,
        onStep: (d) => updateBlock(st, index, { rows: block.rows + d }),
      }),
    ),
    renderCheckRow({
      id: 'lbTableNumbered',
      title: 'Row numbers (#)',
      desc: 'Narrow numbered column (1, 2, …)',
      checked: block.numbered,
      enabled: canNumbered,
      onChange: (checked) => updateBlock(st, index, { numbered: checked }),
    }),
    renderCheckRow({
      id: 'lbTableLargeRows',
      title: 'Large rows',
      desc: 'Room for 2 lines in each row',
      checked: block.largeRows,
      enabled: canLarge,
      onChange: (checked) => updateBlock(st, index, { largeRows: checked }),
    }),
    $('p', { class: 'lb-sub-hint' }, 'Type column headings or first-column row labels right in the preview. Blank cells stay fillable.'),
  );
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
      actionBtn('remove', 'Remove block', 'close', st.blocks.length <= 1, () => removeBlock(st, index)),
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

// Show a small temporary hint beside a non-label data cell in the preview.
function showCellHint(st, sheet, cellEl, msg) {
  clearTimeout(st.hintTimer);
  sheet.querySelectorAll('.lb-pv-cell-hint').forEach((n) => {
    n.remove();
  });
  const hint = $('div', { class: 'lb-pv-cell-hint', role: 'status' }, msg);
  const cr = cellEl.getBoundingClientRect();
  const sr = sheet.getBoundingClientRect();
  const topPx = Math.max(4, cr.top - sr.top - 26);
  const leftPx = Math.min(Math.max(4, cr.left - sr.left), Math.max(4, sr.width - 180));
  hint.style.left = `${leftPx}px`;
  hint.style.top = `${topPx}px`;
  sheet.append(hint);
  st.hintTimer = setTimeout(() => hint.remove(), 2600);
}

// Update only the horizontal cell positions of one table when row labels change
// column 0's width, keeping input focus undisturbed.
function syncTableColumns(st, blockIndex) {
  const lay = layoutPage({ exercise: st.exercise, blocks: st.blocks }, st.pageSize);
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
    box.append($('span', { class: 'lb-pv-placeholder' }, item.label ? `${item.label} (text)` : 'Text box'));
    box.addEventListener('click', () => {
      st.selected = item.index;
      renderCompose(st);
    });
  }
  return box;
}

function renderPreviewImage(st, lay, item, checkMode) {
  const frag = document.createDocumentFragment();
  const sel = !checkMode && item.index === st.selected;
  for (const cell of item.cells) {
    const slot = $('div', { class: `lb-pv-box lb-pv-img${sel ? ' lb-pv-selected' : ''}`, 'data-block-index': item.index });
    Object.assign(slot.style, pctStyle(toPct(cell.rect, lay.W, lay.H)));
    slot.append($('span', { class: 'lb-pv-placeholder' }, 'Image'));
    if (!checkMode) {
      slot.addEventListener('click', () => {
        st.selected = item.index;
        renderCompose(st);
      });
    }
    frag.append(slot);
  }
  return frag;
}

function renderPreviewHeaderCell(st, lay, item, hc, checkMode) {
  const cell = $('div', { class: 'lb-pv-hcell', 'data-col': hc.c });
  Object.assign(cell.style, pctStyle(toPct(hc.rect, lay.W, lay.H)));
  if (hc.isNumber) {
    cell.append($('span', { class: 'lb-pv-fixed-hdr lb-pv-num' }, '#'));
    return cell;
  }
  if (checkMode) {
    if (hc.text.trim()) cell.append($('span', { class: 'lb-pv-fixed-hdr' }, hc.text.trim()));
    else cell.append($('div', { class: 'lb-pv-fill-inner' }));
    return cell;
  }
  const inp = $('input', {
    type: 'text',
    class: 'lb-pv-input lb-pv-hdr-input',
    value: hc.text,
    placeholder: `Col ${hc.c + 1}`,
    'data-block': item.index,
    'data-col': hc.c,
    'aria-label': `Table ${item.index + 1} column ${hc.c + 1} heading`,
  });
  inp.addEventListener('focus', () => {
    if (st.selected !== item.index) {
      st.selected = item.index;
      renderControlsPane(st);
      markPreviewSelection(st);
    }
  });
  inp.addEventListener('input', () => {
    const blk = st.blocks[item.index];
    const headers = [...blk.headers];
    headers[hc.c] = inp.value;
    st.blocks = st.blocks.map((b, i) => (i === item.index ? { ...b, headers } : b));
  });
  cell.append(inp);
  return cell;
}

function renderPreviewBodyCell(st, sheet, lay, item, bc, checkMode) {
  const cell = $('div', { class: 'lb-pv-bcell', 'data-row': bc.r, 'data-col': bc.c });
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
  if (bc.c === 0) {
    const tag = item.largeRows ? 'textarea' : 'input';
    const attrs = {
      class: 'lb-pv-input lb-pv-row-input',
      placeholder: 'Row label',
      'data-block': item.index,
      'data-row': bc.r,
      'aria-label': `Table ${item.index + 1} row ${bc.r + 1} label`,
      ...(tag === 'input' ? { type: 'text', value: bc.text } : { rows: 2 }),
    };
    const inp = $(tag, attrs);
    if (tag === 'textarea') inp.value = bc.text;
    inp.addEventListener('focus', () => {
      if (st.selected !== item.index) {
        st.selected = item.index;
        renderControlsPane(st);
        markPreviewSelection(st);
      }
    });
    inp.addEventListener('input', () => {
      const blk = st.blocks[item.index];
      const rowLabels = [...blk.rowLabels];
      rowLabels[bc.r] = inp.value;
      st.blocks = st.blocks.map((b, i) => (i === item.index ? { ...b, rowLabels } : b));
      syncTableColumns(st, item.index);
    });
    cell.append(inp);
    return cell;
  }
  const btn = $('button', {
    type: 'button',
    class: 'lb-pv-data-cell',
    'data-block': item.index,
    'data-row': bc.r,
    'data-col': bc.c,
    'aria-label': `Table ${item.index + 1} row ${bc.r + 1} column ${bc.c + 1} data cell`,
    onclick: () => {
      if (st.selected !== item.index) {
        st.selected = item.index;
        renderControlsPane(st);
        markPreviewSelection(st);
      }
      showCellHint(st, sheet, cell, 'Data goes in once the page is added');
    },
  });
  cell.append(btn);
  return cell;
}

function renderPreviewTable(st, sheet, lay, item, checkMode) {
  const wrap = $('div', { class: `lb-pv-table${!checkMode && item.index === st.selected ? ' lb-pv-selected' : ''}`, 'data-block-index': item.index });
  const frame = $('div', { class: 'lb-pv-table-frame' });
  Object.assign(frame.style, pctStyle(toPct(item.rect, lay.W, lay.H)));
  wrap.append(frame);
  for (const hc of item.headerCells) wrap.append(renderPreviewHeaderCell(st, lay, item, hc, checkMode));
  for (const bc of item.bodyCells) wrap.append(renderPreviewBodyCell(st, sheet, lay, item, bc, checkMode));
  return wrap;
}

function markPreviewSelection(st) {
  st.previewEl.querySelectorAll('[data-block-index]').forEach((el) => {
    const isSel = Number(el.dataset.blockIndex) === st.selected;
    if (el.classList.contains('lb-pv-box') || el.classList.contains('lb-pv-table')) el.classList.toggle('lb-pv-selected', isSel);
  });
}

function renderPreviewPane(st, checkMode) {
  const lay = layoutPage({ exercise: st.exercise, blocks: st.blocks }, st.pageSize);
  const sheet = $('div', { class: `lb-page-preview${checkMode ? ' lb-pv-check' : ''}`, 'data-mode': checkMode ? 'check' : 'edit' });
  sheet.style.aspectRatio = `${lay.W} / ${lay.H}`;
  sheet.style.setProperty('--pv-w', String(lay.W));

  // Page heading + "Added page" subtitle positioned to scale.
  const head = $('div', { class: 'lb-pv-heading' }, lay.title);
  Object.assign(head.style, {
    left: `${(lay.heading.x / lay.W) * 100}%`,
    right: `${(lay.heading.x / lay.W) * 100}%`,
    top: `${((lay.H - lay.heading.yTop - 12) / lay.H) * 100}%`,
  });
  const sub = $('div', { class: 'lb-pv-sub' }, 'Added page');
  Object.assign(sub.style, {
    left: `${(lay.heading.x / lay.W) * 100}%`,
    top: `${((lay.H - lay.heading.subY - 8) / lay.H) * 100}%`,
  });
  sheet.append(head, sub);

  for (const item of lay.items) {
    if (item.label && item.labelY !== null) {
      const lbl = $('div', { class: 'lb-pv-label', 'data-block-index': item.index }, item.label);
      Object.assign(lbl.style, {
        left: `${(item.rect[0] / lay.W) * 100}%`,
        top: `${((lay.H - item.labelY - 9) / lay.H) * 100}%`,
      });
      sheet.append(lbl);
    }
    if (item.type === 'text') sheet.append(renderPreviewText(st, lay, item, checkMode));
    else if (item.type === 'image') sheet.append(renderPreviewImage(st, lay, item, checkMode));
    else sheet.append(renderPreviewTable(st, sheet, lay, item, checkMode));
  }
  st.previewEl.replaceChildren(sheet);
  if (st.usageEl) {
    const pct = Math.min(100, Math.round((lay.usedH / Math.max(1, lay.availH)) * 100));
    const n = st.blocks.length;
    st.usageEl.textContent = `${n} block${n > 1 ? 's' : ''} · ${pct}% of page`;
  }
}

function renderControlsPane(st) {
  const list = $('div', { class: 'lb-block-list' }, ...st.blocks.map((b, i) => renderBlockCard(st, b, i)));
  st.controlsEl.replaceChildren(renderPresets(st), renderAddButtons(st), list);
}

function renderCompose(st) {
  st.checking = false;
  st.titleEl.textContent = 'Add page';
  st.dlg.classList.remove('lb-check-mode');
  st.topRowEl.hidden = false;
  st.checkNoteEl.hidden = true;
  st.controlsEl.hidden = false;
  renderControlsPane(st);
  renderPreviewPane(st, false);
  st.actionsEl.replaceChildren(
    $('button', { id: 'lbAddCancel', type: 'button', class: 'lb-btn', onclick: () => st.close(null) }, 'Cancel'),
    $(
      'button',
      {
        id: 'lbAddOk',
        type: 'button',
        class: 'lb-btn lb-primary',
        onclick: () => {
          st.exercise = st.selectEl.value;
          if (st.blocks.some((b) => b.type === 'table')) renderCheck(st);
          else st.close({ exercise: st.exercise, blocks: structuredClone(st.blocks) });
        },
      },
      'Add page',
    ),
  );
}

function renderCheck(st) {
  st.checking = true;
  st.titleEl.textContent = 'Check your table page';
  st.dlg.classList.add('lb-check-mode');
  st.topRowEl.hidden = true;
  st.checkNoteEl.hidden = false;
  st.controlsEl.hidden = true;
  renderPreviewPane(st, true);
  st.actionsEl.replaceChildren(
    $('button', { id: 'lbAddBack', type: 'button', class: 'lb-btn', onclick: () => renderCompose(st) }, 'Back'),
    $(
      'button',
      {
        id: 'lbAddConfirm',
        type: 'button',
        class: 'lb-btn lb-primary',
        onclick: () => st.close({ exercise: st.selectEl.value, blocks: structuredClone(st.blocks) }),
      },
      'Add page',
    ),
  );
  document.getElementById('lbAddConfirm')?.focus();
}

export function askAddPage(preselect, pageSize) {
  return new Promise((resolve) => {
    const st = {
      exercise: preselect || GENERAL,
      blocks: presetBlocks('text'),
      selected: 0,
      checking: false,
      pageSize: pageSize || { width: 595.28, height: 841.89 },
      hintTimer: null,
      close: null,
      dlg: null,
      titleEl: $('h2', {}, 'Add page'),
      usageEl: $('span', { class: 'lb-add-usage' }, ''),
      topRowEl: null,
      checkNoteEl: $('p', { class: 'lb-modal-text lb-check-note', hidden: '' }, 'Written column headings and row labels become fixed text. Blank cells stay fillable boxes.'),
      controlsEl: $('div', { class: 'lb-add-controls' }),
      previewEl: $('div', { class: 'lb-add-preview-wrap' }),
      actionsEl: $('div', { class: 'lb-modal-actions' }),
    };

    const select = exerciseSelect(st.exercise, 'lbAddExercise');
    st.selectEl = select;
    st.exercise = select.value;
    select.addEventListener('change', () => {
      st.exercise = select.value;
      renderPreviewPane(st, false);
    });
    st.topRowEl = $('label', { class: 'lb-field lb-add-exercise' }, $('span', {}, 'Which exercise is it for?'), select);

    const head = $('div', { class: 'lb-add-head' }, st.titleEl, st.usageEl);
    const body = $('div', { class: 'lb-add-body' }, st.controlsEl, st.previewEl);
    st.dlg = $('div', { class: 'lb-modal lb-add-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Add page' }, head, st.topRowEl, st.checkNoteEl, body, st.actionsEl);

    const { close } = openOverlay(st.dlg, (result) => {
      clearTimeout(st.hintTimer);
      resolve(result);
    });
    st.close = close;

    renderCompose(st);
    select.focus();
  });
}
