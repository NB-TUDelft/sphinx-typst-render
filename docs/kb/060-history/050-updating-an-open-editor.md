---
summary: >-
  Record (`2026-12-03`): an open editor moves to a newly deployed release by
  itself (version.json beside the bundle, read uncached every 5 minutes and
  when the tab is shown; saves first; reloads by itself only when hidden,
  saved and not in a dialog or drawing, once per release, else a Reload bar),
  and every reload comes back to the same page, zoom and scroll.
---

# Updating an open editor (`2026-12-03`)

**Why.** Students keep the editor open for hours. After a release they should
get the new editor and keep their work and their place, without knowing a
release happened (maintainer, `2026-12-03`). Their work is safe across a
reload because a save is the whole PDF (work order, "Saved work stays
readable").

**What changed:**

- `editor/build.mjs` writes `version.json`, `{"version": "<release>"}`, beside
  the bundle. `viewer.js` exports the running release, `RELEASE`, read from
  the bundle's own `?v=` cache key.
- `editor/src/reload.js`, started from `main.js`:
  - `checkForUpdate()` fetches `version.json` with `cache: 'no-store'` every
    5 minutes (`CHECK_MS`) and when the tab is shown again. A static site
    cannot push, so the editor asks. Network trouble counts as no update.
  - On a different release it saves (`autosaveNow()`, after waiting for a
    save or page change already running) and checks `workIsSaved()`, new in
    `autosave.js`. A hidden tab then reloads by itself, unless a dialog is
    open, the Draw tool is on, or it already tried for that release in this
    tab (a stale cache cannot make it loop). Otherwise a bar, `#lbUpdate`,
    offers **Reload** and an x for later; it replaces the restore bar, which
    comes back after the reload. A tab whose autosave is off (open in another
    tab) or whose save failed never reloads and says why.
  - Before the page goes (`pagehide`, and before an update's reload), pdf.js's
    own place for the view (`updateviewarea`'s `#page=&zoom=` link) is kept in
    the tab's `sessionStorage`; once the document and its saved work are open,
    `returnToPlace()` goes back there with `linkService.setHash()`. After an
    update a toast names the new version, only if it is the one now running.
- Only editors from this release on update themselves: an editor already open
  on an earlier release has no check and changes only on a reload.

Browser test checks 33 to 40 cover it: `version.json` matches the bundle,
a reload returns to the same page, zoom and scroll, nothing happens for the
running release, the bar's Reload keeps the work and the place, a hidden tab
updates by itself, a stale page (version.json newer than the page it serves)
reloads once without claiming an update and then only shows the bar, and work
that cannot be saved (IndexedDB failing) blocks the reload. The test serves a
new release by rewriting the page's `?v=` and `version.json`.

**Checks.** `uv run ruff format --check .`; `uv run pytest --cov` (53 passed,
1 skipped); `pnpm run check` (Biome: the same 16 warnings as before, none in
touched lines); `pnpm run coverage`, which runs `tools/editor_test.py` (all
checks pass; `reload.js` 182 of 184 lines, all but the 5-minute timer's
callback). Not run: `sonar-scanner`, not installed in the cloud session.
