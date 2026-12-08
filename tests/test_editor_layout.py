"""Exhaustive geometry and versioned-codec checks for editor/src/layout.js and editor/src/page_format.js."""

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
  DEFAULT_SUBTITLE,
  IMG_GRID_MAX,
  LABEL_H,
  LABEL_MAX,
  MARGIN,
  MAX_TABLE_ROWS,
  MIN_COL_W,
  MIN_IMG_ROW_H,
  MIN_TEXT_H,
  NUM_COL_W,
  SUBTITLE_MAX,
  TITLE_MAX,
  cellKey,
  cleanLabel,
  cleanSubtitle,
  cleanTitle,
  defaultImageBlock,
  defaultTableBlock,
  defaultTextBlock,
  headerKey,
  layoutPage,
  maxTableCols,
  nextBlockId,
  normalizeSpec,
  pageSize,
  pageSubtitle,
  pageTitle,
  slotKey,
  tableColWidths,
  textKey,
} from %s;

const rectInBounds = ([x1, y1, x2, y2], minX, maxX, minY, maxY) =>
  x2 > x1 &&
  y2 > y1 &&
  x1 >= minX - 1e-4 &&
  x2 <= maxX + 1e-4 &&
  y1 >= minY - 1e-4 &&
  y2 <= maxY + 1e-4;

const rectsOverlap = (a, b) =>
  a[0] < b[2] - 1e-4 &&
  a[2] > b[0] + 1e-4 &&
  a[1] < b[3] - 1e-4 &&
  a[3] > b[1] + 1e-4;

