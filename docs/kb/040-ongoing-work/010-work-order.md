---
summary: >-
  The work order: one "Add page" button opening a window with Image, Text
  and Table tabs beside a live preview (`2026-12-01`, being designed); in `editor/biome.json`, add `coverage.mjs`
  and the download menu's script to Biome's files and drop the HTML
  `tabindex` exemption (the maintainer's, behind a local hook).
always_read: true
---

# Work order

Take these in order. When an item is done, delete it here and, if it was more
than a fix, record it at the end of History.

1. **One "Add page" button with a page picker** (`2026-12-01`, maintainer's
   request, design stage). Replace the toolbar's Image page and Text page
   buttons with one button that opens one window: the controls on the left,
   a live preview of the page on the right. Settled with the maintainer on
   the whiteboard (`2026-12-03`): today's wide exercise picker on top, then
   three tabs, Image, Text and Table, and no templates. Image keeps today's
   grid picker (3 across, 6 down), and its notes box becomes optional,
   ticked by default; without it the images fill the page. Text has 1 to 3 boxes. Table has 1
   to 3 tables (picked `2026-12-03`, the board's idea C): one tab per table,
   each a third of the row, with an × to remove it and a + at the far right
   to add one. Per table the maintainer types the column headings (the
   header row is always on), adds or removes columns and sets the rows to fill
   in (not counting the header). A "Large rows" tick, with the smaller line
   "Room for 2 lines in each row" under it (maintainer, `2026-12-03`), makes
   the body rows twice as high and their boxes multi-line, so a row label
   wraps to 2 lines like the row labels in the book's tip tables. There is no
   "first column labels the rows" tick (dropped `2026-12-03`): what is written
   in a cell decides, as below. A label box
   wraps but stops taking characters at what fits, since moving a label to an
   extra page makes no sense (agreed `2026-12-03`, below). Clicking a table on the preview opens its tab. A text box
   always fills what is left, and the + buttons stop at what fits. Tables
   copy the look of the Typst tables in the book's log book entries: thin
   grey lines, a bold header row, and a fill-in box in every other cell.
   The tabs carry the toolbar's page pictograms, plus a new one for Table:
   the same page outline with a small grid inside. Still open: whether
   cells grow with their text, resizing after adding, and remembering the
   last choice.
   The preview is the page that gets inserted, to scale (`2026-12-03`,
   maintainer's request): the same heading, margins and table look, with
   only hints added (the selected table's outline and tag, "fills the rest
   of the page", "row label"). Board version 5 draws it in pt from the
   numbers below. The board also holds two tidier left panels to pick from:
   headings typed on the page, or a compact strip of headings with a
   three-way first-column choice (plain, labels, large rows). The second is
   dropped (`2026-12-03`); the choice is between the first and the current
   panel. The first is chosen (`2026-12-03`, "way more clean"), with the column
   headings and the row labels both typed straight into the preview, and the
   rule: whatever is written there is fixed text once Add page is pressed, and
   a cell left blank stays a box to fill in later.
   Labels, not data (agreed `2026-12-03`): only the header row and the first
   column take text in the preview; a click on any other cell shows a small
   hint beside it, like the characters-left hint: "Data goes in once the page
   is added". The first column grows to fit its labels. A tip in the panel
   says that typing in the first column makes it a label column. Labels
   cannot be changed once the page is added (agreed `2026-12-03`): pdf.js
   shows a field as a field and invites accidental edits; the check below,
   and deleting and re-adding the page, cover mistakes. For a table page only,
   Add page first opens a check (maintainer, `2026-12-03`): "Check your table
   page", the page exactly as it will be inserted (no hints, written text
   fixed), with Back, which keeps every choice, and Add page. Board version 9
   does all of that on the first panel.
   The table tabs' width and the column list are fine as they are; the column
   list will scroll once there are many. Still open: tables with more than one
   labelling column (an R1 and R2 per row, say).
   Fonts (`2026-12-03`, part of this PR): any character prints, falling back
   to a broad sans font for what Liberation Sans lacks, as Word does.
   Liberation Sans first (it has Latin, Greek and Cyrillic), then Noto Sans,
   then Noto Sans CJK, loaded only when a character needs it; pdf-lib text
   is split into runs by font, and the live hints measure with the same
   fonts. The fonts ship with the extension (maintainer, `2026-12-03`), not
   fetched from elsewhere. They cover the labels and headings of added pages
   and the text students type into any field, which the export flattens with
   Liberation Sans today, so a Chinese character there now prints as an
   empty glyph. Added-page headings already use embedded Liberation Sans
   Bold (`f810899`, PR #9). The Typst-compiled PDF keeps Typst's fonts.
   How it gets built (proposed `2026-12-03`, not yet agreed), in blocks
   that follow the editor's modules and the PDF standard rather than one-off
   code:
   - A new module, `layout.js`, turns the window's choice into a list of
     blocks with rectangles in pt: heading, image box, text box, table
     (header cells, label cells, fill-in cells). It is pure: no DOM, no
     pdf-lib. The heading and "Added page" lines that `insertBlankPage` and
     `insertImagePage` now each repeat become its first block.
   - The window's preview draws those blocks, and `pages.js` draws the same
     blocks with pdf-lib, so the preview matches the page by construction.
     One `insertPage(choice)` replaces the two insert functions.
   - Every box a student writes in is a standard AcroForm text field made
     with pdf-lib and shown by pdf.js's own annotation layer, as today; image
     boxes stay `state.slots`. Table lines copy `logbook_common.typ`: 0.4 pt
     `#888`, 4 pt inset, a bold serif header row (Times, the standard font
     closest to Libertinus), 16 pt fill-in boxes (`#f7f9fb`, 0.5 pt `#aaa`).
     Tall rows hold 32 pt boxes.
   - A label box is Multiline plus DoNotScroll (agreed `2026-12-03`) (field flag bit 24, pdf-lib
     `disableScrolling()`), the standard's way of saying "stop taking text
     when full". pdf.js reads it as `doNotScroll`; `pageFields` in `hints.js`
     keeps it, and such a box gets the single-line treatment: after each
     input or paste, if `fitsAt` fails, the text is cut back to `splitPoint`.
     So the limit only bites at the end of line 2. Such a box shows no
     "~N characters left" hint (maintainer, `2026-12-03`): it just stops
     taking text. Every other box in the PDF keeps its hints. The export's overflow dialog skips these boxes,
     which can never overflow.
   - Metadata (maintainer, `2026-12-03`), on top of what an added page has
     now (`added`, `kind`, `exercise`, `pageId` on the page node; slots and
     images in the Info dict; `LogbookFields` in an export; the parked
     editable layer that opening an export restores): a table page has
     `kind` `table` and keeps its layout (tables, columns, headings, labels,
     large rows) on the page node, and its fill-in fields are named by
     table, row and column, so `LogbookFields` says which cell each answer
     is in and an exported file reopens as it was.
   - Saved work stays readable (maintainer, `2026-12-03`): a student who
     refreshes after a release gets the new editor and their work as it was.
     A save is the whole log book PDF in IndexedDB (`storage.js`: a record
     `{bytes, time}` under the log book's key, older ones under `prev:`), and
     everything the editor knows sits in that PDF. So this PR only adds: new
     keys and a new `kind`, never a renamed or removed key, field name, save
     key or record shape. Pages added before it keep working as they are. A
     test opens a log book saved by the released editor, with an added Text
     and Image page and typed answers, and checks that it opens unchanged.
     The other way round is checked by hand once: a save with a table page,
     opened in the released editor, still opens with its answers.
   - `tools/editor_test.py` checks the layout exhaustively (every choice the
     window allows fits the page, nothing overlaps, the text box keeps at
     least 60 pt) and a label box that refuses a third line.
   - The same PR updates the READMEs (maintainer, `2026-12-03`): added pages
     are drawn by the editor in fixed styles, not by Sphinx and Typst, so a
     change to the book's styles or templates neither reaches a page already
     added nor changes how new ones look. Places: this repository's
     `README.md`, "The editor" (the line listing the buttons, and the
     disclaimer after its first paragraph); in Electronic Instrumentation,
     `book/miscellaneous/logbooks.md` "How it works" (step 2, and a sentence
     after step 3), the Task I6 note in
     `book/manuals/week4/4.1_opamp_basics.ipynb`, and perhaps its staff KB,
     `docs/kb/050-logbooks/010-log-book-entries.md`. `hints.js` says "add a
     Text page", and `tools/editor_test.py` clicks `#lbInsertImagePage` and
     `#lbInsertBlank`; both follow the new button.
   The work is on `claude/add-page-design-notes`, PR #10, one PR for the
   whole button (maintainer, `2026-12-03`), which merges when done. Other
   changes go in PRs of their own.
2. **`editor/biome.json`.** In `files.includes`, add `coverage.mjs`, so
   `pnpm run lint` checks it as it does `build.mjs`, and the download menu's
   script, `../src/sphinx_typst_render/static/*.js`, if Biome accepts a path
   outside `editor/` (untried). Until then both are formatted through standard
   input (Documentation and Verification Rules). Also drop the override that
   turns off `a11y/noNoninteractiveTabindex` for `src/**/*.html`: nothing
   needs it since `0bb7961` removed the viewer's `tabindex`. Then `editor.css`
   and `biome.json` itself, left unformatted on purpose, can be formatted too,
   and `pnpm run check` could check formatting (`biome ci`). A local
   config-protection hook stops agents from editing `biome.json`, so this one
   is the maintainer's.
