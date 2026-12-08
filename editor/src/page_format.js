// SPDX-License-Identifier: AGPL-3.0-or-later
// Versioned page-layout codec and readers:
//   v0: pre-1.1.4 pages (no LogbookPageLayout)
//   v1: 1.1.4 flexible composer ({ blocks: [...] }, 1-based field names)
//   v2: 1.1.5 / 1.1.6 single-kind picker ({ v: 2, kind, [kind], fields, slots })
//   v3: flexible block composer with stable IDs and explicit fields/slots maps
//   v4: adds optional heightFrac on image blocks (omitted when Auto)
import { cellKey, cleanLabel, defaultImageBlock, defaultTableBlock, defaultTextBlock, headerKey, nextBlockId, normalizeSpec, slotKey, textKey } from './layout.js';

export const CURRENT_LAYOUT_VERSION = 4;

const V0_NOTES_LABEL = 'Notes';
const VALID_BLOCK_TYPES = new Set(['text', 'image', 'table']);
const VALID_V2_KINDS = new Set(['text', 'image', 'table']);

// Returns { editable, reason } for any pageInfo entry.
export function pageEditability(info) {
  if (!info?.added) return { editable: false, reason: 'Only added pages can be edited.' };
  const lay = info.layout;
  if (!lay) return { editable: true, reason: null };
  if (typeof lay.v === 'number' && lay.v > CURRENT_LAYOUT_VERSION) {
    return { editable: false, reason: 'This page was created by a newer version of the editor and cannot be edited here.' };
  }
  if ((lay.v === 3 || lay.v === CURRENT_LAYOUT_VERSION) && Array.isArray(lay.blocks) && lay.blocks.length > 0 && lay.blocks.every((b) => b && VALID_BLOCK_TYPES.has(b.type))) {
    return { editable: true, reason: null };
  }
  if (lay.v === 2 && VALID_V2_KINDS.has(lay.kind)) {
    return { editable: true, reason: null };
  }
  if (!lay.v && Array.isArray(lay.blocks) && lay.blocks.length > 0 && lay.blocks.every((b) => b && VALID_BLOCK_TYPES.has(b.type))) {
    return { editable: true, reason: null };
  }
  return { editable: false, reason: 'This page layout format is not supported for editing.' };
}

function buildFilledSlots(slotMap, imagesMap) {
  const filledSlots = new Map();
  for (const [skey, slotName] of slotMap) {
    const meta = imagesMap?.[`slot:${slotName}`];
    if (meta) filledSlots.set(skey, { slotName, meta });
  }
  return filledSlots;
}

function copyIfPresent(oldValues, fieldValues, logicalKey, fieldName) {
  if (typeof fieldName === 'string' && fieldValues.has(fieldName)) oldValues.set(logicalKey, fieldValues.get(fieldName));
}

