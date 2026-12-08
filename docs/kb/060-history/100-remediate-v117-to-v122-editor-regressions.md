---
summary: >-
  Record (`2026-12-08`): audited `1.1.7`–`1.2.2` (weekly highlight switch times,
  per-slot image hover, Simple/Advanced composer, image height slider `v: 4`,
  5-module composer split, crisp `--pv-zoom` preview zoom, multi-tab handoff,
  toolbar save dot) and remediated its bugs and regressions: preserved block IDs
  and removed silent text-box injection in Simple Edit mode, fixed the mode
  switch, anchored modal footer buttons inside the card, moved the Autosave
  badge back beside Export PDF with `lb-c2` `aria-label` sync, restored optional
  `#lbAddSubtitle` (empty default), separated Esc/backdrop draft retention from
  Cancel discard + Advanced Reset, fixed 3-tab BroadcastChannel split-brain and
  document-switch save-tracker leaks, replaced `await`-in-loop in `pages.js`,
  fixed cursor-anchored zoom and listener cleanup in `panzoom.js`, prevented
  periodic autosave ticks from dropping Add/Edit/Delete page clicks in
  `pages.js`, expanded E2E coverage (`97.3%` lines), and passed Ruff, pytest,
  Biome, Playwright, and the SonarQube Quality Gate (`OK`).
---

# Remediating `1.1.7`–`1.2.2` editor regressions (`2026-12-08`)

**Why.** Between `1.1.6` (`3fc2a24`) and `1.2.2` (`eb67e54`), six releases added
useful capabilities — `:highlight-weekly:` switch times (`1.1.7`), per-slot
image hover (`1.1.7`), Simple/Advanced composer modes and bounded image height
`heightFrac` (`v: 4`, `1.1.8`), a 5-module composer split (`1.1.9`), crisp
container-query preview zoom, in-memory Add-page drafts, silent multi-tab
autosave handoff, and a compact toolbar save dot (`1.2.0`–`1.2.2`) — while
introducing live bugs, visual regressions, unannounced removals, and
quality-gate drift with no knowledge-base updates.

**What changed (on `claude/fix-v122-regressions`, branched from `v1.2.2`):**

