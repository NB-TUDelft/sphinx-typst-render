// SPDX-License-Identifier: AGPL-3.0-or-later
// Adding, editing (atomically in-place with 30 s Undo), and deleting added pages.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream, rgb } from 'pdf-lib';
import { askAddPage } from './add_page.js';
import { autosaveNow } from './autosave.js';
import { config } from './config.js';
import { askConfirm } from './dialogs.js';
import { documentBytes, dropPageField, exerciseForPage, finishEditing, markAdded, reopen, stampImage, transform, whenIdle } from './document.js';
import { cellKey, headerKey, layoutPage, MARGIN, maxHeadingLines, normalizeChoice, pageSize } from './layout.js';
import { lossMessage, pageEditability, readPageData } from './page_format.js';
import { app, GENERAL, state } from './state.js';
import { createFontResolver, drawRuns, fitSize, MIN_PT, PAD, wrapLines } from './text.js';
import { $, toast } from './util.js';

const UNDO_MS = 30000;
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

function extractSlotImages(pl, page, slotMap) {
  const out = new Map();
  if (!slotMap?.size) return out;
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return out;
  const stampsByNM = new Map();
  for (let i = 0; i < annots.size(); i++) {
    const d = pl.context.lookup(annots.get(i));
    if (!(d instanceof PDFDict)) continue;
    const nm = d.lookup(PDFName.of('NM'))?.decodeText?.();
    if (nm?.startsWith(config.slotPrefix)) stampsByNM.set(nm, d);
  }
  for (const [rc, slotName] of slotMap) {
    const meta = state.images[`slot:${slotName}`];
    if (!meta) continue;
    const stamp = stampsByNM.get(config.slotPrefix + slotName);
    const ap = stamp?.lookup(PDFName.of('AP'));
    const formObj = ap instanceof PDFDict ? ap.lookup(PDFName.of('N')) : null;
    const res = formObj instanceof PDFStream ? formObj.dict.lookup(PDFName.of('Resources')) : null;
    const xobjs = res instanceof PDFDict ? res.lookup(PDFName.of('XObject')) : null;
    const imRef = xobjs instanceof PDFDict ? xobjs.get(PDFName.of('Im0')) : null;
    const imStream = imRef ? pl.context.lookup(imRef) : null;
    if (!(imStream instanceof PDFStream)) continue;
    const w = imStream.dict.lookup(PDFName.of('Width'))?.asNumber?.() || meta.original_width || 100;
    const h = imStream.dict.lookup(PDFName.of('Height'))?.asNumber?.() || meta.original_height || 100;
    out.set(rc, { imRef, w, h, meta });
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

// The block headings a page draws ("Samples", "Notes:"), all in bold.
function blockLabels(cfg) {
  if (cfg.kind === 'image') return [cfg.image.label, cfg.image.notes ? cfg.image.notesLabel : ''];
  if (cfg.kind === 'text') return cfg.text.labels;
  return [...cfg.table.tables.map((t) => t.label), cfg.table.notesLabel];
}

async function prepareFonts(pl, cfg, title) {
  const resolver = createFontResolver(pl);
  const boldChain = resolver.chain('bold');
  const regChain = resolver.chain('regular');
  const serifChain = resolver.chain('serifBold');
  await Promise.all([boldChain.ensureFor(`${title} ${blockLabels(cfg).join(' ')}`), regChain.ensureFor('Added page')]);
  if (cfg.kind === 'table') {
    const headers = cfg.table.tables.flatMap((t) => t.headers).join(' ');
    const labels = cfg.table.tables.flatMap((t) => t.labels.flat()).join(' ');
    await Promise.all([serifChain.ensureFor(headers), regChain.ensureFor(labels)]);
  }
  return { boldChain, regChain, serifChain };
}

// One line of text cut to the width with an ellipsis when it is too long.
function fitOneLine(chain, text, size, availW) {
  const single = text.replaceAll('\n', ' ');
  if (chain.widthOfTextAtSize(single, size) <= availW) return single;
  const chars = [...single];
  while (chars.length > 1 && chain.widthOfTextAtSize(`${chars.join('')}…`, size) > availW) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

function drawTableBlock(pl, page, block, pageId, chains, oldValues, fields) {
  const border = rgb(0.533, 0.533, 0.533);
  const fillBg = rgb(247 / 255, 249 / 255, 251 / 255);
  const fillBorder = rgb(0.667, 0.667, 0.667);
  page.drawRectangle({ x: block.x, y: block.y, width: block.w, height: block.h, borderWidth: 0.4, borderColor: border });
  let cx = block.x;
  for (let c = 0; c < block.colWidths.length - 1; c++) {
    cx += block.colWidths[c];
    page.drawLine({ start: { x: cx, y: block.y }, end: { x: cx, y: block.y + block.h }, thickness: 0.4, color: border });
  }
  let ry = block.y + block.h;
  for (let r = 0; r < block.rowHeights.length - 1; r++) {
    ry -= block.rowHeights[r];
    page.drawLine({ start: { x: block.x, y: ry }, end: { x: block.x + block.w, y: ry }, thickness: 0.4, color: border });
  }
  const regFont = chains.regChain.primaryFont();
  for (const cell of block.cells) {
    if (cell.isLabel) {
      const chain = cell.isHeader ? chains.serifChain : chains.regChain;
      const clean = chain.sanitize(cell.text).replace(/\r\n?/g, '\n');
      const multi = !cell.isHeader && block.largeRows;
      const availW = cell.box.w - 2 * PAD;
      const size = fitSize(chain, clean, multi, cell.box.w, cell.box.h, 9, 0, multi ? 2 : 0) || MIN_PT;
      let lines;
      if (multi) {
        lines = wrapLines(clean, chain, size, availW).slice(0, 2);
      } else {
        lines = [fitOneLine(chain, clean, size, availW)];
      }
      const startY = multi && lines.length > 1 ? cell.y + cell.h - 4 - size * 0.85 : cell.y + (cell.h - size * 0.72) / 2;
      lines.forEach((ln, li) => {
        if (ln) drawRuns(page, chain, ln, { x: cell.box.x + (multi ? PAD : 0), y: startY - li * size * 1.2, size });
      });
    } else {
      const fname = cell.isHeader ? `added_tbl_${pageId}_t${block.id}_h_c${cell.colId}` : `added_tbl_${pageId}_t${block.id}_r${cell.rowId}_c${cell.colId}`;
      const lkey = cell.isHeader ? headerKey(block.id, cell.colId) : cellKey(block.id, cell.rowId, cell.colId);
      fields[lkey] = fname;
      const field = pl.getForm().createTextField(fname);
      if (block.largeRows && !cell.isHeader) field.enableMultiline();
      field.disableScrolling();
      field.addToPage(page, {
        x: cell.box.x,
        y: cell.box.y,
        width: cell.box.w,
        height: cell.box.h,
        font: regFont,
        borderWidth: 0.5,
        borderColor: fillBorder,
        backgroundColor: fillBg,
      });
      field.setFontSize(9);
      const prevVal = oldValues?.get(lkey);
      if (prevVal) field.setText(prevVal);
    }
  }
}

async function renderPageContent(pl, page, rawChoice, pageId, { pageIndex, oldValues = null, oldSlotImages = null }) {
  const cfg = normalizeChoice(rawChoice);
  const { width: W, height: H } = page.getSize();
  const kindTitle = `${{ image: 'Image', text: 'Text', table: 'Table' }[cfg.kind]} for: ${cfg.exercise}`;
  const chains = await prepareFonts(pl, cfg, kindTitle);
  const cleanTitle = chains.boldChain.sanitize(kindTitle);
  let headingLines = wrapLines(cleanTitle, chains.boldChain, 12, W - 2 * MARGIN);
  if (cfg.kind === 'table') {
    const maxHead = maxHeadingLines(cfg.table.tables, { width: W, height: H, margin: MARGIN, notesLabel: cfg.table.notesLabel });
    if (headingLines.length > maxHead) {
      headingLines = headingLines.slice(0, maxHead);
      headingLines[maxHead - 1] = `${[...headingLines[maxHead - 1]].slice(0, -1).join('')}…`;
    }
  }
  const layout = layoutPage(cfg, { width: W, height: H, headingLines: headingLines.length });

  headingLines.forEach((ln, i) => {
    if (ln) drawRuns(page, chains.boldChain, ln, { x: layout.heading.x, y: layout.heading.titleY - i * layout.heading.lineHeight, size: layout.heading.titleSize });
  });
  drawRuns(page, chains.regChain, layout.heading.subtitle, { x: layout.heading.x, y: layout.heading.subY, size: layout.heading.subSize, color: rgb(0.45, 0.45, 0.45) });

  const regFont = chains.regChain.primaryFont();
  const fields = {};
  const slots = cfg.kind === 'image' ? {} : null;
  for (const b of layout.blocks) {
    if (b.kind === 'image-grid') {
      for (const s of b.slots) {
        page.drawRectangle({ x: s.x, y: s.y, width: s.w, height: s.h, borderWidth: 0.5, borderColor: rgb(0.667, 0.667, 0.667), color: rgb(247 / 255, 249 / 255, 251 / 255) });
        const slot = { name: `${pageId}_r${s.row + 1}c${s.col + 1}`, pageId, rect: [s.x, s.y, s.x + s.w, s.y + s.h], exercise: cfg.exercise };
        state.slots.push(slot);
        slots[`r${s.row}:c${s.col}`] = slot.name;
        const oldImg = oldSlotImages?.get(`${s.row},${s.col}`);
        if (oldImg) await stampImage(pl, page, slot, oldImg, pageIndex);
      }
    } else if (b.kind === 'label') {
      const text = fitOneLine(chains.boldChain, chains.boldChain.sanitize(b.text), b.size, b.w);
      drawRuns(page, chains.boldChain, text, { x: b.x, y: b.y, size: b.size });
    } else if (b.kind === 'text') {
      let fname;
      let lkey;
      if (cfg.kind === 'text') {
        fname = cfg.text.count === 1 ? `added_text_${pageId}` : `added_text_${pageId}_${b.index}`;
        lkey = `text:${b.index}`;
      } else if (cfg.kind === 'image') {
        fname = `added_notes_${pageId}`;
        lkey = 'notes';
      } else {
        fname = `added_tbl_notes_${pageId}`;
        lkey = 'notes';
      }
      fields[lkey] = fname;
      const field = pl.getForm().createTextField(fname);
      field.enableMultiline();
      field.addToPage(page, { x: b.x, y: b.y, width: b.w, height: b.h, font: regFont, borderWidth: 0.5, borderColor: rgb(0.6, 0.6, 0.6), backgroundColor: rgb(0.97, 0.98, 0.98) });
      field.setFontSize(cfg.kind === 'image' ? 9 : 10);
      const prevVal = oldValues?.get(lkey);
      if (prevVal) field.setText(prevVal);
    } else if (b.kind === 'table') {
      drawTableBlock(pl, page, b, pageId, chains, oldValues, fields);
    }
  }
  markAdded(page, cfg.kind, cfg.exercise, pageId, { ...cfg, fields, ...(slots ? { slots } : {}) });
}

// The size of the document's first page, as pdf.js has it (A4 if unknown).
async function documentPageSize() {
  try {
    const [x0, y0, x1, y1] = (await app().pdfDocument.getPage(1)).view;
    return pageSize(x1 - x0, y1 - y0);
  } catch {
    return pageSize();
  }
}

async function insertPage(choice, size) {
  const cfg = normalizeChoice(choice);
  const at = app().pagesCount;
  const pageId = newPageId();
  await transform(async (pl) => {
    const page = pl.insertPage(at, [size.width, size.height]);
    await renderPageContent(pl, page, cfg, pageId, { pageIndex: at });
  }, at + 1);
}

let modalBusy = false;

export async function addPage() {
  if (state.busy || modalBusy || document.querySelector('.lb-modal')) return;
  modalBusy = true;
  let choice = null;
  let size = null;
  try {
    const a = app();
    const preselect = exerciseForPage(a.pdfViewer.currentPageNumber - 1);
    size = await documentPageSize();
    choice = await askAddPage({ preselect, pageSize: size });
  } finally {
    modalBusy = false;
  }
  if (!choice) return;
  await insertPage(choice, size);
}

export async function editCurrentPage() {
  if (state.busy || modalBusy || document.querySelector('.lb-modal')) return;
  const a = app();
  const n = a.pdfViewer.currentPageNumber;
  const pageIndex = n - 1;
  const info = state.pageInfo[pageIndex];
  if (!info?.added) return;
  const ed = pageEditability(info);
  if (!ed.editable) {
    toast(ed.reason, 6000);
    return;
  }

  modalBusy = true;
  let beforeBytes;
  let newChoice = null;
  try {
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
    newChoice = await askAddPage({
      preselect: initial.exercise,
      initial,
      pageNumber: n,
      pageSize: size,
      checkLoss: (candidate) => lossMessage(oldValues, filledSlots, candidate),
    });
  } finally {
    modalBusy = false;
  }
  if (!newChoice) return;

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
    await renderPageContent(pl, newPage, newChoice, pageId, {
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
  if (state.busy || modalBusy || document.querySelector('.lb-modal')) return;
  const n = app().pdfViewer.currentPageNumber;
  const info = state.pageInfo[n - 1];
  if (!info?.added) return;
  modalBusy = true;
  let confirmed = false;
  try {
    confirmed = await askConfirm(`Delete page ${n}?`, 'This page and everything on it will be removed.', 'Delete page');
  } finally {
    modalBusy = false;
  }
  if (!confirmed) return;
  await transform(
    async (pl) => {
      // drop metadata of an image page's notes field and any slots on this page
      clearPageAssets(pl, pl.getPage(n - 1), info);
      pl.removePage(n - 1);
    },
    Math.max(1, n - 1),
  );
}
