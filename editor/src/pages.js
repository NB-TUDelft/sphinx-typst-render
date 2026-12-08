// SPDX-License-Identifier: AGPL-3.0-or-later
// Adding, editing (atomically in-place with 30 s Undo), and deleting added pages
// composed of any mix of Text, Image and Table blocks from layout.js.
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFStream, rgb } from 'pdf-lib';
import { askAddPage } from './addpage.js';
import { autosaveNow } from './autosave.js';
import { config } from './config.js';
import { askConfirm } from './dialogs.js';
import { documentBytes, dropPageField, exerciseForPage, finishEditing, markAdded, reopen, stampImage, transform, whenIdle } from './document.js';
import { cellKey, headerKey, layoutPage, MARGIN, normalizeSpec, pageSize, pageSubtitle, pageTitle, slotKey, textKey } from './layout.js';
import { CURRENT_LAYOUT_VERSION, lossMessage, pageEditability, readPageData } from './page_format.js';
import { app, GENERAL, state } from './state.js';
import { createFontResolver, drawRuns, fitSize, MIN_PT, PAD, wrapLines } from './text.js';
import { $, inSequence, toast } from './util.js';

const UNDO_MS = 30000;
const TABLE_LINE = rgb(0.533, 0.533, 0.533);
const HEADER_BG = rgb(0.95, 0.96, 0.97);
const FIELD_BG = rgb(247 / 255, 249 / 255, 251 / 255);
const FIELD_BORDER = rgb(0.667, 0.667, 0.667);
const TEXT_BORDER = rgb(0.6, 0.6, 0.6);

let activeUndoCleanup = null;

export function dismissEditUndo() {
  if (!activeUndoCleanup) return;
  activeUndoCleanup();
  activeUndoCleanup = null;
  state.onIdle?.();
}

state.onTransformStart = dismissEditUndo;

function showEditUndoBar(pageNumber, beforeBytes) {
  dismissEditUndo();
  const undoBtn = $(
    'button',
    {
      id: 'lbEditUndoBtn',
      type: 'button',
      class: 'lb-btn lb-primary',
      onclick: async () => {
        undoBtn.disabled = true;
        if (!(await whenIdle(10000))) {
          undoBtn.disabled = false;
          toast('Please wait until saving finishes, then try Undo again.');
          return;
        }
        dismissEditUndo();
        state.busy = true;
        document.body.classList.add('lb-busy');
        try {
          await reopen(beforeBytes);
          state.opCount++;
          app().pdfViewer.currentPageNumber = Math.min(pageNumber, app().pagesCount);
          await autosaveNow(true);
          toast(`Reverted changes to page ${pageNumber}.`);
        } catch (err) {
          console.error('[typst-editor] undo edit', err);
          toast(`Could not undo: ${err.message}`);
        } finally {
          state.busy = false;
          document.body.classList.remove('lb-busy');
        }
      },
    },
    'Undo',
  );
  const closeBtn = $(
    'button',
    {
      id: 'lbEditUndoClose',
      type: 'button',
      class: 'lb-restore-close',
      'aria-label': 'Dismiss',
      title: 'Dismiss',
      onclick: () => dismissEditUndo(),
    },
    '×',
  );
  const bar = $(
    'div',
    { id: 'lbEditUndo', class: 'lb-undo', role: 'status' },
    $('div', { class: 'lb-restore-text' }, $('strong', {}, `Page ${pageNumber} updated`), $('span', {}, 'Undo within 30 seconds to restore the previous page.')),
    undoBtn,
    closeBtn,
  );
  const onEdit = (e) => {
    if (e.target?.closest?.('.annotationLayer') && !e.target.dataset?.lbTruncating) dismissEditUndo();
  };
  const onEditorState = () => dismissEditUndo();
  const bus = app().eventBus;
  const timer = setTimeout(dismissEditUndo, UNDO_MS);
  document.addEventListener('input', onEdit, true);
  document.addEventListener('change', onEdit, true);
  bus.on('annotationeditorstateschanged', onEditorState);
  activeUndoCleanup = () => {
    clearTimeout(timer);
    document.removeEventListener('input', onEdit, true);
    document.removeEventListener('change', onEdit, true);
    bus.off('annotationeditorstateschanged', onEditorState);
    bar.remove();
  };
  document.body.append(bar);
}

