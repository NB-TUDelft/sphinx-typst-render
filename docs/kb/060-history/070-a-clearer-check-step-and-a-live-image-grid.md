---
summary: >-
  Record (`2026-12-04`): the Add/Edit page dialog's check step for tables now
  hides the controls, puts the page in the middle with a heading above it and a
  Go back / Insert page (Apply changes when editing) bar below it, since the old
  step barely changed the screen; the first step's button reads Continue for
  tables; moving over or tabbing through the image grid shows that grid on the
  page before it is chosen. Browser-test check 43a added, 44c and 47b extended.
---

# A clearer check step and a live image grid (`2026-12-04`)

**Why.** The maintainer, trying 1.1.5 on the book: after Save changes on a
table page, the check step changed the screen too little and read as if nothing
had happened. They asked for the page in the middle with a bar below it, and for
the page preview to follow the image grid as the pointer moves over it (3 × 4,
then 3 × 5), not only after a click.

**What changed** (`editor/src/add_page.js`, `editor/src/editor.css`):

- Check step (tables only, as before): the dialog gets `lb-ap-checking`, which
  hides the left pane; the right pane shows a heading (`.lb-ap-chkhd`), the page
  centred, and a bar (`.lb-ap-chkbar`) with `#lbAddPageBack` "Go back" and
  `#lbAddPageConfirm` "Insert page" (Add) or "Apply changes" (Edit). The first
  step's `#lbAddPageOk` reads "Continue" for a table, as it leads to the check;
  other kinds keep "Add page" / "Save changes" and save at once. Escape still
  goes back.
- Image grid: `previewImageGrid()` renders the preview with the grid under the
  pointer or focus, then restores the chosen grid in the dialog's state; the
  page gets a dashed `lb-ap-trying` outline and the caption says "click to
  choose". Leaving the grid shows the chosen grid again.

**Tests** (`tools/editor_test.py`): 43a (hover shows 2 slots and the outline,
leaving shows 1, focus also previews, the chosen cell stays 1 × 1); 44c now
also checks the left pane is hidden, the page is centred in the dialog, the bar
is below it inside the dialog, and the confirm label; 47b checks "Apply
changes".
