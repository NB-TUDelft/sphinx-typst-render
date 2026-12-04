// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure page geometry in PDF points (no DOM, no pdf-lib). Both the Add/Edit
// page preview and PDF page generation read their rectangles from here.

export const A4 = { width: 595.28, height: 841.89 };
export const MARGIN = 40;
export const MIN_TEXT_H = 60;
export const BLOCK_GAP = 14;
const IMAGE_GAP = 8;
export const CELL_INSET = 4;
export const HEADER_ROW_H = 24;
export const BODY_ROW_H = 24; // 16 pt fill-in box + 2 * 4 pt inset
export const LARGE_ROW_H = 40; // 32 pt fill-in box + 2 * 4 pt inset
export const TABLE_CMIN = 2;
export const TABLE_CMAX = 6;
export const TABLE_TMAX = 3;
export const IMAGE_CMAX = 3;
export const IMAGE_RMAX = 6;
export const TEXT_MAX = 3;
export const MIN_COL_W = 44;

const KIND_LABELS = { image: 'Image', text: 'Text', table: 'Table' };

const clampInt = (v, lo, hi, fallback) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
};

export const headerKey = (tableId, colId) => `tbl:${tableId}:h:c${colId}`;
export const cellKey = (tableId, rowId, colId) => `tbl:${tableId}:r${rowId}:c${colId}`;

export function nextSeqId(ids) {
  let max = -1;
  for (const id of ids || []) {
    const n = Number.parseInt(String(id ?? ''), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1);
}

function normalizeIds(rawIds, count) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(rawIds)) {
    for (const raw of rawIds) {
      if (out.length >= count) break;
      const clean = String(raw ?? '').replace(/[^a-zA-Z0-9-]/g, '');
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  while (out.length < count) {
    const next = nextSeqId(out);
    seen.add(next);
    out.push(next);
  }
  return out;
}

export function defaultTable(rows = 5, cols = 3, id = '0') {
  const c = clampInt(cols, TABLE_CMIN, TABLE_CMAX, 3);
  const r = Math.max(1, Math.trunc(Number(rows) || 5));
  return {
    id: String(id).replace(/[^a-zA-Z0-9-]/g, '') || '0',
    cols: c,
    rows: r,
    colIds: Array.from({ length: c }, (_, i) => String(i)),
    rowIds: Array.from({ length: r }, (_, i) => String(i)),
    largeRows: false,
    headers: Array(c).fill(''),
    labels: Array.from({ length: r }, () => Array(c).fill('')),
  };
}

export function nextTableId(tables) {
  return nextSeqId((tables || []).map((t) => t?.id));
}

export function defaultChoice(kind = 'image', exercise = '') {
  return {
    kind: KIND_LABELS[kind] ? kind : 'image',
    exercise: String(exercise || ''),
    image: { cols: 1, rows: 1, notes: true },
    text: { count: 1 },
    table: { tables: [defaultTable(5, 3, '0')], cur: 0 },
  };
}

function normalizeTable(t, idx) {
  const cols = clampInt(t?.cols, TABLE_CMIN, TABLE_CMAX, 3);
  const rows = Math.max(1, Math.trunc(Number(t?.rows) || 1));
  const rawId = t?.id != null ? String(t.id).replace(/[^a-zA-Z0-9-]/g, '') : '';
  const id = rawId || String(idx);
  const colIds = normalizeIds(t?.colIds, cols);
  const rowIds = normalizeIds(t?.rowIds, rows);
  const largeRows = Boolean(t?.largeRows);
  const headers = Array.from({ length: cols }, (_, c) => String(t?.headers?.[c] ?? ''));
  const labels = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => String(t?.labels?.[r]?.[c] ?? '')));
  return { id, cols, rows, colIds, rowIds, largeRows, headers, labels };
}