const newPageId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function pageAnnotRefSet(page) {
  const annots = page.node.lookup(PDFName.of('Annots'));
  const refs = new Set();
  if (annots instanceof PDFArray) {
    for (let i = 0; i < annots.size(); i++) {
      const r = annots.get(i);
      if (r instanceof PDFRef) refs.add(String(r));
    }
  }
  return refs;
}

function fieldBelongsToPage(pl, f, page, annotRefs) {
  return f.acroField.getWidgets().some((w) => {
    const pRef = w.P?.();
    if (pRef && String(pRef) === String(page.ref)) return true;
    const wRef = pl.context.getObjectRef(w.dict);
    return wRef ? annotRefs.has(String(wRef)) : false;
  });
}

function inspectPageData(pl, pageIndex, info) {
  const page = pl.getPage(pageIndex);
  const annotRefs = pageAnnotRefSet(page);
  const fieldValues = new Map();
  for (const f of pl.getForm().getFields()) {
    if (!fieldBelongsToPage(pl, f, page, annotRefs)) continue;
    fieldValues.set(f.getName(), f.acroField.getValue()?.decodeText?.() || '');
  }
  const pageSlots = info.id ? state.slots.filter((s) => s.pageId === info.id) : [];
  return readPageData(info, fieldValues, pageSlots, state.images, GENERAL);
}

function slotStampMap(pl, page) {
  const stamps = new Map();
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return stamps;
  for (let i = 0; i < annots.size(); i++) {
    const d = pl.context.lookup(annots.get(i));
    if (!(d instanceof PDFDict)) continue;
    const nm = d.lookup(PDFName.of('NM'))?.decodeText?.();
    if (nm?.startsWith(config.slotPrefix)) stamps.set(nm, d);
  }
  return stamps;
}

function extractOneSlotImage(pl, stamp, meta) {
  const ap = stamp?.lookup(PDFName.of('AP'));
  const formObj = ap instanceof PDFDict ? ap.lookup(PDFName.of('N')) : null;
  const res = formObj instanceof PDFStream ? formObj.dict.lookup(PDFName.of('Resources')) : null;
  const xobjs = res instanceof PDFDict ? res.lookup(PDFName.of('XObject')) : null;
  const imRef = xobjs instanceof PDFDict ? xobjs.get(PDFName.of('Im0')) : null;
  const imStream = imRef ? pl.context.lookup(imRef) : null;
  if (!(imStream instanceof PDFStream)) return null;
  const w = imStream.dict.lookup(PDFName.of('Width'))?.asNumber?.() || meta.original_width || 100;
  const h = imStream.dict.lookup(PDFName.of('Height'))?.asNumber?.() || meta.original_height || 100;
  return { imRef, w, h, meta };
}

function extractSlotImages(pl, page, slotMap) {
  const out = new Map();
  if (!slotMap?.size) return out;
  const stampsByNM = slotStampMap(pl, page);
  for (const [skey, slotName] of slotMap) {
    const meta = state.images[`slot:${slotName}`];
    if (!meta) continue;
    const found = extractOneSlotImage(pl, stampsByNM.get(config.slotPrefix + slotName), meta);
    if (found) out.set(skey, found);
  }
  return out;
}

