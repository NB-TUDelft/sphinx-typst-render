"""Exhaustive geometry checks for the editor's pure layout engine (editor/src/layout.js), on several page sizes."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LAYOUT_JS = ROOT / "editor" / "src" / "layout.js"
PAGE_FORMAT_JS = ROOT / "editor" / "src" / "page_format.js"

NODE_CHECK = r"""
import {
  A4,
  BLOCK_GAP,
  MARGIN,
  MIN_COL_W,
  MIN_TEXT_H,
  IMAGE_CMAX,
  IMAGE_RMAX,
  LABEL_H,
  MIN_IMG_H,
  NOTES_LABEL,
  TABLE_CMIN,
  TABLE_CMAX,
  TEXT_MAX,
  canAddTable,
  computeColumnWidths,
  defaultChoice,
  defaultTable,
  estimateHeadingLines,
  layoutPage,
  maxHeadingLines,
  maxImageRows,
  maxRowsForTable,
  maxTextCount,
  nextTableId,
  normalizeChoice,
  pageSize,
} from %s;

const rectInBounds = (r, minX, maxX, minY, maxY) =>
  r.w > 0 &&
  r.h > 0 &&
  r.x >= minX - 1e-4 &&
  r.x + r.w <= maxX + 1e-4 &&
  r.y >= minY - 1e-4 &&
  r.y + r.h <= maxY + 1e-4;

const rectsOverlap = (a, b) =>
  a.x < b.x + b.w - 1e-4 &&
  a.x + a.w > b.x + 1e-4 &&
  a.y < b.y + b.h - 1e-4 &&
  a.y + a.h > b.y + 1e-4;

// The page options the composer and the page drawing pass for a choice.
function pageOpts(choice, size) {
  const base = { width: size.width, height: size.height, notesLabel: normalizeChoice(choice).table.notesLabel };
  const raw = estimateHeadingLines(choice.kind, choice.exercise, size.width);
  const cap = choice.kind === 'table' ? maxHeadingLines(choice.table?.tables, base) : raw;
  return { ...base, headingLines: Math.min(raw, cap) };
}

let checked = 0;
function assertLayoutFits(choice, label, size = A4) {
  const page = layoutPage(choice, pageOpts(choice, size));
  const { width, height, margin, heading, blocks } = page;
  if (width !== size.width || height !== size.height) throw new Error(`Page size not used (${label})`);
  const maxX = width - margin;
  const maxY = heading.bottomY;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!rectInBounds(b, margin, maxX, margin, maxY)) {
      throw new Error(`Out of bounds (${label}): block ${i} ${JSON.stringify(b)} vs maxY=${maxY}`);
    }
    for (let j = i + 1; j < blocks.length; j++) {
      if (rectsOverlap(b, blocks[j])) {
        throw new Error(`Overlapping blocks (${label}): ${i} and ${j}`);
      }
    }
    if (b.kind === 'image-grid') {
      for (const s of b.slots) {
        if (!rectInBounds(s, b.x, b.x + b.w, b.y, b.y + b.h)) {
          throw new Error(`Image slot out of bounds (${label})`);
        }
      }
      if (b.slots.some((sl) => sl.h < MIN_IMG_H - 1e-4)) throw new Error(`Image slot below MIN_IMG_H (${label})`);
      for (let a = 0; a < b.slots.length; a++) {
        for (let k = a + 1; k < b.slots.length; k++) {
          if (rectsOverlap(b.slots[a], b.slots[k])) {
            throw new Error(`Overlapping image slots (${label})`);
          }
        }
      }
    }
    if (b.kind === 'table') {
      const sumW = b.colWidths.reduce((s, w) => s + w, 0);
      if (Math.abs(sumW - b.w) > 1e-3) throw new Error(`Bad colWidths sum (${label}): ${sumW}`);
      if (b.colWidths.some((w) => w < Math.min(MIN_COL_W, b.w / b.cols) - 1e-3)) {
        throw new Error(`Column below MIN_COL_W (${label}): ${b.colWidths}`);
      }
      for (const c of b.cells) {
        if (!rectInBounds(c, b.x, b.x + b.w, b.y, b.y + b.h)) {
          throw new Error(`Cell out of table bounds (${label})`);
        }
        if (!rectInBounds(c.box, c.x, c.x + c.w, c.y, c.y + c.h)) {
          throw new Error(`Cell inner box out of cell bounds (${label})`);
        }
      }
    }
  }
  if (choice.kind === 'table') {
    const trailing = blocks.at(-1);
    if (trailing?.kind !== 'text' || trailing.h < MIN_TEXT_H - 1e-4) {
      throw new Error(`Trailing text box too short (${label}): ${trailing?.h}`);
    }
  }
  if (choice.kind === 'text' && blocks.some((b) => b.kind === 'text' && b.h < MIN_TEXT_H - 1e-4)) {
    throw new Error(`Text box below MIN_TEXT_H (${label})`);
  }
  // Every heading asked for is drawn, once, right above its block.
  const cfg = normalizeChoice(choice);
  const wanted =
    cfg.kind === 'image'
      ? [cfg.image.label, cfg.image.notes ? cfg.image.notesLabel : '']
      : cfg.kind === 'text'
        ? cfg.text.labels
        : [...cfg.table.tables.map((t) => t.label), cfg.table.notesLabel];
  const drawn = blocks.filter((b) => b.kind === 'label').map((b) => b.text);
  if (JSON.stringify(drawn.toSorted()) !== JSON.stringify(wanted.filter(Boolean).toSorted())) {
    throw new Error(`Headings (${label}): drew ${JSON.stringify(drawn)}, wanted ${JSON.stringify(wanted)}`);
  }
  for (const lb of blocks.filter((b) => b.kind === 'label')) {
    const below = blocks.filter((b) => b.kind !== 'label' && b.y + b.h <= lb.y + 1e-4).sort((a, b) => b.y + b.h - (a.y + a.h))[0];
    if (!below || lb.y - (below.y + below.h) > LABEL_H) throw new Error(`Heading not right above a block (${label}): ${lb.text}`);
  }
  checked++;
}

