"""Exhaustive geometry checks for the editor's pure A4 layout engine (editor/src/layout.js)."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LAYOUT_JS = ROOT / "editor" / "src" / "layout.js"

NODE_CHECK = r"""
import {
  A4,
  BLOCK_GAP,
  MARGIN,
  MIN_COL_W,
  MIN_TEXT_H,
  IMAGE_CMAX,
  IMAGE_RMAX,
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
  maxRowsForTable,
  nextTableId,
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

let checked = 0;
function assertLayoutFits(choice, label) {
  const raw = estimateHeadingLines(choice.kind, choice.exercise);
  const cap = choice.kind === 'table' ? maxHeadingLines(choice.table?.tables) : raw;
  const page = layoutPage(choice, { headingLines: Math.min(raw, cap) });
  const { width, margin, heading, blocks } = page;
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
  checked++;
}

for (let cols = 1; cols <= IMAGE_CMAX; cols++) {
  for (let rows = 1; rows <= IMAGE_RMAX; rows++) {
    for (const notes of [true, false]) {
      const c = defaultChoice('image', 'Exercise 1');
      c.image = { cols, rows, notes };
      assertLayoutFits(c, `image ${cols}x${rows} notes=${notes}`);
    }
  }
}

for (let count = 1; count <= TEXT_MAX; count++) {
  const c = defaultChoice('text', 'Exercise 2 › 2.1 Long heading ' + 'word '.repeat(20));
  c.text = { count };
  assertLayoutFits(c, `text ${count}`);
}

for (let cols = TABLE_CMIN; cols <= TABLE_CMAX; cols++) {
  for (const largeRows of [false, true]) {
    const t = defaultTable(1, cols, '0');
    t.largeRows = largeRows;
    t.headers[0] = 'Measured Voltage Across Resistor (mV)';
    if (cols > 1) t.labels[0][1] = 'Short';
    const maxR = maxRowsForTable([t], 0, { headingLines: 2 });
    if (maxR < 1) throw new Error(`Expected >=1 row for ${cols} cols large=${largeRows}`);
    for (const rows of [1, Math.max(1, Math.floor(maxR / 2)), maxR]) {
      const sized = defaultTable(rows, cols, '0');
      sized.largeRows = largeRows;
      sized.headers = [...t.headers];
      sized.labels[0] = [...t.labels[0]];
      const c = defaultChoice('table', 'Exercise 3 › 3.1 Measurements');
      c.table = { tables: [sized], cur: 0 };
      assertLayoutFits(c, `table1 c=${cols} r=${rows} large=${largeRows}`);
    }
  }
}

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
    assert data["checked"] >= 60
