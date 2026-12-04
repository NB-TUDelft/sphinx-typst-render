// SPDX-License-Identifier: AGPL-3.0-or-later
// Adding, editing (atomically in-place with 30 s Undo), and deleting added pages.
import { degrees, drawImage as opDrawImage, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFStream, PDFString, popGraphicsState, pushGraphicsState, rgb } from 'pdf-lib';
import { askAddPage } from './add_page.js';
import { autosaveNow } from './autosave.js';
import { config } from './config.js';
import { askConfirm } from './dialogs.js';
import { documentBytes, dropPageField, exerciseForPage, markAdded, reopen, transform } from './document.js';
import { contain } from './images.js';
import { A4, BLOCK_GAP, layoutPage, MARGIN, MIN_TEXT_H, normalizeChoice, tableHeight } from './layout.js';
import { app, GENERAL, state } from './state.js';
import { createFontResolver, drawRuns, fitSize, MIN_PT, wrapLines } from './text.js';
import { $, toast } from './util.js';

const UNDO_MS = 30000;
let activeUndoCleanup = null;

export function dismissEditUndo() {
  activeUndoCleanup?.();
  activeUndoCleanup = null;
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
        dismissEditUndo();
        if (state.busy) return;
        state.busy = true;
        document.body.classList.add('lb-busy');
        try {
          state.opCount++;
          await reopen(beforeBytes);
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
    { id: 'lbEditUndo', class: 'lb-restore lb-undo', role: 'status' },
    $('div', { class: 'lb-restore-text' }, $('strong', {}, `Page ${pageNumber} updated`), $('span', {}, 'Undo within 30 seconds to restore the previous page.')),
    undoBtn,
    closeBtn,
  );
  const onEdit = (e) => {
    if (e.target?.closest?.('.annotationLayer')) dismissEditUndo();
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

function logicalKeyForField(name) {
  let m = /^added_tbl_[^_]+_t(\d+)_r(\d+)_c(\d+)$/.exec(name);
  if (m) return `tbl:${m[1]}:r${m[2]}:c${m[3]}`;
  m = /^added_tbl_[^_]+_t(\d+)_h_c(\d+)$/.exec(name);
  if (m) return `tbl:${m[1]}:h:c${m[2]}`;
  if (/^added_(?:tbl_)?notes_/.test(name)) return 'notes';
  m = /^added_text_[^_]+_(\d+)$/.exec(name);
  if (m) return `text:${m[1]}`;
  if (name.startsWith('added_text_')) return 'text:0';
  return `other:${name}`;
}

function inspectPageData(pl, pageIndex, info) {
  const page = pl.getPage(pageIndex);
  const annotRefs = pageAnnotRefSet(page);
  const oldValues = new Map();
  let legacyTextCount = 0;
  let hasNotes = false;
  for (const f of pl.getForm().getFields()) {
    if (!fieldBelongsToPage(pl, f, page, annotRefs)) continue;
    const name = f.getName();
    const key = logicalKeyForField(name);
    const val = f.acroField.getValue()?.decodeText?.() || '';
    oldValues.set(key, val);
    if (key === 'notes') hasNotes = true;
    if (key.startsWith('text:')) legacyTextCount++;
  }

  const pageSlots = info.id ? state.slots.filter((s) => s.pageId === info.id) : [];
  const filledSlots = new Map();
  let maxRow = 0;
  let maxCol = 0;
  for (const s of pageSlots) {
    const m = /_r(\d+)c(\d+)$/.exec(s.name);
    if (!m) continue;
    const r = Number(m[1]) - 1;
    const c = Number(m[2]) - 1;
    maxRow = Math.max(maxRow, r + 1);
    maxCol = Math.max(maxCol, c + 1);
    const meta = state.images[`slot:${s.name}`];
    if (meta) filledSlots.set(`${r},${c}`, { slot: s, meta });
  }

  let initial;
  if (info.layout) {
    initial = normalizeChoice({ ...info.layout, exercise: info.exercise || info.layout.exercise || GENERAL });
  } else if (info.kind === 'image') {
    initial = normalizeChoice({
      kind: 'image',
      exercise: info.exercise || GENERAL,
      image: { cols: Math.max(1, maxCol), rows: Math.max(1, maxRow), notes: hasNotes },
    });
  } else {
    initial = normalizeChoice({
      kind: 'text',
      exercise: info.exercise || GENERAL,
      text: { count: Math.max(1, Math.min(3, legacyTextCount || 1)) },
    });
  }

  return { initial, oldValues, filledSlots };
}

function keptKeysForChoice(choice) {
  const keys = new Set();
  if (choice.kind === 'text') {
    for (let i = 0; i < choice.text.count; i++) keys.add(`text:${i}`);
  } else if (choice.kind === 'image') {
    if (choice.image.notes) keys.add('notes');
  } else if (choice.kind === 'table') {
    keys.add('notes');
    choice.table.tables.forEach((t, ti) => {
      for (let c = 0; c < t.cols; c++) {
        if (!t.headers[c].trim()) keys.add(`tbl:${ti}:h:c${c}`);
        for (let r = 0; r < t.rows; r++) {
          if (!t.labels[r][c].trim()) keys.add(`tbl:${ti}:r${r}:c${c}`);
        }
      }
    });
  }
  return keys;
}

function lossMessage(oldValues, filledSlots, newChoice) {
  const kept = keptKeysForChoice(newChoice);
  let lostTexts = 0;
  for (const [key, val] of oldValues) {
    if (val.trim() && !kept.has(key)) lostTexts++;
  }
  let lostImages = 0;
  for (const rc of filledSlots.keys()) {
    if (newChoice.kind !== 'image') {
      lostImages++;
    } else {
      const [r, c] = rc.split(',').map(Number);
      if (r >= newChoice.image.rows || c >= newChoice.image.cols) lostImages++;
    }
  }
  if (!lostTexts && !lostImages) return null;
  const parts = [];
  if (lostTexts) parts.push(`${lostTexts} filled text ${lostTexts === 1 ? 'field' : 'fields'}`);
  if (lostImages) parts.push(`${lostImages} placed ${lostImages === 1 ? 'image' : 'images'}`);
  return `This change drops or overwrites ${parts.join(' and ')} on this page. Continue?`;
}

function extractSlotImages(pl, page, info) {
  const out = new Map();
  if (!info.id) return out;
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return out;
  const stampsByNM = new Map();
  for (let i = 0; i < annots.size(); i++) {
    const d = pl.context.lookup(annots.get(i));
    if (!(d instanceof PDFDict)) continue;
    const nm = d.lookup(PDFName.of('NM'))?.decodeText?.();
    if (nm?.startsWith(config.slotPrefix)) stampsByNM.set(nm, d);
  }
  for (const s of state.slots) {
    if (s.pageId !== info.id) continue;
    const m = /_r(\d+)c(\d+)$/.exec(s.name);
    const meta = state.images[`slot:${s.name}`];
    if (!m || !meta) continue;
    const stamp = stampsByNM.get(config.slotPrefix + s.name);
    const ap = stamp?.lookup(PDFName.of('AP'));
    const formObj = ap instanceof PDFDict ? ap.lookup(PDFName.of('N')) : null;
    const res = formObj instanceof PDFStream ? formObj.dict.lookup(PDFName.of('Resources')) : null;
    const xobjs = res instanceof PDFDict ? res.lookup(PDFName.of('XObject')) : null;
    const imRef = xobjs instanceof PDFDict ? xobjs.get(PDFName.of('Im0')) : null;
    const imStream = imRef ? pl.context.lookup(imRef) : null;
    if (!(imStream instanceof PDFStream)) continue;
    const w = imStream.dict.lookup(PDFName.of('Width'))?.asNumber?.() || meta.original_width || 100;
    const h = imStream.dict.lookup(PDFName.of('Height'))?.asNumber?.() || meta.original_height || 100;
    out.set(`${Number(m[1]) - 1},${Number(m[2]) - 1}`, { imRef, w, h, meta });
  }
  return out;
}

function restampExistingImage(pl, page, slot, imgInfo, pageIndex) {
  const [x1, y1, x2, y2] = slot.rect;
  const inset = 2;
  const fit = contain(imgInfo.w, imgInfo.h, x2 - x1 - 2 * inset, y2 - y1 - 2 * inset);
  const x = x1 + (x2 - x1 - fit.w) / 2;
  const y = y1 + (y2 - y1 - fit.h) / 2;
  const ctx = pl.context;
  const ops = [pushGraphicsState(), ...opDrawImage('Im0', { x: 0, y: 0, width: fit.w, height: fit.h, rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) }), popGraphicsState()];
  const ap = ctx.register(
    ctx.formXObject(ops, {
      BBox: [0, 0, fit.w, fit.h],
      Resources: { XObject: { Im0: imgInfo.imRef } },
    }),
  );
  const annot = ctx.register(
    ctx.obj({
      Type: 'Annot',
      Subtype: 'Stamp',
      Rect: [x, y, x + fit.w, y + fit.h],
      F: 4 | 128,
      NM: PDFString.of(config.slotPrefix + slot.name),
      Contents: PDFHexString.fromText(`Image for: ${slot.exercise}`),
      AP: { N: ap },
    }),
  );
  page.node.addAnnot(annot);
  state.images[`slot:${slot.name}`] = { ...imgInfo.meta, kind: 'slot', slot: slot.name, exercise: slot.exercise, page: pageIndex + 1 };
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

async function prepareFonts(pl, cfg, title) {
  const resolver = createFontResolver(pl);
  const boldChain = resolver.chain('bold');
  const regChain = resolver.chain('regular');
  const serifChain = resolver.chain('serifBold');
  await Promise.all([boldChain.ensureFor(`${title} Notes:`), regChain.ensureFor('Added page')]);
  if (cfg.kind === 'table') {
    const headers = cfg.table.tables.flatMap((t) => t.headers).join(' ');
    const labels = cfg.table.tables.flatMap((t) => t.labels.flat()).join(' ');
    await Promise.all([serifChain.ensureFor(headers), regChain.ensureFor(labels)]);
  }
  return { boldChain, regChain, serifChain };
}

function drawTableBlock(pl, page, block, pageId, chains, oldValues) {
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
      const maxLines = !cell.isHeader && block.largeRows ? 2 : 1;
      const size = fitSize(chain, clean, maxLines > 1, cell.box.w, cell.box.h, 9) || MIN_PT;
      const lines = (maxLines > 1 ? wrapLines(clean, chain, size, cell.box.w) : [clean.replaceAll('\n', ' ')]).slice(0, maxLines);
      const startY = maxLines > 1 && lines.length > 1 ? cell.y + cell.h - 4 - size * 0.85 : cell.y + (cell.h - size * 0.72) / 2;
      lines.forEach((ln, li) => {
        if (ln) drawRuns(page, chain, ln, { x: cell.box.x, y: startY - li * size * 1.2, size });
      });
    } else {
      const fname = cell.isHeader ? `added_tbl_${pageId}_t${block.index}_h_c${cell.c}` : `added_tbl_${pageId}_t${block.index}_r${cell.bodyRow}_c${cell.c}`;
      const lkey = cell.isHeader ? `tbl:${block.index}:h:c${cell.c}` : `tbl:${block.index}:r${cell.bodyRow}:c${cell.c}`;
      const field = pl.getForm().createTextField(fname);
      field.enableMultiline();
      if (block.largeRows && !cell.isHeader) field.disableScrolling();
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
    const tablesH = cfg.table.tables.reduce((sum, t) => sum + tableHeight(t), 0);
    const maxHead = Math.max(1, Math.floor((H - 2 * MARGIN - 26 - tablesH - cfg.table.tables.length * BLOCK_GAP - MIN_TEXT_H) / 15));
    if (headingLines.length > maxHead) {
      headingLines = headingLines.slice(0, maxHead);
      headingLines[maxHead - 1] = `${headingLines[maxHead - 1].slice(0, -1)}…`;
    }
  }
  const layout = layoutPage(cfg, { width: W, height: H, headingLines: headingLines.length });

  headingLines.forEach((ln, i) => {
    if (ln) drawRuns(page, chains.boldChain, ln, { x: layout.heading.x, y: layout.heading.titleY - i * layout.heading.lineHeight, size: layout.heading.titleSize });
  });
  drawRuns(page, chains.regChain, layout.heading.subtitle, { x: layout.heading.x, y: layout.heading.subY, size: layout.heading.subSize, color: rgb(0.45, 0.45, 0.45) });

  const regFont = chains.regChain.primaryFont();
  for (const b of layout.blocks) {
    if (b.kind === 'image-grid') {
      for (const s of b.slots) {
        page.drawRectangle({ x: s.x, y: s.y, width: s.w, height: s.h, borderWidth: 0.5, borderColor: rgb(0.667, 0.667, 0.667), color: rgb(247 / 255, 249 / 255, 251 / 255) });
        const slot = { name: `${pageId}_r${s.row + 1}c${s.col + 1}`, pageId, rect: [s.x, s.y, s.x + s.w, s.y + s.h], exercise: cfg.exercise };
        state.slots.push(slot);
        const oldImg = oldSlotImages?.get(`${s.row},${s.col}`);
        if (oldImg) restampExistingImage(pl, page, slot, oldImg, pageIndex);
      }
    } else if (b.kind === 'label') {
      drawRuns(page, chains.boldChain, b.text, { x: b.x, y: b.y, size: b.size });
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
      const field = pl.getForm().createTextField(fname);
      field.enableMultiline();
      field.addToPage(page, { x: b.x, y: b.y, width: b.w, height: b.h, font: regFont, borderWidth: 0.5, borderColor: rgb(0.6, 0.6, 0.6), backgroundColor: rgb(0.97, 0.98, 0.98) });
      field.setFontSize(cfg.kind === 'image' ? 9 : 10);
      const prevVal = oldValues?.get(lkey);
      if (prevVal) field.setText(prevVal);
    } else if (b.kind === 'table') {
      drawTableBlock(pl, page, b, pageId, chains, oldValues);
    }
  }
  markAdded(page, cfg.kind, cfg.exercise, pageId, cfg);
}

export async function insertPage(choice) {
  const cfg = normalizeChoice(choice);
  const at = app().pagesCount;
  const pageId = newPageId();
  await transform(async (pl) => {
    const page = pl.insertPage(at, [A4.width, A4.height]);
    await renderPageContent(pl, page, cfg, pageId, { pageIndex: at });
  }, at + 1);
}

export async function addPage() {
  const a = app();
  const preselect = exerciseForPage(a.pdfViewer.currentPageNumber - 1);
  const choice = await askAddPage({ preselect });
  if (!choice) return;
  await insertPage(choice);
}

export async function editCurrentPage() {
  const a = app();
  const n = a.pdfViewer.currentPageNumber;
  const pageIndex = n - 1;
  const info = state.pageInfo[pageIndex];
  if (!info?.added) return;

  const active = document.activeElement;
  if (active?.closest?.('.annotationLayer')) active.blur?.();
  a.pdfViewer._layerProperties?.annotationEditorUIManager?.endCurrentEditing?.();

  const beforeBytes = await documentBytes(a.pdfDocument);
  const probePl = await PDFDocument.load(beforeBytes, { updateMetadata: false });
  const { initial, oldValues, filledSlots } = inspectPageData(probePl, pageIndex, info);

  const newChoice = await askAddPage({
    preselect: initial.exercise,
    initial,
    pageNumber: n,
    checkLoss: (candidate) => lossMessage(oldValues, filledSlots, candidate),
  });
  if (!newChoice) return;

  const ok = await transform(async (pl) => {
    const oldPage = pl.getPage(pageIndex);
    const annotRefs = pageAnnotRefSet(oldPage);
    const liveData = inspectPageData(pl, pageIndex, info);
    const oldSlotImages = extractSlotImages(pl, oldPage, info);
    const newPage = pl.insertPage(pageIndex, [A4.width, A4.height]);
    copyLooseAnnotations(pl, oldPage, newPage);

    const widgetIds = new Set();
    for (const f of pl.getForm().getFields()) {
      if (fieldBelongsToPage(pl, f, oldPage, annotRefs)) {
        widgetIds.add(f.getName());
        dropPageField(pl, f);
      }
    }
    for (const id of widgetIds) delete state.images[`page:${id}`];
    if (info.id) {
      for (const s of state.slots.filter((slot) => slot.pageId === info.id)) delete state.images[`slot:${s.name}`];
      state.slots = state.slots.filter((s) => s.pageId !== info.id);
    }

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
  const n = app().pdfViewer.currentPageNumber;
  const info = state.pageInfo[n - 1];
  if (!info?.added) return;
  if (!(await askConfirm(`Delete page ${n}?`, 'This page and everything on it will be removed.', 'Delete page'))) return;
  await transform(
    async (pl) => {
      // drop metadata of an image page's notes field on this page
      const page = pl.getPage(n - 1);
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
        // image boxes on this page, and their images
        for (const s of state.slots.filter((slot) => slot.pageId === info.id)) delete state.images[`slot:${s.name}`];
        state.slots = state.slots.filter((s) => s.pageId !== info.id);
      }
      pl.removePage(n - 1);
    },
    Math.max(1, n - 1),
  );
}
