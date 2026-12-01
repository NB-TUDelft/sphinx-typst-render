---
summary: >-
  The work order: one "Add page" button with a picker of page kinds and
  templates (`2026-12-01`, being designed); in `editor/biome.json`, add `coverage.mjs`
  and the download menu's script to Biome's files and drop the HTML
  `tabindex` exemption (the maintainer's, behind a local hook).
always_read: true
---

# Work order

Take these in order. When an item is done, delete it here and, if it was more
than a fix, record it at the end of History.

1. **One "Add page" button with a page picker** (`2026-12-01`, maintainer's
   request, design stage). Replace the toolbar's Image page and Text page
   buttons with one button that opens a picker: an image, a text block or a
   table (rows and columns chosen, every kind with a default size), or a
   template: the two pages there are now, and a new page with two tables and
   text (one table and text when two do not fit). The overlay's layout is
   being designed with the maintainer on a whiteboard first; work starts on a
   new branch from `main` once the current branch is merged.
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
