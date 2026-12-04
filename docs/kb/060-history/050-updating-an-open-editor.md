---
summary: >-
  Record (`2026-12-03`): an open editor moves to a newly deployed release by
  itself (version.json beside the bundle, checked with no-cache about every
  3 minutes and on tab focus; saves first and reloads after 30 s idle when
  visible or 5 s while hidden, once per release, with a Reload bar that ×
  defers), and every reload comes back to the same page, zoom and scroll.
---

# Updating an open editor (`2026-12-03`)

**Why.** Students keep the editor open for hours. After a release they should
get the new editor within minutes and keep their work and their place, without
being interrupted mid-keystroke or mid-Alt-Tab (maintainer, `2026-12-03`). Their
work is safe across a reload because a save is the whole PDF (work order,
"Saved work stays readable").

**What changed:**

- `editor/build.mjs` writes `version.json`, `{"version": "<release>"}`, beside
  the bundle. `viewer.js` exports the running release, `RELEASE`, read from
  the bundle's own `?v=` cache key.
- `editor/src/reload.js`, started from `main.js`:
  - `checkForUpdate()` fetches `version.json` with `cache: 'no-cache'` (so
    unchanged checks get `304 Not Modified`) every ~3 minutes (`CHECK_MS` ±
    `15 s` jitter) and on tab focus (at most once per minute). Polling continues
    whenever an update is deferred with `×` or already tried (`TRIED`), so a
    still-newer release resets `deferred` and offers itself. Network trouble
    counts as no update.
  - One state machine `reconcile()` manages both `#lbUpdate` (**Reload** and
    **×** for Later) and the single auto-reload timer (`updateTimer`, triggered
    on activity, visibility, document ready, `state.onIdle`, and annotation
    editor mode changes — no polling retry loop). It shows `#lbUpdate` only when
    visible (preserving `.lb-restore` until the tab is shown), waits until the
    student pauses (`30 s` idle on a visible tab, `5 s` idle while hidden) and
    no modal/Draw mode/Undo bar is active (`2000 ms` backoff otherwise), and
    resets on `input`, `keydown`, `pointerdown`, `scroll`, and passive `wheel`.
    Clicking **×** defers auto-reload for that release.
  - Before reloading, `saveNow()` waits via `whenIdle(10000)` for any running
    save/page change, blurs any focused `.annotationLayer` field and flushes any
    active drawing (`finishEditing(true)`), runs `autosaveNow(false, { force: true })`
    (always persisting when the document has work, clearing `lastHash` if
    IndexedDB fails), and checks `workIsSaved()`. A hidden or idle auto-reload
    re-checks safety and idle timing right after saving. `session.set()`
    verifies persistence in `sessionStorage`, and auto-reload aborts if `TRIED`
    could not be persisted so disabled `sessionStorage` plus a stale cached
    `viewer.html` cannot loop. Concurrent clicks on **Reload** share one
    in-flight promise and disable the button while saving.
  - Before the page goes (`pagehide`, and before an update's reload), pdf.js's
    own place for the view (`updateviewarea`'s `#page=&zoom=` link) is kept in
    the tab's `sessionStorage`, falling back only to public `PDFViewer` getters
    (`currentPageNumber`, `currentScaleValue`) if `updateviewarea` has not yet
    fired; once the document and its saved work are open, `returnToPlace()` goes
    back there with `linkService.setHash()`. `offerRestore({ quiet })` skips
    both the redundant restore bar and `welcome()` on an unedited document
    during a quiet update reload, and the update toast waits until the tab is
    visible so it is not missed while hidden.
- Only editors from this release on update themselves: an editor already open
  on an earlier release has no check and changes only on a reload.

Browser test checks 33 to 42 and 49a to 49g cover it: `version.json`
matches the bundle, a reload returns to the same page, zoom and scroll, nothing
happens for the running release, the bar's Reload keeps the work and the place,
a hidden tab updates by itself quietly, a stale page reloads once without
claiming an update and then only shows the bar, unsaved work (IndexedDB failing)
blocks the reload, a visible tab waits for idle after typing or wheel activity
resets the timer, clicking `×` prevents auto-reload even after hiding the tab, a
newer release resets `×` deferral, active focused fields save before reload,
blocked `sessionStorage` aborts auto-reload without reloading, open modals and
Draw mode defer auto-reload, and quiet update reloads suppress the welcome modal
on unedited documents.