export function normalizeChoice(choice) {
  const kind = KIND_LABELS[choice?.kind] ? choice.kind : 'image';
  const tables = Array.isArray(choice?.table?.tables) && choice.table.tables.length ? choice.table.tables.slice(0, TABLE_TMAX).map((t, i) => normalizeTable(t, i)) : [defaultTable(5, 3, '0')];
  return {
    kind,
    exercise: String(choice?.exercise ?? ''),
    image: {
      cols: clampInt(choice?.image?.cols, 1, IMAGE_CMAX, 1),
      rows: clampInt(choice?.image?.rows, 1, IMAGE_RMAX, 1),
      notes: choice?.image?.notes !== false,
    },
    text: {
      count: clampInt(choice?.text?.count, 1, TEXT_MAX, 1),
    },
    table: {
      tables,
      cur: clampInt(choice?.table?.cur, 0, tables.length - 1, 0),
    },
  };
}

// Pure deterministic width estimator in pt for column auto-proportioning and heading wrapping.
function estimateTextWidthPt(str, size = 9) {
  let units = 0;
  for (const ch of String(str || '').trim()) {
    if ('WMm@&%'.includes(ch)) units += 0.85;
    else if ("iIlj1.,:;!'| ".includes(ch)) units += 0.3;
    else units += 0.56;
  }
  return units * size;
}

export function estimateHeadingLines(kind, exercise, width = A4.width, margin = MARGIN) {
  const title = `${KIND_LABELS[kind] || 'Image'} for: ${String(exercise || '')}`;
  const maxW = width - 2 * margin;
  let lines = 0;
  for (const para of title.split('\n')) {
    let cur = '';
    for (const word of para.split(' ')) {
      const candidate = cur ? `${cur} ${word}` : word;
      if (estimateTextWidthPt(candidate, 12) <= maxW) {
        cur = candidate;
      } else {
        if (cur) lines++;
        cur = word;
        while (estimateTextWidthPt(cur, 12) > maxW && cur.length > 1) {
          let cut = 1;
          while (cut < cur.length && estimateTextWidthPt(cur.slice(0, cut + 1), 12) <= maxW) cut++;
          lines++;
          cur = cur.slice(cut);
        }
      }
    }
    lines++;
  }
  return Math.max(1, lines);
}

export function maxHeadingLines(tables, opts = {}) {
  const height = opts.height ?? A4.height;
  const margin = opts.margin ?? MARGIN;
  const list = Array.isArray(tables) ? tables : [];
  const tablesH = list.reduce((sum, t) => sum + tableHeight(t), 0);
  return Math.max(1, Math.floor((height - 2 * margin - 26 - tablesH - list.length * BLOCK_GAP - MIN_TEXT_H) / 15));
}

function normalizeWidths(desired, total, minW) {
  const n = desired.length;
  const w = new Array(n).fill(0);
  const locked = new Array(n).fill(false);
  let remainingTotal = total;
  let remainingWeight = desired.reduce((a, b) => a + b, 0) || n;
  while (true) {
    let clampedAny = false;
    for (let i = 0; i < n; i++) {
      if (locked[i]) continue;
      const share = (desired[i] / remainingWeight) * remainingTotal;
      if (share < minW) {
        w[i] = minW;
        locked[i] = true;
        remainingTotal -= minW;
        remainingWeight -= desired[i];
        clampedAny = true;
      }
    }
    if (!clampedAny) break;
  }
  const unlocked = locked.filter((x) => !x).length;
  for (let i = 0; i < n; i++) {
    if (!locked[i]) w[i] = remainingWeight > 0 ? (desired[i] / remainingWeight) * remainingTotal : remainingTotal / (unlocked || 1);
  }
  return w;
}