- **Simple/Advanced composer (`editor/src/composer_simple.js`,
  `composer_controls.js`, `addpage.js`):**
  - Preserved existing block IDs for tables and trailing text boxes inside
    `seedSimpleFromBlocks()` and allocated new Simple table IDs with
    `nextBlockId()`, fixing live Edit-page data loss where editing an Advanced
    `[Table, Text(md)]` page rewrote the text block ID to `'3'` and wiped
    student notes.
  - Added an explicit **Include text box below** checkbox
    (`#lbSimpleTableIncludeText`) and table-cell hint in Simple Table mode (and
    an optional **Text box title** input `#lbSimpleImageNotesLabel` in Simple
    Image mode, drawing from `1.1.5`'s composer), stopping Edit page from
    silently injecting a text box onto 2- or 3-table pages that had none.
  - Fixed `renderModeSwitch()` so clicking the already-active **Simple** or
    **Advanced** button is a no-op instead of toggling away.
  - Restored the modal heading (`<h2>Add page</h2>` / `<h2>Edit page N</h2>`),
    the optional `#lbAddSubtitle` input (keeping `DEFAULT_SUBTITLE = ''` so
    existing `v: 3` subtitles stay editable without auto-printing `"Added
    page"`), an Advanced **Reset** button (`#lbAdvClear`), and clear draft
    semantics: accidental dismiss (`Escape` / backdrop click) retains the
    in-memory draft, explicit **Cancel** discards it, and `addDraftKey()` keys
    only on string document IDs (`state.saveKey || state.id || null`) so
    detached `PDFDocumentProxy` objects are never retained.
- **Modal footer & toolbar save badge (`editor/src/editor.css`, `toolbar.js`,
  `status.js`):**
  - Replaced `position: absolute; bottom: 0; transform: translateY(50%)` and
    `overflow: visible` on `.lb-modal.lb-add-modal` (which let `Cancel` /
    `Add page` hang halfway outside the dialog card) with a non-scrolling flex
    footer inside `overflow: hidden`.
  - Moved `#lbSaveBadge` back inside `.lb-right` beside `Export PDF` (restoring
    `.lb-right { margin-left: auto; }` and dropping `.lb-status { margin: 0
    auto; }`), removed `tabindex="0"` from the non-interactive `<span
    role="status">`, and called exported `syncBadgeA11y()` from `toolbar.js`'s
    `compact()` so `aria-label` updates reliably whenever `lb-c2` toggles.
  - Resolved all 15 CSS `noDescendingSpecificity` warnings added since `1.1.6`
    (returning `editor.css` from 40 to its `1.1.6` baseline of 25 warnings).
- **Multi-tab handoff, pan/zoom & page sizing (`editor/src/main.js`,
  `autosave.js`, `panzoom.js`, `pages.js`):**
  - Tagged BroadcastChannel messages with per-tab `tabId` and `to` recipients so
    `stepped-down` wakes only the claiming tab, added deterministic
    focus/`tabId` `ownerRank` election on `release` (eliminating 3-tab
    split-brain), returned `'adopted' | 'current' | 'deferred'` from
    `adoptNewerSave()` so a busy/failed adoption never clears `state.otherTab`,
    and added `resetSaveTracker()` on document load so `lastWriteTime` /
    `lastWriteLength` never leak across documents.
  - Fixed `panzoom.js` `Ctrl+wheel` anchoring to keep the point under the cursor
    stationary, exposed `destroy()` (called from `addpage.js`'s `st.close()`),
    updated its stale comment, and replaced `window.` with `globalThis.` (also
    in `composer_controls.js`).
  - Replaced the sequential `await doc.getPage(i)` loop in `pages.js`'s
    `documentPageSize()` with `Promise.all` (Editor code conventions), and added
    `acquireModal()` so clicking Add/Edit/Delete page during a 3-second periodic
    autosave tick waits briefly for `whenIdle()` instead of silently dropping
    the click.
- **SonarQube & quality-gate clean-up (`editor/src/`, `src/sphinx_typst_render/_overview.py`,
  `tests/test_editor_v12.py`, `tools/editor_test.py`):**
  - Replaced the `Math.random()` fallback in `main.js`'s `tabId` with
    `globalThis.crypto.getRandomValues`, marked `document.fonts?.ready?.then()`
    with `void` and `globalThis.addEventListener` in `toolbar.js`, replaced the
    backtracking `/(optional)$/` regex in `composer_controls.js` with `endsWith`
    + `slice`, extracted the nested ternary in `addpage.js`, grouped DOM params
    in `composer_preview.js`'s `applyTableCellInput()`, and listed explicit
    transition properties on `.lb-ov-btn` in `editor.css`.
  - In `_overview.py`, extracted `_WEEKLY_FMT = "%Y-%m-%dT%H:%M"`, annotated
    bare `dict` generics as `dict[str, Any]`, and typed `option_spec` with
    `ClassVar`.
  - Split composite assertions in `tests/test_editor_v12.py` and
    `tools/editor_test.py`, deduplicated repeated selectors/strings in
    `tools/editor_test.py`, and extracted `_make_recorder()`,
    `_check_restore_after_reload()`, and `_check_image_page_and_slot_hover()`
    from `run_suite()`.
- **Tests & documentation (`tests/test_editor_v12.py`, `tools/editor_test.py`,
  `README.md`, `docs/kb/`):**
  - Replaced the tautological `assert(... || true)` check in
    `tests/test_editor_v12.py` with real pan/anchor/`destroy()` assertions and
    removed an unused `shutil` import from `tools/editor_test.py`.
  - Extended `tools/editor_test.py` with checks for modal footer containment,
    idempotent mode buttons, preview pan/zoom shortcuts, `Escape` draft vs.
    `Cancel` discard + Advanced Reset, subtitle editing/undo, Simple-mode ID
    preservation & 2-table no-injection (`47f`), dynamic `v: 3` round-trip
    compatibility (`50c2`), toolbar badge position & `lb-c2` `aria-label` sync
    (`51`), and 3-tab BroadcastChannel handoff (`52`).
  - Updated `README.md`, `Page layout format contract` (`v: 4` and majority page
    size), and `Current Architecture` (5-module composer and multi-tab handoff).

**Checks run:**

- `uv run ruff format --check .` — PASS (`51` files already formatted).
- `uv run ruff check src/sphinx_typst_render/_overview.py tests/test_editor_v12.py tools/editor_test.py` —
  PASS (`0` errors).
- `uv run pytest --cov --cov-report=xml` — PASS (`68 passed`, `0 skipped`).
- `(cd editor && pnpm run check)` — PASS (`0` errors, `25` pre-existing CSS
  warnings, release bundle `7.51 MB`, editor `1.2.2`, `pdf.js 6.5.438`).
- `(cd editor && pnpm run coverage)` — PASS (`OVERALL: PASS`, all 82 browser
  checks including `43`, `43b`, `47f`, `50c2`, `51`, `52`; `editor/src`
  coverage: lines `97.3%`, branches `67.2%`, functions `96.6%` across `26`
  files).
- `sonar-scanner` + CE task poll — PASS (**Quality Gate: `OK`** on `ZAM`;
  `new_coverage: 91.1%`, `new_duplicated_lines_density: 0.0%`, `0` new
  violations, `0` new high issues, `0` reliability / security / blocker issues,
  `1` pre-existing maintainability issue in untouched `_downloads.py`,
  maintainability rating `A`).