const LETTER = { width: 612, height: 792 };
const A4_LANDSCAPE = { width: 841.89, height: 595.28 };
const SMALL = { width: 482, height: 383 };
const SIZES = [
  ['A4', A4],
  ['Letter', LETTER],
  ['A4 landscape', A4_LANDSCAPE],
  ['482x383', SMALL],
];
const LONG = 'Exercise 3 › 3.1 Measurements of the long heading ' + 'word '.repeat(12);

for (const [name, size] of SIZES) {
  for (const exercise of ['Exercise 1', LONG]) {
    for (const withLabels of [false, true]) {
      const tag = `${name} ${exercise.length} labels=${withLabels}`;
      // Images: every grid the composer offers on this page.
      for (const notes of [true, false]) {
        const image = { cols: 1, rows: 1, notes, label: withLabels ? 'Oscilloscope traces' : '', notesLabel: withLabels ? NOTES_LABEL : '' };
        const probe = defaultChoice('image', exercise);
        const maxR = maxImageRows({ ...pageOpts(probe, size), ...image });
        if (maxR < 1 || maxR > IMAGE_RMAX) throw new Error(`Bad maxImageRows ${maxR} (${tag})`);
        for (let cols = 1; cols <= IMAGE_CMAX; cols++) {
          for (let rows = 1; rows <= maxR; rows++) {
            const c = defaultChoice('image', exercise);
            c.image = { ...image, cols, rows };
            assertLayoutFits(c, `image ${cols}x${rows} notes=${notes} ${tag}`, size);
          }
        }
      }
      // Text: every box count the composer offers.
      const labels = withLabels ? ['Observations', 'Conclusion', 'Questions'] : [];
      const tProbe = defaultChoice('text', exercise);
      const maxN = maxTextCount(pageOpts(tProbe, size), labels);
      for (let count = 1; count <= maxN; count++) {
        const c = defaultChoice('text', exercise);
        c.text = { count, labels };
        assertLayoutFits(c, `text ${count} ${tag}`, size);
      }
      // Tables: one table at 1, half and the most rows that fit; then fill up with more tables.
      for (let cols = TABLE_CMIN; cols <= TABLE_CMAX; cols++) {
        for (const largeRows of [false, true]) {
          const make = (rows) => {
            const t = defaultTable(rows, cols, '0');
            t.largeRows = largeRows;
            t.headers[0] = 'Measured Voltage Across Resistor (mV)';
            if (cols > 1) t.labels[0][1] = 'Short';
            if (withLabels) t.label = 'Samples';
            const c = defaultChoice('table', exercise);
            c.table = { tables: [t], cur: 0, notesLabel: withLabels ? 'Notes' : '' };
            return c;
          };
          const one = make(1);
          const maxR = maxRowsForTable(one.table.tables, 0, pageOpts(one, size));
          if (maxR < 1) throw new Error(`Expected >=1 row for ${cols} cols large=${largeRows} (${tag})`);
          for (const rows of new Set([1, Math.max(1, Math.floor(maxR / 2)), maxR])) {
            assertLayoutFits(make(rows), `table1 c=${cols} r=${rows} large=${largeRows} ${tag}`, size);
          }
          // One row more than the limit no longer leaves a full notes box. (A long
          // heading wraps less as tables grow, so only a one-line heading is exact.)
          let over = exercise === LONG;
          try {
            assertLayoutFits(make(maxR + 1), 'over', size);
          } catch {
            over = true;
          }
          if (!over) throw new Error(`maxRowsForTable is not the limit (c=${cols} large=${largeRows} ${tag})`);
        }
      }
      const tables = [];
      while (true) {
        const c = defaultChoice('table', exercise);
        c.table = { tables: [...tables], cur: 0, notesLabel: withLabels ? 'Notes' : '' };
        if (tables.length && !canAddTable(tables, pageOpts(c, size))) break;
        if (tables.length >= 3) throw new Error(`canAddTable let a 4th table in (${tag})`);
        const t = defaultTable(1, 3, nextTableId(tables));
        if (withLabels) t.label = `Table ${tables.length + 1}`;
        tables.push(t);
        c.table.tables = tables;
        t.rows = Math.max(1, Math.min(3, maxRowsForTable(tables, tables.length - 1, pageOpts(c, size))));
        assertLayoutFits(c, `${tables.length} tables ${tag}`, size);
      }
    }
  }
}

