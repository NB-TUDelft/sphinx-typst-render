---
summary: >-
  An open editor learns that a new release is out and reloads into it, after
  saving, back on the page the student was on (maintainer, `2026-12-03`); a
  static book has no server to push from, so the page asks for a small
  version file now and then.
---

# Updating an open editor

The maintainer's request (`2026-12-03`), for a pull request of its own after
the Add page button: a student with the editor open gets a new release
without having to think of refreshing, and a refresh, of either kind, puts
them back where they were.

The book is a static site, so nothing can push to the page; the page has to
ask. The plan, not yet agreed in its details:

- The build writes a small version file next to the editor bundle, holding
  the release's cache key (the `?v=` the bundle already carries).
- The editor fetches it, uncached, when its tab comes back into view and
  every few minutes while it is open.
- When the key differs, it saves first, then either reloads by itself while
  the student is not typing, or shows a small "A new version is ready,
  Reload" bar. Which of the two is the maintainer's choice.
- On any reload, the save opens by itself (as it already does since
  `61ee694`) and the viewer returns to the page and scroll position it was
  on, kept in `sessionStorage`.

This is a convenience, not a control: a student who blocks it keeps an older
editor, which still saves their work the same way. Saves stay readable
across releases (the Add page work order's "Saved work stays readable").
