---
summary: >-
  Record (`2026-12-04`): kept `1.1.4`'s flexible multi-block composer (vertical
  block cards with reordering, `#` row numbers, 1–6 columns, S/M/L text weights)
  and refined Add page to start blank with no premade layouts or Notes box,
  section or custom page title (printed directly), optional custom subtitle
  (defaulting to "Added page"), and optional per-block labels, while merging in
  the useful features from `1.1.5`/`1.1.6` (live hover/focus image-grid preview,
  in-place Edit page with 30 s Undo, centred table check step, lazy Noto Sans
  fallback, 1-/2-line `DoNotScroll`, simplified reload flow); bumped
  `LogbookPageLayout` to `v: 3` with lossless readers for `v: 0`, `v: 1` and
  `v: 2`; removed binary PDF fixtures under `tests/fixtures/`.
---

# Flexible composer with Edit page, live image grid, and `v: 3` layout (`2026-12-04`)

**Why.** When merging `1.1.6` (`8d7cb6e`) back onto `1.1.4` (`de83b13`), the
maintainer wanted to keep `1.1.4`'s flexible multi-block page composer (vertical
block cards, mixing Text/Image/Table blocks freely, block reordering, `#` row
numbers, 1-column tables, S/M/L text weights) and drop `1.1.5`/`1.1.6`'s
single-kind page restriction and horizontal table tabs (`add_page.js`), while
keeping the genuinely useful improvements from `1.1.5`/`1.1.6`: the live
hover/focus image-grid picker, in-place **Edit page** with 30 s Undo, the
centred table check step, lazy Noto Sans fallback, 1-/2-line `DoNotScroll`, and
the simplified auto-reload flow. Binary test PDFs under `tests/fixtures/` were
also removed from version history as test artefacts.

**What changed:**

- `editor/src/layout.js`: restored `1.1.4`'s pure flexible-block geometry
  (`blocks: [...]` of `text`, `image`, `table`, S/M/L weights, 1–6 table
  columns, `#` row-number column, 1–15 rows, large rows, optional per-block
  labels without premade layouts or Notes defaults), added direct `pageTitle()`
  (section or custom title without `"Text/Image/Table/Page for:"` prefix) and
  wrapping `pageSubtitle()` (custom subtitle or default `"Added page"`),
  `pageSize()` clamping (`300`–`3000` pt with A4 fallback), monotonic block
  `id` / `colIds` / `rowIds`, proportional column widths across typed headers
  and arbitrary body labels (`labels[r][c]`), and explicit logical key helpers
  (`textKey`, `slotKey`, `headerKey`, `cellKey`).
- `editor/src/page_format.js`: bumped `CURRENT_LAYOUT_VERSION` to `3`
  (`{ v: 3, exercise, subtitle?, blocks, fields, slots }`), keeping lossless
  readers for `v: 0` (pre-`1.1.4`), `v: 1` (every `1.1.4` page, now including
  mixed image+table, `#` numbered, and 1-column tables), and `v: 2`
  (`1.1.5`/`1.1.6` image, text, and table pages), while safely disabling Edit
  on future `v > 3`.
- `editor/src/addpage.js`, `editor/src/dialogs.js` & `editor/src/editor.css`
  (and removed `editor/src/add_page.js`): unified flexible Add/Edit page
  composer (`initial`, `pageNumber`, `checkLoss`) that starts Add page blank
  (`blocks: []`, requiring at least one block to insert, removing down to 0
  blocks allowed, no premade layout presets or Notes block), offers a premade
  section title or custom title (`#lbAddExercise` + `#lbAddTitleCustom`) plus
  an always-available optional subtitle (`#lbAddSubtitle`) and optional label
  per block (`#lbBlockLabel`), live hover/focus preview on the `3 × 6` image
  grid (`previewImageGrid`, `.lb-pv-trying` outline), live font hard-stop and
  arbitrary cell labels in table previews, and the centred check step
  (`.lb-check-mode`, **Continue** → **Go back** / **Insert page** or **Apply
  changes**).
- `editor/src/pages.js` & `editor/src/document.js`: wired `addPage()` and
  atomic in-place `editCurrentPage()` (30 s Undo, preserved Ink drawings and
  slot images, `inSequence()` slot stamping) to `v: 3` flexible blocks and
  lazy Noto Sans fallback (`createFontResolver`).
- `tests/test_editor_layout.py` & `tools/editor_test.py` (and removed
  `tests/fixtures/*.pdf`): expanded Node layout and `v: 0`–`v: 4` codec tests;
  replaced checked-in binary PDF fixtures with dynamically generated real PDFs
  in `check_version_compatibility()` covering `v: 0`, `v: 1` (table + mixed
  numbered), `v: 2` (A4 table/image/text on non-A4 sheet), and future `v: 4`.
- Kept `editor/src/reload.js`, `autosave.js`, `text.js`, `hints.js`,
  `export.js`, `build.mjs`, and `toolbar.js` improvements from `1.1.5`/`1.1.6`.

**Checks.** `uv run ruff format --check .` (49 files already formatted);
`uv run pytest --cov --cov-report=xml` (55 passed, 1 skipped — CI-only check in
`tests/test_menu.py`); `(cd editor && pnpm run check)` (Biome 0 errors, release
bundle `7.48 MB`, editor `1.1.6`); `(cd editor && pnpm run coverage)` (`OVERALL:
PASS`, all checks including empty Add-page start, premade/custom title and
subtitle round-trips, and dynamic `v: 0`–`v: 4` compatibility; `editor/src`
coverage: lines `97.0%`, branches `68.1%`, functions `96.4%` across 22 files);
`sonar-scanner` Quality Gate `OK` (`new_coverage` `89.9%`,
`new_duplicated_lines_density` `0.0%`, `new_violations` `0`,
`new_software_quality_high_issues` `0`, total maintainability issues `21` — all
pre-existing in untouched lines, reliability/security/blocker `0`).
