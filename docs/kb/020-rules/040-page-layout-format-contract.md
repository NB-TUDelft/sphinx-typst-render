---
summary: >-
  Standing rule: `LogbookPageLayout` is a versioned contract (`v`); any schema
  change bumps `v`, keeps every legacy version reader (`v0`, `v1`, ...), and
  adds a real filled fixture PDF in `tests/fixtures/` with an Edit-page
  round-trip check.
always_read: true
---

# Page layout format contract

- `LogbookPageLayout` (stored on added PDF pages and mirrored into
  `LogbookFields.pages`) is a versioned format carrying `"v": <int>` (currently
  `v: 2` in `editor/src/page_format.js`).
- Writers only emit the latest version (`v: 2`), which records explicit `fields`
  (`logicalKey -> PDF field name`), `slots` (`r<row>:c<col> -> slot name`), and
  monotonic table `id`, `rowIds`, and `colIds` so cell answers stay bound even
  if AcroForm field names or column/row positions change later.
- Readers for older formats are never removed:
  - `v: 0` (no `LogbookPageLayout`): pre-`1.1.4` image and text pages.
  - `v: 1` (`blocks` array): `1.1.4` composer pages (editable single-kind pages
    translate into `v: 2` on save; unmappable mixed/numbered/1-column pages
    disable **Edit page** with an explanation rather than dropping content).
  - `v: 2`: explicit `fields` / `slots` lookup with zero field-name parsing.
    Its kind section also holds the block headings: `image.label`,
    `image.notesLabel`, `text.labels[]`, `table.tables[i].label` and
    `table.notesLabel` (absent means the default: none above a block,
    `Notes:` above a notes box; an empty string means no heading). A `v: 1`
    block's `label` maps onto these, so a `1.1.4` "Notes" heading survives an
    edit.
- `v: 2` was settled at the `1.1.5` release; the heading fields were added to it
  before that release, so no page in a student's hands lacks them by design.
  From `1.1.5` on, every change follows the steps below.
- An added page takes the size of the document's first page (an edited page
  keeps its own size), falling back to A4 when a side is outside
  `300`–`3000` pt. The size is not stored in the layout: it is the PDF page's
  own `MediaBox`.
- Any release or PR that changes the stored layout schema or AcroForm/slot
  structure must:
  1. Increment `CURRENT_LAYOUT_VERSION` (`v`).
  2. Keep every earlier version's translator/reader working.
  3. Add a small real filled fixture PDF for that release under
     `tests/fixtures/` and verify **Edit page** preserves its answers and
     metadata in `tools/editor_test.py`.