function clearPageAssets(pl, page, info) {
  const annotRefs = pageAnnotRefSet(page);
  const widgetIds = new Set();
  for (const f of pl.getForm().getFields()) {
    if (fieldBelongsToPage(pl, f, page, annotRefs)) {
      widgetIds.add(f.getName());
      dropPageField(pl, f);
    }
  }
  for (const id of widgetIds) delete state.images[`page:${id}`];
  if (info.id) {
    for (const s of state.slots.filter((slot) => slot.pageId === info.id)) delete state.images[`slot:${s.name}`];
    state.slots = state.slots.filter((s) => s.pageId !== info.id);
  }
}

function copyLooseAnnotations(pl, oldPage, newPage) {
  const annots = oldPage.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return;
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i);
    const d = pl.context.lookup(ref);
    if (!(d instanceof PDFDict)) continue;
    const sub = String(d.lookup(PDFName.of('Subtype')) || '');
    if (sub === '/Widget') continue;
    const nm = d.lookup(PDFName.of('NM'))?.decodeText?.() || '';
    if (sub === '/Stamp' && nm.startsWith(config.slotPrefix)) continue;
    d.set(PDFName.of('P'), newPage.ref);
    newPage.node.addAnnot(ref);
  }
}

async function prepareFonts(pl, spec, title, subtitle) {
  const resolver = createFontResolver(pl);
  const boldChain = resolver.chain('bold');
  const regChain = resolver.chain('regular');
  const serifChain = resolver.chain('serifBold');
  const blockLabels = spec.blocks.map((b) => b.label || '').join(' ');
  const tables = spec.blocks.filter((b) => b.type === 'table');
  const headers = tables.flatMap((t) => [...t.headers, ...(t.numbered ? ['#'] : [])]).join(' ');
  const labels = tables.flatMap((t) => [...t.labels.flat(), ...(t.numbered ? ['0123456789'] : [])]).join(' ');
  await Promise.all([boldChain.ensureFor(`${title} ${blockLabels}`), regChain.ensureFor(`${subtitle} ${labels}`), ...(tables.length ? [serifChain.ensureFor(headers || 'A')] : [])]);
  return { boldChain, regChain, serifChain };
}

// One line of text cut to the width with an ellipsis when too long.
function fitOneLine(chain, text, size, availW) {
  const single = text.replaceAll('\n', ' ');
  if (chain.widthOfTextAtSize(single, size) <= availW) return single;
  const chars = [...single];
  while (chars.length > 1 && chain.widthOfTextAtSize(`${chars.join('')}…`, size) > availW) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

function drawBlockLabel(page, boldChain, item) {
  if (!item.label || item.labelY === null) return;
  const availW = item.rect[2] - item.rect[0];
  const text = fitOneLine(boldChain, boldChain.sanitize(item.label), 9, availW);
  drawRuns(page, boldChain, text, { x: item.rect[0], y: item.labelY, size: 9 });
}

function drawTextBlock(ctx, item) {
  drawBlockLabel(ctx.page, ctx.chains.boldChain, item);
  const [x1, y1, x2, y2] = item.rect;
  const fname = `added_text_${ctx.pageId}_b${item.id}`;
  const lkey = textKey(item.id);
  ctx.fields[lkey] = fname;
  const field = ctx.pl.getForm().createTextField(fname);
  field.enableMultiline();
  field.addToPage(ctx.page, {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
    font: ctx.regFont,
    borderWidth: 0.5,
    borderColor: TEXT_BORDER,
    backgroundColor: FIELD_BG,
  });
  field.setFontSize(item.fontSize);
  field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(item.label || ctx.title));
  const prevVal = ctx.oldValues?.get(lkey);
  if (prevVal) field.setText(prevVal);
}

function drawImageBlock(ctx, item) {
  drawBlockLabel(ctx.page, ctx.chains.boldChain, item);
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
    const skey = slotKey(item.id, cell.r, cell.c);
    const slot = { name: `${ctx.pageId}_b${item.id}_r${cell.r + 1}c${cell.c + 1}`, pageId: ctx.pageId, rect: cell.rect, exercise: ctx.exercise };
    state.slots.push(slot);
    ctx.slots[skey] = slot.name;
    const oldImg = ctx.oldSlotImages?.get(skey);
    if (oldImg) ctx.toStamp.push([slot, oldImg]);
  }
}