// Proportionally sizes columns from each column's longest typed header or
// label while keeping every column at least MIN_COL_W wide and never
// reordering columns.
export function computeColumnWidths(table, contentWidth = A4.width - 2 * MARGIN) {
  const cols = clampInt(table?.cols, TABLE_CMIN, TABLE_CMAX, 3);
  const rows = Math.max(1, Math.trunc(Number(table?.rows) || 1));
  const largeRows = Boolean(table?.largeRows);
  const headers = table?.headers || [];
  const labels = table?.labels || [];
  const desired = new Array(cols);
  for (let c = 0; c < cols; c++) {
    const head = String(headers[c] ?? '').trim();
    const bodyTexts = [];
    let hasBlank = false;
    for (let r = 0; r < rows; r++) {
      const val = String(labels[r]?.[c] ?? '').trim();
      if (val) bodyTexts.push(val);
      else hasBlank = true;
    }
    const headW = head ? estimateTextWidthPt(head, 9.5) + 12 : 0;
    const labelScale = largeRows ? 0.62 : 1;
    const bodyW = bodyTexts.reduce((best, txt) => Math.max(best, estimateTextWidthPt(txt, 9) * labelScale + 12), 0);
    const baseW = hasBlank ? Math.min(84, contentWidth / cols) : MIN_COL_W;
    desired[c] = Math.max(baseW, Math.min(contentWidth * 0.65, Math.max(headW, bodyW)));
  }
  return normalizeWidths(desired, contentWidth, Math.min(MIN_COL_W, contentWidth / cols));
}

const bodyRowHeight = (table) => (table?.largeRows ? LARGE_ROW_H : BODY_ROW_H);
const tableHeight = (table) => HEADER_ROW_H + Math.max(1, Math.trunc(Number(table?.rows) || 1)) * bodyRowHeight(table);

function contentFrame(opts = {}) {
  const width = opts.width ?? A4.width;
  const height = opts.height ?? A4.height;
  const margin = opts.margin ?? MARGIN;
  const headingLines = Math.max(1, Math.trunc(Number(opts.headingLines) || 1));
  const titleY = height - margin - 12;
  const subY = titleY - headingLines * 15 - 2;
  const top = subY - 12;
  const bottom = margin;
  return { width, height, margin, headingLines, titleY, subY, top, bottom, cw: width - 2 * margin, av: top - bottom };
}

export function maxRowsForTable(tables, index, opts = {}) {
  const frame = contentFrame(opts);
  const list = Array.isArray(tables) ? tables : [];
  if (index < 0 || index >= list.length) return 0;
  const otherTablesH = list.reduce((sum, t, i) => (i === index ? sum : sum + tableHeight(t)), 0);
  const gaps = list.length * BLOCK_GAP;
  const availForTarget = frame.av - MIN_TEXT_H - gaps - otherTablesH;
  const rowH = bodyRowHeight(list[index]);
  return Math.max(0, Math.floor((availForTarget - HEADER_ROW_H) / rowH));
}

export function canAddTable(tables, opts = {}) {
  const list = Array.isArray(tables) ? tables : [];
  if (list.length >= TABLE_TMAX) return false;
  const frame = contentFrame(opts);
  const used = list.reduce((sum, t) => sum + tableHeight(t), 0);
  const nextGaps = (list.length + 1) * BLOCK_GAP;
  const minNextTable = HEADER_ROW_H + BODY_ROW_H;
  return frame.av - MIN_TEXT_H - nextGaps - used >= minNextTable;
}

function layoutImageBlocks(cfg, frame) {
  const { cols, rows, notes } = cfg.image;
  const blocks = [];
  const notesH = rows > 3 ? 90 : 120;
  const gridBottom = notes ? frame.bottom + notesH + 24 : frame.bottom;
  const gridH = frame.top - gridBottom;
  const cw = (frame.cw - (cols - 1) * IMAGE_GAP) / cols;
  const ch = (gridH - (rows - 1) * IMAGE_GAP) / rows;
  const slots = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      slots.push({
        row: r,
        col: c,
        x: frame.margin + c * (cw + IMAGE_GAP),
        y: frame.top - (r + 1) * ch - r * IMAGE_GAP,
        w: cw,
        h: ch,
      });
    }
  }
  blocks.push({ kind: 'image-grid', cols, rows, x: frame.margin, y: gridBottom, w: frame.cw, h: gridH, slots });
  if (notes) {
    blocks.push({ kind: 'label', x: frame.margin, y: frame.bottom + notesH + 6, w: frame.cw, h: 12, text: 'Notes:', size: 9 });
    blocks.push({ kind: 'text', index: 0, role: 'notes', x: frame.margin, y: frame.bottom, w: frame.cw, h: notesH });
  }
  return blocks;
}