// v3 / v4: direct lookup from LogbookPageLayout.fields and LogbookPageLayout.slots (zero regex).
// v3 image blocks omit heightFrac and normalize cleanly to Auto.
function readV3OrV4(info, fieldValues, imagesMap, generalExercise) {
  const lay = info.layout;
  const initial = normalizeSpec({ exercise: info.exercise || lay.exercise || generalExercise, subtitle: lay.subtitle || '', blocks: lay.blocks });
  const oldValues = new Map();
  for (const [key, fname] of Object.entries(lay.fields || {})) {
    copyIfPresent(oldValues, fieldValues, key, fname);
  }
  const slotMap = new Map();
  for (const [skey, slotName] of Object.entries(lay.slots || {})) {
    if (typeof slotName === 'string') slotMap.set(skey, slotName);
  }
  return { editable: true, version: lay.v, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

function readV2Image(lay, fields, fieldValues, oldValues, slotMap) {
  const img = lay.image || {};
  const cols = Math.max(1, Number(img.cols) || 1);
  const rows = Math.max(1, Number(img.rows) || 1);
  const blocks = [defaultImageBlock({ id: '0', label: img.label || '', cols, rows })];
  for (const [rcKey, slotName] of Object.entries(lay.slots || {})) {
    const m = /^r(\d+):c(\d+)$/.exec(rcKey);
    if (m && typeof slotName === 'string') slotMap.set(slotKey('0', Number(m[1]), Number(m[2])), slotName);
  }
  if (img.notes !== false) {
    const notesLabel = typeof img.notesLabel === 'string' ? img.notesLabel : 'Notes:';
    blocks.push(defaultTextBlock({ id: '1', label: notesLabel, size: 'sm' }));
    copyIfPresent(oldValues, fieldValues, textKey('1'), fields.notes);
  }
  return blocks;
}

function readV2Text(lay, fields, fieldValues, oldValues) {
  const txt = lay.text || {};
  const count = Math.max(1, Number(txt.count) || 1);
  const labels = Array.isArray(txt.labels) ? txt.labels : [];
  const blocks = [];
  for (let i = 0; i < count; i++) {
    const id = String(i);
    blocks.push(defaultTextBlock({ id, label: labels[i] || '', size: 'md' }));
    copyIfPresent(oldValues, fieldValues, textKey(id), fields[`text:${i}`]);
  }
  return blocks;
}

function copyV2TableFields(block, fields, fieldValues, oldValues) {
  for (let c = 0; c < block.cols; c++) {
    const hk = headerKey(block.id, block.colIds[c]);
    copyIfPresent(oldValues, fieldValues, hk, fields[hk]);
    for (let r = 0; r < block.rows; r++) {
      const ck = cellKey(block.id, block.rowIds[r], block.colIds[c]);
      copyIfPresent(oldValues, fieldValues, ck, fields[ck]);
    }
  }
}

function readV2Table(lay, fields, fieldValues, oldValues) {
  const tbl = lay.table || {};
  const tables = Array.isArray(tbl.tables) && tbl.tables.length ? tbl.tables : [{}];
  const blocks = tables.map((t, idx) => {
    const block = defaultTableBlock({
      id: t.id ? String(t.id) : String(idx),
      label: t.label || '',
      cols: t.cols,
      rows: t.rows,
      colIds: t.colIds,
      rowIds: t.rowIds,
      largeRows: t.largeRows,
      numbered: false,
      headers: t.headers,
      labels: t.labels,
    });
    copyV2TableFields(block, fields, fieldValues, oldValues);
    return block;
  });
  const notesId = nextBlockId(blocks);
  const notesLabel = typeof tbl.notesLabel === 'string' ? tbl.notesLabel : 'Notes:';
  blocks.push(defaultTextBlock({ id: notesId, label: notesLabel, size: 'sm' }));
  copyIfPresent(oldValues, fieldValues, textKey(notesId), fields.notes);
  return blocks;
}

// v2: 1.1.5 / 1.1.6 single-kind picker ({ v: 2, kind, [kind], fields, slots }).
function readV2(info, fieldValues, imagesMap, generalExercise) {
  const lay = info.layout;
  const exercise = info.exercise || lay.exercise || generalExercise;
  const fields = lay.fields || {};
  const oldValues = new Map();
  const slotMap = new Map();
  let blocks;
  if (lay.kind === 'image') blocks = readV2Image(lay, fields, fieldValues, oldValues, slotMap);
  else if (lay.kind === 'text') blocks = readV2Text(lay, fields, fieldValues, oldValues);
  else blocks = readV2Table(lay, fields, fieldValues, oldValues);
  const initial = normalizeSpec({ exercise, blocks });
  return { editable: true, version: 2, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

function readV1TableBlock(b, blockId, tNum, pid, fieldValues, oldValues) {
  const cols = Math.max(1, Number(b.cols) || 3);
  const rows = Math.max(1, Number(b.rows) || 1);
  const colIds = Array.from({ length: cols }, (_, c) => String(c));
  const rowIds = Array.from({ length: rows }, (_, r) => String(r));
  const block = defaultTableBlock({
    id: blockId,
    label: cleanLabel(b.label, ''),
    cols,
    rows,
    colIds,
    rowIds,
    largeRows: Boolean(b.largeRows),
    numbered: Boolean(b.numbered),
    headers: b.headers,
    rowLabels: b.rowLabels,
  });
  for (let c = 0; c < block.cols; c++) {
    copyIfPresent(oldValues, fieldValues, headerKey(blockId, colIds[c]), `added_tbl_${pid}_t${tNum}_h_c${c + 1}`);
    for (let r = 0; r < block.rows; r++) {
      copyIfPresent(oldValues, fieldValues, cellKey(blockId, rowIds[r], colIds[c]), `added_tbl_${pid}_t${tNum}_r${r + 1}c${c + 1}`);
    }
  }
  return block;
}

function readV1ImageBlock(b, blockId, blockIdx, singleImage, pid, pageSlots, slotMap) {
  const block = defaultImageBlock({ id: blockId, label: cleanLabel(b.label, ''), cols: b.cols, rows: b.rows });
  const prefix = singleImage ? pid : `${pid}_b${blockIdx + 1}`;
  for (const s of pageSlots) {
    if (prefix && !s.name.startsWith(`${prefix}_r`)) continue;
    const m = /_r(\d+)c(\d+)$/.exec(s.name);
    if (m) slotMap.set(slotKey(blockId, Number(m[1]) - 1, Number(m[2]) - 1), s.name);
  }
  for (let r = 0; r < block.rows; r++) {
    for (let c = 0; c < block.cols; c++) {
      const sk = slotKey(blockId, r, c);
      if (!slotMap.has(sk) && prefix) slotMap.set(sk, `${prefix}_r${r + 1}c${c + 1}`);
    }
  }
  return block;
}

// v1: 1.1.4 flexible composer ({ blocks: [...] }). Preserves every block type,
// including mixed pages, numbered tables, 1-column tables, and S/M/L text blocks.
function readV1(info, fieldValues, pageSlots, imagesMap, generalExercise) {
  const rawBlocks = info.layout.blocks;
  const pid = info.id || '';
  const exercise = info.exercise || generalExercise;
  const singleText = rawBlocks.filter((b) => b.type === 'text').length === 1;
  const singleImage = rawBlocks.filter((b) => b.type === 'image').length === 1;
  const oldValues = new Map();
  const slotMap = new Map();
  let tableSeq = 0;

  const blocks = rawBlocks.map((b, blockIdx) => {
    const blockId = String(blockIdx);
    if (b.type === 'table') {
      tableSeq++;
      return readV1TableBlock(b, blockId, b.table || tableSeq, pid, fieldValues, oldValues);
    }
    if (b.type === 'image') {
      return readV1ImageBlock(b, blockId, blockIdx, singleImage, pid, pageSlots, slotMap);
    }
    const fname = singleText ? `added_text_${pid}` : `added_text_${pid}_b${blockIdx + 1}`;
    copyIfPresent(oldValues, fieldValues, textKey(blockId), fname);
    return defaultTextBlock({ id: blockId, label: cleanLabel(b.label, ''), size: b.size });
  });

  const initial = normalizeSpec({ exercise, blocks });
  return { editable: true, version: 1, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

function readV0Image(fieldValues, pageSlots, oldValues, slotMap) {
  let maxRow = 1;
  let maxCol = 1;
  for (const s of pageSlots) {
    const m = /_r(\d+)c(\d+)$/.exec(s.name);
    if (!m) continue;
    const r = Number(m[1]) - 1;
    const c = Number(m[2]) - 1;
    maxRow = Math.max(maxRow, r + 1);
    maxCol = Math.max(maxCol, c + 1);
    slotMap.set(slotKey('0', r, c), s.name);
  }
  const blocks = [defaultImageBlock({ id: '0', cols: maxCol, rows: maxRow })];
  for (const [fname, val] of fieldValues) {
    if (/^added_(?:tbl_)?notes_/.test(fname) || fname.startsWith('added_text_')) {
      blocks.push(defaultTextBlock({ id: '1', label: V0_NOTES_LABEL, size: 'sm' }));
      oldValues.set(textKey('1'), val);
      break;
    }
  }
  return blocks;
}

function readV0Text(fieldValues, oldValues) {
  const entries = [...fieldValues.entries()].filter(([fname]) => fname.startsWith('added_text_') || /^added_(?:tbl_)?notes_/.test(fname));
  const count = Math.max(1, entries.length);
  const blocks = [];
  for (let i = 0; i < count; i++) {
    const id = String(i);
    blocks.push(defaultTextBlock({ id, size: 'md' }));
    if (entries[i]) oldValues.set(textKey(id), entries[i][1]);
  }
  return blocks;
}

// v0: pre-1.1.4 pages with no LogbookPageLayout metadata.
function readV0(info, fieldValues, pageSlots, imagesMap, generalExercise) {
  const exercise = info.exercise || generalExercise;
  const oldValues = new Map();
  const slotMap = new Map();
  const blocks = info.kind === 'image' ? readV0Image(fieldValues, pageSlots, oldValues, slotMap) : readV0Text(fieldValues, oldValues);
  const initial = normalizeSpec({ exercise, blocks });
  return { editable: true, version: 0, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

// Reads an added page's structure and existing field/image values using the versioned codec.
export function readPageData(info, fieldValuesByName, pageSlots, imagesMap, generalExercise = 'General / other') {
  const ed = pageEditability(info);
  if (!ed.editable) return ed;
  if (info.layout?.v === 3 || info.layout?.v === CURRENT_LAYOUT_VERSION) return readV3OrV4(info, fieldValuesByName, imagesMap, generalExercise);
  if (info.layout?.v === 2) return readV2(info, fieldValuesByName, imagesMap, generalExercise);
  if (Array.isArray(info.layout?.blocks)) return readV1(info, fieldValuesByName, pageSlots, imagesMap, generalExercise);
  return readV0(info, fieldValuesByName, pageSlots, imagesMap, generalExercise);
}

function addImageKeptSlots(b, slotKeys) {
  for (let r = 0; r < b.rows; r++) {
    for (let c = 0; c < b.cols; c++) slotKeys.add(slotKey(b.id, r, c));
  }
}

function addTableKeptKeys(b, fieldKeys) {
  for (let c = 0; c < b.cols; c++) {
    if (!b.headers[c].trim()) fieldKeys.add(headerKey(b.id, b.colIds[c]));
    for (let r = 0; r < b.rows; r++) {
      if (!b.labels[r][c].trim()) fieldKeys.add(cellKey(b.id, b.rowIds[r], b.colIds[c]));
    }
  }
}

export function keptKeysForSpec(rawSpec) {
  const spec = normalizeSpec(rawSpec);
  const fieldKeys = new Set();
  const slotKeys = new Set();
  for (const b of spec.blocks) {
    if (b.type === 'text') fieldKeys.add(textKey(b.id));
    else if (b.type === 'image') addImageKeptSlots(b, slotKeys);
    else if (b.type === 'table') addTableKeptKeys(b, fieldKeys);
  }
  return { fieldKeys, slotKeys };
}

export function lossMessage(oldValues, filledSlots, newSpec) {
  const { fieldKeys, slotKeys } = keptKeysForSpec(newSpec);
  let lostTexts = 0;
  for (const [key, val] of oldValues) {
    if (String(val || '').trim() && !fieldKeys.has(key)) lostTexts++;
  }
  let lostImages = 0;
  for (const skey of filledSlots.keys()) {
    if (!slotKeys.has(skey)) lostImages++;
  }
  if (!lostTexts && !lostImages) return null;
  const parts = [];
  if (lostTexts) parts.push(`${lostTexts} filled text ${lostTexts === 1 ? 'field' : 'fields'}`);
  if (lostImages) parts.push(`${lostImages} placed ${lostImages === 1 ? 'image' : 'images'}`);
  return `This change drops or overwrites ${parts.join(' and ')} on this page. Continue?`;
}
