// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure page layout geometry (in PDF points, origin at bottom-left) for added
// pages. Shared by the Add page modal's live preview and pages.js's PDF writer
// so the preview matches the inserted page by construction.

export const MARGIN = 40;
export const BLOCK_GAP = 12;
export const LABEL_H = 13;
export const HEADER_H = 22;
export const ROW_H = 20;
export const LARGE_ROW_H = 36;
export const MIN_TEXT_H = 60;
export const MIN_IMG_ROW_H = 44;
export const IMG_GAP = 8;
export const MIN_COL_W = 48;
export const NUM_COL_W = 26;
export const MAX_TABLE_COLS = 6;
export const MAX_TABLE_ROWS = 15;
export const IMG_GRID_MAX = { cols: 3, rows: 6 };

const TEXT_WEIGHTS = { sm: 0.45, md: 1.5, lg: 3.2 };
const TITLE_PREFIX = {
  text: 'Text for: ',
  image: 'Image for: ',
  table: 'Table for: ',
  mixed: 'Page for: ',
};

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(n)));

export function defaultTextBlock(opts = {}) {
  return {
    type: 'text',
    label: opts.label ?? '',
    size: TEXT_WEIGHTS[opts.size] ? opts.size : 'md',
  };
}

export function defaultImageBlock(opts = {}) {
  return {
    type: 'image',
    label: opts.label ?? '',
    cols: clamp(opts.cols ?? 1, 1, IMG_GRID_MAX.cols),
    rows: clamp(opts.rows ?? 1, 1, IMG_GRID_MAX.rows),
  };
}

export function normalizeTable(block) {
  const cols = clamp(block.cols ?? 3, 1, MAX_TABLE_COLS);
  const rows = clamp(block.rows ?? 4, 1, MAX_TABLE_ROWS);
  const srcHeaders = Array.isArray(block.headers) ? block.headers : [];
  const srcLabels = Array.isArray(block.rowLabels) ? block.rowLabels : [];
  return {
    type: 'table',
    label: block.label ?? '',
    cols,
    rows,
    largeRows: Boolean(block.largeRows),
    numbered: Boolean(block.numbered),
    headers: Array.from({ length: cols }, (_, c) => String(srcHeaders[c] ?? '')),
    rowLabels: Array.from({ length: rows }, (_, r) => String(srcLabels[r] ?? '')),
  };
}

export function defaultTableBlock(opts = {}) {
  return normalizeTable({
    cols: 3,
    rows: 4,
    largeRows: false,
    numbered: false,
    headers: [],
    rowLabels: [],
    ...opts,
  });
}

export function presetBlocks(preset) {
  if (preset === 'image') return [defaultImageBlock({ cols: 1, rows: 1 }), defaultTextBlock({ label: 'Notes', size: 'sm' })];
  if (preset === 'table') return [defaultTableBlock({ cols: 3, rows: 4 }), defaultTextBlock({ label: 'Notes', size: 'sm' })];
  return [defaultTextBlock()];
}

export function pageKind(blocks) {
  const hasImage = blocks.some((b) => b.type === 'image');
  const hasTable = blocks.some((b) => b.type === 'table');
  if (hasImage && hasTable) return 'mixed';
  if (hasTable) return 'table';
  if (hasImage) return 'image';
  return 'text';
}

export function pageTitle(blocks, exercise) {
  return `${TITLE_PREFIX[pageKind(blocks)]}${exercise || 'General / other'}`;
}

