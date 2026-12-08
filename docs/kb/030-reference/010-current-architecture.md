---
summary: >-
  Layer map: `__init__.py` (`setup()`, the `typst_render_*` config values,
  event hooks), `_compile.py`, `_directive.py`, `_downloads.py`,
  `_overview.py`, `_editor.py` with its generated `_editor/` bundle built from
  `editor/`, `static/` and `fonts/`; the tests, the browser test and the two
  workflows; Dependabot's monthly pull requests for the editor's pinned npm
  dependencies; no console script (the template's broken one went after 1.1.2).
---

# Current Architecture

The package is `src/sphinx_typst_render/`, built with `uv_build`.

- `__init__.py`: `setup()` registers the `typst_render_*` config values, the
  `typst` and `typst-overview` directives, the `static/` assets, and the event
  hooks that tie the modules below together.
- `_compile.py`: compiles a Typst source to PDF and to preview images with the
  `typst` Python binding; stages `typst-fillable`'s field library as
  `_typst_lib/` and turns the fields into a fillable form; skips the work when
  the `.typst-stamp` beside the output matches the cache key (`README.md`,
  "Caching").
- `_directive.py`: the `typst` directive. It renders its source, places the
  preview, and registers the document's menu entries with `_downloads.py`.
- `_downloads.py`: which entries a document's menu offers (PDF, editor,
  source), kept in the build environment; puts them into the theme's download
  menu at `html-page-context` and copies the PDFs at `build-finished`.
- `_overview.py`: the `typst-overview` directive, filled in at
  `doctree-resolved` from what every page's `typst` directives registered.
- `_editor.py`: copies the editor bundle into the HTML output under
  `_static/typst-editor/` and writes the book's editor settings there as
  `config.js`.
- `_editor/`: the editor bundle. `pnpm run build` generates it from `editor/`
  and git ignores it; every wheel and sdist carries it (`RELEASING.md`, "The
  editor bundle"). Its `version.json` names the release, which open editors
  read to update themselves (`editor/src/reload.js`).
- `static/typst-render.js` and `typst-render.css`: section headers in the
  theme's download dropdown, added in the browser.
- `fonts/`: Maple Mono, bundled.

`editor/src/` holds the editor's modules: `main.js` starts it and coordinates
multi-tab BroadcastChannel autosave handoff, `viewer.js` assembles pdf.js's
viewer components, `layout.js` computes pure flexible-block geometry (in PDF
points, at the document's page size, with bounded image `heightFrac`) for added
pages, `page_format.js` handles the versioned `LogbookPageLayout` (`v: 4`)
codec and legacy readers (`v: 0`–`v: 3`), `addpage.js` coordinates the Add/Edit
page modal (delegating block controls to `composer_controls.js`, live to-scale
preview and inline table-cell editing to `composer_preview.js`, Simple/Advanced
mode switching and presets to `composer_simple.js`, and layout-scaled preview
pan/zoom to `panzoom.js`), `pages.js` handles adding, atomic in-place editing
(with 30 s Undo) and deleting added pages, `status.js` manages the toolbar save
badge (beside Export PDF, collapsing to a dot with tooltip/a11y sync when space
is tight) and quiet second-tab pill note, and the rest add the editing, font
fallback chains (`text.js`, using bundled Noto Sans Regular/Bold in
`_editor/fonts/`), autosave and live updates (`README.md`, "Developing the
editor").

Tests: `tests/` runs under pytest, with real Sphinx builds in process;
`tests/test_kb.py` checks this knowledge base's index. `tools/editor_test.py`
drives the built editor in headless Chromium through Playwright. Workflows:
`.github/workflows/publish.yml` releases through
`PlohnenSoftware/PyPI-Anaconda-Publish@v2` and runs as a dry run on every pull
request; `editor-test.yml` runs the browser test on pull requests that touch
the editor.

The editor's npm dependencies are pinned exactly (`editor/package.json`,
`pnpm-lock.yaml`). Dependabot (`.github/dependabot.yml`) checks them monthly
and opens a pull request per new release, the development tools grouped into
one; that pull request changes `editor/`, so the browser test runs on it and
decides whether the upgrade can merge. Security fixes come through Dependabot
security updates, which are switched on in the repository's settings, not in
that file. A pdf.js upgrade is worth reading beyond a green test where the
editor reaches past pdf.js's public interface: `_layerProperties` (in
`viewer.js` and `document.js`), the `slots.js` and `document.js`
pdf.js 6 workarounds (`getFieldObjects()`, `dropPageField()`), and the SFNT
`cmap` probe (`sfntHasGlyph()`) in `hints.js`.

The package declares no console script: it is a Sphinx extension, used
through `conf.py`. Until 1.1.2 it declared one, left from the project
template, for a `main` that never existed; `tests/test_metadata.py` loads
every entry point the package declares, so a broken one fails the tests.
