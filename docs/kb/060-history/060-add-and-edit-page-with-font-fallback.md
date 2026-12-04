---
summary: >-
  Record (`2026-12-03`): replaced the separate Image/Text page buttons with
  one Add page composer (`layout.js`, `add_page.js`), added atomic in-place
  Edit page with a 30 s Undo bar, R1/R2 multi-column auto-proportioned tables
  with Check step and DoNotScroll 2-line cap, lazy Noto Sans + Noto Sans CJK
  font fallback, safe `dropPageField()`, and Biome cleanup.
---

# Add page, Edit page, table composer and font fallback (`2026-12-03`)

**Why.** Students needed flexible added pages (including Typst-styled tables
with arbitrary labelling columns and 2-line row labels), lossless editing of
already-added pages without losing typed answers or placed images, reliable
deletion of edited fields whose `/AP/N` was dropped by pdf.js, and full
Unicode/CJK support across headings, table labels, live hints and exports.

**What changed:**

- `editor/src/layout.js`: pure A4 (`595.28 × 841.89` pt) geometry engine
  computing heading, image grid (1–3 × 1–6 + optional notes), text (1–3 boxes)
  and table (1–3 tables + trailing text box ≥ 60 pt) blocks, plus
  `computeColumnWidths()` for R1/R2 proportional column sizing without ever
  reordering columns, `maxRowsForTable()`, `canAddTable()`, and `fitsLayout()`.
- `editor/src/add_page.js` and `editor/src/toolbar.js`: replaced
  `#lbInsertImagePage` and `#lbInsertBlank` with `#lbAddPage` (always opens
  fresh on an empty default page) and added `#lbEditPage` beside
  `#lbDeletePage` (enabled only on added pages). The two-pane picker renders a
  live to-scale preview from `layout.js`, supports direct-in-preview editing of
  any header or body cell with a persistent reminder pop-up, switches only
  non-empty cells to the fixed label look, and includes a **Check your table
  page** step before inserting or saving changes.
- `editor/src/pages.js` and `editor/src/document.js`:
  - Unified `insertPage(choice)` and `editCurrentPage()`, storing
    `LogbookPageLayout` on the page dictionary while preserving backward
    compatibility with pre-1.1.5 added `image` and `text` pages.
  - `editCurrentPage()` warns via `askConfirm` if any non-empty field or placed
    image would be dropped or overwritten, atomically replaces the page in-place
    inside `transform()` (preserving matching typed text, placed slot images,
    ink drawings and loose stamps), and shows a 30-second **Undo** + **×** bar
    that restores `beforeBytes` and auto-dismisses on `×`, timeout, or new edits.
  - Added `dropPageField(pl, f)` to remove AcroForm widgets even when `/AP/N`
    is absent or not a `PDFRef`, and snapshotted `state.slots` and
    `state.images` across `transform()` so failed transforms roll back cleanly.
- `editor/build.mjs`, `editor/src/text.js`, `editor/src/export.js`,
  `editor/src/hints.js`:
  - Bundled `@expo-google-fonts/noto-sans` (`NotoSans-Regular.ttf`,
    `NotoSans-Bold.ttf`) and `@docx-editor.dev/fonts-cjk`
    (`NotoSansCJK-Regular.otf`) into `_editor/fonts/` with licenses in
    `THIRD_PARTY_LICENSES.txt`.
  - Added lazy per-document `createFontResolver(pl)` chains (`LiberationSans` →
    `NotoSans` → `NotoSansCJK`, and `TimesRomanBold` → `LiberationSans-Bold` →
    `NotoSans-Bold` → `NotoSansCJK` for table headers), run-splitting, and
    `drawRuns()`. `liveFont()` in `hints.js` lazily loads fallback `FontFace`s
    only when typed text requires them.
  - `hints.js` enforces `DoNotScroll` (`1 << 23`) 2-line cutback with
    `splitPoint()` while keeping `~N characters left` live hints, and
    `export.js` skips `DoNotScroll` fields in the overflow dialog.
- `editor/biome.json` and docs: bumped `$schema` to `2.6.9`, added
  `coverage.mjs` (Biome skips parent paths outside `editor/`), dropped the
  obsolete `src/**/*.html` `noNoninteractiveTabindex` override, and updated
  `README.md` and `docs/kb/`.