// The page size is the document's when sane, else A4.
for (const [w, h, ok] of [
  [612, 792, true],
  [842, 595, true],
  [482, 383, true],
  [100, 800, false],
  [Number.NaN, 800, false],
  [undefined, undefined, false],
  [20000, 800, false],
]) {
  const got = pageSize(w, h);
  const want = ok ? { width: w, height: h } : A4;
  if (got.width !== want.width || got.height !== want.height) throw new Error(`pageSize(${w}, ${h}) = ${JSON.stringify(got)}`);
}

// A heading typed with line breaks or spaces is one clean line; an image's notes
// heading defaults to "Notes:" and an empty one stays empty.
const lab = normalizeChoice({ kind: 'image', image: { label: '  Two\n lines  ' } });
if (lab.image.label !== 'Two lines' || lab.image.notesLabel !== NOTES_LABEL) throw new Error(`Bad heading clean-up: ${JSON.stringify(lab.image)}`);
if (normalizeChoice({ kind: 'image', image: { notesLabel: '' } }).image.notesLabel !== '') throw new Error('Empty notes heading not kept');

// Multi-table combinations and incremental addition up to capacity.
const tA = defaultTable(5, 3, '0');
const tB = defaultTable(4, 4, '1');
tB.largeRows = true;
const cap2 = maxRowsForTable([tA, tB], 1, { headingLines: 1 });
tB.rows = Math.min(tB.rows, cap2);
const multi = defaultChoice('table', 'Exercise 4');
multi.table = { tables: [tA, tB], cur: 0 };
assertLayoutFits(multi, 'multi 2 tables');

const three = [defaultTable(3, 2, '0'), defaultTable(3, 3, '1'), defaultTable(3, 4, '2')];
if (!canAddTable(three.slice(0, 2))) throw new Error('Expected room for 3rd 3-row table');
if (canAddTable(three)) throw new Error('Expected TABLE_TMAX to block 4th table');
const c3 = defaultChoice('table', 'Exercise 5');
c3.table = { tables: three, cur: 0 };
assertLayoutFits(c3, 'multi 3 tables');

// Dynamic column widths grow and shrink cleanly and stable IDs skip deleted IDs.
const dyn = defaultTable(2, 3, '1');
const baseW = computeColumnWidths(dyn);
dyn.headers[1] = 'Very Wide Column Header Name (mV)';
const grownW = computeColumnWidths(dyn);
if (!(grownW[1] > baseW[1] && grownW[0] < baseW[0])) {
  throw new Error(`Expected column 1 to widen and column 0 to shrink: ${baseW} -> ${grownW}`);
}
dyn.headers[1] = '';
const shrunkW = computeColumnWidths(dyn);
if (Math.abs(shrunkW[1] - baseW[1]) > 1e-4) {
  throw new Error(`Expected column 1 to shrink back cleanly: ${shrunkW[1]} vs ${baseW[1]}`);
}
if (nextTableId([dyn]) !== '2') {
  throw new Error(`Expected nextTableId([{id:'1'}]) === '2', got ${nextTableId([dyn])}`);
}

