---
summary: >-
  Record (`2026-12-01`): saved work now comes back by itself when a document
  opens, since students skipped the restore button and lost what they typed
  next; the bar says so and offers an older save, Import PDF (asking to export
  first when there is work) and Start fresh, and closes with a small x; an
  import wins over the browser's save, which is kept as an older one;
  Dependabot added for the editor's pinned npm dependencies.
---

# Restoring saved work by itself (`2026-12-01`)

**Why.** The bar used to offer saved work with a "Restore my work" button
while the empty document stayed open and autosave was paused. Students
ignored it and kept typing, so their new work was never saved (maintainer,
`2026-12-01`).

**What changed** (`editor/src/autosave.js` unless named):

- `offerRestore()` opens the saved work at once. `restoreSaved()` keeps
  autosave off (`state.restorePending`) until the save is open, so the empty
  document cannot overwrite it. A save that will not open leaves autosave off
  and the bar says so.
- The bar reads "Your work is restored / From <date>" and offers **Use older
  save** (when there is one), **Import PDF**, **Start fresh** (confirmed, then
  reopens the document as it was served) and a small x (`lbRestoreClose`)
  that only closes it.
- `importPdf()`, used by the bar and the menu, asks first when the document
  holds work: **Export first** (primary) exports, **Overwrite and import**
  opens the file picker. Ctrl+O, handled in `viewer.js`, still opens the
  picker without asking.
- An imported PDF wins over the browser's save: `Viewer.takeImported()` tells
  `offerRestore()` it came from the student, and `keepImport()` stores it as
  the save, keeping the earlier one as an older save.
- `state.ready` is set once restoring is done (or there was nothing to
  restore); the browser test's `wait_editor()` waits for it.
- "Import a PDF…" is "Import PDF" everywhere.

Browser test checks 15 (restored by itself, bar size, x closes it and
autosave runs), 30, 31 (export first, import keeps the file and the older
save) and 32 (start fresh) cover it.

The same branch added `.github/dependabot.yml` (Current Architecture, under
Reference).

**Checks.** `uv run ruff format --check .`; `uv run pytest` (53 passed, 1
skipped); `pnpm run check` (Biome: the same 16 warnings as before, none in
touched lines); `python tools/editor_test.py` and `pnpm run coverage` (all
checks pass). Not run: `sonar-scanner`, not installed in the cloud session.
