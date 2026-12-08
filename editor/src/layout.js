// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure page layout geometry (in PDF points, origin at bottom-left) for added
// and edited pages. Shared by the flexible Add/Edit page modal's live preview
// and pages.js's PDF writer so the preview matches the PDF by construction.

export const A4 = { width: 595.28, height: 841.89 };
export const MARGIN = 40;
export const BLOCK_GAP = 12;
export const LABEL_H = 14;
export const LABEL_MAX = 80;
export const HEADER_H = 24;
export const ROW_H = 24; // 16 pt fill-in box + 2 * 4 pt inset
export const LARGE_ROW_H = 40; // 32 pt fill-in box (2 lines) + 2 * 4 pt inset
export const CELL_INSET = 4;
export const MIN_TEXT_H = 60;
export const MIN_IMG_ROW_H = 44;
export const IMG_GAP = 8;
export const MIN_COL_W = 44;
export const NUM_COL_W = 26;
export const MAX_TABLE_COLS = 6;
export const MAX_TABLE_ROWS = 15;
export const IMG_GRID_MAX = { cols: 3, rows: 6 };
export const TITLE_MAX = 120;
export const SUBTITLE_MAX = 120;
export const DEFAULT_SUBTITLE = '';

const PAGE_MIN = 300;
const PAGE_MAX = 3000;
const TEXT_WEIGHTS = { sm: 0.45, md: 1.5, lg: 3.2 };

const clamp = (n, lo, hi, fallback = lo) => {
  const v = Math.trunc(Number(n));
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
};

// The document's page size when sane, else A4 (also for a missing size).
export function pageSize(width, height) {
  const w = Number(width);
  const h = Number(height);
  const ok = (v) => Number.isFinite(v) && v >= PAGE_MIN && v <= PAGE_MAX;
  return ok(w) && ok(h) ? { width: w, height: h } : { ...A4 };
}

// A one-line block heading ("Samples", "Notes"): single line, trimmed, capped.
export function cleanLabel(v, fallback = '') {
  if (typeof v !== 'string') return fallback;
  return v.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
}

export function cleanTitle(v, fallback = 'General / other') {
  if (typeof v !== 'string') return fallback;
  const s = v.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
  return s || fallback;
}

export function cleanSubtitle(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').trim().slice(0, SUBTITLE_MAX);
}

// Logical field and image-slot keys used in v3 LogbookPageLayout.
export const textKey = (blockId) => `text:${blockId}`;
export const slotKey = (blockId, r, c) => `img:${blockId}:r${r}:c${c}`;
export const headerKey = (blockId, colId) => `tbl:${blockId}:h:c${colId}`;
export const cellKey = (blockId, rowId, colId) => `tbl:${blockId}:r${rowId}:c${colId}`;