console.log(JSON.stringify({ checked, pageWidth: A4.width, margin: MARGIN, gap: BLOCK_GAP }));
"""


def test_layout_engine_bounds_and_overlaps() -> None:
    node = shutil.which("node")
    assert node, "node must be installed on PATH to run editor layout tests"
    script = NODE_CHECK % json.dumps(LAYOUT_JS.as_uri())
    proc = subprocess.run(
        [node, "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stdout: {proc.stdout}\nstderr: {proc.stderr}"
    data = json.loads(proc.stdout.strip())
    assert data["checked"] >= 1000


PAGE_FORMAT_CHECK = r"""
import { cellKey, headerKey, normalizeChoice } from %s;
import { CURRENT_LAYOUT_VERSION, keptKeysForChoice, lossMessage, pageEditability, readPageData } from %s;

if (CURRENT_LAYOUT_VERSION !== 2) throw new Error('Expected CURRENT_LAYOUT_VERSION === 2');

// Permanent colIds / rowIds survive normalizeChoice and preserve deleted ID gaps.
const norm = normalizeChoice({
  kind: 'table',
  exercise: 'Ex 1',
  table: {
    tables: [{
      id: '3',
      cols: 3,
      rows: 2,
      colIds: ['0', '2'],
      rowIds: ['5'],
      headers: ['A', 'B', ''],
      labels: [['x', '', ''], ['', '', '']],
    }],
  },
});
const nt = norm.table.tables[0];
if (JSON.stringify(nt.colIds) !== '["0","2","3"]') throw new Error(`Bad colIds: ${nt.colIds}`);
if (JSON.stringify(nt.rowIds) !== '["5","6"]') throw new Error(`Bad rowIds: ${nt.rowIds}`);

// v2: arbitrary renamed field names resolve purely via fields/slots map (zero regex).
const v2Info = {
  added: true,
  kind: 'table',
  exercise: 'Ex 1',
  id: 'pv2',
  layout: {
    v: 2,
    kind: 'table',
    exercise: 'Ex 1',
    table: norm.table,
    fields: {
      [headerKey('3', '3')]: 'custom_hdr_name',
      [cellKey('3', '6', '2')]: 'completely_renamed_cell_box',
      notes: 'custom_notes_box',
    },
  },
};
const v2Values = new Map([
  ['custom_hdr_name', 'Voltage'],
  ['completely_renamed_cell_box', '5.2 V'],
  ['custom_notes_box', 'All stable'],
]);
const r2 = readPageData(v2Info, v2Values, [], {});
if (!r2.editable || r2.version !== 2) throw new Error('Expected editable v2');
if (r2.oldValues.get(cellKey('3', '6', '2')) !== '5.2 V') throw new Error('v2 cell value mismatch');
if (r2.oldValues.get('notes') !== 'All stable') throw new Error('v2 notes mismatch');
if (lossMessage(r2.oldValues, r2.filledSlots, norm) !== null) throw new Error('Unexpected loss on unchanged v2');
const shrunkCols = normalizeChoice({
  ...norm,
  table: {
    tables: [{
      ...nt,
      cols: 2,
      colIds: ['0', '3'],
      headers: ['A', ''],
      labels: [['x', ''], ['', '']],
    }],
  },
});
const lostColMsg = lossMessage(r2.oldValues, r2.filledSlots, shrunkCols);
if (!lostColMsg || !lostColMsg.includes('1 filled text field')) throw new Error(`Expected loss for removed colId 2, got ${lostColMsg}`);