function drawTableGrid(page, item) {
  const [x1, y1, x2, y2] = item.rect;
  const w = x2 - x1;
  page.drawRectangle({ x: x1, y: y2 - item.headerH, width: w, height: item.headerH, color: HEADER_BG });
  page.drawRectangle({ x: x1, y: y1, width: w, height: y2 - y1, borderWidth: 0.4, borderColor: TABLE_LINE });
  let cx = x1;
  for (let c = 0; c < item.colWidths.length - 1; c++) {
    cx += item.colWidths[c];
    page.drawLine({ start: { x: cx, y: y1 }, end: { x: cx, y: y2 }, thickness: 0.4, color: TABLE_LINE });
  }
  let ry = y2 - item.headerH;
  page.drawLine({ start: { x: x1, y: ry }, end: { x: x2, y: ry }, thickness: 0.4, color: TABLE_LINE });
  for (let r = 0; r < item.rows - 1; r++) {
    ry -= item.rowH;
    page.drawLine({ start: { x: x1, y: ry }, end: { x: x2, y: ry }, thickness: 0.4, color: TABLE_LINE });
  }
}

function drawFixedTableCell(ctx, item, cell) {
  const [x1, y1, x2, y2] = cell.rect;
  const cw = x2 - x1;
  const ch = y2 - y1;
  const chain = cell.isHeader ? ctx.chains.serifChain : ctx.chains.regChain;
  const clean = chain.sanitize(cell.text.trim()).replace(/\r\n?/g, '\n');
  if (!clean) return;
  const multi = !cell.isHeader && !cell.isNumber && item.largeRows;
  const availW = Math.max(4, cell.box.w - 2 * PAD);
  const size = fitSize(chain, clean, multi, cell.box.w, cell.box.h, 9, { maxLines: multi ? 2 : 0 }) || MIN_PT;
  const lines = multi ? wrapLines(clean, chain, size, availW).slice(0, 2) : [fitOneLine(chain, clean, size, availW)];
  const startY = multi && lines.length > 1 ? y2 - 4 - size * 0.85 : y1 + (ch - size * 0.72) / 2;
  const textX = multi ? cell.box.x + PAD : cell.box.x;
  lines.forEach((ln, li) => {
    if (!ln) return;
    const x = cell.isNumber ? x1 + (cw - chain.widthOfTextAtSize(ln, size)) / 2 : textX;
    drawRuns(ctx.page, chain, ln, { x, y: startY - li * size * 1.2, size });
  });
}

function drawInputTableCell(ctx, item, cell) {
  const fname = cell.isHeader ? `added_tbl_${ctx.pageId}_b${item.id}_h_c${cell.colId}` : `added_tbl_${ctx.pageId}_b${item.id}_r${cell.rowId}_c${cell.colId}`;
  const lkey = cell.isHeader ? headerKey(item.id, cell.colId) : cellKey(item.id, cell.rowId, cell.colId);
  ctx.fields[lkey] = fname;
  const field = ctx.pl.getForm().createTextField(fname);
  if (!cell.isHeader && item.largeRows) field.enableMultiline();
  field.disableScrolling();
  field.addToPage(ctx.page, {
    x: cell.box.x,
    y: cell.box.y,
    width: cell.box.w,
    height: cell.box.h,
    font: ctx.regFont,
    borderWidth: 0.5,
    borderColor: FIELD_BORDER,
    backgroundColor: FIELD_BG,
  });
  field.setFontSize(9);
  const tooltip = cell.isHeader ? `Table · Col ${cell.c + 1}` : `Table · Row ${cell.r + 1} · Col ${cell.c + 1}`;
  field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(tooltip));
  const prevVal = ctx.oldValues?.get(lkey);
  if (prevVal) field.setText(prevVal);
}

