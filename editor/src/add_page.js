// SPDX-License-Identifier: AGPL-3.0-or-later
// Two-pane Add/Edit page dialog with live to-scale preview from layout.js.
import { askConfirm, exerciseSelect, trapFocus } from './dialogs.js';
import { liveFont } from './hints.js';
import {
  A4,
  BODY_ROW_H,
  CELL_INSET,
  canAddTable,
  cleanLabel,
  computeColumnWidths,
  defaultChoice,
  defaultTable,
  estimateHeadingLines,
  HEADER_ROW_H,
  IMAGE_CMAX,
  IMAGE_RMAX,
  LABEL_MAX,
  LARGE_ROW_H,
  layoutPage,
  MARGIN,
  maxHeadingLines,
  maxImageRows,
  maxRowsForTable,
  maxTextCount,
  nextSeqId,
  nextTableId,
  normalizeChoice,
  pageSize,
  TABLE_CMAX,
  TABLE_CMIN,
  TABLE_TMAX,
  TEXT_MAX,
} from './layout.js';
import { fitSize } from './text.js';
import { $, svgIcon } from './util.js';

const CELL_TIP = 'Typed text becomes a fixed label on the page (leave blank for a fill-in box).';
const CELL_FULL_TIP = 'Cell is full. Shorten the text or make room.';

const boldMeasurer = (font) => ({
  widthOfTextAtSize: (s, size) => font.widthOfTextAtSize(s, size, true),
});

function cellFits(t, widths, font, isHeader, r, c) {
  const boxW = widths[c] - 2 * CELL_INSET;
  if (isHeader) {
    const hText = String(t.headers[c] ?? '').replace(/\r\n?/g, '\n');
    return !hText.trim() || fitSize(boldMeasurer(font), hText.replaceAll('\n', ' '), false, boxW, HEADER_ROW_H - 2 * CELL_INSET, 9) !== null;
  }
  const lText = String(t.labels[r]?.[c] ?? '').replace(/\r\n?/g, '\n');
  if (!lText.trim()) return true;
  const bodyH = (t.largeRows ? LARGE_ROW_H : BODY_ROW_H) - 2 * CELL_INSET;
  return fitSize(font, t.largeRows ? lText : lText.replaceAll('\n', ' '), t.largeRows, boxW, bodyH, 9, 0, t.largeRows ? 2 : 0) !== null;
}

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const TAB_ICONS = {
  image: `<path ${STROKE} d="M5 2.8h6.5l3.5 3.5v10.9H5z"/><path ${STROKE} d="M6.8 15l2.4-2.6 1.8 1.7 1.3-1.2 1.4 1.5"/><circle cx="8.6" cy="9.4" r="1" fill="currentColor"/>`,
  text: `<path ${STROKE} d="M5 2.8h6.5l3.5 3.5v10.9H5z"/><path ${STROKE} d="M10 9v5M7.5 11.5h5"/>`,
  table: `<path ${STROKE} d="M5 2.8h6.5l3.5 3.5v10.9H5z"/><path ${STROKE} stroke-width="1.1" d="M7.4 8.8h5.2v6.2H7.4zM7.4 10.9h5.2M7.4 12.95h5.2M10 8.8v6.2"/>`,
};

const pct = (v, total) => `${(v / total) * 100}%`;

function posStyle(rect, W, H) {
  return {
    left: pct(rect.x, W),
    top: pct(H - (rect.y + rect.h), H),
    width: pct(rect.w, W),
    height: pct(rect.h, H),
  };
}

function stepper(label, id, value, lo, hi, onStep) {
  const minus = $('button', { type: 'button', id: `${id}Minus`, 'aria-label': `Fewer ${label.toLowerCase()}`, onclick: () => onStep(-1) }, '−');
  const plus = $('button', { type: 'button', id: `${id}Plus`, 'aria-label': `More ${label.toLowerCase()}`, onclick: () => onStep(1) }, '+');
  minus.disabled = value <= lo;
  plus.disabled = value >= hi;
  return $('div', { class: 'lb-ap-row' }, $('span', {}, label), $('span', { class: 'lb-ap-st' }, minus, $('span', { id: `${id}Val` }, String(value)), plus));
}