// v1: 1.1.4 standard table + notes converts cleanly; mixed / numbered / 1-col are uneditable.
const v1TableInfo = {
  added: true,
  kind: 'table',
  exercise: 'Ex 2',
  id: 'pv1t',
  layout: {
    blocks: [
      { type: 'table', table: 1, cols: 3, rows: 2, largeRows: false, numbered: false, headers: ['Sample', '', 'Unit'], rowLabels: ['Run 1', ''] },
      { type: 'text', label: 'Notes', size: 'sm' },
    ],
  },
};
const v1Values = new Map([
  ['added_tbl_pv1t_t1_h_c2', 'Current'],
  ['added_tbl_pv1t_t1_r1c2', '12 mA'],
  ['added_tbl_pv1t_t1_r2c1', 'Run 2'],
  ['added_text_pv1t', 'Measured at 25C'],
]);
const r1 = readPageData(v1TableInfo, v1Values, [], {});
if (!r1.editable || r1.version !== 1 || r1.initial.kind !== 'table') throw new Error('Expected editable v1 table');
if (r1.initial.table.tables[0].labels[0][0] !== 'Run 1') throw new Error('v1 rowLabel did not map to col 0');
if (r1.oldValues.get(cellKey('0', '0', '1')) !== '12 mA') throw new Error('v1 body cell mismatch');
if (r1.oldValues.get('notes') !== 'Measured at 25C') throw new Error('v1 notes mismatch');
// 1.1.4 headings come along: the table had none, its notes box was "Notes".
if (r1.initial.table.tables[0].label !== '' || r1.initial.table.notesLabel !== 'Notes') {
  throw new Error(`v1 table headings lost: ${JSON.stringify([r1.initial.table.tables[0].label, r1.initial.table.notesLabel])}`);
}
const r1img = readPageData(
  { added: true, kind: 'image', id: 'pv1i', layout: { blocks: [{ type: 'image', cols: 2, rows: 1, label: 'Traces' }, { type: 'text', label: 'Notes' }] } },
  new Map(),
  [],
  {},
);
if (r1img.initial.image.label !== 'Traces' || r1img.initial.image.notesLabel !== 'Notes' || !r1img.initial.image.notes) {
  throw new Error(`v1 image headings lost: ${JSON.stringify(r1img.initial.image)}`);
}
const r1txt = readPageData(
  { added: true, kind: 'text', id: 'pv1x', layout: { blocks: [{ type: 'text', label: 'Observations' }, { type: 'text' }] } },
  new Map(),
  [],
  {},
);
if (JSON.stringify(r1txt.initial.text.labels) !== '["Observations",""]') throw new Error(`v1 text headings lost: ${JSON.stringify(r1txt.initial.text)}`);

for (const [label, blocks] of [
  ['mixed', [{ type: 'image', cols: 1, rows: 1 }, { type: 'table', cols: 3, rows: 2, numbered: false }]],
  ['numbered', [{ type: 'table', cols: 3, rows: 2, numbered: true }]],
  ['1-col', [{ type: 'table', cols: 1, rows: 2, numbered: false }]],
]) {
  const ed = pageEditability({ added: true, kind: 'table', id: 'pbad', layout: { blocks } });
  if (ed.editable) throw new Error(`Expected v1 ${label} page to be uneditable`);
}

// v0: pre-1.1.4 image page with slots + notes.
const v0Img = { added: true, kind: 'image', exercise: 'Ex 0', id: 'pv0' };
const r0 = readPageData(
  v0Img,
  new Map([['added_notes_p1', 'Photo notes']]),
  [{ name: 'pv0_r1c2', pageId: 'pv0' }, { name: 'pv0_r2c1', pageId: 'pv0' }],
  { 'slot:pv0_r1c2': { original_width: 100, original_height: 80 } },
);
if (!r0.editable || r0.version !== 0 || r0.initial.image.cols !== 2 || r0.initial.image.rows !== 2 || !r0.initial.image.notes) {
  throw new Error(`Unexpected v0 image decode: ${JSON.stringify(r0.initial)}`);
}
if (r0.filledSlots.get('0,1')?.slotName !== 'pv0_r1c2') throw new Error('v0 slot mismatch');

// Verify keptKeysForChoice keeps empty cells and drops filled headers.
if (!keptKeysForChoice(norm).has(headerKey('3', '3'))) throw new Error('Expected blank header key to be kept');
console.log(JSON.stringify({ ok: true }));
"""


def test_page_format_versions_and_stable_ids() -> None:
    node = shutil.which("node")
    assert node, "node must be installed on PATH to run page format tests"
    script = PAGE_FORMAT_CHECK % (json.dumps(LAYOUT_JS.as_uri()), json.dumps(PAGE_FORMAT_JS.as_uri()))
    proc = subprocess.run(
        [node, "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stdout: {proc.stdout}\nstderr: {proc.stderr}"
    assert json.loads(proc.stdout.strip()) == {"ok": True}