function drawTableCell(ctx, item, cell) {
  if (cell.isNumber || cell.isLabel) drawFixedTableCell(ctx, item, cell);
  else drawInputTableCell(ctx, item, cell);
}

function drawTableBlock(ctx, item) {
  drawBlockLabel(ctx.page, ctx.chains.boldChain, item);
  drawTableGrid(ctx.page, item);
  for (const hc of item.headerCells) drawTableCell(ctx, item, hc);
  for (const bc of item.bodyCells) drawTableCell(ctx, item, bc);
}

async function renderPageContent(pl, page, rawSpec, pageId, { pageIndex, oldValues = null, oldSlotImages = null }) {
  const spec = normalizeSpec(rawSpec);
  const { width: W, height: H } = page.getSize();
  const title = pageTitle(spec.exercise);
  const subtitle = pageSubtitle(spec.subtitle);
  const chains = await prepareFonts(pl, spec, title, subtitle);
  const cleanTitle = chains.boldChain.sanitize(title);
  const cleanSub = chains.regChain.sanitize(subtitle);
  const headingLines = wrapLines(cleanTitle, chains.boldChain, 12, W - 2 * MARGIN);
  const subLines = cleanSub ? wrapLines(cleanSub, chains.regChain, 8, W - 2 * MARGIN) : [];
  const lay = layoutPage(spec, { width: W, height: H }, headingLines.length, subLines.length);

  headingLines.forEach((ln, i) => {
    if (ln) drawRuns(page, chains.boldChain, ln, { x: lay.heading.x, y: lay.heading.yTop - i * lay.heading.lineStep, size: 12 });
  });
  subLines.forEach((ln, i) => {
    if (ln) drawRuns(page, chains.regChain, ln, { x: lay.heading.x, y: lay.heading.subY - i * lay.heading.subLineStep, size: 8, color: rgb(0.45, 0.45, 0.45) });
  });

  const ctx = {
    pl,
    page,
    pageId,
    title,
    exercise: spec.exercise,
    chains,
    regFont: chains.regChain.primaryFont(),
    oldValues,
    oldSlotImages,
    fields: {},
    slots: {},
    toStamp: [],
  };

  for (const item of lay.items) {
    if (item.type === 'text') drawTextBlock(ctx, item);
    else if (item.type === 'image') drawImageBlock(ctx, item);
    else drawTableBlock(ctx, item);
  }
  // Stamp preserved slot images in deterministic slot order (each mutates page /Annots).
  await inSequence(ctx.toStamp, ([slot, oldImg]) => stampImage(pl, page, slot, oldImg, pageIndex));

  markAdded(page, lay.kind, spec.exercise, pageId, {
    v: CURRENT_LAYOUT_VERSION,
    exercise: spec.exercise,
    subtitle: spec.subtitle,
    blocks: spec.blocks,
    fields: ctx.fields,
    slots: ctx.slots,
  });
}

// Majority page size (> 50% of document pages), else A4.
async function documentPageSize() {
  try {
    const doc = app().pdfDocument;
    const n = doc.numPages || 0;
    if (!n) return pageSize();
    const pages = await Promise.all(Array.from({ length: n }, (_, i) => doc.getPage(i + 1)));
    const counts = new Map();
    for (const p of pages) {
      const [x0, y0, x1, y1] = p.view;
      const s = pageSize(x1 - x0, y1 - y0);
      const key = `${Math.round(s.width)}x${Math.round(s.height)}`;
      const entry = counts.get(key);
      if (entry) entry.count++;
      else counts.set(key, { count: 1, size: s });
    }
    let best = null;
    for (const entry of counts.values()) {
      if (!best || entry.count > best.count) best = entry;
    }
    return best && best.count > n / 2 ? best.size : pageSize();
  } catch {
    return pageSize();
  }
}

