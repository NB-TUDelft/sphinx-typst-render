// SPDX-License-Identifier: AGPL-3.0-or-later
// Pages students add at the end (any mix of text, image and table blocks),
// drawn from the same pure layout engine (layout.js) as the Add page preview,
// and deleting added pages.

import { PDFHexString, PDFName, PDFRef, rgb, StandardFonts } from 'pdf-lib';
import { askAddPage } from './addpage.js';
import { askConfirm } from './dialogs.js';
import { exerciseForPage, markAdded, transform } from './document.js';
import { layoutPage, MARGIN, pageTitle } from './layout.js';
import { app, state } from './state.js';
import { fitSize, LEAD, loadFieldFont, loadFontkit, loadHeadingFont, MIN_PT, wrapLines } from './text.js';
import { drawable } from './util.js';

const TABLE_LINE = rgb(0.533, 0.533, 0.533);
const HEADER_BG = rgb(0.95, 0.96, 0.97);
const FIELD_BG = rgb(247 / 255, 249 / 255, 251 / 255);
const FIELD_BORDER = rgb(0.667, 0.667, 0.667);
const TEXT_BORDER = rgb(0.6, 0.6, 0.6);

function drawHeading(page, bold, regular, lines, heading) {
  lines.forEach((ln, i) => {
    if (ln) page.drawText(ln, { x: heading.x, y: heading.yTop - i * heading.lineStep, size: 12, font: bold });
  });
  page.drawText('Added page', { x: heading.x, y: heading.subY, size: 8, font: regular, color: rgb(0.45, 0.45, 0.45) });
}

function drawBlockLabel(page, bold, item) {
  if (!item.label || item.labelY === null) return;
  page.drawText(drawable(bold, item.label), { x: item.rect[0], y: item.labelY, size: 9, font: bold });
}

function drawTextBlock(ctx, item) {
  drawBlockLabel(ctx.page, ctx.bold, item);
  const [x1, y1, x2, y2] = item.rect;
  const id = ctx.singleText ? `added_text_${ctx.pageId}` : `added_text_${ctx.pageId}_b${item.index + 1}`;
  const field = ctx.pl.getForm().createTextField(id);
  field.enableMultiline();
  field.addToPage(ctx.page, {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
    font: ctx.formFont,
    borderWidth: 0.5,
    borderColor: TEXT_BORDER,
    backgroundColor: FIELD_BG,
  });
  field.setFontSize(item.fontSize);
  field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(item.label || ctx.title));
}

function drawImageBlock(ctx, item) {
  drawBlockLabel(ctx.page, ctx.bold, item);
  for (const cell of item.cells) {
    const [x1, y1, x2, y2] = cell.rect;
    ctx.page.drawRectangle({
      x: x1,
      y: y1,
      width: x2 - x1,
      height: y2 - y1,
      borderWidth: 0.5,
      borderColor: FIELD_BORDER,
      color: FIELD_BG,
    });
    const prefix = ctx.singleImage ? ctx.pageId : `${ctx.pageId}_b${item.index + 1}`;
    state.slots.push({ name: `${prefix}_r${cell.r + 1}c${cell.c + 1}`, pageId: ctx.pageId, rect: cell.rect, exercise: ctx.exercise });
  }
}

function drawFixedCellText(page, font, text, rect, multi, centered = false) {
  const [x1, y1, x2, y2] = rect;
  const w = x2 - x1;
  const h = y2 - y1;
  const padX = 4;
  const clean = drawable(font, text.trim());
  if (!clean) return;
  if (multi) {
    const pt = fitSize(font, clean, true, w - 2 * padX + 4, h, 9) || MIN_PT;
    const lines = wrapLines(clean, font, pt, Math.max(10, w - 2 * padX));
    const totalH = lines.length * pt * LEAD;
    const startY = y1 + (h + totalH) / 2 - pt * 0.9;
    lines.forEach((ln, i) => {
      const y = startY - i * pt * LEAD;
      if (ln && y >= y1 + 1) page.drawText(ln, { x: x1 + padX, y, size: pt, font });
    });
    return;
  }
  const single = clean.replaceAll('\n', ' ');
  const size = fitSize(font, single, false, w - 2 * padX + 4, h, 9) || MIN_PT;
  const x = centered ? x1 + (w - font.widthOfTextAtSize(single, size)) / 2 : x1 + padX;
  page.drawText(single, { x, y: y1 + (h - size) / 2 + size * 0.15, size, font });
}