let checked = 0;
function assertLayoutFits(spec, label, size = A4) {
  const lay = layoutPage(spec, size);
  if (!lay.fits) throw new Error(`Expected fits=true (${label})`);
  if (lay.W !== size.width || lay.H !== size.height) throw new Error(`Page size not used (${label})`);
  const maxX = lay.W - MARGIN;
  const maxY = lay.contentTop;
  for (let i = 0; i < lay.items.length; i++) {
    const it = lay.items[i];
    if (!rectInBounds(it.rect, MARGIN, maxX, MARGIN, maxY)) {
      throw new Error(`Out of bounds (${label}): block ${i} ${JSON.stringify(it.rect)} vs maxY=${maxY}`);
    }
    for (let j = i + 1; j < lay.items.length; j++) {
      if (rectsOverlap(it.rect, lay.items[j].rect)) {
        throw new Error(`Overlapping blocks (${label}): ${i} and ${j}`);
      }
    }
    if (it.label && (it.labelY === null || it.labelY < it.rect[3] - 1e-4 || it.labelY > maxY + 1e-4)) {
      throw new Error(`Bad block labelY (${label}): ${it.labelY} vs ${it.rect[3]}`);
    }
    if (it.type === 'text' && it.rect[3] - it.rect[1] < MIN_TEXT_H - 1e-4) {
      throw new Error(`Text box below MIN_TEXT_H (${label})`);
    }
    if (it.type === 'image') {
      for (const c of it.cells) {
        if (!rectInBounds(c.rect, it.rect[0], it.rect[2], it.rect[1], it.rect[3])) {
          throw new Error(`Image slot out of bounds (${label})`);
        }
        if (c.rect[3] - c.rect[1] < MIN_IMG_ROW_H - 1e-4) {
          throw new Error(`Image slot below MIN_IMG_ROW_H (${label})`);
        }
      }
      for (let a = 0; a < it.cells.length; a++) {
        for (let b = a + 1; b < it.cells.length; b++) {
          if (rectsOverlap(it.cells[a].rect, it.cells[b].rect)) {
            throw new Error(`Overlapping image slots (${label})`);
          }
        }
      }
    }
    if (it.type === 'table') {
      const sumW = it.colWidths.reduce((s, w) => s + w, 0);
      if (Math.abs(sumW - lay.availW) > 1e-3) throw new Error(`Bad colWidths sum (${label}): ${sumW}`);
      if (it.numbered && Math.abs(it.colWidths[0] - NUM_COL_W) > 1e-3) {
        throw new Error(`Bad # column width (${label}): ${it.colWidths[0]}`);
      }
      const dataW = it.numbered ? it.colWidths.slice(1) : it.colWidths;
      if (dataW.some((w) => w < Math.min(MIN_COL_W, (lay.availW - (it.numbered ? NUM_COL_W : 0)) / it.cols) - 1e-3)) {
        throw new Error(`Column below MIN_COL_W (${label}): ${dataW}`);
      }
      for (const cell of [...it.headerCells, ...it.bodyCells]) {
        if (!rectInBounds(cell.rect, it.rect[0], it.rect[2], it.rect[1], it.rect[3])) {
          throw new Error(`Cell out of table bounds (${label})`);
        }
        const b = [cell.box.x, cell.box.y, cell.box.x + cell.box.w, cell.box.y + cell.box.h];
        if (!rectInBounds(b, cell.rect[0], cell.rect[2], cell.rect[1], cell.rect[3])) {
          throw new Error(`Cell inner box out of cell bounds (${label})`);
        }
      }
    }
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
const LONG = 'Exercise 3 › 3.1 Measurements of the long heading ' + 'word '.repeat(10);
const LONG_SUB = 'Oscilloscope bench check for channel A and channel B ' + 'details '.repeat(8);

// Empty page (0 blocks) is valid to lay out for preview, but fits=false so submission requires >= 1 block.
const emptyLay = layoutPage({ exercise: 'Custom Heading', subtitle: 'Bench note', blocks: [] }, A4);
if (emptyLay.fits || emptyLay.kind !== 'empty' || emptyLay.items.length !== 0 || emptyLay.usedH !== 0) {
  throw new Error(`Unexpected empty layout: ${JSON.stringify(emptyLay)}`);
}
if (emptyLay.title !== 'Custom Heading' || emptyLay.subtitle !== 'Bench note') {
  throw new Error(`Expected direct title/subtitle, got ${emptyLay.title} / ${emptyLay.subtitle}`);
}
if (pageTitle('Exercise 1') !== 'Exercise 1' || pageSubtitle('') !== DEFAULT_SUBTITLE) {
  throw new Error('Bad default pageTitle / pageSubtitle');
}
if (defaultTextBlock().label !== '' || defaultImageBlock().label !== '' || defaultTableBlock().label !== '') {
  throw new Error('Default blocks must not carry premade labels');
}
if (cleanTitle('  Custom\n Title  ') !== 'Custom Title' || cleanTitle('t'.repeat(TITLE_MAX + 20)).length !== TITLE_MAX) {
  throw new Error('Bad cleanTitle');
}
if (cleanSubtitle('  Sub\n line  ') !== 'Sub line' || cleanSubtitle('s'.repeat(SUBTITLE_MAX + 20)).length !== SUBTITLE_MAX) {
  throw new Error('Bad cleanSubtitle');
}

for (const [name, size] of SIZES) {
  const availW = size.width - 2 * MARGIN;
  for (const exercise of ['Exercise 1', LONG]) {
    for (const withLabels of [false, true]) {
      const tag = `${name} ex=${exercise.length} labels=${withLabels}`;
      // Multi-line custom subtitle shifts contentTop cleanly without overlaps.
      const subSpec = { exercise, subtitle: withLabels ? LONG_SUB : '', blocks: [defaultTextBlock({ id: '0', label: withLabels ? 'Summary' : '' })] };
      if (layoutPage(subSpec, size).fits) {
        assertLayoutFits(subSpec, `subtitle ${tag}`, size);
      }
      // Text stacks with S/M/L weights.
      for (const count of [1, 2, 3, 4]) {
        const sizes = ['sm', 'md', 'lg', 'sm'];
        const blocks = Array.from({ length: count }, (_, i) =>
          defaultTextBlock({ id: String(i), label: withLabels ? `Section ${i + 1}` : '', size: sizes[i] }),
        );
        if (layoutPage({ exercise, blocks }, size).fits) {
          assertLayoutFits({ exercise, blocks }, `text ${count} ${tag}`, size);
        }
      }
      // Image grids (1x1..3x6), alone and with Notes.
      for (const withNotes of [false, true]) {
        for (let cols = 1; cols <= IMG_GRID_MAX.cols; cols++) {
          for (let rows = 1; rows <= IMG_GRID_MAX.rows; rows++) {
            const blocks = [
              defaultImageBlock({ id: '0', label: withLabels ? 'Oscilloscope traces' : '', cols, rows }),
              ...(withNotes ? [defaultTextBlock({ id: '1', label: withLabels ? 'Notes' : '', size: 'sm' })] : []),
            ];
            if (layoutPage({ exercise, blocks }, size).fits) {
              assertLayoutFits({ exercise, blocks }, `img ${cols}x${rows} notes=${withNotes} ${tag}`, size);
            }
          }
        }
      }
      // Tables: 1..maxTableCols (including 1-column tables!), numbered false/true, largeRows false/true.
      for (const numbered of [false, true]) {
        const maxC = maxTableCols(availW, numbered);
        for (let cols = 1; cols <= maxC; cols++) {
          for (const largeRows of [false, true]) {
            const make = (rows) => {
              const t = defaultTableBlock({ id: '0', cols, rows, largeRows, numbered, label: withLabels ? 'Samples' : '' });
              t.headers[0] = 'Measured Voltage (mV)';
              if (cols > 1) t.labels[0][1] = 'mV';
              return { exercise, blocks: [t, defaultTextBlock({ id: '1', label: withLabels ? 'Notes' : '', size: 'sm' })] };
            };
            let maxR = 0;
            for (let r = 1; r <= MAX_TABLE_ROWS; r++) {
              if (layoutPage(make(r), size).fits) maxR = r;
              else break;
            }
            if (maxR >= 1) {
              for (const rows of new Set([1, Math.max(1, Math.floor(maxR / 2)), maxR])) {
                assertLayoutFits(make(rows), `tbl c=${cols} r=${rows} num=${numbered} big=${largeRows} ${tag}`, size);
              }
              if (maxR < MAX_TABLE_ROWS && layoutPage(make(maxR + 1), size).fits) {
                throw new Error(`Expected maxR+1 not to fit (${tag})`);
              }
            }
          }
        }
      }
      // Mixed pages: Table + Image + Text in different orders, and multi-table + Image.
      const mixedCombos = [
        [
          defaultTableBlock({ id: '0', cols: 3, rows: 2, numbered: true, label: withLabels ? 'Data' : '' }),
          defaultImageBlock({ id: '1', cols: 2, rows: 1, label: withLabels ? 'Photo' : '' }),
          defaultTextBlock({ id: '2', label: withLabels ? 'Notes' : '', size: 'sm' }),
        ],
        [
          defaultImageBlock({ id: '0', cols: 1, rows: 1 }),
          defaultTableBlock({ id: '1', cols: 1, rows: 2, largeRows: false }),
        ],
        [
          defaultTableBlock({ id: '0', cols: 2, rows: 2 }),
          defaultTableBlock({ id: '1', cols: 3, rows: 2, numbered: true }),
          defaultTextBlock({ id: '2', size: 'sm' }),
        ],
      ];
      for (const [ci, blocks] of mixedCombos.entries()) {
        if (layoutPage({ exercise, blocks }, size).fits) {
          assertLayoutFits({ exercise, blocks }, `mixed-${ci} ${tag}`, size);
        }
      }
    }
  }
}

// pageSize() accepts sane dimensions and falls back to A4 otherwise.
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

// cleanLabel collapses whitespace and respects LABEL_MAX.
if (cleanLabel('  Two\n lines  ') !== 'Two lines') throw new Error('Bad cleanLabel collapse');
if (cleanLabel('a'.repeat(LABEL_MAX + 20)).length !== LABEL_MAX) throw new Error('Bad cleanLabel cap');

// Dynamic column widths grow and shrink cleanly, including with numbered column.
const dyn = defaultTableBlock({ id: '1', rows: 2, cols: 3, numbered: false });
const baseW = tableColWidths(dyn, 500);
dyn.headers[1] = 'Very Wide Column Header Name (mV)';
const grownW = tableColWidths(dyn, 500);
if (!(grownW[1] > baseW[1] && grownW[0] < baseW[0])) {
  throw new Error(`Expected col 1 to widen: ${baseW} -> ${grownW}`);
}
dyn.headers[1] = '';
const shrunkW = tableColWidths(dyn, 500);
if (Math.abs(shrunkW[1] - baseW[1]) > 1e-4) throw new Error(`Expected col 1 to shrink back: ${shrunkW[1]} vs ${baseW[1]}`);

// Monotonic block IDs skip deleted ID gaps.
if (nextBlockId([{ id: '0' }, { id: '3' }]) !== '4') throw new Error('Bad nextBlockId');
const norm = normalizeSpec({
  exercise: 'Ex 1',
  blocks: [{ id: '2', type: 'table', cols: 2, rows: 1, colIds: ['0', '4'], rowIds: ['7'] }],
});
if (norm.blocks[0].id !== '2' || JSON.stringify(norm.blocks[0].colIds) !== '["0","4"]') throw new Error('Bad normalizeSpec');
if (textKey('2') !== 'text:2' || slotKey('2', 1, 0) !== 'img:2:r1:c0' || headerKey('2', '4') !== 'tbl:2:h:c4' || cellKey('2', '7', '4') !== 'tbl:2:r7:c4') {
  throw new Error('Bad logical keys');
}

console.log(JSON.stringify({ checked, pageWidth: A4.width, margin: MARGIN, gap: BLOCK_GAP, labelH: LABEL_H }));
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
    assert data["checked"] >= 800


PAGE_FORMAT_CHECK = r"""
import { cellKey, cleanHeightFrac, headerKey, imageHeightBounds, layoutPage, normalizeSpec, slotKey, textKey } from %s;
import { CURRENT_LAYOUT_VERSION, keptKeysForSpec, lossMessage, pageEditability, readPageData } from %s;

if (CURRENT_LAYOUT_VERSION !== 4) throw new Error(`Expected CURRENT_LAYOUT_VERSION === 4, got ${CURRENT_LAYOUT_VERSION}`);

// v4 image heightFrac: omitted when Auto, preserved when set, clamps safely without squeezing siblings.
const soloShrink = layoutPage({
  exercise: 'Solo',
  blocks: [{ id: '0', type: 'image', cols: 1, rows: 1, heightFrac: 0.35 }],
});
if (!soloShrink.fits) throw new Error('Expected solo shrunk image to fit');
const soloH = soloShrink.items[0].rect[3] - soloShrink.items[0].rect[1];
if (Math.abs(soloH / soloShrink.availH - 0.35) > 0.02) throw new Error(`Expected ~35%% solo image height, got ${soloH / soloShrink.availH}`);
if (soloShrink.freeH < soloShrink.availH * 0.5) throw new Error('Expected whitespace below solo shrunk image');

const twoPinnedSpec = {
  exercise: 'Two pinned',
  blocks: [
    { id: '0', type: 'image', cols: 1, rows: 1, heightFrac: 0.4 },
    { id: '1', type: 'image', cols: 1, rows: 1, heightFrac: 0.3 },
    { id: '2', type: 'text', size: 'md' },
  ],
};
const b0 = imageHeightBounds(twoPinnedSpec, 0);
const b1 = imageHeightBounds(twoPinnedSpec, 1);
if (!b0 || !b1) throw new Error('Expected imageHeightBounds for both pinned images');
if (b0.maxFrac >= 0.72) throw new Error(`Expected block 0 maxFrac to reserve pinned block 1 + text minH, got ${b0.maxFrac}`);
if (cleanHeightFrac(null) !== null || cleanHeightFrac(0) !== null || cleanHeightFrac(0.4567) !== 0.457) {
  throw new Error('Unexpected cleanHeightFrac behavior');
}

// v4 round-trip preserves heightFrac when set and omits it when Auto.
const v4Info = {
  added: true,
  kind: 'image',
  exercise: 'V4 Image',
  id: 'pv4',
  layout: {
    v: 4,
    exercise: 'V4 Image',
    blocks: [{ id: '0', type: 'image', cols: 2, rows: 1, heightFrac: 0.42 }],
    fields: {},
    slots: { [slotKey('0', 0, 0)]: 'pv4_b0_r1c1' },
  },
};
const r4 = readPageData(v4Info, new Map(), [], {});
if (!r4.editable || r4.version !== 4 || r4.initial.blocks[0].heightFrac !== 0.42) {
  throw new Error(`Unexpected v4 decode: ${JSON.stringify(r4)}`);
}

// v3: direct fields/slots lookup (zero regex), block reordering has zero loss, dropping col/slot warns.
const norm = normalizeSpec({
  exercise: 'Custom Bench Title',
  subtitle: 'Session 2 · Lab B',
  blocks: [
    {
      id: '3',
      type: 'table',
      label: 'Measurements',
      cols: 3,
      rows: 2,
      colIds: ['0', '2'],
      rowIds: ['5'],
      numbered: true,
      headers: ['A', 'B', ''],
      labels: [['x', '', ''], ['', '', '']],
    },
    { id: '4', type: 'image', label: 'Traces', cols: 2, rows: 1 },
    { id: '5', type: 'text', label: 'Notes', size: 'sm' },
  ],
});
const nt = norm.blocks[0];
if (JSON.stringify(nt.colIds) !== '["0","2","3"]') throw new Error(`Bad colIds: ${nt.colIds}`);
if (JSON.stringify(nt.rowIds) !== '["5","6"]') throw new Error(`Bad rowIds: ${nt.rowIds}`);

const v3Info = {
  added: true,
  kind: 'mixed',
  exercise: 'Custom Bench Title',
  id: 'pv3',
  layout: {
    v: 3,
    exercise: 'Custom Bench Title',
    subtitle: 'Session 2 · Lab B',
    blocks: norm.blocks,
    fields: {
      [headerKey('3', '3')]: 'custom_hdr_name',
      [cellKey('3', '6', '2')]: 'completely_renamed_cell_box',
      [textKey('5')]: 'custom_notes_box',
    },
    slots: {
      [slotKey('4', 0, 0)]: 'pv3_b4_r1c1',
      [slotKey('4', 0, 1)]: 'pv3_b4_r1c2',
    },
  },
};
const v3Values = new Map([
  ['custom_hdr_name', 'Voltage'],
  ['completely_renamed_cell_box', '5.2 V'],
  ['custom_notes_box', 'All stable'],
]);
const v3Images = { 'slot:pv3_b4_r1c2': { original_width: 120, original_height: 90 } };
const r3 = readPageData(v3Info, v3Values, [], v3Images);
if (!r3.editable || r3.version !== 3) throw new Error('Expected editable v3');
if (r3.initial.exercise !== 'Custom Bench Title' || r3.initial.subtitle !== 'Session 2 · Lab B') {
  throw new Error(`v3 title/subtitle mismatch: ${JSON.stringify(r3.initial)}`);
}
if (r3.oldValues.get(cellKey('3', '6', '2')) !== '5.2 V') throw new Error('v3 cell value mismatch');
if (r3.oldValues.get(textKey('5')) !== 'All stable') throw new Error('v3 notes mismatch');
if (r3.filledSlots.get(slotKey('4', 0, 1))?.slotName !== 'pv3_b4_r1c2') throw new Error('v3 slot mismatch');

// Reordering blocks keeps every field and slot intact (zero loss).
const reordered = normalizeSpec({ exercise: 'Ex 1', blocks: [norm.blocks[2], norm.blocks[1], norm.blocks[0]] });
if (lossMessage(r3.oldValues, r3.filledSlots, reordered) !== null) throw new Error('Unexpected loss on reordered v3 blocks');

// Shrinking table cols (removing colId 2) + shrinking image grid (removing r0:c1) reports both losses.
const shrunk = normalizeSpec({
  exercise: 'Ex 1',
  blocks: [
    { ...nt, cols: 2, colIds: ['0', '3'], headers: ['A', ''], labels: [['x', ''], ['', '']] },
    { id: '4', type: 'image', label: 'Traces', cols: 1, rows: 1 },
    norm.blocks[2],
  ],
});
const lostMsg = lossMessage(r3.oldValues, r3.filledSlots, shrunk);
if (!lostMsg || !lostMsg.includes('1 filled text field') || !lostMsg.includes('1 placed image')) {
  throw new Error(`Expected loss for removed colId 2 and slot r0:c1, got ${lostMsg}`);
}

// v2: 1.1.5 / 1.1.6 table, image, and text pages all decode cleanly into v3 flexible blocks.
const v2TableInfo = {
  added: true,
  kind: 'table',
  exercise: 'Ex 2',
  id: 'pv2t',
  layout: {
    v: 2,
    kind: 'table',
    exercise: 'Ex 2',
    table: {
      tables: [{
        id: '0',
        label: 'Samples',
        cols: 3,
        rows: 2,
        colIds: ['0', '1', '2'],
        rowIds: ['0', '1'],
        largeRows: false,
        headers: ['Time', '', 'Unit'],
        labels: [['t0', '', 'mV'], ['', '', '']],
      }],
      cur: 0,
      notesLabel: 'Notes:',
    },
    fields: {
      [headerKey('0', '1')]: 'added_tbl_pv2t_t0_h_c1',
      [cellKey('0', '0', '1')]: 'added_tbl_pv2t_t0_r0_c1',
      notes: 'added_tbl_notes_pv2t',
    },
  },
};
const r2t = readPageData(
  v2TableInfo,
  new Map([['added_tbl_pv2t_t0_h_c1', 'Signal'], ['added_tbl_pv2t_t0_r0_c1', '42'], ['added_tbl_notes_pv2t', 'v2 notes']]),
  [],
  {},
);
if (!r2t.editable || r2t.version !== 2 || r2t.initial.blocks.length !== 2) throw new Error('Expected v2 table -> 2 blocks');
if (r2t.initial.blocks[0].labels[0][2] !== 'mV') throw new Error('v2 arbitrary cell label lost');
if (r2t.oldValues.get(cellKey('0', '0', '1')) !== '42') throw new Error('v2 cell value lost');
if (r2t.oldValues.get(textKey('1')) !== 'v2 notes') throw new Error('v2 notes value lost');

const r2img = readPageData(
  {
    added: true,
    kind: 'image',
    exercise: 'Ex 2',
    id: 'pv2i',
    layout: {
      v: 2,
      kind: 'image',
      image: { cols: 2, rows: 1, notes: true, label: 'Traces', notesLabel: 'Notes:' },
      fields: { notes: 'added_notes_pv2i' },
      slots: { 'r0:c0': 'pv2i_r1c1', 'r0:c1': 'pv2i_r1c2' },
    },
  },
  new Map([['added_notes_pv2i', 'v2 img notes']]),
  [],
  { 'slot:pv2i_r1c1': { original_width: 100, original_height: 80 } },
);
if (!r2img.editable || r2img.version !== 2 || r2img.initial.blocks[0].cols !== 2 || r2img.filledSlots.get(slotKey('0', 0, 0))?.slotName !== 'pv2i_r1c1') {
  throw new Error('Bad v2 image decode');
}
if (r2img.oldValues.get(textKey('1')) !== 'v2 img notes') throw new Error('v2 image notes lost');

const r2txt = readPageData(
  {
    added: true,
    kind: 'text',
    exercise: 'Ex 2',
    id: 'pv2x',
    layout: {
      v: 2,
      kind: 'text',
      text: { count: 2, labels: ['Observations', 'Conclusion'] },
      fields: { 'text:0': 'added_text_pv2x_0', 'text:1': 'added_text_pv2x_1' },
    },
  },
  new Map([['added_text_pv2x_0', 'First'], ['added_text_pv2x_1', 'Second']]),
  [],
  {},
);
if (r2txt.initial.blocks.length !== 2 || r2txt.oldValues.get(textKey('0')) !== 'First' || r2txt.oldValues.get(textKey('1')) !== 'Second') {
  throw new Error('Bad v2 text decode');
}

// v1: ALL 1.1.4 pages edit cleanly — including mixed image+table, numbered, and 1-column tables!
const v1MixedInfo = {
  added: true,
  kind: 'mixed',
  exercise: 'Ex 3',
  id: 'pv1m',
  layout: {
    blocks: [
      { type: 'table', table: 1, label: 'Runs', cols: 1, rows: 2, largeRows: false, numbered: true, headers: ['Sample'], rowLabels: ['Run 1', ''] },
      { type: 'text', label: 'Notes', size: 'sm' },
      { type: 'image', label: 'Setup', cols: 2, rows: 1 },
    ],
  },
};
const r1m = readPageData(
  v1MixedInfo,
  new Map([['added_tbl_pv1m_t1_r2c1', 'Run 2'], ['added_text_pv1m', 'Mixed notes']]),
  [{ name: 'pv1m_r1c1', pageId: 'pv1m' }, { name: 'pv1m_r1c2', pageId: 'pv1m' }],
  { 'slot:pv1m_r1c1': { original_width: 100, original_height: 80 } },
);
if (!r1m.editable || r1m.version !== 1 || r1m.initial.blocks.length !== 3) throw new Error('Expected v1 mixed page editable');
if (!r1m.initial.blocks[0].numbered || r1m.initial.blocks[0].cols !== 1 || r1m.initial.blocks[0].labels[0][0] !== 'Run 1') {
  throw new Error('v1 numbered 1-col table lost attributes');
}
if (r1m.oldValues.get(cellKey('0', '1', '0')) !== 'Run 2') throw new Error('v1 table cell value lost');
if (r1m.oldValues.get(textKey('1')) !== 'Mixed notes') throw new Error('v1 notes value lost');
if (r1m.filledSlots.get(slotKey('2', 0, 0))?.slotName !== 'pv1m_r1c1') throw new Error('v1 image slot lost');

// v0: pre-1.1.4 image page with slots + notes.
const r0 = readPageData(
  { added: true, kind: 'image', exercise: 'Ex 0', id: 'pv0' },
  new Map([['added_notes_p1', 'Photo notes']]),
  [{ name: 'pv0_r1c2', pageId: 'pv0' }, { name: 'pv0_r2c1', pageId: 'pv0' }],
  { 'slot:pv0_r1c2': { original_width: 100, original_height: 80 } },
);
if (!r0.editable || r0.version !== 0 || r0.initial.blocks[0].cols !== 2 || r0.initial.blocks[0].rows !== 2) {
  throw new Error(`Unexpected v0 image decode: ${JSON.stringify(r0.initial)}`);
}
if (r0.filledSlots.get(slotKey('0', 0, 1))?.slotName !== 'pv0_r1c2') throw new Error('v0 slot mismatch');
if (r0.oldValues.get(textKey('1')) !== 'Photo notes') throw new Error('v0 notes mismatch');

// Future version (v > 4) and non-added pages are safely rejected.
if (pageEditability({ added: true, id: 'pfut', layout: { v: 5, blocks: [] } }).editable) throw new Error('Future v5 should not be editable');
if (pageEditability({ added: false }).editable) throw new Error('Template page should not be editable');

// Verify keptKeysForSpec keeps empty cells and drops filled headers.
if (!keptKeysForSpec(norm).fieldKeys.has(headerKey('3', '3'))) throw new Error('Expected blank header key to be kept');
if (keptKeysForSpec(norm).fieldKeys.has(headerKey('3', '0'))) throw new Error('Expected filled header key to be dropped');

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
