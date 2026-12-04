// SPDX-License-Identifier: AGPL-3.0-or-later
// Versioned page-layout codec and readers (v0 pre-1.1.4, v1 1.1.4 blocks, v2 explicit fields/slots + stable IDs).
import { cellKey, headerKey, normalizeChoice, TABLE_CMAX, TABLE_CMIN, TABLE_TMAX, TEXT_MAX } from './layout.js';

export const CURRENT_LAYOUT_VERSION = 2;
const UNEDITABLE_V1_MSG = 'This 1.1.4 page cannot be edited in place. You can still fill it in, export it, or delete it.';

const isEditableV1Blocks = (blocks) => {
  if (!blocks.length || blocks.some((b) => !b || !['table', 'image', 'text'].includes(b.type))) return false;
  const tables = blocks.filter((b) => b.type === 'table');
  const images = blocks.filter((b) => b.type === 'image');
  const texts = blocks.filter((b) => b.type === 'text');
  if (images.length && tables.length) return false;
  if (images.length > 1 || (images.length === 1 && texts.length > 1)) return false;
  if (tables.length > TABLE_TMAX || (tables.length > 0 && texts.length > 1)) return false;
  if (tables.some((t) => t.numbered || Number(t.cols) < TABLE_CMIN || Number(t.cols) > TABLE_CMAX)) return false;
  if (!images.length && !tables.length && (texts.length < 1 || texts.length > TEXT_MAX)) return false;
  return true;
};

// Returns { editable, reason } for any pageInfo entry.
export function pageEditability(info) {
  if (!info?.added) return { editable: false, reason: 'Only added pages can be edited.' };
  const lay = info.layout;
  if (!lay || lay.v === CURRENT_LAYOUT_VERSION) return { editable: true, reason: null };
  if (typeof lay.v === 'number' && lay.v > CURRENT_LAYOUT_VERSION) {
    return { editable: false, reason: 'This page was created by a newer version of the editor and cannot be edited here.' };
  }
  if (Array.isArray(lay.blocks)) {
    return isEditableV1Blocks(lay.blocks) ? { editable: true, reason: null } : { editable: false, reason: UNEDITABLE_V1_MSG };
  }
  return { editable: false, reason: 'This page layout format is not supported for editing.' };
}

function buildFilledSlots(slotMap, imagesMap) {
  const filledSlots = new Map();
  for (const [rc, slotName] of slotMap) {
    const meta = imagesMap?.[`slot:${slotName}`];
    if (meta) filledSlots.set(rc, { slotName, meta });
  }
  return filledSlots;
}