// The page being composed (its size and heading lines), as layout.js takes it.
const headingOpts = (ctx) => {
  const { width, height } = ctx.page;
  const base = { width, height, notesLabel: ctx.s.table.notesLabel };
  const raw = estimateHeadingLines(ctx.s.kind, ctx.s.exercise, width);
  const cap = ctx.s.kind === 'table' ? maxHeadingLines(ctx.s.table.tables, base) : raw;
  return { ...base, headingLines: Math.min(raw, cap) };
};
const contentW = (ctx) => ctx.page.width - 2 * MARGIN;
const imageOpts = (ctx, extra = {}) => ({ ...headingOpts(ctx), ...ctx.s.image, ...extra });

// A one-line heading above a block ("Samples", "Notes:"), as 1.1.4 had. An
// empty heading can only be started while the page has room for its line.
function headingInput(ctx, id, text, value, set, hasRoom) {
  const inp = $('input', { id, type: 'text', maxlength: String(LABEL_MAX), placeholder: 'None', autocomplete: 'off' });
  inp.value = value ?? '';
  if (!cleanLabel(inp.value) && !hasRoom()) {
    inp.disabled = true;
    inp.title = 'No room for a heading. Make room on the page first.';
  }
  inp.addEventListener('input', () => {
    set(inp.value);
    ctx.render();
  });
  return $('label', { class: 'lb-ap-fld lb-ap-hfld' }, $('span', {}, text), inp);
}

function tableLabelsFit(t, widths, font, skip = null) {
  if (!font) return true;
  for (let c = 0; c < t.cols; c++) {
    if (!skip?.has(`h:${c}`) && !cellFits(t, widths, font, true, 0, c)) return false;
    for (let r = 0; r < t.rows; r++) {
      if (!skip?.has(`${r}:${c}`) && !cellFits(t, widths, font, false, r, c)) return false;
    }
  }
  return true;
}

