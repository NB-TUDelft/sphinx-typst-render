"""Focused checks for the v1.2.0 editor patches.

Follows the repo's existing convention (see tests/test_editor_layout.py):
pure-logic JS modules are exercised through ``node -e`` scripts with stub
DOM elements, and DOM/CSS wiring is asserted against the shipped sources.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "editor" / "src"
PANZOOM_JS = SRC / "panzoom.js"
STATUS_JS = SRC / "status.js"

PANZOOM_CHECK = r"""
import { createPanZoom } from __MODULE_URL__;

const listeners = {};
const cls = new Set();
function makeStage() {
  return {
    isConnected: true,
    scrollLeft: 0,
    scrollTop: 0,
    scrollWidth: 1000,
    scrollHeight: 800,
    clientWidth: 500,
    clientHeight: 400,
    contains: () => false,
    classList: {
      toggle: (c, on) => { on ? cls.add(c) : cls.delete(c); },
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
    },
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 500, height: 400 }),
  };
}
const cssVars = {};
const contentEl = {
  style: {
    setProperty: (k, v) => { cssVars[k] = v; },
  },
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// Clamp + step rounding: zoom math in apply().
let stageEl = makeStage();
let pz = createPanZoom({ stageEl, contentEl, min: 1, max: 3, step: 0.25 });
assert(pz.zoom === 1, 'zoom starts at min');
pz.setZoom(99);
assert(pz.zoom === 3, `zoom clamps to max, got ${pz.zoom}`);
assert(cssVars['--pv-zoom'] === '3', `--pv-zoom tracks zoom, got ${cssVars['--pv-zoom']}`);
assert(contentEl.style.width === '', `wrapper width stays clean, got ${contentEl.style.width}`);
pz.setZoom(-5);
assert(pz.zoom === 1, `zoom clamps to min, got ${pz.zoom}`);
assert(cssVars['--pv-zoom'] === '1', `--pv-zoom resets to 1, got ${cssVars['--pv-zoom']}`);
pz.setZoom(1.13);
assert(pz.zoom === 1.13, `two-decimal rounding, got ${pz.zoom}`);

// Buttons/zoom bar states follow clamped zoom, and content transform is cleared.
assert(contentEl.style.transform === '', 'layout zoom must not use CSS transforms');

// Anchor stability: zooming in keeps the fractional scroll anchor centred.
stageEl = makeStage();
pz = createPanZoom({ stageEl, contentEl, min: 1, max: 3, step: 0.25 });
pz.setZoom(2);
const sw = stageEl.scrollWidth; // width grew with zoom
const ax = (0 + 500 / 2) / 1000; // anchor captured pre-zoom
const expected = ax * sw - 250;
assert(Math.abs(stageEl.scrollLeft - expected) < 1e-6, `anchor kept, got ${stageEl.scrollLeft} want ${expected}`);

// Reset returns to min and scroll origin.
pz.reset();
assert(pz.zoom === 1 && stageEl.scrollLeft === 0 && stageEl.scrollTop === 0, 'reset restores origin');

// Drag-to-pan drives scrollLeft/scrollTop via globalThis listeners (native 2D scroll).
stageEl = makeStage();
pz = createPanZoom({ stageEl, contentEl, min: 1, max: 3, step: 0.25 });
pz.setZoom(2);
stageEl.scrollLeft = 100;
stageEl.scrollTop = 80;
const moves = [];
const ups = [];
const removedEvents = [];
globalThis.addEventListener = (t, fn) => { (t === 'pointermove' ? moves : ups).push(fn); };
globalThis.removeEventListener = (t) => { removedEvents.push(t); };
const down = listeners['pointerdown'].at(-1);
down({ button: 0, clientX: 100, clientY: 100, target: { closest: () => null } });
moves[0]({ clientX: 140, clientY: 120, preventDefault: () => {} });
assert(stageEl.scrollLeft === 60 && stageEl.scrollTop === 60, `pan moves scrollLeft/scrollTop by -dx/-dy, got (${stageEl.scrollLeft}, ${stageEl.scrollTop})`);
ups[0]();
assert(removedEvents.includes('pointermove'), 'pan cleans up pointermove listener');

// Plain wheel (no ctrl/meta) must not zoom; ctrl+wheel zooms anchored under the cursor.
const wheel = listeners['wheel'].at(-1);
const before = pz.zoom;
let prevented = false;
wheel({ ctrlKey: false, metaKey: false, preventDefault: () => { prevented = true; } });
assert(pz.zoom === before && !prevented, 'plain wheel leaves zoom alone');
stageEl.scrollLeft = 40;
stageEl.scrollTop = 20;
const preAx = (100 + 40) / stageEl.scrollWidth;
const preAy = (50 + 20) / stageEl.scrollHeight;
wheel({ ctrlKey: true, metaKey: false, clientX: 100, clientY: 50, deltaY: -100, preventDefault: () => { prevented = true; } });
assert(pz.zoom > before && prevented, 'ctrl+wheel zooms in');
const wantLeft = preAx * stageEl.scrollWidth - 100;
const wantTop = preAy * stageEl.scrollHeight - 50;
assert(Math.abs(stageEl.scrollLeft - wantLeft) < 1e-6 && Math.abs(stageEl.scrollTop - wantTop) < 1e-6, 'ctrl+wheel keeps point under cursor');

// Ctrl/Cmd + '+' / '-' / '0' zooms preview when hovered without leaking to browser UI; destroy() unregisters.
const keyHandlers = [];
const removedKeyHandlers = [];
globalThis.addEventListener = (t, fn) => { if (t === 'keydown') keyHandlers.push(fn); };
globalThis.removeEventListener = (t, fn) => { if (t === 'keydown') removedKeyHandlers.push(fn); };
stageEl = makeStage();
pz = createPanZoom({ stageEl, contentEl, min: 1, max: 3, step: 0.25 });
listeners['pointerenter'].at(-1)();
let stopped = false;
prevented = false;
keyHandlers.at(-1)({ ctrlKey: true, metaKey: false, altKey: false, key: '+', code: 'Equal', preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; } });
assert(pz.zoom === 1.25 && prevented && stopped, 'ctrl+ zooms in while hovered');
keyHandlers.at(-1)({ ctrlKey: true, metaKey: false, altKey: false, key: '0', code: 'Digit0', preventDefault: () => {}, stopImmediatePropagation: () => {} });
assert(pz.zoom === 1, 'ctrl+0 resets while hovered');
listeners['pointerleave'].at(-1)();
prevented = false;
keyHandlers.at(-1)({ ctrlKey: true, metaKey: false, altKey: false, key: '+', code: 'Equal', preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => {} });
assert(pz.zoom === 1 && !prevented, 'ctrl+ ignored when not hovered or focused');
pz.destroy();
assert(removedKeyHandlers.includes(keyHandlers.at(-1)), 'destroy() removes global keydown listener');