// v2: direct lookup from LogbookPageLayout.fields and LogbookPageLayout.slots (zero field-name regex).
function readV2(info, fieldValues, imagesMap, generalExercise) {
  const lay = info.layout;
  const initial = normalizeChoice({ ...lay, exercise: info.exercise || lay.exercise || generalExercise });
  const oldValues = new Map();
  for (const [key, fname] of Object.entries(lay.fields || {})) {
    if (typeof fname === 'string' && fieldValues.has(fname)) oldValues.set(key, fieldValues.get(fname));
  }
  const slotMap = new Map();
  for (const [key, slotName] of Object.entries(lay.slots || {})) {
    const m = /^r(\d+):c(\d+)$/.exec(key);
    if (m && typeof slotName === 'string') slotMap.set(`${m[1]},${m[2]}`, slotName);
  }
  return { editable: true, version: 2, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

function copyIfPresent(oldValues, fieldValues, logicalKey, fieldName) {
  if (fieldValues.has(fieldName)) oldValues.set(logicalKey, fieldValues.get(fieldName));
}

// A 1.1.4 block's optional heading; a block without one keeps none.
const v1Label = (b) => (typeof b?.label === 'string' ? b.label : '');

// v1: 1.1.4 K's composer ({ blocks: [...] }). Reads 1-based field names into v2 logical keys.
function readV1(info, fieldValues, pageSlots, imagesMap, generalExercise) {
  const ed = pageEditability(info);
  if (!ed.editable) return ed;
  const blocks = info.layout.blocks;
  const pid = info.id || '';
  const exercise = info.exercise || generalExercise;
  const tables = blocks.filter((b) => b.type === 'table');
  const images = blocks.filter((b) => b.type === 'image');
  const texts = blocks.filter((b) => b.type === 'text');
  const oldValues = new Map();
  const slotMap = new Map();

  let initial;
  if (tables.length) {
    initial = normalizeChoice({
      kind: 'table',
      exercise,
      table: {
        tables: tables.map((b, idx) => {
          const cols = Number(b.cols) || 3;
          const rows = Math.max(1, Number(b.rows) || 1);
          const colIds = Array.from({ length: cols }, (_, c) => String(c));
          const rowIds = Array.from({ length: rows }, (_, r) => String(r));
          const headers = Array.from({ length: cols }, (_, c) => String(b.headers?.[c] ?? ''));
          const labels = Array.from({ length: rows }, (_, r) => {
            const row = Array(cols).fill('');
            row[0] = String(b.rowLabels?.[r] ?? '');
            return row;
          });
          const tNum = b.table || idx + 1;
          for (let c = 0; c < cols; c++) {
            copyIfPresent(oldValues, fieldValues, headerKey(String(idx), colIds[c]), `added_tbl_${pid}_t${tNum}_h_c${c + 1}`);
            for (let r = 0; r < rows; r++) {
              copyIfPresent(oldValues, fieldValues, cellKey(String(idx), rowIds[r], colIds[c]), `added_tbl_${pid}_t${tNum}_r${r + 1}c${c + 1}`);
            }
          }
          return { id: String(idx), cols, rows, colIds, rowIds, largeRows: Boolean(b.largeRows), headers, labels, label: v1Label(b) };
        }),
        cur: 0,
        notesLabel: v1Label(texts[0]),
      },
    });
    if (texts.length === 1) copyIfPresent(oldValues, fieldValues, 'notes', `added_text_${pid}`);
  } else if (images.length === 1) {
    const img = images[0];
    const cols = Math.max(1, Number(img.cols) || 1);
    const rows = Math.max(1, Number(img.rows) || 1);
    initial = normalizeChoice({ kind: 'image', exercise, image: { cols, rows, notes: texts.length === 1, label: v1Label(img), notesLabel: v1Label(texts[0]) } });
    for (const s of pageSlots) {
      const m = /_r(\d+)c(\d+)$/.exec(s.name);
      if (m) slotMap.set(`${Number(m[1]) - 1},${Number(m[2]) - 1}`, s.name);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!slotMap.has(`${r},${c}`) && pid) slotMap.set(`${r},${c}`, `${pid}_r${r + 1}c${c + 1}`);
      }
    }
    if (texts.length === 1) copyIfPresent(oldValues, fieldValues, 'notes', `added_text_${pid}`);
  } else {
    initial = normalizeChoice({ kind: 'text', exercise, text: { count: texts.length, labels: texts.map(v1Label) } });
    if (texts.length === 1) {
      copyIfPresent(oldValues, fieldValues, 'text:0', `added_text_${pid}`);
    } else {
      let seen = 0;
      blocks.forEach((b, blockIdx) => {
        if (b.type === 'text') copyIfPresent(oldValues, fieldValues, `text:${seen++}`, `added_text_${pid}_b${blockIdx + 1}`);
      });
    }
  }
  return { editable: true, version: 1, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

function v0LogicalKey(name) {
  if (/^added_(?:tbl_)?notes_/.test(name)) return 'notes';
  const m = /^added_text_[^_]+_(\d+)$/.exec(name);
  if (m) return `text:${m[1]}`;
  if (name.startsWith('added_text_')) return 'text:0';
  return `other:${name}`;
}

// v0: pre-1.1.4 pages with no LogbookPageLayout metadata.
function readV0(info, fieldValues, pageSlots, imagesMap, generalExercise) {
  const oldValues = new Map();
  let textCount = 0;
  let hasNotes = false;
  for (const [fname, val] of fieldValues) {
    const key = v0LogicalKey(fname);
    oldValues.set(key, val);
    if (key === 'notes') hasNotes = true;
    if (key.startsWith('text:')) textCount++;
  }
  const slotMap = new Map();
  let maxRow = 0;
  let maxCol = 0;
  for (const s of pageSlots) {
    const m = /_r(\d+)c(\d+)$/.exec(s.name);
    if (!m) continue;
    const r = Number(m[1]) - 1;
    const c = Number(m[2]) - 1;
    maxRow = Math.max(maxRow, r + 1);
    maxCol = Math.max(maxCol, c + 1);
    slotMap.set(`${r},${c}`, s.name);
  }
  const initial =
    info.kind === 'image'
      ? normalizeChoice({ kind: 'image', exercise: info.exercise || generalExercise, image: { cols: Math.max(1, maxCol), rows: Math.max(1, maxRow), notes: hasNotes } })
      : normalizeChoice({ kind: 'text', exercise: info.exercise || generalExercise, text: { count: Math.max(1, Math.min(TEXT_MAX, textCount || 1)) } });
  return { editable: true, version: 0, initial, oldValues, slotMap, filledSlots: buildFilledSlots(slotMap, imagesMap) };
}

// Reads an added page's structure and existing field/image values using the versioned codec.
export function readPageData(info, fieldValuesByName, pageSlots, imagesMap, generalExercise = 'General / other') {
  const ed = pageEditability(info);
  if (!ed.editable) return ed;
  if (info.layout?.v === CURRENT_LAYOUT_VERSION) return readV2(info, fieldValuesByName, imagesMap, generalExercise);
  if (Array.isArray(info.layout?.blocks)) return readV1(info, fieldValuesByName, pageSlots, imagesMap, generalExercise);
  return readV0(info, fieldValuesByName, pageSlots, imagesMap, generalExercise);
}

export function keptKeysForChoice(choice) {
  const keys = new Set();
  if (choice.kind === 'text') {
    for (let i = 0; i < choice.text.count; i++) keys.add(`text:${i}`);
  } else if (choice.kind === 'image') {
    if (choice.image.notes) keys.add('notes');
  } else if (choice.kind === 'table') {
    keys.add('notes');
    for (const t of choice.table.tables) {
      for (let c = 0; c < t.cols; c++) {
        if (!t.headers[c].trim()) keys.add(headerKey(t.id, t.colIds[c]));
        for (let r = 0; r < t.rows; r++) {
          if (!t.labels[r][c].trim()) keys.add(cellKey(t.id, t.rowIds[r], t.colIds[c]));
        }
      }
    }
  }
  return keys;
}

export function lossMessage(oldValues, filledSlots, newChoice) {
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