function layoutTextBlocks(cfg, frame) {
  const n = cfg.text.count;
  const h = (frame.av - BLOCK_GAP * (n - 1)) / n;
  const blocks = [];
  for (let i = 0; i < n; i++) {
    const y = frame.top - (i + 1) * h - i * BLOCK_GAP;
    blocks.push({ kind: 'text', index: i, role: 'text', x: frame.margin, y, w: frame.cw, h });
  }
  return blocks;
}

function buildTableCells(t, tableX, tableTopY, colWidths, rowHeights) {
  const cells = [];
  let rowTop = tableTopY;
  for (let r = 0; r <= t.rows; r++) {
    const rh = rowHeights[r];
    const rowY = rowTop - rh;
    let colX = tableX;
    const isHeader = r === 0;
    const bodyRow = r - 1;
    for (let c = 0; c < t.cols; c++) {
      const cw = colWidths[c];
      const text = isHeader ? t.headers[c] : t.labels[bodyRow][c];
      const isLabel = text.trim().length > 0;
      cells.push({
        r,
        c,
        colId: t.colIds[c],
        rowId: isHeader ? null : t.rowIds[bodyRow],
        isHeader,
        bodyRow,
        text,
        isLabel,
        x: colX,
        y: rowY,
        w: cw,
        h: rh,
        box: {
          x: colX + CELL_INSET,
          y: rowY + CELL_INSET,
          w: cw - 2 * CELL_INSET,
          h: rh - 2 * CELL_INSET,
        },
      });
      colX += cw;
    }
    rowTop = rowY;
  }
  return cells;
}

function layoutTableBlocks(cfg, frame) {
  const blocks = [];
  let yTop = frame.top;
  cfg.table.tables.forEach((t, ti) => {
    const th = tableHeight(t);
    const ty = yTop - th;
    const colWidths = computeColumnWidths(t, frame.cw);
    const rowH = bodyRowHeight(t);
    const rowHeights = [HEADER_ROW_H, ...Array(t.rows).fill(rowH)];
    const cells = buildTableCells(t, frame.margin, yTop, colWidths, rowHeights);
    blocks.push({
      kind: 'table',
      index: ti,
      id: t.id,
      x: frame.margin,
      y: ty,
      w: frame.cw,
      h: th,
      cols: t.cols,
      rows: t.rows,
      largeRows: t.largeRows,
      colWidths,
      rowHeights,
      cells,
    });
    yTop = ty - BLOCK_GAP;
  });
  const textH = yTop - frame.bottom;
  blocks.push({ kind: 'text', index: 0, role: 'notes', x: frame.margin, y: frame.bottom, w: frame.cw, h: textH });
  return blocks;
}

export function layoutPage(choice, opts = {}) {
  const cfg = normalizeChoice(choice);
  const frame = contentFrame(opts);
  const heading = {
    title: `${KIND_LABELS[cfg.kind]} for: ${cfg.exercise}`,
    subtitle: 'Added page',
    x: frame.margin,
    titleY: frame.titleY,
    subY: frame.subY,
    titleSize: 12,
    lineHeight: 15,
    subSize: 8,
    bottomY: frame.top,
  };
  let blocks;
  if (cfg.kind === 'image') blocks = layoutImageBlocks(cfg, frame);
  else if (cfg.kind === 'text') blocks = layoutTextBlocks(cfg, frame);
  else blocks = layoutTableBlocks(cfg, frame);
  return { width: frame.width, height: frame.height, margin: frame.margin, heading, blocks };
}
