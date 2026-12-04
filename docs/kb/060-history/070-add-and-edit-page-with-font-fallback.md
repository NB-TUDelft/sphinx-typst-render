---
summary: >-
  Record (`2026-12-04`): unified "Add page" & "Edit page" composer (Image,
  Text, Table), lazy Noto Sans font fallback (`7.46 MB` bundle without CJK),
  1-/2-line `DoNotScroll` auto-stop, and versioned `v: 2` `LogbookPageLayout`
  with `v: 0`/`v: 1` readers and `tests/fixtures/` round-trip tests. Added
  pages take the document's page size and keep `1.1.4`'s block headings.
---

# Unified Add/Edit page, Noto Sans fallback, and versioned page layout (`2026-12-04`)

**Why.** Replaced separate Image/Text page buttons with one unified **Add page**
/ **Edit page** composer supporting tables, lazy Noto Sans font fallback for
subscripts, Extended Latin, polytonic Greek and Cyrillic (math signs such as
≈ √ ∞ come from Liberation Sans; Noto lacks them) without CJK fonts,
atomic in-place page editing with 30 s Undo, and a durable versioned
`LogbookPageLayout` (`v: 2`) so older pages never break across releases.

**What changed:**

- `editor/src/layout.js` & `editor/src/add_page.js`:
  - Pure layout engine, in PDF points, for Image (`1×1`–`3×6` + optional Notes), Text
    (`1`–`3` boxes), and Table (`1`–`3` tables of `2`–`6` columns, optional
    2-line `largeRows`, proportional column widths from typed headings/labels,
    + trailing notes box), plus a "Check your table page" confirmation step.
  - Permanent monotonic table `id`, `colIds`, and `rowIds` so cell bindings
    survive future edits.
  - Page size from the document (`pageSize()`: page 1 for Add, the page
    itself for Edit, A4 when a side is outside `300`–`3000` pt). Limits follow
    the page: image rows stop where a slot would drop under `MIN_IMG_H`
    (`maxImageRows`), text boxes where one would drop under `MIN_TEXT_H`
    (`maxTextCount`), table rows and tables where the notes box would
    (`maxRowsForTable`, `canAddTable`); `fitToPage()` trims a choice when the
    exercise heading or a page switch takes room. The preview scales with the
    page through `--lb-ap-k`.
  - Optional one-line block headings, as `1.1.4` had: above the images and
    their notes, each text box, each table and the table page's notes box
    (`Notes:` by default). They are drawn as `label` blocks (9 pt bold,
    ellipsis when too wide) and `1.1.4` pages bring theirs into Edit.
- `editor/src/page_format.js`, `editor/src/document.js`, `editor/src/pages.js`,
  `editor/src/toolbar.js`:
  - Writes `v: 2` `LogbookPageLayout` with explicit `fields` (`logicalKey ->
    AcroForm field name`) and `slots` (`r<row>:c<col> -> slot name`) maps.
  - Versioned readers for `v: 0` (pre-`1.1.4` image/text) and `v: 1` (`1.1.4`
    `blocks` pages); unmappable `1.1.4` pages (mixed image+table, numbered, or
    1-column tables) disable **Edit page** (`aria-disabled="true"`) with an
    explanatory toast rather than silently risking answers.
  - Atomic in-place `editCurrentPage()` with 30 s Undo (`#lbEditUndo`),
    preservation of Ink drawings and placed images, and `dropPageField()` to
    remove fields missing `/AP/N`.
- `editor/build.mjs`, `editor/src/text.js`, `editor/src/hints.js`,
  `editor/src/export.js`:
  - Lazy `@expo-google-fonts/noto-sans` WOFF/TTF slices (Regular + Bold; CJK
    dropped per maintainer decision) loaded only when Liberation Sans lacks a
    glyph that Noto has: `build.mjs` passes Noto's character ranges in as
    `__NOTO_RANGES__`, so Chinese text, say, fetches nothing (maintainer's
    option B; subsetting Noto, option C, was declined); `1`-line and `2`-line `DoNotScroll` auto-stop with live hints and no
    spurious export overflow prompt.
- `tests/test_editor_layout.py`, `tests/fixtures/added-page-v1.1.{3,4,5}.pdf`,
  `tools/editor_test.py`, and `docs/kb/020-rules/040-page-layout-format-contract.md`:
  - Node layout & codec tests, real per-release fixture PDFs (`v1.1.3` `v0`,
    `v1.1.4` `v1`, `v1.1.5` `v2`), browser checks `17a`, `22`–`26`, `43`–`48`,
    `49h`, and `50a`–`50c`. The layout sweep covers A4, Letter, landscape A4
    and the `170 × 135 mm` test sheet, with and without headings, and checks
    that each limit is the real one.

**Review & split notes.** Originally prepared on #16 and split after review
into PR #17 (reverts of `e5e88ec`/`b2b2762`), PR #18 (simplified `reload.js`),
and this PR (Add/Edit page, Noto Sans fallback, and `v: 2` durable format),
leaving `editor/biome.json` and the maintainer's work-order item untouched.

**Checks.** `uv run ruff format --check .` (`46` files formatted);
`uv run pytest --cov --cov-report=xml` (`55 passed, 1 skipped` — skipped check
enforced in CI only); `pnpm --dir editor run check` (`0` errors, release
bundle `7.46 MB`, `pdf.js 6.5.438`); `pnpm --dir editor run coverage`
(`OVERALL: PASS`, all browser checks `00`–`50c` including `tests/fixtures/`
`v1.1.3`, `v1.1.4`, and `v1.1.5` round-trips). `sonar-scanner` runs in CI.
