---
summary: >-
  Record (`2026-12-03`): replaced the separate Image/Text page buttons with
  one Add page composer (`layout.js`, `add_page.js`), added atomic in-place
  Edit page with a 30 s Undo bar, multi-column auto-proportioned tables with
  editable headers/labels, Check step, and 1-or-2-row DoNotScroll hard stops,
  lazy Noto Sans font fallback (`~7.45 MB` bundle, no CJK), safe
  `dropPageField()`, and Biome cleanup.
---

# Add page, Edit page, table composer and font fallback (`2026-12-03`)

**Why.** Students needed flexible added pages (including Typst-styled tables
with arbitrary labelling columns and 1- or 2-row no-scroll cells), lossless
editing of already-added pages without losing typed answers or placed images,
reliable deletion of edited fields whose `/AP/N` was dropped by pdf.js, and
Greek/math/extended-Latin support across headings, table labels, live hints and
exports without inflating download traffic.

**What changed:**

- `editor/src/layout.js`: pure A4 (`595.28 × 841.89` pt) geometry engine
  computing heading (`maxHeadingLines()` shared with PDF generation), image
  grid (1–3 × 1–6 + optional notes), text (1–3 boxes) and table (1–3 tables
  with stable `id`s + trailing text box ≥ 60 pt) blocks, plus
  `computeColumnWidths()` for proportional column sizing from each column's
  longest typed header or row label without reordering columns,
  `maxRowsForTable()`, and `canAddTable()`.
- `editor/src/add_page.js`, `editor/src/toolbar.js`, `editor/src/dialogs.js`,
  `editor/src/state.js`, `editor/src/main.js`, `editor/src/util.js`,
  `editor/src/editor.css`: replaced the separate Image/Text page buttons with
  one **Add page** composer (always opens fresh on Image 1 × 1 with notes) and
  added **Edit page** beside **Delete page** (enabled only on added pages,
  with `exerciseSelect()` preserving custom exercise names). The two-pane
  picker renders a live to-scale preview from `layout.js`, supports direct
  editing of any header or body cell with a persistent reminder pop-up,
  hard-stops overflowing labels via `fitLabelPrefix()` against `liveFont()`
  metrics after column re-proportioning (`Cell is full`), switches only
  non-empty cells to the fixed label look, and includes a **Check your table
  page** step before inserting or saving changes. Shared modal focus trapping
  (`trapFocus()`), SVG icon creation (`svgIcon()`), and `updatePageButtons()`
  were cleaned up alongside.
- `editor/src/pages.js`, `editor/src/document.js`, `editor/src/reload.js`, and `editor/src/autosave.js`:
  - Unified adding and editing (`editCurrentPage()`), storing only the active
    kind's configuration in `LogbookPageLayout` while remaining backward
    compatible with pre-1.1.5 added `image` and `text` pages.
  - Table fields and logical edit keys use stable per-table IDs (`t<id>`) so
    deleting an earlier table during Edit preserves later tables' filled
    answers; regular rows and fill-in headers are single-line `DoNotScroll`,
    while `Large rows` body cells are 2-line multiline `DoNotScroll`, and label
    wrapping matches `cell.box.w - 2 * PAD`.
  - `editCurrentPage()` confirms before dropping or overwriting non-empty
    fields or placed images, atomically replaces the page in-place inside
    `transform()` (preserving matching typed text, placed slot images via
    `stampImage()`, ink drawings and loose stamps), and shows a 30-second
    **Undo** + **×** bar (`#lbEditUndo`) that blocks auto-reload in `reload.js`,
    survives `.lb-restore` / `#lbUpdate` notices, waits for idle before
    reverting, and auto-dismisses on `×`, timeout, new edits, or fresh document
    loads (`main.js`, `autosave.js`).
  - Added `dropPageField(pl, f)` to remove AcroForm widgets even when `/AP/N`
    is absent or not a `PDFRef`, reset `state.reopening` reliably in
    `reopen()`'s `finally` block, increment `state.opCount` only after reopen
    succeeds, and snapshotted `state.slots` and `state.images` across
    `transform()` so failed transforms roll back cleanly.
- `editor/build.mjs`, `editor/package.json`, `editor/src/text.js`,
  `editor/src/export.js`, `editor/src/hints.js`:
  - Bundled `@expo-google-fonts/noto-sans` (`NotoSans-Regular.ttf`,
    `NotoSans-Bold.ttf`, ~1.2 MB combined, fetched lazily only when needed)
    into `_editor/fonts/` with licenses in `THIRD_PARTY_LICENSES.txt`; omitted
    Noto Sans CJK to keep the editor bundle ~7.45 MB total and avoid multi-MB
    browser downloads (unrecognized glyphs safely fall back to `?`).
  - Added lazy per-document `createFontResolver(pl)` chains (`LiberationSans` →
    `NotoSans` Regular and Bold, plus `TimesRomanBold` → `LiberationSans-Bold` →
    `NotoSans-Bold` for table headers), run-splitting, page-cached PDF font
    resource keys (`runFontKey()`) in `drawRuns()` and `exportContext()`, and
    cache eviction on failed font fetches.
  - `liveFont()` in `hints.js` probes LiberationSans's SFNT `cmap` table
    (`sfntHasGlyph`) so 2D `<canvas>` OS font substitution cannot hide missing
    glyphs and lazy-loads browser `FontFace` instances (`LbLiberation` and
    `LbNoto`) once with deduplicated callbacks. Inside `hintBox()`,
    `enforceDoNotScroll()` enforces hard character auto-stop on 1- and 2-line
    `DoNotScroll` cells by binary-searching code points against `fitsAt()` and
    live `<textarea>` `scrollHeight <= clientHeight + 1` (so decimals and
    sentences on line 2 are preserved without sentence-splitting truncation)
    while keeping `~N characters left` hints. `export.js` checks `DoNotScroll`
    boxes against `MIN_PT` (`6 pt`) so editor-capped answers pass without
    prompting while externally overfilled boxes are caught by the overflow
    dialog.
- `editor/biome.json` and docs: bumped `$schema` to `2.6.9`, included
  `coverage.mjs`, dropped the obsolete `src/**/*.html` `noNoninteractiveTabindex`
  override, and updated `README.md` and `docs/kb/`.

**Checks.** Verified after final edits: `pnpm --dir editor run check` (Biome 0
errors across 27 files, `_editor/` `7.45 MB`), `uv run python
docs/kb/housekeeping.py --check`, `uv run ruff format --check .`, `uv run pytest
-q` (including `tests/test_editor_layout.py` exhaustive A4 bounds and
non-overlap checks), and `uv run --with playwright --with pypdf python
tools/editor_test.py` (checks `17a`, `22a`, `43`–`48`, and `49h` covering fresh Add page,
arbitrary-column table preview hard-stop & auto-width, Check step, 1-/2-line
`DoNotScroll` with sentence punctuation, lazy `NotoSans` fallback and
unsupported `?` fallback, Table export reopen round-trip, Edit image/table/ink
lossless preservation, deleting Table 1 keeping Table 2 answers, Edit Undo bar
safety, and legacy pre-1.1.5 `image` + `text` compat).
