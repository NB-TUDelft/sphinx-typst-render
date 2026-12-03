---
summary: >-
  Record (`2026-12-03`): replaced the separate Image page and Text page toolbar
  buttons with one flexible "Add page" composer (`addpage.js`, pure `layout.js`)
  where students combine, configure and reorder Text, Image and Table blocks on
  one page beside a live to-scale preview; added table fields with inline fixed
  headings/row labels, "Large rows" multi-line DoNotScroll cells, a table check
  step, structured `LogbookPageLayout` metadata, and a fix for deleting pages
  with edited form fields.
---

# Flexible Add page composer and table fields (`2026-12-03`)

**Why.** Students needed a way to add structured data tables (for example,
measurements across multiple samples) and flexibly arrange text boxes, image
grids, and tables together on a single added page rather than choosing between
fixed single-purpose Text and Image pages (maintainer, `2026-12-03`).

**What changed:**

- `editor/src/layout.js` (pure geometry, no DOM or `pdf-lib`): computes block
  rectangles in PDF points for any stack of `text` (S/M/L flex weights, at
  least 60 pt), `image` (1×1 up to 3×6 grid), and `table` (1–6 columns, 1–15
  data rows, optional narrow 26 pt `#` row-number column, optional `largeRows`,
  first column widening for row labels) blocks
  on any page size, rejecting overflowing combinations (`fits: false`).
- `editor/src/addpage.js` & `editor/src/dialogs.js`: replaces `askTextPage` and
  `askImagePage` with `askAddPage`, a two-column modal with the exercise picker,
  quick-start presets (`Text`, `Images`, `Table`), `+ Text` / `+ Images` /
  `+ Table` buttons (disabled when full), reorderable (`↑`/`↓`) and removable
  (`×`) block cards, and a live to-scale preview built from `layout.js`.
  - In table blocks, column headings and first-column row labels are typed
    directly in the preview and become fixed text once added; blank cells stay
    fillable AcroForm fields, and clicking non-label data cells shows
    "Data goes in once the page is added".
  - Any page containing a table passes through a "Check your table page" view
    (no inputs or hints, Back keeps every choice) before insertion.
- `editor/src/pages.js`: unified `insertPage()` renders every block from
  `layout.js` using embedded Liberation Sans Bold/Regular for headings, labels
  and fixed table text, standard AcroForm fields (`added_tbl_<pageId>_t<n>_...`)
  and `state.slots` for image grids. Also fixes `deleteCurrentPage()` to remove
  a deleted page's fields directly from `AcroForm` (`dropPageField`) instead of
  calling `pdf-lib`'s `form.removeField()`, which throws
  `Unexpected N type: undefined` when `pdf.js` saved an edited field without a
  normal appearance stream (`/AP/N`).
- `editor/src/text.js`, `editor/src/hints.js`, `editor/src/export.js`: added
  `DO_NOT_SCROLL` (PDF field flag bit 24) and `fitPrefix()` so Large-rows table
  cells wrap to 2 lines and stop taking characters cleanly without a
  characters-left hint or an export overflow prompt.
- `editor/src/state.js`, `editor/src/document.js`, `editor/src/export.js`:
  persists added-page block metadata under `LogbookPageLayout` on the page node
  and mirrors it into `LogbookFields.pages` on export, leaving template-page
  exports byte-identical.
- `editor/src/toolbar.js` & `editor/src/main.js`: replaced `#lbInsertImagePage`
  and `#lbInsertBlank` with `#lbAddPage`, and updated `README.md`.

Browser test checks 17, 22, 26, 34 were updated for `#lbAddPage`, and checks
43–48 were added covering `layoutPage()` exhaustively, mixed
table+image+text composition/reordering/check step, export and reopen of table
cells and layout metadata, Large-rows `DoNotScroll`, and deleting filled
table/mixed pages.

**Checks.** `uv run ruff format --check .` (44 files formatted); `uv run pytest
--cov --cov-report=xml` (53 passed, 1 skipped, KB index check passing);
`(cd editor && pnpm run check)` (0 errors; 0 warnings in new/touched JS files;
release bundle `6.24 MB`, editor `1.1.4`, `pdf.js 6.5.438`);
`(cd editor && pnpm run coverage)` (55/55 browser test checks PASS, `editor/src`
coverage 95.8% lines / 69.5% branches / 93.9% functions);
`tools/compare_exports.py` against pre-change baseline (`MATCH`); `sonar-scanner`
Quality Gate `OK` (`new_coverage` 91.9%, `new_violations` 0,
`new_duplicated_lines_density` 0.0%).