console.log(JSON.stringify({ ok: true }));
"""

STATUS_CHECK = r"""
import { bindBadge, ensureSaveBadge, setSaveBadge, showOtherTabBadge } from __MODULE_URL__;

const attrs = {};
const el = {
  textContent: '',
  dataset: {},
  title: '',
  setAttribute: (k, v) => { attrs[k] = v; },
  removeAttribute: (k) => { delete attrs[k]; },
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
bindBadge(el);

setSaveBadge('Autosave on', 'ok');
assert(el.textContent === 'Autosave on', 'badge text set');
assert(el.dataset.tone === 'ok', 'badge tone set');
assert(el.title === 'Autosave on', 'title mirrors text');
assert(el.dataset.tip === 'Autosave on', 'data-tip mirrors text for hover popover');

// ensureSaveBadge never overwrites a claimed badge (warn / other-tab).
setSaveBadge('Autosave off: your saved work could not be opened', 'warn');
ensureSaveBadge('Autosave on', 'ok');
assert(el.textContent.startsWith('Autosave off'), 'warn badge preserved');
assert(el.title.startsWith('Autosave off'), 'title follows warn badge');

// Idle default fills an empty badge.
setSaveBadge('', '');
ensureSaveBadge('Autosave on', 'ok');
assert(el.textContent === 'Autosave on' && el.dataset.tone === 'ok', 'idle default fills empty badge');

// Other-tab handoff badge text and tone.
showOtherTabBadge();
assert(el.textContent === 'Autosave off (open in another tab)', 'other-tab text');
assert(el.dataset.tone === 'warn', 'other-tab tone is warn');

// Collapsed (font-size: 0) badges expose the text as aria-label; expanded ones do not.
globalThis.getComputedStyle = () => ({ fontSize: '0px' });
setSaveBadge('Autosave on', 'ok');
assert(attrs['aria-label'] === 'Autosave on', 'collapsed badge has aria-label');
globalThis.getComputedStyle = () => ({ fontSize: '12px' });
setSaveBadge('Autosave on', 'ok');
assert(!('aria-label' in attrs), 'expanded badge has no aria-label');

console.log(JSON.stringify({ ok: true }));
"""

TAB_NOTE_CHECK = r"""
import { hideTabNote, showTabNote } from __MODULE_URL__;

const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
let appended = [];
let removed = 0;
const timers = [];
globalThis.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
globalThis.clearTimeout = (id) => { timers.splice(id - 1, 1); };
globalThis.document = {
  body: { append: (el) => { appended.push(el); } },
  createElement: (tag) => ({
    tag,
    className: '',
    textContent: '',
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    remove() { removed += 1; },
  }),
};

showTabNote('Open in another tab — click anywhere to switch autosave here');
assert(appended.length === 1, 'note appended once');
const note = appended[0];
assert(note.className === 'lb-tab-note', 'quiet pill class, not a toast');
assert(note.attrs.role === 'status', 'live-region role');
assert(note.textContent.startsWith('Open in another tab'), 'concise note text');
assert(timers.length === 1 && timers[0].ms <= 9000, 'auto-dismiss fires within seconds');

// Re-showing replaces the note instead of stacking.
showTabNote('Open in another tab — click anywhere to switch autosave here');
assert(appended.length === 2 && removed === 1, 're-show replaces the note');

// Expiry dismisses the note.
timers.at(-1).fn();
assert(removed === 2, 'timer expiry removes the note');

// Claiming ownership hides the note at once, and hiding is idempotent.
showTabNote('x');
hideTabNote();
assert(removed === 3, 'hide removes the note');
hideTabNote();
assert(removed === 3, 'hide is idempotent');

console.log(JSON.stringify({ ok: true }));
"""


MODULE_URL = "__MODULE_URL__"


def _run_node(template: str, module: Path) -> None:
    node = shutil.which("node")
    assert node, "node must be installed on PATH to run editor JS tests"
    script = template.replace(MODULE_URL, json.dumps(module.as_uri()))
    proc = subprocess.run(
        [node, "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"stdout: {proc.stdout}\nstderr: {proc.stderr}"
    assert json.loads(proc.stdout.strip()) == {"ok": True}


def test_panzoom_layout_zoom_math() -> None:
    _run_node(PANZOOM_CHECK, PANZOOM_JS)


def test_status_badge_text_and_a11y() -> None:
    _run_node(STATUS_CHECK, STATUS_JS)


def test_tab_note_show_hide_and_expiry() -> None:
    _run_node(TAB_NOTE_CHECK, STATUS_JS)


def test_addpage_draft_store_wiring() -> None:
    src = (SRC / "addpage.js").read_text(encoding="utf-8")
    assert "const addDrafts = new Map()" in src
    assert "state.saveKey || state.id || null" in src
    assert "state.doc" not in src.split("addDraftKey")[1].splitlines()[0]
    assert "addDrafts.set(" in src
    assert "addDrafts.delete(" in src
    assert "discardDraft" in src  # explicit Cancel discards draft; Esc/backdrop keeps it
    assert "backdropDown" in src  # slider drags ending on the backdrop do not dismiss
    assert "isEdit" in src  # Edit-page path never reads/writes drafts
    assert "savedDraft" in src
    assert "st.panZoom?.destroy?.()" in src  # closes global keydown listener cleanly


def test_multitab_handoff_wiring() -> None:
    autosave = (SRC / "autosave.js").read_text(encoding="utf-8")
    main = (SRC / "main.js").read_text(encoding="utf-8")
    status = (SRC / "status.js").read_text(encoding="utf-8")
    css = (SRC / "editor.css").read_text(encoding="utf-8")
    assert "adoptNewerSave" in autosave
    assert "adoptNewerSave" in main
    assert "resetSaveTracker" in autosave
    assert "resetSaveTracker" in main
    assert "restoreActiveSaveBadge" in autosave
    assert "restoreActiveSaveBadge" in main
    assert "lastWriteTime" in autosave
    assert "lastWriteLength" in autosave
    assert "sameStampChanged" in autosave  # equal stamp + different bytes still adopts
    assert "'deferred'" in autosave
    assert "'deferred'" in main
    assert "showOtherTabBadge" in main
    for msg in ("'claim'", "'stepped-down'", "'release'", "'owner'"):
        assert msg in main, f"handoff message {msg} missing"
    assert "to: claimant" in main  # targeted handoff + 3-tab tie-break
    assert "ownerRank" in main
    assert "pagehide" in main  # owner close releases ownership
    # Second-tab notice is a quiet pill, never a toast: shown once on 'taken',
    # hidden the moment this tab claims ownership; later handoffs stay silent.
    assert "showTabNote" in main
    assert "showTabNote" in status
    assert "hideTabNote" in main
    assert "hideTabNote" in status
    assert "Open in another tab" in main
    assert "Click anywhere to switch autosave to this tab." not in main
    assert ".lb-tab-note" in css
    assert "pointer-events: none" in css


def test_composer_guards_and_css() -> None:
    controls = (SRC / "composer_controls.js").read_text(encoding="utf-8")
    toolbar = (SRC / "toolbar.js").read_text(encoding="utf-8")
    css = (SRC / "editor.css").read_text(encoding="utf-8")
    assert "disabledTitle" in controls  # tooltips survive disabled checkboxes
    assert "lb-height-dragging" in controls
    assert "lb-height-dragging" in css
    assert "pointercancel" in controls  # drag suppression always clears
    assert "::-ms-expand" in css  # single custom chevron on .lb-select
    assert "user-select: none" in css
    # Modal actions sit inside the card as a flex footer (no escaping transform).
    assert "translateY(50%)" not in css
    # Save status sits inside .lb-right (not centered with margin: 0 auto) and has no non-interactive tabindex.
    assert "tabindex: '0'" not in toolbar
    assert "syncBadgeA11y()" in toolbar
    # Save-dot collapse keeps a single dot instead of hiding the badge.
    assert "font-size: 0" in css or "font-size:0" in css
    assert ".lb-status::before" in css