// Conservative line-count estimate for the 12 pt bold heading when the real
// embedded font is not loaded (used by the live preview; pages.js passes the
// exact wrapped line count).
export function estimateHeadingLines(title, availW) {
  const maxChars = Math.max(8, Math.floor(availW / 6.8));
  let lines = 1;
  let len = 0;
  for (const word of String(title || '').split(/\s+/)) {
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

export function maxTableCols(availW, numbered = false) {
  const dataW = availW - (numbered ? NUM_COL_W : 0);
  return Math.max(1, Math.min(MAX_TABLE_COLS, Math.floor(dataW / MIN_COL_W)));
}

function dataColWidths(table, dataW) {
  const cols = table.cols;
  const equal = dataW / cols;
  if (cols <= 1) return [dataW];
  const longest = table.rowLabels.reduce((max, s) => {
    const t = s.trim();
    if (!t) return max;
    const parts = t.split('\n').map((p) => p.length);
    const eff = table.largeRows ? Math.ceil(Math.max(...parts) / 1.8) : Math.max(...parts);
    return Math.max(max, eff);
  }, 0);
  if (longest === 0) return Array.from({ length: cols }, () => equal);
  const desired = longest * 5.2 + 16;
  const maxFirst = Math.min(dataW * 0.42, dataW - (cols - 1) * MIN_COL_W);
  const first = Math.max(equal, Math.min(desired, maxFirst));
  const rest = (dataW - first) / (cols - 1);
  return [first, ...Array.from({ length: cols - 1 }, () => rest)];
}

export function tableColWidths(table, availW) {
  if (!table.numbered) return dataColWidths(table, availW);
  return [NUM_COL_W, ...dataColWidths(table, availW - NUM_COL_W)];
}

function blockMetrics(block) {
  const labelH = block.label?.trim() ? LABEL_H : 0;
  if (block.type === 'table') {
    const table = normalizeTable(block);
    const rowH = table.largeRows ? LARGE_ROW_H : ROW_H;
    const h = labelH + HEADER_H + table.rows * rowH;
    return { fixed: h, minH: h, weight: 0, labelH, rowH, table };
  }
  if (block.type === 'image') {
    const cols = clamp(block.cols ?? 1, 1, IMG_GRID_MAX.cols);
    const rows = clamp(block.rows ?? 1, 1, IMG_GRID_MAX.rows);
    const minH = labelH + rows * MIN_IMG_ROW_H + (rows - 1) * IMG_GAP;
    return { fixed: 0, minH, weight: rows * 3.5, labelH, cols, rows };
  }
  const size = TEXT_WEIGHTS[block.size] ? block.size : 'md';
  return { fixed: 0, minH: labelH + MIN_TEXT_H, weight: TEXT_WEIGHTS[size], labelH, size };
}

function buildTextItem(index, block, m, top, height, availW, singleText) {
  const boxTop = top - m.labelH;
  const boxBottom = top - height;
  const boxH = boxTop - boxBottom;
  const label = block.label?.trim() || '';
  return {
    index,
    type: 'text',
    label,
    labelY: m.labelH ? top - 9 : null,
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
    type: 'image',
    label: block.label?.trim() || '',
    labelY: m.labelH ? top - 9 : null,
    rect: [MARGIN, boxBottom, MARGIN + availW, boxTop],
    cols: m.cols,
    rows: m.rows,
    cells,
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
  if (t.numbered) headerCells.push({ c: -1, isNumber: true, rect: [xs[0], boxTop - HEADER_H, xs[1], boxTop], text: '#' });
  for (let c = 0; c < t.cols; c++) {
    headerCells.push({ c, isNumber: false, rect: [xs[c + off], boxTop - HEADER_H, xs[c + off + 1], boxTop], text: t.headers[c] });
  }
  const bodyCells = [];
  for (let r = 0; r < t.rows; r++) {
    const y2 = boxTop - HEADER_H - r * m.rowH;
    const y1 = y2 - m.rowH;
    if (t.numbered) bodyCells.push({ r, c: -1, isNumber: true, rect: [xs[0], y1, xs[1], y2], text: String(r + 1), isLabel: true });
    for (let c = 0; c < t.cols; c++) {
      const text = c === 0 ? t.rowLabels[r] : '';
      bodyCells.push({ r, c, isNumber: false, rect: [xs[c + off], y1, xs[c + off + 1], y2], text, isLabel: c === 0 && text.trim().length > 0 });
    }
  }
  return {
    index,
    type: 'table',
    label: block.label?.trim() || '',
    labelY: m.labelH ? top - 9 : null,
    rect: [MARGIN, boxBottom, MARGIN + availW, boxTop],
    cols: t.cols,
    rows: t.rows,
    largeRows: t.largeRows,
    numbered: t.numbered,
    colWidths,
    headerH: HEADER_H,
    rowH: m.rowH,
    headerCells,
    bodyCells,
  };
}

export function layoutPage(spec, pageSize, headingLines) {
  const W = pageSize?.width || 595.28;
  const H = pageSize?.height || 841.89;
  const availW = W - 2 * MARGIN;
  const blocks = Array.isArray(spec?.blocks) ? spec.blocks : [];
  const kind = pageKind(blocks);
  const title = pageTitle(blocks, spec?.exercise);
  const lines = headingLines ?? estimateHeadingLines(title, availW);
  const subY = H - MARGIN - 12 - lines * 15 - 2;
  const contentTop = subY - 12;
  const contentBottom = MARGIN;
  const availH = contentTop - contentBottom;

  const metrics = blocks.map(blockMetrics);
  const gaps = Math.max(0, blocks.length - 1) * BLOCK_GAP;
  const minTotal = metrics.reduce((sum, m) => sum + m.minH, 0) + gaps;
  const colsOk = metrics.every((m) => !m.table || m.table.cols <= maxTableCols(availW, m.table.numbered));
  const fits = blocks.length > 0 && availW >= MIN_COL_W && availH > 0 && minTotal <= availH + 0.01 && colsOk;

  const extra = Math.max(0, availH - minTotal);
  const totalWeight = metrics.reduce((sum, m) => sum + m.weight, 0);
  const singleText = blocks.length === 1 && blocks[0].type === 'text';

  let cursor = contentTop;
  const items = blocks.map((block, index) => {
    const m = metrics[index];
    const share = totalWeight > 0 ? extra * (m.weight / totalWeight) : 0;
    const height = m.fixed > 0 ? m.fixed : m.minH + share;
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
    heading: { x: MARGIN, yTop: H - MARGIN - 12, lineStep: 15, subY, lines },
    availW,
    contentTop,
    contentBottom,
    availH,
    usedH,
    freeH: Math.max(0, availH - usedH),
    items,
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