function snapshotOverflowing(t, font, selfIsHeader, selfR, selfC, cw) {
  const skip = new Set();
  if (!font) return skip;
  const widths = computeColumnWidths(t, cw);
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
    if (tableLabelsFit(t, computeColumnWidths(t, cw), font, skip)) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function trimTablesToFit(ctx) {
  const opts = headingOpts(ctx);
  const tables = ctx.s.table.tables;
  for (let i = 0; i < tables.length; i++) {
    const cap = maxRowsForTable(tables, i, opts);
    if (tables[i].rows > cap) tables[i].rows = Math.max(1, cap);
  }
}

// After a change that takes room (notes box, another page kind or exercise),
// keeps the images and text boxes within what the page holds.
function fitToPage(ctx) {
  if (ctx.s.kind === 'table') trimTablesToFit(ctx);
  if (ctx.s.kind === 'image') ctx.s.image.rows = Math.min(ctx.s.image.rows, maxImageRows(imageOpts(ctx)));
  if (ctx.s.kind === 'text') ctx.s.text.count = Math.min(ctx.s.text.count, maxTextCount(headingOpts(ctx), ctx.s.text.labels));
}

function syncTableArrays(t) {
  t.colIds = Array.isArray(t.colIds) ? t.colIds : [];
  t.rowIds = Array.isArray(t.rowIds) ? t.rowIds : [];
  while (t.colIds.length < t.cols) t.colIds.push(nextSeqId(t.colIds));
  while (t.rowIds.length < t.rows) t.rowIds.push(nextSeqId(t.rowIds));
  while (t.headers.length < t.cols) t.headers.push('');
  while (t.labels.length < t.rows) t.labels.push(Array(t.cols).fill(''));
  for (const row of t.labels) {
    while (row.length < t.cols) row.push('');
  }
}

// Shows the page with a grid the pointer or keyboard is on, before it is
// chosen; the dialog's state keeps the chosen grid.
function previewImageGrid(ctx, cols, rows) {
  const img = ctx.s.image;
  const chosen = [img.cols, img.rows];
  img.cols = cols;
  img.rows = rows;
  try {
    renderPreview(ctx);
  } finally {
    [img.cols, img.rows] = chosen;
  }
  const trying = cols !== chosen[0] || rows !== chosen[1];
  ctx.pgEl.classList.toggle('lb-ap-trying', trying);
  if (trying) ctx.capEl.textContent = `Preview · ${cols} × ${rows}, click to choose`;
}

function buildImageControls(ctx) {
  const img = ctx.s.image;
  const maxRows = Math.max(img.rows, maxImageRows(imageOpts(ctx)));
  const label = $('span', { class: 'lb-ap-gl', id: 'lbImageGridLabel', 'aria-live': 'polite' });
  const grid = $('div', { class: 'lb-ap-grid', id: 'lbAddImageGrid', role: 'grid', 'aria-label': 'Images on the page' });
  const show = (cols, rows, live = false) => {
    for (const cell of grid.children) {
      cell.classList.toggle('lb-on', +cell.dataset.c <= cols && +cell.dataset.r <= rows);
      cell.classList.toggle('lb-chosen', +cell.dataset.c === img.cols && +cell.dataset.r === img.rows);
    }
    const n = cols * rows;
    label.textContent = `${cols} × ${rows}: ${n} image${n > 1 ? 's' : ''}`;
    if (live) previewImageGrid(ctx, cols, rows);
  };
  for (let r = 1; r <= IMAGE_RMAX; r++) {
    for (let c = 1; c <= IMAGE_CMAX; c++) {
      const cell = $('button', {
        type: 'button',
        class: 'lb-ap-gcell',
        id: `lbGrid_${c}x${r}`,
        'data-c': c,
        'data-r': r,
        'aria-label': `${c} across, ${r} down`,
        ...(r > maxRows ? { disabled: '', title: 'No room for this many rows on this page' } : {}),
        onclick: () => {
          img.cols = c;
          img.rows = r;
          ctx.render();
        },
      });
      if (r <= maxRows) {
        cell.addEventListener('mouseenter', () => show(c, r, true));
        cell.addEventListener('focus', () => show(c, r, true));
      }
      grid.append(cell);
    }
  }
  grid.addEventListener('mouseleave', () => show(img.cols, img.rows, true));
  show(img.cols, img.rows);
  const notesCheck = $('input', { id: 'lbImageNotes', type: 'checkbox' });
  notesCheck.checked = img.notes;
  notesCheck.addEventListener('change', () => {
    img.notes = notesCheck.checked;
    fitToPage(ctx);
    ctx.render();
  });
  const fitsWith = (extra) => () => maxImageRows(imageOpts(ctx, extra)) >= img.rows;
  return [
    $('div', { class: 'lb-ap-sub' }, 'How many images on the page?'),
    $('div', { class: 'lb-ap-gw' }, grid, label),
    headingInput(
      ctx,
      'lbImageLabel',
      'Heading above the images (optional)',
      img.label,
      (v) => {
        img.label = v;
      },
      fitsWith({ label: 'x' }),
    ),
    $('label', { class: 'lb-ap-ck' }, $('span', {}, 'Notes box underneath'), notesCheck),
    img.notes
      ? headingInput(
          ctx,
          'lbImageNotesLabel',
          'Notes heading (optional)',
          img.notesLabel,
          (v) => {
            img.notesLabel = v;
          },
          fitsWith({ notesLabel: 'x' }),
        )
      : null,
    $('p', { class: 'lb-ap-muted' }, img.notes ? 'Untick it and the images fill the page.' : 'The images fill the page.'),
  ].filter(Boolean);
}

function buildTextControls(ctx) {
  const txt = ctx.s.text;
  if (!Array.isArray(txt.labels)) txt.labels = [];
  const opts = headingOpts(ctx);
  const maxN = Math.max(txt.count, maxTextCount(opts, txt.labels));
  const headings = Array.from({ length: txt.count }, (_, i) =>
    headingInput(
      ctx,
      `lbTextLabel_${i}`,
      txt.count === 1 ? 'Heading (optional)' : `Heading of box ${i + 1} (optional)`,
      txt.labels[i],
      (v) => {
        txt.labels[i] = v;
      },
      () => {
        const probe = [...txt.labels];
        probe[i] = 'x';
        return maxTextCount(opts, probe) >= txt.count;
      },
    ),
  );
  return [
    stepper('Text boxes', 'lbTextCount', txt.count, 1, Math.min(TEXT_MAX, maxN), (d) => {
      txt.count = Math.max(1, Math.min(TEXT_MAX, maxN, txt.count + d));
      ctx.render();
    }),
    ...headings,
    $('p', { class: 'lb-ap-muted' }, 'The boxes share the page equally.'),
  ];
}

function buildTableControls(ctx) {
  const tbl = ctx.s.table;
  const tables = tbl.tables;
  const t = tables[tbl.cur];
  const tt = $('div', { class: `lb-ap-tt${tables.length >= TABLE_TMAX ? ' lb-full' : ''}` });
  tables.forEach((_, i) => {
    const nm = $(
      'button',
      {
        type: 'button',
        class: 'lb-ap-tnm',
        id: `lbTableTab_${i}`,
        onclick: () => {
          tbl.cur = i;
          ctx.render(`#lbTableTab_${i}`);
        },
      },
      `Table ${i + 1}`,
    );
    const del =
      tables.length > 1
        ? $(
            'button',
            {
              type: 'button',
              class: 'lb-ap-tdel',
              id: `lbTableDel_${i}`,
              title: `Remove table ${i + 1}`,
              'aria-label': `Remove table ${i + 1}`,
              onclick: () => {
                tables.splice(i, 1);
                if (tbl.cur > i || tbl.cur >= tables.length) tbl.cur = Math.max(0, tbl.cur - 1);
                ctx.render(`#lbTableTab_${tbl.cur}`);
              },
            },
            '×',
          )
        : null;
    tt.append($('div', { class: `lb-ap-tab${i === tbl.cur ? ' lb-on' : ''}` }, nm, del));
  });
  const opts = headingOpts(ctx);
  if (tables.length < TABLE_TMAX) {
    const canAdd = canAddTable(tables, opts);
    const addBtn = $(
      'button',
      {
        type: 'button',
        class: 'lb-ap-tadd',
        id: 'lbTableAdd',
        title: canAdd ? 'Add a table' : 'No room for another table',
        'aria-label': 'Add a table',
        onclick: () => {
          if (!canAddTable(tables, headingOpts(ctx))) return;
          const tid = nextTableId(tables);
          const room = maxRowsForTable([...tables, defaultTable(1, 3, tid)], tables.length, headingOpts(ctx));
          tables.push(defaultTable(Math.min(4, Math.max(1, room)), 3, tid));
          tbl.cur = tables.length - 1;
          ctx.render(`#lbTableTab_${tbl.cur}`);
        },
      },
      '+',
    );
    addBtn.disabled = !canAdd;
    tt.append(addBtn);
  }
  const maxR = Math.max(1, maxRowsForTable(tables, tbl.cur, opts));
  const largeCheck = $('input', { id: 'lbTableLarge', type: 'checkbox' });
  largeCheck.checked = t.largeRows;
  const probeLarge = tables.map((x, i) => (i === tbl.cur ? { ...x, rows: 1, largeRows: true } : x));
  const largePossible = maxRowsForTable(probeLarge, tbl.cur, opts) >= 1;
  largeCheck.disabled = !t.largeRows && !largePossible;
  largeCheck.addEventListener('change', () => {
    t.largeRows = largeCheck.checked;
    trimTablesToFit(ctx);
    syncTableArrays(t);
    ctx.render();
  });
  return [
    tt,
    stepper('Columns', 'lbTableCols', t.cols, TABLE_CMIN, TABLE_CMAX, (d) => {
      t.cols = Math.max(TABLE_CMIN, Math.min(TABLE_CMAX, t.cols + d));
      syncTableArrays(t);
      ctx.render();
    }),
    stepper('Rows to fill in', 'lbTableRows', t.rows, 1, Math.max(t.rows, maxR), (d) => {
      t.rows = Math.max(1, Math.min(maxR, t.rows + d));
      syncTableArrays(t);
      ctx.render();
    }),
    $('label', { class: 'lb-ap-ck' }, $('span', { class: 'lb-ap-ck-txt' }, $('span', {}, 'Large rows'), $('small', {}, 'Room for 2 lines in each row')), largeCheck),
    headingInput(
      ctx,
      'lbTableLabel',
      `Heading of table ${tbl.cur + 1} (optional)`,
      t.label,
      (v) => {
        t.label = v;
      },
      () =>
        maxRowsForTable(
          tables.map((x, i) => (i === tbl.cur ? { ...x, label: 'x' } : x)),
          tbl.cur,
          opts,
        ) >= t.rows,
    ),
    headingInput(
      ctx,
      'lbTableNotesLabel',
      'Heading of the text box below (optional)',
      tbl.notesLabel,
      (v) => {
        tbl.notesLabel = v;
      },
      () => tables.every((x, i) => maxRowsForTable(tables, i, { ...opts, notesLabel: 'x' }) >= x.rows),
    ),
    $('p', { class: 'lb-ap-muted' }, 'Click any cell on the page to type a fixed heading or label. Leave any cell blank for a fill-in box. A text box fills the space below.'),
  ];
}

function renderCellTip(ctx, cellEl, msg = CELL_TIP) {
  ctx.pgEl.querySelector('.lb-ap-tip')?.remove();
  if (!cellEl || ctx.checking) return;
  const tip = $('div', { class: 'lb-ap-tip', role: 'status' }, msg);
  const pgRect = ctx.pgEl.getBoundingClientRect();
  const cRect = cellEl.getBoundingClientRect();
  const left = Math.max(4, Math.min(pgRect.width - 170, cRect.left - pgRect.left));
  const below = cRect.bottom - pgRect.top + 4;
  const above = cRect.top - pgRect.top - 4;
  tip.style.left = `${left}px`;
  if (below + 34 <= pgRect.height) tip.style.top = `${below}px`;
  else tip.style.bottom = `${Math.max(4, pgRect.height - above)}px`;
  ctx.pgEl.append(tip);
}

function placeSelection(pgEl, pos, ti) {
  pgEl.querySelectorAll('.lb-ap-sel, .lb-ap-tag').forEach((el) => {
    el.remove();
  });
  if (!pos) return;
  const sel = $('div', { class: 'lb-ap-sel' });
  Object.assign(sel.style, { left: pos.left, top: pos.top, width: pos.width, height: pos.height });
  const tag = $('div', { class: 'lb-ap-tag' }, `Table ${ti + 1}`);
  tag.style.top = pos.top;
  tag.style.right = pos.right;
  pgEl.append(sel, tag);
}

function selectPreviewTable(ctx, ti) {
  if (ctx.s.table.cur === ti) return;
  ctx.s.table.cur = ti;
  const tabs = ctx.ctlEl.querySelectorAll('.lb-ap-tab');
  tabs.forEach((tab, idx) => {
    tab.classList.toggle('lb-on', idx === ti);
  });
  placeSelection(ctx.pgEl, ctx.tablePos[ti], ti);
  ctx.renderControlsOnly();
}

function buildTablePreview(ctx, block, W, H) {
  const ti = block.index;
  const t = ctx.s.table.tables[ti];
  const tb = $('div', {
    class: `lb-ap-tb${ctx.checking ? ' lb-ap-check' : ''}`,
    'data-t': ti,
    ...(block.largeRows ? { 'data-big': '1' } : {}),
  });
  const blockPos = { ...posStyle(block, W, H), right: pct(W - (block.x + block.w), W) };
  ctx.tablePos[ti] = blockPos;
  Object.assign(
    tb.style,
    { left: blockPos.left, top: blockPos.top, width: blockPos.width, height: blockPos.height },
    {
      gridTemplateColumns: block.colWidths.map((w) => `${w}fr`).join(' '),
      gridTemplateRows: block.rowHeights.map((h) => `${h}fr`).join(' '),
    },
  );

  if (!ctx.checking && ti === ctx.s.table.cur) placeSelection(ctx.pgEl, blockPos, ti);

  if (!ctx.checking) {
    tb.addEventListener('click', (e) => {
      selectPreviewTable(ctx, ti);
      if (!e.target.closest('.lb-ap-inp')) tb.querySelector('.lb-ap-inp')?.focus();
    });
  }

  for (const cell of block.cells) {
    const cellCls = `lb-ap-cell${cell.isHeader ? ' lb-ap-h' : ''}${cell.isLabel ? ' lb-ap-label' : ' lb-ap-blank'}`;
    if (ctx.checking) {
      const el = $('div', { class: cellCls });
      if (cell.isLabel) el.append($('span', { class: 'lb-ap-clbl' }, cell.text));
      else el.append($('span', { class: 'lb-ap-fill' }));
      tb.append(el);
      continue;
    }
    const wrap = $('div', {
      class: cellCls,
      title: CELL_TIP,
      'data-t': ti,
      'data-r': cell.isHeader ? 'h' : cell.bodyRow,
      'data-c': cell.c,
    });
    const inp = !cell.isHeader && block.largeRows ? $('textarea', { class: 'lb-ap-inp', rows: '2' }) : $('input', { class: 'lb-ap-inp', type: 'text' });
    inp.value = cell.text;
    let lastValid = cell.text;
    const assign = (v) => {
      if (cell.isHeader) t.headers[cell.c] = v;
      else t.labels[cell.bodyRow][cell.c] = v;
    };
    inp.setAttribute('aria-label', cell.isHeader ? `Table ${ti + 1} column ${cell.c + 1} heading` : `Table ${ti + 1} row ${cell.bodyRow + 1} column ${cell.c + 1}`);
    inp.addEventListener('focus', () => {
      selectPreviewTable(ctx, ti);
      renderCellTip(ctx, wrap);
    });
    inp.addEventListener('blur', (e) => {
      if (!e.relatedTarget?.closest?.('.lb-ap-tb')) ctx.pgEl.querySelector('.lb-ap-tip')?.remove();
    });
    const applyValue = (raw) => {
      if (!inp.isConnected) return;
      let val = raw;
      const pending = ctx.font?.ensureFor(val, () => {
        if (inp.isConnected) applyValue(inp.value);
      });
      assign(lastValid);
      const cw = contentW(ctx);
      const skip = snapshotOverflowing(t, ctx.font, cell.isHeader, cell.bodyRow, cell.c, cw);
      assign(val);
      let widths = computeColumnWidths(t, cw);
      let full = false;
      if (!pending && ctx.font && !tableLabelsFit(t, widths, ctx.font, skip)) {
        full = true;
        if ([...val].length <= [...lastValid].length + 2) {
          assign(lastValid);
          if (tableLabelsFit(t, computeColumnWidths(t, cw), ctx.font, skip)) val = lastValid;
          else val = fitLabelPrefix(t, assign, val, ctx.font, skip, cw);
        } else {
          val = fitLabelPrefix(t, assign, val, ctx.font, skip, cw);
        }
        assign(val);
        widths = computeColumnWidths(t, cw);
        const pos = Math.min(inp.selectionStart ?? val.length, val.length);
        inp.value = val;
        if (document.activeElement === inp) {
          try {
            inp.setSelectionRange(pos, pos);
          } catch (_) {}
        }
      }
      lastValid = val;
      const filled = val.trim().length > 0;
      wrap.classList.toggle('lb-ap-label', filled);
      wrap.classList.toggle('lb-ap-blank', !filled);
      tb.style.gridTemplateColumns = widths.map((w) => `${w}fr`).join(' ');
      if (document.activeElement === inp) renderCellTip(ctx, wrap, full ? CELL_FULL_TIP : CELL_TIP);
    };
    inp.addEventListener('input', () => applyValue(inp.value));
    wrap.append(inp);
    tb.append(wrap);
  }
  ctx.pgEl.append(tb);
}

function renderPreview(ctx) {
  ctx.s.exercise = ctx.selectEl.value;
  const opts = headingOpts(ctx);
  const layout = layoutPage(ctx.s, opts);
  const { width: W, height: H, heading, blocks } = layout;
  ctx.tablePos = [];
  ctx.pgEl.replaceChildren();
  ctx.pgEl.classList.remove('lb-ap-trying');
  ctx.pgEl.style.aspectRatio = `${W} / ${H}`;
  // The preview's type sizes are set for an A4-wide page; scale them to this one.
  ctx.pgEl.style.setProperty('--lb-ap-k', String(A4.width / W));

  const ht = $('span', {}, heading.title);
  if (ctx.s.kind === 'table') {
    Object.assign(ht.style, { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: String(opts.headingLines), overflow: 'hidden' });
  }
  const hd = $('div', { class: 'lb-ap-hd' }, ht, $('small', {}, heading.subtitle));
  hd.style.left = pct(heading.x, W);
  hd.style.right = pct(heading.x, W);
  hd.style.top = pct(H - (heading.titleY + 12), H);
  ctx.pgEl.append(hd);

  for (const b of blocks) {
    if (b.kind === 'image-grid') {
      for (const s of b.slots) {
        const slot = $('div', { class: 'lb-ap-islot' }, 'Insert image');
        Object.assign(slot.style, posStyle(s, W, H));
        ctx.pgEl.append(slot);
      }
    } else if (b.kind === 'label') {
      const lb = $('div', { class: 'lb-ap-lbl' }, b.text);
      lb.style.left = pct(b.x, W);
      lb.style.width = pct(b.w, W);
      lb.style.top = pct(H - (b.y + 10), H);
      ctx.pgEl.append(lb);
    } else if (b.kind === 'text') {
      const label = ctx.s.kind === 'table' && !ctx.checking ? 'Type here (fills the rest)' : 'Type here';
      const tx = $('div', { class: 'lb-ap-tx' }, label);
      Object.assign(tx.style, posStyle(b, W, H));
      ctx.pgEl.append(tx);
    } else if (b.kind === 'table') {
      buildTablePreview(ctx, b, W, H);
    }
  }
  if (ctx.checking) ctx.capEl.textContent = 'Final check · fixed labels are shown as text';
  else if (ctx.isEdit) ctx.capEl.textContent = `Preview · editing page ${ctx.pageNumber}`;
  else ctx.capEl.textContent = 'Preview · added after the last page';
}

function renderAll(ctx, focusSel = null) {
  const prevEl = ctx.dlg?.contains(document.activeElement) ? document.activeElement : null;
  const prevFocusId = prevEl?.id || '';
  // The controls are rebuilt, so a heading being typed keeps its caret.
  const caret = prevEl?.type === 'text' ? [prevEl.selectionStart, prevEl.selectionEnd] : null;
  ctx.titleEl.textContent = ctx.checking ? 'Check your table page' : ctx.isEdit ? `Edit page ${ctx.pageNumber}` : 'Add a page';
  ctx.exWrap.hidden = ctx.checking;
  ctx.tabsEl.hidden = ctx.checking;
  ctx.dlg?.classList.toggle('lb-ap-checking', ctx.checking);
  ctx.chkHead.hidden = !ctx.checking;
  ctx.chkBar.hidden = !ctx.checking;
  for (const b of ctx.tabsEl.children) b.classList.toggle('lb-on', b.dataset.k === ctx.s.kind);

  ctx.renderControlsOnly();
  renderPreview(ctx);

  const okLabel = ctx.isEdit ? 'Save changes' : 'Add page';
  if (ctx.checking) {
    ctx.ftEl.replaceChildren();
    ctx.chkBar.replaceChildren(
      $(
        'button',
        {
          type: 'button',
          class: 'lb-btn',
          id: 'lbAddPageBack',
          onclick: () => {
            ctx.checking = false;
            ctx.render('#lbAddPageOk');
          },
        },
        'Go back',
      ),
      $(
        'button',
        {
          type: 'button',
          class: 'lb-btn lb-primary',
          id: 'lbAddPageConfirm',
          onclick: () => void ctx.submit(),
        },
        ctx.isEdit ? 'Apply changes' : 'Insert page',
      ),
    );
  } else {
    ctx.chkBar.replaceChildren();
    ctx.ftEl.replaceChildren(
      $('button', { type: 'button', class: 'lb-btn', id: 'lbAddPageCancel', onclick: () => ctx.close(null) }, 'Cancel'),
      $(
        'button',
        {
          type: 'button',
          class: 'lb-btn lb-primary',
          id: 'lbAddPageOk',
          onclick: () => {
            if (ctx.s.kind === 'table') {
              ctx.checking = true;
              ctx.render('#lbAddPageConfirm');
            } else {
              void ctx.submit();
            }
          },
        },
        ctx.s.kind === 'table' ? 'Continue' : okLabel,
      ),
    );
  }
  const target =
    (focusSel && ctx.dlg?.querySelector(`${focusSel}:not(:disabled)`)) ||
    (prevFocusId && ctx.dlg?.querySelector(`#${CSS.escape(prevFocusId)}:not(:disabled)`)) ||
    (ctx.dlg && !ctx.dlg.contains(document.activeElement) ? ctx.dlg.querySelector('button:not(:disabled), select:not(:disabled)') : null);
  target?.focus?.();
  if (caret && target?.id === prevFocusId && target.type === 'text') {
    try {
      target.setSelectionRange(...caret);
    } catch {}
  }
}

// pageSize: { width, height } in PDF points of the page to make (the
// document's own size); A4 when missing or not sane.
export function askAddPage({ preselect, initial = null, pageNumber = null, checkLoss = null, pageSize: size = null } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const isEdit = Boolean(initial);
    const s = initial ? normalizeChoice({ ...initial, exercise: initial.exercise || preselect }) : defaultChoice('image', preselect);
    const select = exerciseSelect(s.exercise);
    select.id = 'lbAddPageExercise';

    const titleEl = $('h2', {});
    const exWrap = $('label', { class: 'lb-ap-fld' }, $('span', {}, 'Which exercise is it for?'), select);
    const tabsEl = $('div', { class: 'lb-ap-tabs', role: 'tablist', 'aria-label': 'Page kind' });
    const ctlEl = $('div', { class: 'lb-ap-ctl' });
    const ftEl = $('div', { class: 'lb-ap-ft' });
    const pgEl = $('div', { class: 'lb-ap-pg', id: 'lbAddPagePreview' });
    const capEl = $('div', { class: 'lb-ap-cap' });

    const ctx = {
      s,
      page: pageSize(size?.width, size?.height),
      isEdit,
      pageNumber,
      checking: false,
      closed: false,
      submitting: false,
      font: null,
      dlg: null,
      tablePos: [],
      titleEl,
      exWrap,
      selectEl: select,
      tabsEl,
      ctlEl,
      ftEl,
      pgEl,
      capEl,
      renderControlsOnly: () => {
        if (ctx.checking) {
          ctx.ctlEl.replaceChildren($('p', { class: 'lb-ap-muted' }, 'Review the page on the right. Fixed headings and labels stay uneditable; empty boxes stay fillable for the student.'));
          return;
        }
        if (ctx.s.kind === 'image') ctx.ctlEl.replaceChildren(...buildImageControls(ctx));
        else if (ctx.s.kind === 'text') ctx.ctlEl.replaceChildren(...buildTextControls(ctx));
        else ctx.ctlEl.replaceChildren(...buildTableControls(ctx));
      },
      render: (focusSel) => renderAll(ctx, focusSel),
      close: (val) => {
        if (ctx.closed) return;
        ctx.closed = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        prev?.focus?.();
        resolve(val);
      },
      submit: async () => {
        if (ctx.submitting || ctx.closed) return;
        ctx.submitting = true;
        try {
          ctx.s.exercise = select.value;
          const out = normalizeChoice(ctx.s);
          if (out.kind === 'table') {
            ctx.font ||= await liveFont().catch(() => null);
            if (ctx.closed) return;
            if (ctx.font) {
              const allLabels = out.table.tables.flatMap((t) => [...t.headers, ...t.labels.flat()]).join('');
              await new Promise((done) => {
                if (!ctx.font.ensureFor(allLabels, done)) done();
              });
              if (ctx.closed) return;
            }
          }
          if (checkLoss) {
            const msg = checkLoss(out);
            if (msg && !(await askConfirm('Some content on this page will be removed', msg, isEdit ? 'Save changes' : 'Add page', true))) return;
            if (ctx.closed) return;
          }
          ctx.close(out);
        } finally {
          ctx.submitting = false;
        }
      },
    };
    liveFont()
      .then((m) => {
        ctx.font = m;
      })
      .catch(() => {});

    for (const [k, label] of [
      ['image', 'Image'],
      ['text', 'Text'],
      ['table', 'Table'],
    ]) {
      tabsEl.append(
        $(
          'button',
          {
            type: 'button',
            id: `lbTab${label}`,
            role: 'tab',
            'data-k': k,
            onclick: () => {
              ctx.s.kind = k;
              fitToPage(ctx);
              ctx.render(`#lbTab${label}`);
            },
          },
          svgIcon(TAB_ICONS[k]),
          label,
        ),
      );
    }

    select.addEventListener('change', () => {
      ctx.s.exercise = select.value;
      fitToPage(ctx);
      ctx.render();
    });

    const leftPane = $('div', { class: 'lb-ap-left' }, titleEl, exWrap, tabsEl, ctlEl, $('div', { class: 'lb-ap-sp' }), ftEl);
    // The check step hides the controls and puts the page in the middle,
    // with this heading above it and the Go back / confirm bar below it.
    ctx.chkHead = $(
      'div',
      { class: 'lb-ap-chkhd', hidden: '' },
      $('h2', {}, ctx.isEdit ? `Check page ${pageNumber} before applying` : 'Check the new page before inserting'),
      $('p', {}, 'This is how the page will look. Fixed headings and labels stay as printed text; empty boxes stay fillable for the student.'),
    );
    ctx.chkBar = $('div', { class: 'lb-ap-chkbar', hidden: '' });
    const rightPane = $('div', { class: 'lb-ap-right' }, ctx.chkHead, pgEl, capEl, ctx.chkBar);
    const dlg = $('div', { class: 'lb-modal lb-ap-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': isEdit ? 'Edit page' : 'Add a page' }, leftPane, rightPane);
    ctx.dlg = dlg;
    const overlay = $(
      'div',
      {
        class: 'lb-modal-backdrop',
        onclick: (e) => {
          if (e.target === overlay) ctx.close(null);
        },
      },
      dlg,
    );

    const onKey = (e) => {
      if ([...document.querySelectorAll('.lb-modal-backdrop')].at(-1) !== overlay) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (ctx.checking) {
          ctx.checking = false;
          ctx.render('#lbAddPageOk');
        } else ctx.close(null);
      } else trapFocus(dlg, e);
    };
    document.addEventListener('keydown', onKey, true);

    ctx.render();
    document.body.append(overlay);
    select.focus();
  });
}