export function nextSeqId(ids) {
  let max = -1;
  for (const id of ids || []) {
    const n = Number.parseInt(String(id ?? ''), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1);
}

export const nextBlockId = (blocks) => nextSeqId((blocks || []).map((b) => b?.id));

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

export function defaultTextBlock(opts = {}) {
  return {
    id: opts.id ? String(opts.id) : '0',
    type: 'text',
    label: cleanLabel(opts.label, ''),
    size: TEXT_WEIGHTS[opts.size] ? opts.size : 'md',
  };
}

export function cleanHeightFrac(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(1, Math.round(n * 1000) / 1000);
}

export function defaultImageBlock(opts = {}) {
  const out = {
    id: opts.id ? String(opts.id) : '0',
    type: 'image',
    label: cleanLabel(opts.label, ''),
    cols: clamp(opts.cols ?? 1, 1, IMG_GRID_MAX.cols, 1),
    rows: clamp(opts.rows ?? 1, 1, IMG_GRID_MAX.rows, 1),
  };
  const hf = cleanHeightFrac(opts.heightFrac);
  if (hf !== null) out.heightFrac = hf;
  return out;
}

function normalizeTableLabels(block, rows, cols) {
  const srcLabels = Array.isArray(block.labels) ? block.labels : null;
  const srcRowLabels = Array.isArray(block.rowLabels) ? block.rowLabels : null;
  return Array.from({ length: rows }, (_r, r) => {
    const row = Array.isArray(srcLabels?.[r]) ? srcLabels[r] : null;
    return Array.from({ length: cols }, (_c, c) => {
      if (row) return String(row[c] ?? '');
      if (c === 0 && srcRowLabels) return String(srcRowLabels[r] ?? '');
      return '';
    });
  });
}

export function normalizeTable(block) {
  const cols = clamp(block.cols ?? 3, 1, MAX_TABLE_COLS, 3);
  const rows = clamp(block.rows ?? 4, 1, MAX_TABLE_ROWS, 4);
  const srcHeaders = Array.isArray(block.headers) ? block.headers : [];
  return {
    id: block.id ? String(block.id) : '0',
    type: 'table',
    label: cleanLabel(block.label, ''),
    cols,
    rows,
    colIds: normalizeIds(block.colIds, cols),
    rowIds: normalizeIds(block.rowIds, rows),
    largeRows: Boolean(block.largeRows),
    numbered: Boolean(block.numbered),
    headers: Array.from({ length: cols }, (_, c) => String(srcHeaders[c] ?? '')),
    labels: normalizeTableLabels(block, rows, cols),
  };
}

export function defaultTableBlock(opts = {}) {
  return normalizeTable({
    cols: 3,
    rows: 4,
    largeRows: false,
    numbered: false,
    headers: [],
    labels: [],
    ...opts,
  });
}

export function normalizeBlock(raw, fallbackId) {
  const id = raw?.id ? String(raw.id).replace(/[^a-zA-Z0-9-]/g, '') || fallbackId : fallbackId;
  if (raw?.type === 'image') return defaultImageBlock({ ...raw, id });
  if (raw?.type === 'table') return normalizeTable({ ...raw, id });
  return defaultTextBlock({ ...raw, id });
}

export function normalizeSpec(raw = {}) {
  const rawBlocks = Array.isArray(raw.blocks) && raw.blocks.length ? raw.blocks : [defaultTextBlock()];
  const usedIds = [];
  const seen = new Set();
  const blocks = rawBlocks.map((rawBlock) => {
    const clean = rawBlock?.id ? String(rawBlock.id).replace(/[^a-zA-Z0-9-]/g, '') : '';
    const id = clean && !seen.has(clean) ? clean : nextSeqId(usedIds);
    seen.add(id);
    usedIds.push(id);
    return normalizeBlock(rawBlock, id);
  });
  return {
    exercise: cleanTitle(raw.exercise),
    subtitle: cleanSubtitle(raw.subtitle),
    blocks,
  };
}

export function pageKind(blocks) {
  if (!blocks.length) return 'empty';
  const hasImage = blocks.some((b) => b.type === 'image');
  const hasTable = blocks.some((b) => b.type === 'table');
  if (hasImage && hasTable) return 'mixed';
  if (hasTable) return 'table';
  if (hasImage) return 'image';
  return 'text';
}

export function pageTitle(exercise) {
  return cleanTitle(exercise);
}

export function pageSubtitle(subtitle) {
  return cleanSubtitle(subtitle);
}

function estimateLines(text, availW, charPt) {
  const maxChars = Math.max(8, Math.floor(availW / charPt));
  let lines = 1;
  let len = 0;
  for (const word of String(text || '').split(/\s+/)) {
    const add = len === 0 ? word.length : word.length + 1;
    if (len > 0 && len + add > maxChars) {
      lines++;
      len = word.length;
    } else {
      len += add;
    }
    while (len > maxChars) {
      lines++;
      len -= maxChars;
    }
  }
  return lines;
}

// Conservative line-count estimates for the 12 pt bold heading and 8 pt subtitle
// when the real embedded font is not loaded (used by the live preview; pages.js
// passes the exact wrapped line counts).
export const estimateHeadingLines = (title, availW) => estimateLines(title, availW, 6.8);
export const estimateSubtitleLines = (subtitle, availW) => estimateLines(subtitle, availW, 4.6);

export function maxTableCols(availW, numbered = false) {
  const dataW = availW - (numbered ? NUM_COL_W : 0);
  return Math.max(1, Math.min(MAX_TABLE_COLS, Math.floor(dataW / MIN_COL_W)));
}

const CHAR_W = 5.2;

function colNeed(table, c) {
  const h = String(table.headers?.[c] ?? '').trim();
  let best = h ? h.length * CHAR_W * 1.05 + 2 * CELL_INSET + 6 : 0;
  for (let r = 0; r < table.rows; r++) {
    const raw = String(table.labels?.[r]?.[c] ?? '').trim();
    if (!raw) continue;
    const parts = raw.split('\n').map((p) => p.length);
    const eff = table.largeRows ? Math.ceil(Math.max(...parts) / 1.8) : Math.max(...parts);
    best = Math.max(best, eff * CHAR_W + 2 * CELL_INSET + 8);
  }
  return best;
}

function distributeColPass(widths, weights, locked, remaining, cap) {
  const freeIdx = widths.map((_w, c) => c).filter((c) => !locked.has(c));
  const wSum = freeIdx.reduce((sum, c) => sum + weights[c], 0);
  if (!freeIdx.length || wSum <= 0) return { remaining, done: true };
  let left = remaining;
  let cappedAny = false;
  for (const c of freeIdx) {
    const share = remaining * (weights[c] / wSum);
    if (widths[c] + share > cap) {
      left -= cap - widths[c];
      widths[c] = cap;
      locked.add(c);
      cappedAny = true;
    }
  }
  if (cappedAny) return { remaining: left, done: false };
  for (const c of freeIdx) widths[c] += remaining * (weights[c] / wSum);
  return { remaining: 0, done: true };
}

// Proportional data column widths: equal when empty, widening columns that carry
// longer headings or fixed labels while keeping every column >= MIN_COL_W.
export function dataColWidths(table, dataW) {
  const n = table.cols;
  if (n <= 1) return [dataW];
  const minW = Math.min(MIN_COL_W, dataW / n);
  const equal = dataW / n;
  const needs = Array.from({ length: n }, (_c, c) => colNeed(table, c));
  if (needs.every((v) => v <= equal)) return new Array(n).fill(equal);

  const weights = needs.map((v) => Math.max(equal * 0.65, Math.min(v, dataW * 0.5)));
  const widths = new Array(n).fill(minW);
  const cap = Math.max(minW, dataW * 0.55);
  let remaining = dataW - n * minW;
  const locked = new Set();
  for (let pass = 0; pass < n && remaining > 1e-3; pass++) {
    const step = distributeColPass(widths, weights, locked, remaining, cap);
    remaining = step.remaining;
    if (step.done) break;
  }
  if (remaining > 1e-3) {
    for (let c = 0; c < n; c++) widths[c] += remaining / n;
  }
  return widths;
}

export function tableColWidths(table, availW) {
  if (!table.numbered) return dataColWidths(table, availW);
  const dataW = Math.max(MIN_COL_W, availW - NUM_COL_W);
  return [NUM_COL_W, ...dataColWidths(table, dataW)];
}

function blockMetrics(block) {
  const labelH = cleanLabel(block.label) ? LABEL_H : 0;
  if (block.type === 'table') {
    const t = normalizeTable(block);
    const rowH = t.largeRows ? LARGE_ROW_H : ROW_H;
    const fixed = labelH + HEADER_H + t.rows * rowH;
    return { fixed, minH: fixed, weight: 0, labelH, rowH, table: t };
  }
  if (block.type === 'image') {
    const rows = clamp(block.rows ?? 1, 1, IMG_GRID_MAX.rows, 1);
    const cols = clamp(block.cols ?? 1, 1, IMG_GRID_MAX.cols, 1);
    const minH = labelH + rows * MIN_IMG_ROW_H + (rows - 1) * IMG_GAP;
    const heightFrac = cleanHeightFrac(block.heightFrac);
    return { fixed: 0, minH, weight: heightFrac === null ? rows * 1.4 : 0, heightFrac, labelH, rows, cols };
  }
  const size = TEXT_WEIGHTS[block.size] ? block.size : 'md';
  return { fixed: 0, minH: labelH + MIN_TEXT_H, weight: TEXT_WEIGHTS[size], labelH, size };
}

function buildTextItem(index, block, m, top, height, availW, singleText) {
  const boxTop = top - m.labelH;
  const boxBottom = top - height;
  const boxH = boxTop - boxBottom;
  const label = cleanLabel(block.label);
  return {
    index,
    id: block.id,
    type: 'text',
    label,
    labelY: m.labelH ? top - 10 : null,
    rect: [MARGIN, boxBottom, MARGIN + availW, boxTop],
    size: m.size,
    fontSize: singleText || boxH >= 140 ? 10 : 9,
  };
}

function buildImageItem(index, block, m, top, height, availW) {
  const boxTop = top - m.labelH;
  const boxBottom = top - height;
  const cw = (availW - (m.cols - 1) * IMG_GAP) / m.cols;
  const ch = (boxTop - boxBottom - (m.rows - 1) * IMG_GAP) / m.rows;
  const cells = [];
  for (let r = 0; r < m.rows; r++) {
    for (let c = 0; c < m.cols; c++) {
      const x = MARGIN + c * (cw + IMG_GAP);
      const y = boxTop - (r + 1) * ch - r * IMG_GAP;
      cells.push({ r, c, rect: [x, y, x + cw, y + ch] });
    }
  }
  return {
    index,
    id: block.id,
    type: 'image',
    label: cleanLabel(block.label),
    labelY: m.labelH ? top - 10 : null,
    rect: [MARGIN, boxBottom, MARGIN + availW, boxTop],
    cols: m.cols,
    rows: m.rows,
    cells,
  };
}

function cellInnerBox(rect) {
  const [x1, y1, x2, y2] = rect;
  return {
    x: x1 + CELL_INSET,
    y: y1 + CELL_INSET,
    w: Math.max(4, x2 - x1 - 2 * CELL_INSET),
    h: Math.max(4, y2 - y1 - 2 * CELL_INSET),
  };
}

function buildTableItem(index, block, m, top, height, availW) {
  const t = m.table;
  const boxTop = top - m.labelH;
  const boxBottom = top - height;
  const colWidths = tableColWidths(t, availW);
  const xs = [MARGIN];
  for (const w of colWidths) xs.push(xs.at(-1) + w);
  const off = t.numbered ? 1 : 0;
  const headerCells = [];
  if (t.numbered) {
    const rect = [xs[0], boxTop - HEADER_H, xs[1], boxTop];
    headerCells.push({ c: -1, colId: null, isNumber: true, isHeader: true, isLabel: true, rect, box: cellInnerBox(rect), text: '#' });
  }
  for (let c = 0; c < t.cols; c++) {
    const rect = [xs[c + off], boxTop - HEADER_H, xs[c + off + 1], boxTop];
    const text = t.headers[c];
    headerCells.push({
      c,
      colId: t.colIds[c],
      isNumber: false,
      isHeader: true,
      isLabel: text.trim().length > 0,
      rect,
      box: cellInnerBox(rect),
      text,
    });
  }
  const bodyCells = [];
  for (let r = 0; r < t.rows; r++) {
    const y2 = boxTop - HEADER_H - r * m.rowH;
    const y1 = y2 - m.rowH;
    if (t.numbered) {
      const rect = [xs[0], y1, xs[1], y2];
      bodyCells.push({ r, c: -1, rowId: null, colId: null, isNumber: true, isHeader: false, isLabel: true, rect, box: cellInnerBox(rect), text: String(r + 1) });
    }
    for (let c = 0; c < t.cols; c++) {
      const rect = [xs[c + off], y1, xs[c + off + 1], y2];
      const text = t.labels[r][c];
      bodyCells.push({
        r,
        c,
        rowId: t.rowIds[r],
        colId: t.colIds[c],
        isNumber: false,
        isHeader: false,
        isLabel: text.trim().length > 0,
        rect,
        box: cellInnerBox(rect),
        text,
      });
    }
  }
  return {
    index,
    id: block.id,
    type: 'table',
    label: cleanLabel(block.label),
    labelY: m.labelH ? top - 10 : null,
    rect: [MARGIN, boxBottom, MARGIN + availW, boxTop],
    cols: t.cols,
    rows: t.rows,
    colIds: t.colIds,
    rowIds: t.rowIds,
    largeRows: t.largeRows,
    numbered: t.numbered,
    colWidths,
    headerH: HEADER_H,
    rowH: m.rowH,
    headerCells,
    bodyCells,
  };
}

function allocateHeights(blocks, metrics, availH, minTotal) {
  const heights = metrics.map((m) => m.minH);
  let remaining = Math.max(0, availH - minTotal);

  for (let i = 0; i < blocks.length; i++) {
    const m = metrics[i];
    if (blocks[i].type === 'image' && m.heightFrac !== null) {
      const wantExtra = Math.max(0, m.heightFrac * availH - m.minH);
      const grant = Math.min(wantExtra, remaining);
      heights[i] = m.minH + grant;
      remaining -= grant;
    }
  }

  const totalWeight = metrics.reduce((sum, m) => sum + m.weight, 0);
  if (totalWeight > 0 && remaining > 0) {
    for (let i = 0; i < blocks.length; i++) {
      const m = metrics[i];
      if (m.weight > 0) heights[i] += remaining * (m.weight / totalWeight);
    }
  }
  return heights;
}

export function layoutPage(rawSpec, size, headingLines, subtitleLines) {
  const { width: W, height: H } = pageSize(size?.width, size?.height);
  const availW = W - 2 * MARGIN;
  const spec = Array.isArray(rawSpec?.blocks) && rawSpec.blocks.length ? normalizeSpec(rawSpec) : { exercise: cleanTitle(rawSpec?.exercise), subtitle: cleanSubtitle(rawSpec?.subtitle), blocks: [] };
  const blocks = spec.blocks;
  const kind = pageKind(blocks);
  const title = pageTitle(spec.exercise);
  const subtitle = pageSubtitle(spec.subtitle);
  const lines = headingLines ?? estimateHeadingLines(title, availW);
  const subLines = subtitle ? (subtitleLines ?? estimateSubtitleLines(subtitle, availW)) : 0;
  const subLineStep = 11;
  const subY = H - MARGIN - 12 - lines * 15 - 2;
  const contentTop = subLines > 0 ? subY - (subLines - 1) * subLineStep - 12 : H - MARGIN - 12 - lines * 15 - 6;
  const contentBottom = MARGIN;
  const availH = contentTop - contentBottom;

  const metrics = blocks.map(blockMetrics);
  const gaps = Math.max(0, blocks.length - 1) * BLOCK_GAP;
  const minTotal = metrics.reduce((sum, m) => sum + m.minH, 0) + gaps;
  const colsOk = metrics.every((m) => !m.table || m.table.cols <= maxTableCols(availW, m.table.numbered));
  const fits = blocks.length > 0 && availW >= MIN_COL_W && availH > 0 && minTotal <= availH + 0.01 && colsOk;

  const heights = allocateHeights(blocks, metrics, availH, minTotal);
  const singleText = blocks.length === 1 && blocks[0].type === 'text';

  let cursor = contentTop;
  const items = blocks.map((block, index) => {
    const m = metrics[index];
    const height = heights[index];
    const top = cursor;
    cursor -= height + BLOCK_GAP;
    if (block.type === 'table') return buildTableItem(index, block, m, top, height, availW);
    if (block.type === 'image') return buildImageItem(index, block, m, top, height, availW);
    return buildTextItem(index, block, m, top, height, availW, singleText);
  });

  const usedH = blocks.length > 0 ? contentTop - (cursor + BLOCK_GAP) : 0;
  return {
    fits,
    W,
    H,
    kind,
    title,
    subtitle,
    heading: { x: MARGIN, yTop: H - MARGIN - 12, lineStep: 15, subY, subLineStep, lines, subLines },
    availW,
    contentTop,
    contentBottom,
    availH,
    usedH,
    freeH: Math.max(0, availH - usedH),
    items,
  };
}

// Compute the allowed [min, max] height bounds (in points and as fractions of
// availH) for image block `index`, preserving fixed/auto blocks' minH and other
// already-pinned image blocks' current heights.
export function imageHeightBounds(rawSpec, index, size, headingLines, subtitleLines) {
  const lay = layoutPage(rawSpec, size, headingLines, subtitleLines);
  const spec = Array.isArray(rawSpec?.blocks) && rawSpec.blocks.length ? normalizeSpec(rawSpec) : { blocks: [] };
  const blocks = spec.blocks;
  if (index < 0 || index >= blocks.length || blocks[index].type !== 'image' || lay.availH <= 0) return null;

  const metrics = blocks.map(blockMetrics);
  const gaps = Math.max(0, blocks.length - 1) * BLOCK_GAP;
  const itemHeight = (it, m) => it.rect[3] - it.rect[1] + m.labelH;
  const curH = itemHeight(lay.items[index], metrics[index]);
  const minH = metrics[index].minH;

  let reservedOther = 0;
  for (let j = 0; j < blocks.length; j++) {
    if (j === index) continue;
    const mj = metrics[j];
    if (blocks[j].type === 'image' && mj.heightFrac !== null) reservedOther += itemHeight(lay.items[j], mj);
    else reservedOther += mj.minH;
  }
  const maxH = Math.max(minH, lay.availH - reservedOther - gaps);

  const autoBlocks = blocks.map((b, i) => (i === index ? { ...b, heightFrac: null } : b));
  const autoLay = layoutPage({ ...spec, blocks: autoBlocks }, size, headingLines, subtitleLines);
  const autoH = itemHeight(autoLay.items[index], metrics[index]);

  return {
    availH: lay.availH,
    minH,
    maxH,
    currentH: curH,
    autoH,
    minFrac: Math.min(1, minH / lay.availH),
    maxFrac: Math.min(1, maxH / lay.availH),
    currentFrac: Math.min(1, curH / lay.availH),
    autoFrac: Math.min(1, autoH / lay.availH),
  };
}

// Convert a PDF rectangle [x1, y1, x2, y2] (origin bottom-left) to CSS percentage box.
export function toPct(rect, W, H) {
  return {
    left: (rect[0] / W) * 100,
    top: ((H - rect[3]) / H) * 100,
    width: ((rect[2] - rect[0]) / W) * 100,
    height: ((rect[3] - rect[1]) / H) * 100,
  };
}
