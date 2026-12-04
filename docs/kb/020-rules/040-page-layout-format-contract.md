---
summary: >-
  Standing rule: `LogbookPageLayout` is a versioned contract (`v`, currently
  `v: 3` flexible blocks); any schema change bumps `v`, keeps every legacy
  version reader (`v0`, `v1`, `v2`, ...), and verifies Edit-page round-trips
  with dynamically built test PDFs in `tools/editor_test.py` (never binary
  PDFs committed under `tests/fixtures/`).
always_read: true
---

# Page layout format contract

- `LogbookPageLayout` (stored on added PDF pages and mirrored into
  `LogbookFields.pages`) is a versioned format carrying `"v": <int>` (currently
  `v: 3` in `editor/src/page_format.js`).
- Writers only emit the latest version (`v: 3`), which stores `exercise`
  (chosen section title or custom title), optional `subtitle` (omitted when
  default `"Added page"`), `blocks` (any ordered mix of `text`, `image`, and
  `table` blocks with optional per-block `label`, monotonic block `id`s, and
  table `rowIds`/`colIds`), plus explicit `fields` (`logicalKey -> PDF field
  name`) and `slots` (`img:<blockId>:r<row>:c<col> -> slot name`) maps so
  answers and placed images stay bound across block reorders and edits without
  parsing AcroForm field names.
- Readers for older formats are never removed:
  - `v: 0` (no `LogbookPageLayout`): pre-`1.1.4` image and text pages.
  - `v: 1` (`blocks` array, no `v`): `1.1.4` flexible composer pages — every
    page type (including mixed image+table pages, `#` numbered tables, and
    1-column tables) translates losslessly into `v: 3` on save.
  - `v: 2` (`kind: 'image' | 'text' | 'table'`): `1.1.5` / `1.1.6` single-kind
    pages — every kind (including arbitrary table cell labels and block
    headings) translates losslessly into `v: 3` on save.
  - `v: 3`: flexible `blocks` array with explicit `fields` / `slots` lookup.
  - `v > 3`: safely disables **Edit page** with an explanation rather than
    corrupting pages from a newer editor release.
- An added page takes the size of the document's first page (an edited page
  keeps its own size), falling back to A4 when a side is outside
  `300`–`3000` pt. The size is not stored in the layout: it is the PDF page's
  own `MediaBox`.
- Any release or PR that changes the stored layout schema or AcroForm/slot
  structure must:
  1. Increment `CURRENT_LAYOUT_VERSION` (`v`).
  2. Keep every earlier version's translator/reader working.
  3. Verify **Edit page** round-trips for every supported version in
     `tests/test_editor_layout.py` and `tools/editor_test.py` using dynamically
     generated PDFs inside the test run's temporary directory — do **not**
     commit binary test PDFs under `tests/fixtures/`.