async function insertPage(spec, size) {
  const cfg = normalizeSpec(spec);
  const at = app().pagesCount;
  const pageId = newPageId();
  await transform(async (pl) => {
    const page = pl.insertPage(at, [size.width, size.height]);
    await renderPageContent(pl, page, cfg, pageId, { pageIndex: at });
  }, at + 1);
}

let modalBusy = false;

async function acquireModal() {
  if (modalBusy || document.querySelector('.lb-modal') || document.body.classList.contains('lb-busy')) return false;
  modalBusy = true;
  const ready = !state.busy || (await whenIdle(2000));
  if (!ready) modalBusy = false;
  return ready;
}

export async function addPage() {
  if (!(await acquireModal())) return;
  let spec = null;
  let size = null;
  try {
    const a = app();
    const preselect = exerciseForPage(a.pdfViewer.currentPageNumber - 1);
    size = await documentPageSize();
    spec = await askAddPage({ preselect, pageSize: size });
  } finally {
    modalBusy = false;
  }
  if (!spec?.blocks?.length) return;
  await insertPage(spec, size);
}

export async function editCurrentPage() {
  if (!(await acquireModal())) return;
  let beforeBytes;
  let newSpec = null;
  let n;
  let pageIndex;
  let info;
  try {
    const a = app();
    n = a.pdfViewer.currentPageNumber;
    pageIndex = n - 1;
    info = state.pageInfo[pageIndex];
    if (!info?.added) return;
    const ed = pageEditability(info);
    if (!ed.editable) {
      toast(ed.reason, 6000);
      return;
    }
    finishEditing(true);
    beforeBytes = await documentBytes(a.pdfDocument);
    let data;
    let size;
    {
      const probePl = await PDFDocument.load(beforeBytes, { updateMetadata: false });
      data = inspectPageData(probePl, pageIndex, info);
      const { width, height } = probePl.getPage(pageIndex).getSize();
      size = pageSize(width, height);
    }
    if (!data.editable) {
      toast(data.reason, 6000);
      return;
    }
    const { initial, oldValues, filledSlots } = data;
    newSpec = await askAddPage({
      preselect: initial.exercise,
      initial,
      pageNumber: n,
      pageSize: size,
      checkLoss: (candidate) => lossMessage(oldValues, filledSlots, candidate),
    });
  } finally {
    modalBusy = false;
  }
  if (!newSpec?.blocks?.length) return;

  const ok = await transform(async (pl) => {
    const oldPage = pl.getPage(pageIndex);
    const liveData = inspectPageData(pl, pageIndex, info);
    const oldSlotImages = extractSlotImages(pl, oldPage, liveData.slotMap);
    // The edited page keeps its own size.
    const { width, height } = oldPage.getSize();
    const size = pageSize(width, height);
    const newPage = pl.insertPage(pageIndex, [size.width, size.height]);
    copyLooseAnnotations(pl, oldPage, newPage);
    clearPageAssets(pl, oldPage, info);

    const pageId = info.id || newPageId();
    await renderPageContent(pl, newPage, newSpec, pageId, {
      pageIndex,
      oldValues: liveData.oldValues,
      oldSlotImages,
    });
    pl.removePage(pageIndex + 1);
    return true;
  }, n);

  if (ok) showEditUndoBar(n, beforeBytes);
}

export async function deleteCurrentPage() {
  if (!(await acquireModal())) return;
  let confirmed = false;
  let n;
  let info;
  try {
    n = app().pdfViewer.currentPageNumber;
    info = state.pageInfo[n - 1];
    if (!info?.added) return;
    confirmed = await askConfirm(`Delete page ${n}?`, 'This page and everything on it will be removed.', 'Delete page');
  } finally {
    modalBusy = false;
  }
  if (!confirmed) return;
  await transform(
    async (pl) => {
      clearPageAssets(pl, pl.getPage(n - 1), info);
      pl.removePage(n - 1);
    },
    Math.max(1, n - 1),
  );
}