function addCellField(ctx, name, rect, multi, tooltip) {
  const inset = 2;
  const [x1, y1, x2, y2] = rect;
  const field = ctx.pl.getForm().createTextField(name);
  if (multi) {
    field.enableMultiline();
    field.disableScrolling();
  }
  field.addToPage(ctx.page, {
    x: x1 + inset,
    y: y1 + inset,
    width: Math.max(8, x2 - x1 - 2 * inset),
    height: Math.max(8, y2 - y1 - 2 * inset),
    font: ctx.formFont,
    borderWidth: 0.5,
    borderColor: FIELD_BORDER,
    backgroundColor: FIELD_BG,
  });
  field.setFontSize(9);
  field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(tooltip));
}

function drawTableGrid(page, item) {
  const [x1, y1, x2, y2] = item.rect;
  const w = x2 - x1;
  // Header shading.
  page.drawRectangle({ x: x1, y: y2 - item.headerH, width: w, height: item.headerH, color: HEADER_BG });
  // Outer border.
  page.drawRectangle({ x: x1, y: y1, width: w, height: y2 - y1, borderWidth: 0.4, borderColor: TABLE_LINE });
  // Horizontal row rules.
  for (let r = 0; r < item.rows; r++) {
    const y = y2 - item.headerH - r * item.rowH;
    page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.4, color: TABLE_LINE });
  }
  // Vertical column rules.
  let cx = x1;
  for (let c = 0; c < item.colWidths.length - 1; c++) {
    cx += item.colWidths[c];
    page.drawLine({ start: { x: cx, y: y1 }, end: { x: cx, y: y2 }, thickness: 0.4, color: TABLE_LINE });
  }
}

function drawTableBlock(ctx, item, tableNum) {
  drawBlockLabel(ctx.page, ctx.bold, item);
  drawTableGrid(ctx.page, item);
  const headers = item.headerCells.filter((h) => !h.isNumber).map((h) => h.text.trim());
  for (const hc of item.headerCells) {
    if (hc.isNumber) {
      drawFixedCellText(ctx.page, ctx.bold, '#', hc.rect, false, true);
    } else if (hc.text.trim()) {
      drawFixedCellText(ctx.page, ctx.bold, hc.text, hc.rect, false);
    } else {
      addCellField(ctx, `added_tbl_${ctx.pageId}_t${tableNum}_h_c${hc.c + 1}`, hc.rect, false, `Table ${tableNum} · Column ${hc.c + 1} heading`);
    }
  }
  const rowLabels = Array.from({ length: item.rows }, (_, r) => item.bodyCells.find((b) => b.r === r && b.c === 0)?.text.trim() || '');
  for (const bc of item.bodyCells) {
    if (bc.isNumber) {
      drawFixedCellText(ctx.page, ctx.regular, bc.text, bc.rect, false, true);
    } else if (bc.isLabel) {
      drawFixedCellText(ctx.page, ctx.regular, bc.text, bc.rect, item.largeRows);
    } else {
      const colName = headers[bc.c] || `Col ${bc.c + 1}`;
      const rowName = rowLabels[bc.r] || `Row ${bc.r + 1}`;
      const fieldName = `added_tbl_${ctx.pageId}_t${tableNum}_r${bc.r + 1}c${bc.c + 1}`;
      addCellField(ctx, fieldName, bc.rect, item.largeRows, `Table ${tableNum} · ${rowName} · ${colName}`);
    }
  }
}

function pageLayoutMeta(lay) {
  let tableNum = 0;
  return {
    blocks: lay.items.map((item) => {
      if (item.type === 'table') {
        tableNum++;
        return {
          type: 'table',
          table: tableNum,
          label: item.label || null,
          cols: item.cols,
          rows: item.rows,
          largeRows: item.largeRows,
          numbered: item.numbered,
          headers: item.headerCells.filter((h) => !h.isNumber).map((h) => h.text),
          rowLabels: Array.from({ length: item.rows }, (_, r) => item.bodyCells.find((b) => b.r === r && b.c === 0)?.text || ''),
        };
      }
      if (item.type === 'image') return { type: 'image', label: item.label || null, cols: item.cols, rows: item.rows };
      return { type: 'text', label: item.label || null, size: item.size };
    }),
  };
}

// Added pages always go at the end of the document (no reordering).
export async function insertPage() {
  const a = app();
  const at = a.pagesCount;
  const firstPage = await a.pdfDocument.getPage(1);
  const vp = firstPage.getViewport({ scale: 1 });
  const spec = await askAddPage(exerciseForPage(a.pdfViewer.currentPageNumber - 1), { width: vp.width, height: vp.height });
  if (!spec?.blocks?.length) return;

  await transform(async (pl) => {
    const { width: W, height: H } = pl.getPage(0).getSize();
    const page = pl.insertPage(at, [W, H]);
    pl.registerFontkit(await loadFontkit());
    const [boldBytes, regBytes] = await Promise.all([loadHeadingFont(), loadFieldFont()]);
    const [bold, regular, formFont] = await Promise.all([pl.embedFont(boldBytes, { subset: true }), pl.embedFont(regBytes, { subset: true }), pl.embedFont(StandardFonts.Helvetica)]);

    const title = pageTitle(spec.blocks, spec.exercise);
    const headLines = wrapLines(drawable(bold, title), bold, 12, W - 2 * MARGIN);
    const lay = layoutPage(spec, { width: W, height: H }, headLines.length);
    drawHeading(page, bold, regular, headLines, lay.heading);

    const pageId = `p${Date.now().toString(36)}`;
    const ctx = {
      pl,
      page,
      bold,
      regular,
      formFont,
      pageId,
      title,
      exercise: spec.exercise,
      singleText: lay.items.filter((i) => i.type === 'text').length === 1,
      singleImage: lay.items.filter((i) => i.type === 'image').length === 1,
    };
    let tableNum = 0;

    for (const item of lay.items) {
      if (item.type === 'text') drawTextBlock(ctx, item);
      else if (item.type === 'image') drawImageBlock(ctx, item);
      else {
        tableNum++;
        drawTableBlock(ctx, item, tableNum);
      }
    }

    markAdded(page, lay.kind, spec.exercise, pageId, pageLayoutMeta(lay));
  }, at + 1);
}

// Remove a field from the AcroForm without going through pdf-lib's
// form.removeField(), which calls findWidgetAppearanceRef() and throws when
// pdf.js saved the edited field without a normal appearance stream (/AP/N).
function dropPageField(pl, form, field) {
  form.acroForm.removeField(field.acroField);
  const kids = field.acroField.normalizedEntries().Kids;
  for (let i = 0; i < kids.size(); i++) {
    const child = kids.get(i);
    if (child instanceof PDFRef) pl.context.delete(child);
  }
  pl.context.delete(field.ref);
}

export async function deleteCurrentPage() {
  const n = app().pdfViewer.currentPageNumber;
  const info = state.pageInfo[n - 1];
  if (!info?.added) return;
  if (!(await askConfirm(`Delete page ${n}?`, 'This page and everything on it will be removed.', 'Delete page'))) return;
  await transform(
    async (pl) => {
      // drop metadata of fields and slots on this page
      const page = pl.getPage(n - 1);
      const form = pl.getForm();
      const widgetIds = new Set();
      for (const f of form.getFields()) {
        if (f.acroField.getWidgets().some((w) => String(w.P?.()) === String(page.ref))) {
          widgetIds.add(f.getName());
          dropPageField(pl, form, f);
        }
      }
      for (const id of widgetIds) delete state.images[`page:${id}`];
      if (info.id) {
        for (const s of state.slots.filter((slot) => slot.pageId === info.id)) delete state.images[`slot:${s.name}`];
        state.slots = state.slots.filter((s) => s.pageId !== info.id);
      }
      pl.removePage(n - 1);
    },
    Math.max(1, n - 1),
  );
}
