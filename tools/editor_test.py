"""Playwright + pypdf end-to-end test of the in-browser editor.

Builds a small Sphinx site with one fillable worksheet, opens it in the
shipped editor, fills it in, exports it, and opens the export again to check
that the parked editable layer comes back: same fields, same image, overflow
pages dropped, and a second export identical to the first. It also checks
that saved work comes back by itself after a reload, and the bar that then
offers an older save, an import, starting fresh, or dismissing it; image pages, old saves
moving to their document's key, printing, and deleting saved work. Screenshots and a
report.md go to editor-test/<date>/. Exit code 0 means PASS, 1 means FAIL.

Needs the editor bundle built (`pnpm run check` in editor/) plus playwright
and pypdf in the Python environment. Locally set CHROMIUM_PATH to a Chromium
binary if Playwright's own browser is not installed; on GitHub the
editor-test workflow installs it.

With EDITOR_COVERAGE set to a folder it also saves the editor's V8 coverage
there, for `pnpm run coverage` in editor/ (see editor/coverage.mjs).
"""

import base64
import functools
import http.server
import io
import json
import os
import struct
import sys
import tempfile
import threading
import time
import zlib
from datetime import datetime
from pathlib import Path

from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, FloatObject, NameObject, TextStringObject
from sphinx.application import Sphinx

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

REPO = Path(__file__).resolve().parent.parent
TODAY = datetime.now().strftime("%Y-%m-%d")
OUT_DIR = REPO / "editor-test" / TODAY
PARK_KEY = "/FORMEditable"  # default label_prefix, see editor/src/config.js
PAGE_COUNT_JS = "window.typstRenderEditor.state().pageInfo.length"
LOGBOOK_FIELDS = "/LogbookFields"  # what the export records, in its Info dict
PDF_ACROFORM, PDF_ANNOTS, PDF_LAYOUT = "/AcroForm", "/Annots", "/LogbookPageLayout"
CONFIRM_OK, ADD_PAGE_OK, ADD_CONFIRM = "#lbConfirmOk", "#lbAddOk", "#lbAddConfirm"
SEL_ADD_PAGE, SEL_EDIT_PAGE = "#lbAddPage", "#lbEditPage"
SEL_MODE_SIMPLE, SEL_MODE_ADVANCED, SEL_ADV_CLEAR = "#lbModeSimple", "#lbModeAdvanced", "#lbAdvClear"
SEL_SIMPLE_TEXT, SEL_SIMPLE_IMAGE, SEL_SIMPLE_TABLE = "#lbSimpleCardText", "#lbSimpleCardImage", "#lbSimpleCardTable"
SEL_SIMPLE_TBL_TEXT = "#lbSimpleTableIncludeText"
SEL_UNDO, SEL_UNDO_BTN, SEL_UNDO_CLOSE = "#lbEditUndo", "#lbEditUndoBtn", "#lbEditUndoClose"
SEL_ADD_TEXT, SEL_ADD_IMAGE, SEL_ADD_TABLE = "#lbAddBlockText", "#lbAddBlockImage", "#lbAddBlockTable"
SEL_TITLE_SELECT, SEL_TITLE_CUSTOM, SEL_SUBTITLE = "#lbAddExercise", "#lbAddTitleCustom", "#lbAddSubtitle"
SEL_BLOCK_LABEL, SEL_TEXT_SM = "#lbBlockLabel", "#lbTextSize_sm"
SEL_CARD0_REMOVE = '.lb-block-card[data-block-index="0"] [data-act="remove"]'
CUSTOM_TITLE_OPT = "__lb_custom__"
SEL_GRID_2X1, SEL_GRID_2X2 = "#lbGrid_2x1", "#lbGrid_2x2"
SEL_ROWS_DEC, SEL_ROWS_INC = "#lbTableRowsDec", "#lbTableRowsInc"
SEL_TOOL_SELECT, SEL_TOOL_DRAW, SEL_PAGE_NUM = "#lbToolSelect", "#lbToolDraw", "#lbPageNumber"
SEL_MORE, SEL_MENU_SAVE, SEL_WELCOME = "#lbMore", "#lbMenuSave", "#lbWelcomeStart"
SEL_RESTORE, SEL_TOAST, SEL_BAR_NAME, SEL_TAB_NOTE = ".lb-restore", ".lb-toast", ".lb-name", ".lb-tab-note"
SEL_UPDATE, SEL_UPDATE_RELOAD, SEL_UPDATE_CLOSE = "#lbUpdate", "#lbUpdateReload", "#lbUpdateClose"
SEL_NAME_FIELD = '[name="name"]'
SEL_T0_H0 = '.lb-pv-table[data-block-index="0"] .lb-pv-hcell[data-c="0"] .lb-pv-input'
SEL_T0_R0C0 = '.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="0"] .lb-pv-input'
SEL_CARD2_UP = '.lb-block-card[data-block-index="2"] [data-act="move-up"]'
KEY_TEXT0, KEY_TEXT1 = "text:0", "text:1"
KEY_IMG0, KEY_IMG2 = "img:0:r0:c0", "img:2:r0:c0"
KEY_T0_HC1, KEY_T0_R0C0, KEY_T0_R0C1, KEY_T0_R0C2, KEY_T0_R1C0 = (
    "tbl:0:h:c1",
    "tbl:0:r0:c0",
    "tbl:0:r0:c1",
    "tbl:0:r0:c2",
    "tbl:0:r1:c0",
)
EX_1 = "Exercise 1"
HINT_TEXT_JS = "document.querySelector('.lb-hint')?.textContent ?? ''"
BOX_FULL_MSG = "box is full"
SLOT_INSERT_JS = "slot => window.typstRenderEditor.slotInsert(slot)"
CHECK_UPDATE_JS = "window.typstRenderEditor.checkForUpdate()"
CHECK_UPDATE_FAST_JS = "window.typstRenderEditor.checkForUpdate({ idleMs: 100 })"
CLOSE_UPDATE_JS = "document.getElementById('lbUpdateClose')?.click()"
BODY_TEXT_JS = "document.body.innerText"
BADGE_TEXT_JS = "document.getElementById('lbSaveBadge')?.textContent"
OTHER_TAB_LABEL = "another tab"
STORE = "typst-render-editor"  # the default storage name
OLD_SAVE, NEW_SAVE = "2026-01-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z"

# Seeds the editor's IndexedDB store with [key, time, byte count] saves, or
# dumps it as {key: [byte count, time]}.
IDB_JS = """async ([name, op, entries]) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('autosave');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const run = (mode, fn) => new Promise((res, rej) => { const t = db.transaction('autosave', mode);
    const q = fn(t.objectStore('autosave')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); });
  let out = null;
  if (op === 'seed') for (const [k, time, n] of entries) await run('readwrite', s => s.put({ bytes: new Uint8Array(n), time }, k));
  if (op === 'del') for (const k of entries) await run('readwrite', s => s.delete(k));
  if (op === 'clear') await run('readwrite', s => s.clear());
  if (op === 'dump') { out = {}; for (const k of await run('readonly', s => s.getAllKeys())) {
    const v = await run('readonly', s => s.get(k)); out[k] = [v?.bytes?.length ?? null, v?.time ?? null]; } }
  db.close();
  return out;
}"""

# Counts the pages a print puts into #printContainer, then prints.
PRINT_JS = """() => { window.__printed = [];
  new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
    if (n.classList?.contains('printedPage')) window.__printed.push(n.querySelector('img')); })))
    .observe(document.getElementById('printContainer'), { childList: true });
  window.print(); }"""

SHEET = """\
#import "/_typst_lib/capture_field.typ": capture_field, text_field, textarea_field
#set page(width: 170mm, height: 135mm, margin: 12mm)
= Exercise 1
Name: #text_field("name")

Preparation:
#textarea_field("preparation", height: 36pt)

Photo:
#capture_field(field_name: "img_photo", field_type: "text", fill_cell: true, min_height: 80pt)[#box(width: 100%, height: 80pt, stroke: 0.5pt + gray)]
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        # No request log: the output stays the list of checks.
        pass


def start_server(directory):
    handler = functools.partial(QuietHandler, directory=str(directory))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, httpd.server_address[1]


def make_png(w=60, h=40):
    """A small valid PNG with a colour gradient, as bytes. Red grows left to right and
    blue top to bottom, so a crop, stretch or flip in the export shows up at a glance."""

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = b"".join(
        b"\x00" + b"".join(bytes((40 + 200 * x // (w - 1), 60, 40 + 200 * y // (h - 1))) for x in range(w))
        for y in range(h)
    )
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def build_site(work):
    """A one-page Sphinx site offering the worksheet in the editor."""
    src = work / "src"
    src.mkdir(parents=True)
    (src / "conf.py").write_text(
        'extensions = ["sphinx_typst_render"]\n'
        'typst_render_open = ["editor"]\n'
        # Two old keys of one document, for the save-migration check.
        'typst_render_editor = {"aliases": {"old_a": "merged", "old_b": "merged"}}\n'
    )
    (src / "sheet.typ").write_text(SHEET)
    (src / "index.rst").write_text("Test\n====\n\n.. typst:: sheet.typ\n   :label: Sheet\n   :fillable:\n")
    out = work / "out"
    app = Sphinx(
        str(src), str(src), str(out), str(work / "doctrees"), "html", status=None, warning=io.StringIO(), freshenv=True
    )
    app.build()
    assert (out / "_static" / "typst-editor" / "viewer.html").is_file()
    pdf = next((out / "_downloads" / "typst").rglob("sheet.pdf"))
    return out, pdf.relative_to(out).as_posix()


# Export through the editor with a scripted overflow choice, bytes as base64.
EXPORT_JS = """
async (pick) => {
    const r = await window.typstRenderEditor.exportBytesWith(pick);
    let s = '';
    for (let i = 0; i < r.bytes.length; i += 32768)
        s += String.fromCharCode(...r.bytes.subarray(i, i + 32768));
    return { b64: btoa(s), asked: r.asked };
}
"""


def wait_editor(pg, timeout=60000):
    pg.wait_for_function(
        "() => !!(window.typstRenderEditor && window.typstRenderEditor.state().id)",
        timeout=timeout,
    )
    pg.wait_for_selector('[name="name"], [name="preparation"]', state="attached", timeout=timeout)
    # Saved work comes back by itself; wait until it has (or there was none).
    pg.wait_for_function("() => window.typstRenderEditor.state().ready", timeout=timeout)
    time.sleep(1.0)
    # A document with nothing saved in this browser first offers an import.
    pg.evaluate("document.getElementById('lbWelcomeStart')?.click()")
    time.sleep(0.3)


def set_field(pg, name, value):
    pg.fill(f'[name="{name}"]', value)
    pg.keyboard.press("Tab")  # pdf.js commits the value on blur
    time.sleep(0.2)


def field_value(pg, name):
    return pg.evaluate(f"document.querySelector('[name={name}]')?.value")


def wait_field_value(pg, name):
    pg.wait_for_selector(f'[name="{name}"]', state="attached", timeout=15000)
    return field_value(pg, name)


def page_info_at(pg, idx=-1):
    return pg.evaluate("i => window.typstRenderEditor.state().pageInfo.at(i)", idx)


def page_layout_at(pg, idx=-1):
    return pg.evaluate("i => window.typstRenderEditor.state().pageInfo.at(i)?.layout", idx)


def has_slot_image(pg, slot_name):
    return pg.evaluate("s => !!window.typstRenderEditor.state().images['slot:' + s]", slot_name)


class Coverage:
    """The editor's V8 coverage, when EDITOR_COVERAGE names a folder.

    Each save() writes what ran since the last one, in the format c8 reads
    (that of NODE_V8_COVERAGE). The served URLs become the bundle files they
    were copied from, so c8 can follow their source maps back to editor/src/.
    Save before every navigation: a page's counts go with it.
    """

    def __init__(self, ctx, pg, served, assets):
        folder = os.environ.get("EDITOR_COVERAGE")
        self.dir = Path(folder) if folder else None
        if not self.dir:
            return
        self.dir.mkdir(parents=True, exist_ok=True)
        self.served, self.assets, self.saved = served, assets, 0
        self.cdp = ctx.new_cdp_session(pg)
        self.cdp.send("Profiler.enable")
        self.cdp.send("Profiler.startPreciseCoverage", {"callCount": True, "detailed": True})

    def save(self):
        if not self.dir:
            return
        result = []
        for script in self.cdp.send("Profiler.takePreciseCoverage")["result"]:
            url = script["url"].split("?")[0]
            if not url.startswith(self.served):
                continue
            # config.js is written per site and has no counterpart here.
            file = self.assets / url[len(self.served) :]
            if file.suffix == ".js" and file.is_file():
                result.append({**script, "url": file.as_uri()})
        self.saved += 1
        (self.dir / f"editor-{os.getpid()}-{self.saved}.json").write_text(
            json.dumps({"result": result}), encoding="utf-8"
        )


def open_advanced_add_page(pg, clear=True):
    """Open Add page, switch from Simple to Advanced mode, and optionally clear blocks."""
    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(SEL_MODE_ADVANCED, state="visible")
    pg.click(SEL_MODE_ADVANCED)
    pg.wait_for_selector(SEL_ADD_TEXT, state="visible")
    if clear and pg.locator(f"{SEL_ADV_CLEAR}:not(:disabled)").count() > 0:
        pg.click(SEL_ADV_CLEAR)


def _make_recorder(states):
    def record(name, ok, note=""):
        status = "PASS" if ok else "FAIL"
        states.append((name, status, note))
        print(f"[{status}] {name}: {note}", flush=True)

    return record


def _check_restore_after_reload(pg, cov, record, snap, short_answer, console_errors):
    """Checks 15-16: saved work restores after reload, restore bar sizing/dismissal, no reopen errors."""
    set_field(pg, "name", short_answer + "!")
    pg.evaluate("window.typstRenderEditor.autosaveNow(true).then(() => true)")
    cov.save()
    pg.reload()
    wait_editor(pg)
    pg.wait_for_selector("#lbRestoreClose", state="attached", timeout=30000)
    record(
        "15_saved_work_restored_by_itself",
        field_value(pg, "name") == short_answer + "!",
        f"name={field_value(pg, 'name')!r}",
    )
    bar = pg.evaluate("""() => {
        const el = document.querySelector('.lb-restore');
        const btn = document.getElementById('lbRestoreNo');
        const x = document.getElementById('lbRestoreClose');
        return { font: getComputedStyle(el).fontSize, btn: btn.offsetHeight, x: x.offsetHeight,
                 import: !!document.getElementById('lbRestoreImport') };
    }""")
    record(
        "15_restore_bar_normal_size",
        bar["font"] == "13px" and bar["btn"] == 34 and bar["x"] <= 22 and bar["import"],
        str(bar),
    )
    snap(pg, "03_restore_bar")
    pg.click("#lbRestoreClose")
    pg.wait_for_selector(SEL_RESTORE, state="detached", timeout=5000)
    set_field(pg, "name", short_answer)
    saved = pg.evaluate("window.typstRenderEditor.autosaveNow().then(() => true)")
    record("15_dismissed_bar_autosave_runs", saved and not pg.query_selector(SEL_RESTORE), "x closes the bar")
    record(
        "16_no_reopen_errors",
        not any("could not reopen" in e for e in console_errors),
        "; ".join(console_errors) or "no console errors",
    )


def _check_image_page_and_slot_hover(pg, png_path, record):
    """Checks 17a, 17, 18, 18b: empty image page creation, slot insert button, and hover/Draw overlay."""
    pg.evaluate("""() => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.id = 'etImagePageFile'; inp.style.display = 'none';
        document.body.appendChild(inp);
        window.typstRenderEditor.setTestFile('etImagePageFile');
    }""")
    pg.set_input_files("#etImagePageFile", str(png_path))
    pages_before_image_page = pg.evaluate(PAGE_COUNT_JS)
    edit_hidden_on_template = pg.evaluate("document.getElementById('lbEditPage')?.hidden === true")
    record("17a_edit_button_hidden_on_template", edit_hidden_on_template, "Edit page hidden on template")
    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(SEL_SIMPLE_IMAGE, state="visible")
    pg.click(SEL_SIMPLE_IMAGE)
    pg.click(ADD_PAGE_OK)  # 1 x 1 Image block only (no premade Notes)
    pg.wait_for_function(
        """(n) => !document.body.classList.contains('lb-busy')
        && window.typstRenderEditor.state().pageInfo.length === n + 1""",
        arg=pages_before_image_page,
        timeout=30000,
    )
    image_page = page_info_at(pg)
    image_page_slots = pg.evaluate(
        """(id) => window.typstRenderEditor.state().slots
        .filter(s => s.pageId === id).map(s => s.name)""",
        image_page["id"],
    )
    active_page = pg.input_value(SEL_PAGE_NUM)
    has_auto_image = has_slot_image(pg, image_page_slots[0])
    record(
        "17_image_page_added_empty_and_selected",
        image_page["added"]
        and image_page["kind"] == "image"
        and len(image_page["layout"]["blocks"]) == 1
        and len(image_page_slots) == 1
        and not has_auto_image
        and active_page == str(pages_before_image_page + 1),
        f"page={active_page}, blocks={len(image_page['layout']['blocks'])}, slots={len(image_page_slots)}, auto-filled={has_auto_image}",
    )
    pg.wait_for_selector(f"#lbSlotInsert_{image_page_slots[0]}", state="visible")
    pg.evaluate(SLOT_INSERT_JS, image_page_slots[0])
    pg.wait_for_function(
        """(name) => !document.body.classList.contains('lb-busy')
        && !!window.typstRenderEditor.state().images['slot:' + name]""",
        arg=image_page_slots[0],
        timeout=30000,
    )
    record(
        "18_image_page_slot_button_inserts_image",
        has_slot_image(pg, image_page_slots[0]),
        "image appeared after pressing Insert image",
    )
    slot_box = pg.locator(f'.lb-slot[data-slot="{image_page_slots[0]}"]').bounding_box()
    page_box = (
        pg.locator(f'.lb-slot[data-slot="{image_page_slots[0]}"]')
        .locator("xpath=ancestor::div[contains(@class,'page')]")
        .bounding_box()
    )
    assert slot_box
    assert page_box
    bar_style_js = """(name) => {
        const slot = document.querySelector(`.lb-slot[data-slot="${name}"]`);
        const bar = slot?.querySelector('.lb-slot-bar');
        const cs = bar ? getComputedStyle(bar) : null;
        return {
            hovered: !!slot?.classList.contains('lb-hover'),
            opacity: cs?.opacity,
            pointerEvents: cs?.pointerEvents,
            annotating: document.body.classList.contains('lb-annotating'),
        };
    }"""
    # Hover page margin (inside .page, outside the image slot) -> bar stays hidden
    pg.mouse.move(page_box["x"] + 4, page_box["y"] + 4)
    on_margin = pg.evaluate(bar_style_js, image_page_slots[0])
    # Hover inside the filled image slot -> bar becomes interactive
    pg.mouse.move(slot_box["x"] + slot_box["width"] / 2, slot_box["y"] + slot_box["height"] / 2)
    on_slot = pg.evaluate(bar_style_js, image_page_slots[0])
    # Switch to Draw tool while still over the image -> bar hides and blocks clicks
    pg.click(SEL_TOOL_DRAW)
    pg.wait_for_selector("body.lb-annotating", state="attached", timeout=5000)
    pg.wait_for_selector(f'.lb-slot.lb-filled[data-slot="{image_page_slots[0]}"]', state="attached", timeout=5000)
    pg.mouse.move(slot_box["x"] + slot_box["width"] / 2, slot_box["y"] + slot_box["height"] / 2)
    in_draw = pg.evaluate(bar_style_js, image_page_slots[0])
    pg.click(SEL_TOOL_SELECT)
    pg.wait_for_selector("body:not(.lb-annotating)", state="attached", timeout=5000)
    record(
        "18b_filled_slot_bar_follows_image_hover_and_tool_mode",
        (not on_margin["hovered"] and on_margin["pointerEvents"] == "none")
        and (on_slot["hovered"] and on_slot["pointerEvents"] == "auto")
        and (in_draw["annotating"] and in_draw["pointerEvents"] == "none"),
        f"margin={on_margin}, slot={on_slot}, draw={in_draw}",
    )


def run_suite():
    from sphinx_typst_render import _editor

    if not _editor.available():
        print("editor bundle not built: run `pnpm install && pnpm run check` in editor/")
        return 2

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    png_path = OUT_DIR / "test_pic.png"
    png_path.write_bytes(make_png())
    states = []
    console_errors = []
    record = _make_recorder(states)

    def snap(pg, name):
        pg.screenshot(path=str(OUT_DIR / f"{name}.png"))

    with tempfile.TemporaryDirectory(prefix="editor-test-") as tmp:
        out, pdf_rel = build_site(Path(tmp))
        httpd, port = start_server(out)
        base = f"http://127.0.0.1:{port}"
        editor_url = f"{base}/_static/typst-editor/viewer.html?file=../../{pdf_rel}&back=../../index.html"

        short_answer = "Short answer with Ünïcode."
        long_answer = "A very long answer. " * 120

        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None)
            try:
                ctx = browser.new_context(viewport={"width": 1300, "height": 1000}, accept_downloads=True)
                pg = ctx.new_page()
                cov = Coverage(ctx, pg, f"{base}/{_editor.URI_PREFIX}/", _editor.ASSETS)
                pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)

                # Fill the worksheet and put a photo in the image box.
                pg.goto(editor_url)
                wait_editor(pg)
                has_print = pg.evaluate("!!document.getElementById('lbMenuPrint')")
                record("00_print_item_shown_by_default", has_print, "show_print defaults to true")
                has_back = pg.evaluate("!!document.getElementById('lbMenuBack')")
                record("00_back_item_shown_by_default", has_back, "show_back defaults to true")
                set_field(pg, "name", short_answer)
                set_field(pg, "preparation", long_answer)
                pg.evaluate("""() => {
                    const inp = document.createElement('input');
                    inp.type = 'file'; inp.id = 'etTestFile'; inp.style.display = 'none';
                    document.body.appendChild(inp);
                    window.typstRenderEditor.setTestFile('etTestFile');
                }""")
                pg.set_input_files("#etTestFile", str(png_path))
                slot_name = pg.evaluate("window.typstRenderEditor.state().slots[0]?.name || null")
                record("01_image_slot_found", slot_name == "photo", f"slot={slot_name!r}")
                pg.evaluate(
                    """(sname) => new Promise(cb => {
                    window.typstRenderEditor.slotInsert(sname);
                    const waitIdle = () => {
                        if (!document.body.classList.contains('lb-busy')
                            && window.typstRenderEditor.state().images['slot:' + sname]) cb(true);
                        else setTimeout(waitIdle, 200);
                    };
                    setTimeout(waitIdle, 400);
                })""",
                    slot_name,
                )
                # And a photo dropped onto the page itself, outside any image box.
                pg.evaluate(
                    """(b64) => {
                    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
                    const dt = new DataTransfer();
                    dt.items.add(new File([bin], 'loose.png', { type: 'image/png' }));
                    const t = document.querySelector('.page[data-page-number="1"]');
                    t.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
                    t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
                }""",
                    base64.b64encode(png_path.read_bytes()).decode(),
                )
                time.sleep(2)
                pg.click(SEL_TOOL_SELECT)
                pages_before = pg.evaluate(PAGE_COUNT_JS)
                snap(pg, "01_filled")

                # Export, moving the overflow to an extra page.
                res = pg.evaluate(EXPORT_JS, "overflow")
                asked = [i["name"] for i in res["asked"]]
                record("02_overflow_asked", asked == ["preparation"], f"asked={asked}")
                exp = base64.b64decode(res["b64"])
                (OUT_DIR / "reopen_export.pdf").write_bytes(exp)
                r = PdfReader(io.BytesIO(exp))
                root = r.trailer["/Root"]
                lf = json.loads(r.metadata[LOGBOOK_FIELDS])
                record("03_export_is_flat", PDF_ACROFORM not in root, "export has no form")
                record(
                    "04_no_live_annotations",
                    all(
                        not any(
                            a.get_object()["/Subtype"] in ("/Widget", "/Ink", "/Stamp")
                            for a in (page.get(PDF_ANNOTS, []) or [])
                        )
                        for page in r.pages
                    ),
                    "no widgets or stamps left as annotations",
                )
                record("05_editable_layer_parked", PARK_KEY in root, "editable layer parked in the catalog")
                record("06_overflow_page_added", len(r.pages) > pages_before, f"{pages_before} -> {len(r.pages)} pages")
                slots = sum(1 for v in lf["images"].values() if v and v.get("kind") == "slot")
                record("07_photo_listed", slots == 1, f"slot images={slots}")
                loose = [k for k, v in lf["images"].items() if v and v.get("kind") == "loose"]
                text1 = r.pages[0].extract_text()
                record(
                    "07b_loose_photo_labelled",
                    loose == ["loose:1-1"] and "[[FORM:" not in text1 and short_answer in text1,
                    f"loose images={loose}",
                )

                # Open the export as a fresh file: the editable layer comes back.
                (out / "reopen_export.pdf").write_bytes(exp)
                cov.save()
                pg.goto(f"{base}/_static/typst-editor/viewer.html?file=../../reopen_export.pdf")
                wait_editor(pg)
                toasts = pg.evaluate("[...document.querySelectorAll('.lb-toast')].map(t => t.innerText)")
                record("08_reopen_toast", any("Opened your exported" in t for t in toasts), str(toasts))
                pages_now = pg.evaluate(PAGE_COUNT_JS)
                record(
                    "09_overflow_page_removed_on_reopen",
                    pages_now == pages_before,
                    f"{len(r.pages)} -> {pages_now} pages",
                )
                record("10_short_answer_back", field_value(pg, "name") == short_answer, "short answer in a live field")
                record(
                    "11_long_answer_back_in_full",
                    field_value(pg, "preparation") == long_answer,
                    "long answer in a live field, uncut",
                )
                images_back = pg.evaluate("Object.keys(window.typstRenderEditor.state().images)")
                record("12_photo_back", "slot:photo" in images_back, f"images={images_back}")
                snap(pg, "02_reopened")

                # A second export of the reopened file matches the first.
                r2 = PdfReader(io.BytesIO(base64.b64decode(pg.evaluate(EXPORT_JS, "overflow")["b64"])))
                lf2 = json.loads(r2.metadata[LOGBOOK_FIELDS])
                for k in ("fields", "checks", "images", "overflow"):
                    record(f"13_second_export_same_{k}", lf2[k] == lf[k], f"LogbookFields.{k} unchanged")
                record(
                    "14_second_export_same_pages", len(r2.pages) == len(r.pages), f"{len(r.pages)} vs {len(r2.pages)}"
                )

                _check_restore_after_reload(pg, cov, record, snap, short_answer, console_errors)
                _check_image_page_and_slot_hover(pg, png_path, record)
                check_saves_and_print(pg, cov, record)
                check_editing_flows(pg, cov, record)
                check_add_edit_table_and_fonts(pg, cov, record, out, png_path)
                check_version_compatibility(pg, cov, record, out, png_path)
                check_reloads(pg, cov, record, out / _editor.URI_PREFIX / "version.json")
                check_toolbar_and_multitab(ctx, pg, cov, record)
                cov.save()
                ctx.close()
            finally:
                browser.close()
                httpd.shutdown()

    return write_report(states)


def check_saves_and_print(pg, cov, record):
    """Saves moving to their document's key, printing, and deleting saved work."""
    # Two old saves of one document meet (aliases in conf.py): the newer
    # becomes the save, the older is kept as an older save.
    pg.evaluate(IDB_JS, [STORE, "seed", [["old_a", OLD_SAVE, 3], ["old_b", NEW_SAVE, 4]]])
    cov.save()
    pg.reload()
    wait_editor(pg)
    deadline = time.time() + 15
    while "old_a" in (saves := pg.evaluate(IDB_JS, [STORE, "dump", []])) and time.time() < deadline:
        time.sleep(0.25)
    record(
        "19_old_saves_merged",
        saves.get("merged") == [4, NEW_SAVE]
        and saves.get(f"prev:merged:{OLD_SAVE}") == [3, OLD_SAVE]
        and "old_a" not in saves
        and "old_b" not in saves,
        str(saves),
    )

    # Printing renders every page into #printContainer, one after another.
    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.evaluate(PRINT_JS)
    pg.wait_for_function("n => window.__printed.length === n", arg=pages, timeout=30000)
    record(
        "20_print_renders_every_page",
        pg.evaluate("() => window.__printed.every(img => img.naturalWidth > 0)"),
        f"{pages} page(s)",
    )

    # Deleting this worksheet's saved work leaves other documents' saves alone.
    before = pg.evaluate(IDB_JS, [STORE, "dump", []])
    pg.click("#lbPrivacy")
    pg.click("#lbClearThis")
    pg.click(CONFIRM_OK)
    pg.wait_for_timeout(300)  # the second confirmation replaces the first
    with pg.expect_navigation(timeout=15000):  # the editor reloads once it is done
        pg.click(CONFIRM_OK)
        # The toast of an earlier step may still be up; wait for this one.
        toast = pg.locator(SEL_TOAST, has_text="deleted").inner_text(timeout=10000)
        cov.save()
    wait_editor(pg)
    after = pg.evaluate(IDB_JS, [STORE, "dump", []])
    mine = [k for k in before if k == "sheet" or k.startswith("prev:sheet:")]
    record(
        "21_delete_removes_only_this_worksheet",
        "deleted" in toast and bool(mine) and not any(k in after for k in mine) and "merged" in after,
        f"{toast!r}; before={sorted(before)} after={sorted(after)}",
    )


IDLE_PAGES_JS = """n => !document.body.classList.contains('lb-busy')
    && window.typstRenderEditor.state().pageInfo.length === n"""


def _check_live_hints_and_export(pg, record, pages):
    """Live hints (count from 10, box full, moving text), toolbar export overflow, modal focus, zoom, editable copy."""
    hinted = """() => document.querySelector('[name="name"]')?.dataset.lbHint === '1'
        && document.querySelector('[name="preparation"]')?.dataset.lbHint === '1'"""
    pg.wait_for_function(hinted, timeout=15000)  # hints attach once the page's fields and font are read
    pg.fill(SEL_NAME_FIELD, "W" * 300)
    full = pg.locator(".lb-hint").inner_text(timeout=5000)
    first = ""
    for k in range(40):
        pg.fill(SEL_NAME_FIELD, "W" * k)
        first = pg.evaluate(HINT_TEXT_JS)
        if first:
            break
    left = first.removeprefix("~").removesuffix(" characters left")
    count_ok = first == f"~{left} characters left" and left.isdigit() and 0 < int(left) <= 10 and k > 0
    record("24a_count_from_10", count_ok, f"first hint at {k} W: {first!r}")
    pg.fill('[name="preparation"]', "A very long answer. " * 120)
    pg.wait_for_selector(".lb-mirror mark", timeout=5000)
    moving = pg.locator(".lb-hint").inner_text(timeout=5000)
    record("24_live_hints", BOX_FULL_MSG in full and "Too long" in moving, f"{full!r} / {moving!r}")

    pg.keyboard.press("Tab")  # pdf.js commits the answer on blur
    pg.click("#lbExport")
    pg.click('.lb-ov-btn[data-field="preparation"][data-choice="all"]')
    with pg.expect_download(timeout=30000) as download:
        pg.click("#lbOverflowOk")
    exported = OUT_DIR / "toolbar_export.pdf"
    download.value.save_as(exported)
    overflow = json.loads(PdfReader(exported).metadata[LOGBOOK_FIELDS])["overflow"]
    record(
        "25_toolbar_export_asks_then_downloads",
        overflow.get("preparation", {}).get("choice") == "all",
        f"overflow={ {k: v.get('choice') for k, v in overflow.items()} }",
    )

    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(ADD_PAGE_OK)
    inside = []
    for key in ["Tab"] * 5 + ["Shift+Tab"] * 5:
        pg.keyboard.press(key)
        inside.append(pg.evaluate("!!document.activeElement.closest('.lb-modal')"))
    pg.keyboard.press("Escape")
    record(
        "26_dialog_keeps_focus_and_escape_cancels",
        all(inside) and pg.locator(ADD_PAGE_OK).count() == 0 and pg.evaluate(PAGE_COUNT_JS) == pages,
        f"focus inside the dialog after each key: {all(inside)}",
    )

    states = []
    for _ in range(2):
        pg.click("#lbSidebar")
        pg.wait_for_timeout(300)
        states.append(pg.evaluate("document.body.classList.contains('lb-side-open')"))
    pg.wait_for_function("() => [...document.querySelectorAll('#lbSide canvas')].some(c => c.width > 0)", timeout=10000)
    record("27_page_overview_toggles", states[0] != states[1], f"open after each click: {states}")

    zooms = [pg.inner_text("#lbZoomValue")]
    for act in ["#lbZoomIn", "#lbZoomOut", "Control+=", "Control+-", "Control+0"]:
        if act.startswith("#"):
            pg.click(act)
        else:
            pg.keyboard.press(act)
        pg.wait_for_timeout(300)
        zooms.append(pg.inner_text("#lbZoomValue"))
    record("28_zoom", zooms[1] != zooms[0] and zooms[3] != zooms[2] and zooms[4] != zooms[3], " → ".join(zooms))

    pg.click(SEL_MORE)
    pg.click(SEL_MENU_SAVE)
    with pg.expect_download(timeout=30000) as download:
        pg.click("#lbOverflowOk")
    copy = OUT_DIR / "tablet_copy.pdf"
    download.value.save_as(copy)
    copy_root = PdfReader(copy).trailer["/Root"]
    record(
        "29_download_tablet_copy",
        PDF_ACROFORM not in copy_root and "/FORMEditable" not in copy_root,
        "flattened copy without form or parked editable layer",
    )
    return exported


def check_editing_flows(pg, cov, record):
    """Text pages, dialogs, live hints, exporting from the toolbar, the page overview, zoom,
    downloading an editable copy, and restoring saved work after a reload."""
    noto_requests = []
    pg.on("request", lambda r: noto_requests.append(r.url) if "NotoSans" in r.url else None)
    pg.wait_for_function("() => document.querySelector('[name=\"name\"]')?.dataset.lbHint === '1'", timeout=15000)
    before_cjk = pg.input_value(SEL_NAME_FIELD)
    pg.fill(SEL_NAME_FIELD, "中文")
    pg.wait_for_timeout(500)
    cjk_fetched = len(noto_requests)
    pg.fill(SEL_NAME_FIELD, before_cjk)

    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(SEL_BLOCK_LABEL, state="visible")
    pg.eval_on_selector(SEL_TITLE_SELECT, "s => { s.selectedOptions[0].value = 'Exercise 1 › 1.1 Probe – α ₀ ệ'; }")
    pg.fill(SEL_SUBTITLE, "Part B · α ₀ ệ")
    pg.fill(SEL_BLOCK_LABEL, "Observations")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    added = page_info_at(pg)
    shown = pg.input_value(SEL_PAGE_NUM)
    record(
        "22_text_page_added_and_shown",
        added["added"] and added["kind"] == "text" and shown == str(pages + 1),
        f"kind={added['kind']}, page {shown}",
    )
    text_layer = f'.page[data-page-number="{pages + 1}"] .textLayer'
    pg.wait_for_function("(sel) => document.querySelector(sel)?.textContent.includes('1.1 Probe')", arg=text_layer)
    heading = pg.eval_on_selector(text_layer, "t => t.textContent")
    record(
        "22a_heading_keeps_font_characters",
        "Exercise 1 › 1.1 Probe – α ₀ ệ" in heading
        and "Text for:" not in heading
        and "Part B · α ₀ ệ" in heading
        and "Added page" not in heading
        and "Observations" in heading,
        repr(heading),
    )
    record(
        "22b_noto_only_for_characters_it_has",
        cjk_fetched == 0 and len(noto_requests) > 0,
        f"Noto requests: after Chinese {cjk_fetched}, after the subscript {len(noto_requests)}",
    )
    pg.wait_for_selector(f'.page[data-page-number="{pages + 1}"] .annotationLayer textarea', state="attached")
    added_txt_field = pg.evaluate(
        "n => document.querySelector(`.page[data-page-number='${n}'] .annotationLayer textarea`)?.name", pages + 1
    )
    set_field(pg, added_txt_field, "ΔV = 5 μV")
    pg.click("#lbDeletePage")
    pg.click(CONFIRM_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages, timeout=30000)
    record("23_added_page_deleted", pg.evaluate(PAGE_COUNT_JS) == pages, f"{pages} page(s) again")

    copy = _check_live_hints_and_export(pg, record, pages)

    restore_text = "Restore me"
    set_field(pg, "name", restore_text)
    pg.evaluate("window.typstRenderEditor.autosaveNow(true).then(() => true)")
    cov.save()
    pg.reload()
    wait_editor(pg)
    record("30_restored_after_reload", field_value(pg, "name") == restore_text, f"name={field_value(pg, 'name')!r}")
    pg.click("#lbRestoreImport")
    with pg.expect_download(timeout=30000) as exported:
        pg.click("#lbImportExport")
        pg.click("#lbOverflowOk")
    record(
        "31_import_offers_export_first",
        exported.value.suggested_filename.endswith(".pdf"),
        exported.value.suggested_filename,
    )
    pg.click("#lbRestoreImport")
    with pg.expect_file_chooser(timeout=10000) as chooser:
        pg.click("#lbImportOverwrite")
    chooser.value.set_files(str(copy))
    pg.locator(SEL_TOAST, has_text="older save").wait_for(timeout=30000)
    wait_editor(pg)
    saves = pg.evaluate(IDB_JS, [STORE, "dump", []])
    older = [k for k in saves if k.startswith("prev:sheet:")]
    record(
        "31_import_from_bar_keeps_the_file",
        field_value(pg, "name") != restore_text and "sheet" in saves and bool(older),
        f"name={field_value(pg, 'name')!r}; saves={sorted(saves)}",
    )

    cov.save()
    pg.reload()
    wait_editor(pg)
    imported_name = field_value(pg, "name")
    pg.click("#lbRestoreNo")
    pg.click(CONFIRM_OK)
    pg.wait_for_selector(SEL_RESTORE, state="detached", timeout=10000)
    pg.locator(SEL_TOAST, has_text="fresh").wait_for(timeout=15000)
    pg.wait_for_function("v => document.querySelector('[name=name]')?.value !== v", arg=imported_name, timeout=10000)
    saves = pg.evaluate(IDB_JS, [STORE, "dump", []])
    record(
        "32_start_fresh",
        "sheet" not in saves and field_value(pg, "name") != imported_name,
        f"name={field_value(pg, 'name')!r}; saves after starting fresh: {sorted(saves)}",
    )


# The viewer's place: the page shown, the zoom, and how far the document is scrolled.
PLACE_JS = """() => ({ page: document.getElementById('lbPageNumber').value,
    zoom: document.getElementById('lbZoomValue')?.textContent || '',
    top: document.getElementById('viewerContainer').scrollTop })"""
SCROLL_END_JS = """() => { const c = document.getElementById('viewerContainer');
    c.scrollTop = c.scrollHeight - c.clientHeight - 40; }"""
# The tab as the browser reports it once the student switches away.
HIDE_TAB_JS = """() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
}"""


def same_place(before, after):
    return (
        before["page"] == after["page"] and before["zoom"] == after["zoom"] and abs(before["top"] - after["top"]) <= 2
    )


def go_to_page(pg, n):
    pg.fill(SEL_PAGE_NUM, str(n))
    pg.keyboard.press("Tab")
    pg.wait_for_function("n => Number(document.getElementById('lbPageNumber').value) === n", arg=n, timeout=10000)


def _check_mixed_and_table_edits(pg, cov, record, png_path, tbl_page, tbl_fields):
    """Mixed Table+Image+Text edit/reorder/Undo, overwrite warning, delete table block, Ink preservation, reopen."""
    fill_name, small_cell, notes_name, t2_keep_msg = tbl_fields
    mixed_notes_msg = "Keep mixed photo notes"
    mixed_title = "Mixed Bench Log"
    mixed_sub_before = "Run 3 · Ambient"
    mixed_sub_after = "Run 3 · Updated"

    pages_now = pg.evaluate(PAGE_COUNT_JS)
    open_advanced_add_page(pg)
    pg.select_option(SEL_TITLE_SELECT, CUSTOM_TITLE_OPT)
    pg.fill(SEL_TITLE_CUSTOM, mixed_title)
    pg.fill(SEL_SUBTITLE, mixed_sub_before)
    pg.click(SEL_ADD_IMAGE)
    pg.click(SEL_ADD_TEXT)
    pg.click(SEL_TEXT_SM)
    pg.click(SEL_ADD_TABLE)
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_now + 1, timeout=30000)
    mixed_page_num = pages_now + 1
    mixed_info = page_info_at(pg)
    pg.evaluate("""() => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.id = 'etEditImgFile'; inp.style.display = 'none';
        document.body.appendChild(inp);
        window.typstRenderEditor.setTestFile('etEditImgFile');
    }""")
    pg.set_input_files("#etEditImgFile", str(png_path))
    slot1 = mixed_info["layout"]["slots"][KEY_IMG0]
    pg.evaluate(SLOT_INSERT_JS, slot1)
    pg.wait_for_function(
        "name => !document.body.classList.contains('lb-busy') && !!window.typstRenderEditor.state().images['slot:' + name]",
        arg=slot1,
        timeout=30000,
    )
    m_fmap = mixed_info["layout"]["fields"]
    m_notes = m_fmap[KEY_TEXT1]
    m_cell = m_fmap["tbl:2:r0:c0"]
    pg.wait_for_selector(f'[name="{m_notes}"]', state="attached", timeout=15000)
    set_field(pg, m_notes, mixed_notes_msg)
    set_field(pg, m_cell, "Mixed table cell")

    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(SEL_GRID_2X1, state="visible")
    edit_meta_ok = (
        pg.input_value(SEL_TITLE_SELECT) == CUSTOM_TITLE_OPT
        and pg.input_value(SEL_TITLE_CUSTOM) == mixed_title
        and pg.input_value(SEL_SUBTITLE) == mixed_sub_before
    )
    pg.fill(SEL_SUBTITLE, mixed_sub_after)
    pg.click(SEL_GRID_2X1)
    pg.click(SEL_CARD2_UP)
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_selector(SEL_UNDO_BTN, state="visible", timeout=30000)
    edited_mixed = page_info_at(pg, mixed_page_num - 1)
    slots_after = pg.evaluate(
        "n => window.typstRenderEditor.state().slots.filter(s => s.pageId === window.typstRenderEditor.state().pageInfo[n - 1].id)",
        mixed_page_num,
    )
    img_kept = len(slots_after) == 2 and has_slot_image(pg, edited_mixed["layout"]["slots"][KEY_IMG0])
    notes_kept = wait_field_value(pg, edited_mixed["layout"]["fields"][KEY_TEXT1]) == mixed_notes_msg
    cell_kept = wait_field_value(pg, edited_mixed["layout"]["fields"]["tbl:2:r0:c0"]) == "Mixed table cell"
    order_changed = [b["type"] for b in edited_mixed["layout"]["blocks"]] == ["image", "table", "text"]
    meta_updated = edited_mixed["exercise"] == mixed_title and edited_mixed["layout"].get("subtitle") == mixed_sub_after
    pg.click(SEL_UNDO_BTN)
    pg.wait_for_function(
        "n => !document.body.classList.contains('lb-busy') && window.typstRenderEditor.state().slots.filter(s => s.pageId === window.typstRenderEditor.state().pageInfo[n - 1].id).length === 1",
        arg=mixed_page_num,
        timeout=30000,
    )
    img_undone = has_slot_image(pg, slot1)
    notes_undone = wait_field_value(pg, m_notes) == mixed_notes_msg
    sub_undone = page_layout_at(pg, mixed_page_num - 1).get("subtitle") == mixed_sub_before
    record(
        "47a_edit_mixed_image_reorder_and_undo",
        mixed_info["kind"] == "mixed"
        and edit_meta_ok
        and meta_updated
        and img_kept
        and notes_kept
        and cell_kept
        and order_changed
        and img_undone
        and notes_undone
        and sub_undone,
        f"kind={mixed_info['kind']}, meta={edit_meta_ok and meta_updated}, img={img_kept}, notes={notes_kept}, cell={cell_kept}, reordered={order_changed}, undone={img_undone and notes_undone and sub_undone}",
    )

    go_to_page(pg, tbl_page)
    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(
        '.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="1"] .lb-pv-input', state="visible"
    )
    pg.fill('.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="1"] .lb-pv-input', "Fixed overwrite")
    pg.click(ADD_PAGE_OK)
    apply_label = pg.text_content(ADD_CONFIRM)
    pg.click(ADD_CONFIRM)
    pg.wait_for_selector(CONFIRM_OK, state="visible")
    pg.click(CONFIRM_OK)
    pg.wait_for_selector(SEL_UNDO_CLOSE, state="visible", timeout=30000)
    pg.click(SEL_UNDO_CLOSE)
    undo_closed = not pg.query_selector(SEL_UNDO)
    record(
        "47b_edit_table_warns_and_undo_dismisses",
        undo_closed and apply_label == "Apply changes",
        f"warning confirmed and x dismissed undo; confirm label {apply_label!r}",
    )

    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(SEL_CARD0_REMOVE, state="visible")
    pg.click(SEL_CARD0_REMOVE)
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_selector(SEL_UNDO_BTN, state="visible", timeout=30000)
    t2_kept = wait_field_value(pg, small_cell) == t2_keep_msg
    pg.click(SEL_UNDO_BTN)
    pg.wait_for_function(
        "n => !document.body.classList.contains('lb-busy') && window.typstRenderEditor.state().pageInfo[n - 1]?.layout?.blocks?.length === 3",
        arg=tbl_page,
        timeout=30000,
    )
    record("47e_edit_delete_table1_keeps_table2_answers", t2_kept, f"table2_kept={t2_kept}")

    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(ADD_PAGE_OK, state="visible")
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_selector(SEL_UNDO_BTN, state="visible", timeout=30000)
    set_field(pg, notes_name, "Typed dismisses undo")
    undo_auto_gone = not pg.query_selector(SEL_UNDO)
    record("47c_edit_undo_dismisses_on_typing", undo_auto_gone, "typing in field dismissed edit undo bar")

    pg.evaluate(
        "n => document.querySelector(`.page[data-page-number='${n}']`).scrollIntoView({ block: 'center' })", tbl_page
    )
    pg.click(SEL_TOOL_DRAW)
    layer_sel = f'.page[data-page-number="{tbl_page}"] .annotationEditorLayer.inkEditing'
    pg.wait_for_selector(layer_sel, state="visible", timeout=10000)
    box = pg.locator(layer_sel).bounding_box()
    pg.mouse.move(box["x"] + box["width"] * 0.3, box["y"] + box["height"] * 0.5)
    pg.mouse.down()
    pg.mouse.move(box["x"] + box["width"] * 0.6, box["y"] + box["height"] * 0.55, steps=5)
    pg.mouse.up()
    pg.click(SEL_TOOL_SELECT)
    go_to_page(pg, tbl_page)
    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(ADD_PAGE_OK, state="visible")
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_selector(SEL_UNDO_CLOSE, state="visible", timeout=30000)
    pg.click(SEL_UNDO_CLOSE)
    with pg.expect_download(timeout=30000) as ink_dl:
        pg.evaluate("window.typstRenderEditor.saveCopy()")
    ink_path = OUT_DIR / "ink_edited.pdf"
    ink_dl.value.save_as(ink_path)
    ink_kept = any(
        a.get_object().get("/Subtype") == "/Ink"
        for a in (PdfReader(ink_path).pages[tbl_page - 1].get(PDF_ANNOTS, []) or [])
    )
    record("47d_edit_keeps_ink_drawing", ink_kept, f"ink_kept={ink_kept}")

    cov.save()
    pg.evaluate(IDB_JS, [STORE, "del", ["sheet"]])
    pg.goto(pg.url.split("?")[0] + "?file=../../table_export.pdf")
    wait_editor(pg)
    go_to_page(pg, tbl_page)
    v_fill = wait_field_value(pg, fill_name)
    v_small = field_value(pg, small_cell)
    reopen_lay = page_layout_at(pg, tbl_page - 1)
    reopen_tbl_ok = (
        v_fill == "Hello αΩ ệ ₀₁₂ БДЖ 中"
        and v_small == t2_keep_msg
        and reopen_lay.get("v") == 4
        and len(reopen_lay.get("blocks", [])) == 3
    )
    record(
        "46b_table_export_reopen_roundtrip",
        reopen_tbl_ok,
        f"fill={v_fill!r}, small={v_small!r}, v={reopen_lay.get('v')}",
    )

    # 47f: Editing an Advanced [Table(id:0), Text(id:1, md)] page in Simple mode
    # must preserve IDs and student notes (no false loss warning), and editing
    # a 2-table page with no text box must not silently inject one.
    pages_47f = pg.evaluate(PAGE_COUNT_JS)
    open_advanced_add_page(pg)
    pg.click(SEL_ADD_TABLE)
    for _ in range(2):
        pg.click(SEL_ROWS_DEC)
    pg.click(SEL_ADD_TEXT)
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_47f + 1, timeout=30000)
    tt_page = pages_47f + 1
    tt_info = page_info_at(pg, tt_page - 1)
    set_field(pg, tt_info["layout"]["fields"][KEY_TEXT1], "Keep simple table notes")
    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(SEL_SIMPLE_TBL_TEXT, state="visible")
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_timeout(300)
    no_false_loss = pg.locator(CONFIRM_OK).count() == 0
    pg.wait_for_selector(SEL_UNDO_CLOSE, state="visible", timeout=30000)
    pg.click(SEL_UNDO_CLOSE)
    tt_after = page_info_at(pg, tt_page - 1)
    tt_ids_kept = [b["id"] for b in tt_after["layout"]["blocks"]] == ["0", "1"]
    tt_notes_kept = wait_field_value(pg, tt_after["layout"]["fields"][KEY_TEXT1]) == "Keep simple table notes"

    open_advanced_add_page(pg)
    pg.click(SEL_ADD_TABLE)
    for _ in range(3):
        pg.click(SEL_ROWS_DEC)
    pg.click(SEL_ADD_TABLE)
    for _ in range(3):
        pg.click(SEL_ROWS_DEC)
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_47f + 2, timeout=30000)
    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(SEL_SIMPLE_TBL_TEXT, state="visible")
    two_tbl_preview_clean = (
        pg.evaluate("document.getElementById('lbSimpleTableIncludeText')?.checked === false")
        and pg.locator("#lbAddPagePreview .lb-pv-text").count() == 0
    )
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_selector(SEL_UNDO_CLOSE, state="visible", timeout=30000)
    pg.click(SEL_UNDO_CLOSE)
    two_tbl_after = [b["type"] for b in page_layout_at(pg, pages_47f + 1)["blocks"]]
    record(
        "47f_simple_edit_preserves_ids_and_two_tables_no_inject",
        no_false_loss
        and tt_ids_kept
        and tt_notes_kept
        and two_tbl_preview_clean
        and two_tbl_after == ["table", "table"],
        f"no_loss={no_false_loss}, ids={tt_ids_kept}, notes={tt_notes_kept}, two_tbl={two_tbl_after}",
    )


def _check_empty_composer_and_grid(pg, record):
    """Checks 43, 43a, 43b: Simple/Advanced mode, idempotent toggle, footer containment, slider, pan/zoom, Esc-draft vs Cancel-discard, subtitle, live grid."""
    ok_disabled_js = "document.getElementById('lbAddOk')?.disabled === true"
    cards_count_js = "document.querySelectorAll('.lb-block-card').length"
    pg.click(SEL_ADD_PAGE)
    opens_simple = pg.evaluate(
        "document.getElementById('lbModeSimple')?.classList.contains('lb-on') === true"
        " && document.querySelectorAll('.lb-simple-card').length === 3"
        " && !document.querySelector('.lb-add-controls')?.textContent?.includes('null')"
        " && (() => { const r = document.getElementById('lbAddPagePreview').getBoundingClientRect(); const ar = r.width / r.height; return Math.abs(ar - 1.261) < 0.05; })()"
    )
    # Footer buttons must sit cleanly inside the modal card (no escaping bottom border).
    footer_inside = pg.evaluate(
        "(() => { const m = document.querySelector('.lb-add-modal').getBoundingClientRect();"
        " const c = document.getElementById('lbAddCancel').getBoundingClientRect();"
        " const ok = document.getElementById('lbAddOk').getBoundingClientRect();"
        " return c.bottom <= m.bottom + 1 && ok.bottom <= m.bottom + 1 && ok.right <= m.right + 1; })()"
    )
    pg.click("#lbSimpleCardTable")
    simple_one_table_ok = pg.evaluate(
        "document.querySelectorAll('#lbAddPagePreview .lb-pv-table').length === 1"
        " && document.querySelectorAll('#lbAddPagePreview .lb-pv-text').length === 1"
        " && !document.getElementById('lbTableNumbered')"
    )
    pg.click(SEL_SIMPLE_TBL_TEXT)
    simple_table_toggle_off = pg.locator("#lbAddPagePreview .lb-pv-text").count() == 0
    pg.click(SEL_SIMPLE_TBL_TEXT)
    pg.click("#lbSimpleTableCount_2")
    simple_tables_ok = (
        simple_one_table_ok
        and simple_table_toggle_off
        and pg.evaluate("document.querySelectorAll('#lbAddPagePreview .lb-pv-table').length === 2")
    )
    pg.click(SEL_SIMPLE_IMAGE)
    pg.click("#lbGrid_2x2")
    simple_multi_2x2 = pg.evaluate(
        "document.getElementById('lbGrid_2x2')?.classList.contains('lb-chosen') === true"
        " && document.querySelectorAll('#lbAddPagePreview .lb-pv-img').length === 4"
    )
    pg.click("#lbSimpleIncludeText")
    pg.fill("#lbSimpleImageNotesLabel", "Caption")
    simple_with_notes = pg.evaluate(
        "document.querySelectorAll('#lbAddPagePreview .lb-pv-img').length === 4"
        " && document.querySelectorAll('#lbAddPagePreview .lb-pv-text').length === 1"
        " && document.querySelector('.lb-pv-label[data-block-index=\"1\"]')?.textContent === 'Caption'"
    )
    pg.click(SEL_MODE_ADVANCED)
    adv_has_slider = pg.evaluate(
        "!!document.getElementById('lbImgHeightSlider') && document.querySelectorAll('.lb-block-card').length === 2"
        " && document.getElementById('lbImgHeightAuto')?.classList.contains('lb-on') === true"
    )
    pg.evaluate("""() => {
        const s = document.getElementById('lbImgHeightSlider');
        s.value = '40';
        s.dispatchEvent(new Event('input', { bubbles: true }));
    }""")
    slider_pinned = pg.evaluate(
        "document.getElementById('lbImgHeightVal')?.textContent?.endsWith('%') === true"
        " && document.getElementById('lbImgHeightAuto')?.classList.contains('lb-on') === false"
    )
    # Clicking already-active Advanced must be a no-op (no confirm dialog).
    pg.click(SEL_MODE_ADVANCED)
    pg.wait_for_timeout(120)
    active_mode_noop = pg.locator(CONFIRM_OK).count() == 0 and pg.evaluate(
        "document.getElementById('lbModeAdvanced')?.classList.contains('lb-on') === true"
    )
    # Clicking Simple switches and stashes the incompatible Advanced layout.
    pg.click(SEL_MODE_SIMPLE)
    pg.wait_for_selector(CONFIRM_OK, state="visible")
    pg.click(CONFIRM_OK)
    pg.wait_for_selector("#lbSimpleClear", state="visible")
    pg.click("#lbSimpleClear")
    cleared_simple = pg.evaluate(
        "document.getElementById('lbSimpleIncludeText')?.checked === false"
        " && !!document.querySelector('.lb-simple-stash-note')"
    )
    pg.click(SEL_MODE_ADVANCED)
    restored_adv = pg.evaluate(
        "document.querySelectorAll('.lb-block-card').length === 2"
        " && document.getElementById('lbImgHeightAuto')?.classList.contains('lb-on') === false"
    )
    pg.click("#lbImgHeightAuto")
    slider_reset = pg.evaluate("document.getElementById('lbImgHeightAuto')?.classList.contains('lb-on') === true")
    # Exercise pan/zoom: buttons, Ctrl+wheel, drag-to-pan, dblclick reset, Ctrl+/-/0 shortcuts.
    pg.click("#lbPvZoomIn")
    pg.click("#lbPvZoomIn")
    zoomed_in = pg.evaluate(
        "document.getElementById('lbPvZoomReset')?.textContent === '150%'"
        " && document.querySelector('.lb-add-preview-stage')?.classList.contains('lb-pv-zoomed') === true"
    )
    stage_box = pg.locator(".lb-add-preview-stage").bounding_box()
    cx, cy = stage_box["x"] + stage_box["width"] / 2, stage_box["y"] + stage_box["height"] / 2
    pg.mouse.move(cx, cy)
    pg.mouse.down()
    pg.mouse.move(cx - 25, cy - 20)
    pg.mouse.up()
    pg.keyboard.down("Control")
    pg.mouse.wheel(0, -100)
    pg.keyboard.up("Control")
    wheel_zoomed = pg.evaluate("document.getElementById('lbPvZoomReset')?.textContent === '175%'")
    pg.mouse.dblclick(cx, cy)
    dblclick_reset = pg.evaluate("document.getElementById('lbPvZoomReset')?.textContent === '100%'")
    pg.keyboard.press("Control+Equal")
    key_zoom_in = pg.evaluate("document.getElementById('lbPvZoomReset')?.textContent === '125%'")
    pg.keyboard.press("Control+Minus")
    pg.keyboard.press("Control+Equal")
    pg.keyboard.press("Control+0")
    zoom_reset = pg.evaluate("document.getElementById('lbPvZoomReset')?.textContent === '100%'")
    record(
        "43b_simple_advanced_state_machine_and_image_slider",
        opens_simple
        and footer_inside
        and simple_tables_ok
        and simple_multi_2x2
        and simple_with_notes
        and adv_has_slider
        and slider_pinned
        and active_mode_noop
        and cleared_simple
        and restored_adv
        and slider_reset
        and zoomed_in
        and wheel_zoomed
        and dblclick_reset
        and key_zoom_in
        and zoom_reset,
        f"simple={opens_simple}, footer={footer_inside}, tables={simple_tables_ok}, multi={simple_multi_2x2}, notes={simple_with_notes}, slider={adv_has_slider and slider_pinned and slider_reset}, noop={active_mode_noop}, stash={cleared_simple and restored_adv}, zoom={zoomed_in and wheel_zoomed and dblclick_reset and key_zoom_in and zoom_reset}",
    )
    # Accidental dismiss (Escape) keeps the draft in memory.
    pg.keyboard.press("Escape")
    pg.wait_for_selector(".lb-add-modal", state="detached", timeout=5000)
    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(SEL_MODE_ADVANCED, state="visible")
    draft_restored_esc = pg.evaluate(
        "document.getElementById('lbModeAdvanced')?.classList.contains('lb-on') === true"
        " && document.querySelectorAll('.lb-block-card').length === 2"
    )
    # Advanced Reset button clears all blocks in one click.
    pg.click(SEL_ADV_CLEAR)
    starts_empty = (
        pg.evaluate(cards_count_js) == 0
        and pg.evaluate(ok_disabled_js)
        and pg.evaluate(
            "!document.querySelector('.lb-presets')"
            " && !!document.querySelector('.lb-empty-blocks')"
            " && !!document.querySelector('.lb-pv-empty')"
        )
    )
    pg.select_option(SEL_TITLE_SELECT, CUSTOM_TITLE_OPT)
    pg.click(SEL_ADD_TEXT)
    custom_blocks_empty_submit = pg.locator(SEL_TITLE_CUSTOM).is_visible() and pg.evaluate(ok_disabled_js)
    pg.fill(SEL_TITLE_CUSTOM, "Custom Lab Page")
    pg.fill(SEL_SUBTITLE, "Bench check")
    sub_preview_ok = pg.locator(".lb-pv-sub", has_text="Bench check").count() == 1
    custom_enables_submit = not pg.evaluate(ok_disabled_js)
    pg.click(SEL_CARD0_REMOVE)
    back_to_empty = pg.evaluate(cards_count_js) == 0 and pg.evaluate(ok_disabled_js)
    # Explicit Cancel discards the draft, so reopening starts fresh in Simple mode.
    pg.click("#lbAddCancel")
    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(SEL_MODE_SIMPLE, state="visible")
    fresh_after_cancel = pg.evaluate(
        "document.getElementById('lbModeSimple')?.classList.contains('lb-on') === true"
        " && document.getElementById('lbAddTitleCustom')?.hidden === true"
        " && document.getElementById('lbAddSubtitle')?.value === ''"
    )
    record(
        "43_add_page_draft_reset_custom_subtitle_and_cancel",
        draft_restored_esc
        and starts_empty
        and custom_blocks_empty_submit
        and sub_preview_ok
        and custom_enables_submit
        and back_to_empty
        and fresh_after_cancel,
        f"esc_draft={draft_restored_esc}, empty={starts_empty}, custom_req={custom_blocks_empty_submit and custom_enables_submit}, sub={sub_preview_ok}, remove_last={back_to_empty}, cancel_fresh={fresh_after_cancel}",
    )

    pg.click(SEL_MODE_ADVANCED)
    pg.click(SEL_ADV_CLEAR)
    pg.click(SEL_ADD_IMAGE)
    no_premade_notes_img = pg.evaluate(cards_count_js) == 1
    slots_js = "document.querySelectorAll('#lbAddPagePreview .lb-pv-img').length"
    trying_js = "document.getElementById('lbAddPagePreview').classList.contains('lb-pv-trying')"
    pg.hover(SEL_GRID_2X1)
    live = (pg.evaluate(slots_js), pg.evaluate(trying_js))
    pg.hover(SEL_TITLE_SELECT)
    left = (pg.evaluate(slots_js), pg.evaluate(trying_js))
    pg.focus(SEL_GRID_2X1)
    by_key = pg.evaluate(slots_js)
    still_1x1 = pg.evaluate("document.getElementById('lbGrid_1x1').classList.contains('lb-chosen')")
    record(
        "43a_image_grid_live_preview",
        no_premade_notes_img and live == (2, True) and left == (1, False) and by_key == 2 and still_1x1,
        f"no_notes={no_premade_notes_img}, hover={live}, left={left}, focus={by_key}, chosen_kept={still_1x1}",
    )
    pg.click(SEL_CARD0_REMOVE)


def check_add_edit_table_and_fonts(pg, cov, record, out, png_path):
    """Flexible Add/Edit page composer, live image-grid preview, block mixing/reordering,
    centred Check step, 1-/2-row DoNotScroll, Noto export, and Edit + 30 s Undo."""
    wide_hdr = "Measured voltage across resistor (mV)"
    t2_keep_msg = "Keep table 2 answer"

    _check_empty_composer_and_grid(pg, record)

    pg.click(SEL_ADD_TABLE)
    for _ in range(2):
        pg.click(SEL_ROWS_DEC)
    pg.click("#lbTableNumbered")
    pg.click("#lbTableLargeRows")
    pg.click(SEL_ADD_TEXT)
    no_premade_text_label = pg.input_value(SEL_BLOCK_LABEL) == ""
    pg.fill(SEL_BLOCK_LABEL, "Observations")
    pg.click(SEL_TEXT_SM)
    pg.click(SEL_ADD_TABLE)
    no_horiz_tabs = pg.evaluate(
        "!document.querySelector('.lb-ap-tab') && document.querySelectorAll('.lb-block-card').length === 3"
    )
    pg.click('.lb-block-card[data-block-index="0"] .lb-block-select')
    h1 = '.lb-pv-table[data-block-index="0"] .lb-pv-hcell[data-c="1"] .lb-pv-input'
    r0c2 = '.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="2"] .lb-pv-input'
    pg.fill(SEL_T0_H0, "W" * 200)
    preview_stopped = len(pg.input_value(SEL_T0_H0)) < 200 and "Cell is full" in (
        pg.evaluate("document.querySelector('.lb-pv-cell-hint')?.textContent ?? ''")
    )
    pg.fill(SEL_T0_H0, "R1")
    tip_ok = pg.evaluate("!!document.querySelector('.lb-pv-cell-hint')")
    pg.fill(SEL_T0_R0C0, "line 1\nline 2\nline 3")
    two_line_preview_ok = pg.input_value(SEL_T0_R0C0).count("\n") <= 1
    pg.fill(h1, wide_hdr)
    pg.fill(SEL_T0_R0C0, "Low pass ₀")
    pg.fill(r0c2, "mV")
    r1r2_ok = pg.evaluate("""() => {
        const w0 = document.querySelector('.lb-pv-table[data-block-index="0"] .lb-pv-hcell[data-c="0"]').getBoundingClientRect().width;
        const w1 = document.querySelector('.lb-pv-table[data-block-index="0"] .lb-pv-hcell[data-c="1"]').getBoundingClientRect().width;
        const c0Filled = document.querySelector('.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="0"]').classList.contains('lb-pv-label-cell');
        const c1Blank = document.querySelector('.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="1"]').classList.contains('lb-pv-blank-cell');
        const c2Filled = document.querySelector('.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="2"]').classList.contains('lb-pv-label-cell');
        return w1 > w0 && c0Filled && c1Blank && c2Filled;
    }""")
    pg.click("#lbTableColsDec")
    pg.click("#lbTableColsDec")
    stepper_focus_ok = pg.evaluate(
        "document.getElementById('lbTableColsDec')?.disabled"
        " && document.getElementById('lbTableColsVal')?.textContent === '1'"
        " && !!document.activeElement?.closest('.lb-modal')"
    )
    pg.click("#lbTableColsInc")
    pg.click("#lbTableColsInc")
    pg.fill(h1, wide_hdr)
    pg.fill(r0c2, "mV")
    record(
        "44a_table_blocks_numbered_and_auto_width",
        no_premade_text_label
        and no_horiz_tabs
        and stepper_focus_ok
        and tip_ok
        and preview_stopped
        and two_line_preview_ok
        and r1r2_ok,
        f"blank_lbl={no_premade_text_label}, no_tabs={no_horiz_tabs}, 1col_focus={stepper_focus_ok}, tip={tip_ok}, stopped={preview_stopped}, two_line={two_line_preview_ok}, r1r2={r1r2_ok}",
    )

    pg.click('.lb-pv-table[data-block-index="2"] .lb-pv-hcell[data-c="0"] .lb-pv-input')
    tbl2_selected = pg.evaluate(
        "document.querySelector('.lb-block-card[data-block-index=\"2\"]')?.classList.contains('lb-selected') === true"
    )
    pg.click(SEL_CARD2_UP)
    reordered_ok = pg.evaluate(
        "document.querySelector('.lb-block-card[data-block-index=\"1\"] .lb-block-title')?.textContent.startsWith('Table') === true"
        " && document.querySelector('.lb-block-card[data-block-index=\"2\"] .lb-block-title')?.textContent.startsWith('Text') === true"
    )
    record(
        "44b_table_preview_click_and_block_reorder",
        tbl2_selected and reordered_ok,
        f"tbl2_selected={tbl2_selected}, reordered={reordered_ok}",
    )

    pages_before = pg.evaluate(PAGE_COUNT_JS)
    continue_label = pg.text_content(ADD_PAGE_OK)
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector(ADD_CONFIRM, state="visible")
    check_clean = pg.evaluate("!document.querySelector('.lb-pv-input') && !document.querySelector('.lb-pv-selected')")
    check_layout = pg.evaluate("""() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        const dlg = box('.lb-add-modal'), page = box('#lbAddPagePreview'), bar = box('.lb-chkbar');
        const mid = (r) => r.left + r.width / 2;
        return getComputedStyle(document.querySelector('.lb-add-controls')).display === 'none'
            && Math.abs(mid(page) - mid(dlg)) < 2 && bar.top >= page.bottom && bar.bottom <= dlg.bottom + 2
            && document.getElementById('lbAddConfirm').textContent === 'Insert page'
            && document.getElementById('lbAddBack').closest('.lb-chkbar') !== null;
    }""")
    pg.click("#lbAddBack")
    back_kept = pg.input_value(h1) == wide_hdr and pg.input_value(r0c2) == "mV"
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_before + 1, timeout=30000)
    tbl_info = page_info_at(pg)
    sizes = pg.evaluate(
        """n => [1, n].map((i) => {
          const r = document.querySelector(`.page[data-page-number='${i}']`).getBoundingClientRect();
          return Math.round((r.width / r.height) * 1000) / 1000;
        })""",
        pages_before + 1,
    )
    tbl_blocks = tbl_info["layout"]["blocks"]
    record(
        "44_check_table_page_and_insert",
        continue_label == "Continue"
        and check_clean
        and check_layout
        and back_kept
        and tbl_info["kind"] == "table"
        and tbl_info["layout"].get("v") == 4
        and [b["type"] for b in tbl_blocks] == ["table", "table", "text"]
        and tbl_blocks[0]["numbered"] is True
        and abs(sizes[0] - sizes[1]) < 0.01,
        f"continue={continue_label!r}, clean={check_clean and check_layout}, back_kept={back_kept}, v={tbl_info['layout'].get('v')}, page shapes={sizes}",
    )

    tbl_page = pages_before + 1
    fmap = tbl_info["layout"]["fields"]
    t0_id, t1_id, notes_id = tbl_blocks[0]["id"], tbl_blocks[1]["id"], tbl_blocks[2]["id"]
    fill_name = fmap[f"tbl:{t0_id}:r0:c{tbl_blocks[0]['colIds'][1]}"]
    small_cell = fmap[f"tbl:{t1_id}:r0:c{tbl_blocks[1]['colIds'][0]}"]
    notes_name = fmap[f"text:{notes_id}"]
    pg.wait_for_selector(f'[name="{fill_name}"]', state="attached", timeout=15000)
    pg.wait_for_function(
        "([a, b]) => document.querySelector(`[name='${a}']`)?.dataset.lbHint === '1' && document.querySelector(`[name='${b}']`)?.dataset.lbHint === '1'",
        arg=[fill_name, small_cell],
        timeout=15000,
    )
    sentence_overflow = "1.2 V. " + "ab " * 45
    pg.fill(f'[name="{fill_name}"]', sentence_overflow)
    capped_val = field_value(pg, fill_name)
    hint_after_cap = pg.evaluate(HINT_TEXT_JS)
    fits_box = pg.evaluate(
        "name => { const el = document.querySelector(`[name='${name}']`); return { ok: el.scrollHeight <= el.clientHeight + 2, sh: el.scrollHeight, ch: el.clientHeight }; }",
        fill_name,
    )
    no_yellow = pg.evaluate(
        "n => document.querySelectorAll(`.page[data-page-number='${n}'] .lb-mirror mark`).length === 0",
        tbl_page,
    )
    pg.fill(f'[name="{small_cell}"]', "W" * 100)
    small_val = field_value(pg, small_cell)
    small_hint = pg.evaluate(HINT_TEXT_JS)
    record(
        "45_large_row_donotscroll_and_hint",
        len("1.2 V. ") + 5 < len(capped_val) < len(sentence_overflow)
        and "1.2 V." in capped_val
        and fits_box["ok"]
        and no_yellow
        and ("characters left" in hint_after_cap or BOX_FULL_MSG in hint_after_cap)
        and 0 < len(small_val) < 100
        and ("characters left" in small_hint or BOX_FULL_MSG in small_hint),
        f"len={len(capped_val)}, fits={fits_box}, small_len={len(small_val)}, hint={hint_after_cap!r}",
    )

    set_field(pg, fill_name, "Hello αΩ ệ ₀₁₂ БДЖ 中")
    set_field(pg, small_cell, t2_keep_msg)
    noto_loaded = pg.evaluate("[...document.fonts].some(f => f.family === 'LbNoto' && f.status === 'loaded')")
    record("45b_noto_face_loaded_for_extended_latin", noto_loaded, f"noto_loaded={noto_loaded}")
    set_field(pg, notes_name, "Notes ệ ₀₁₂")
    res = pg.evaluate(EXPORT_JS, "overflow")
    exp = base64.b64decode(res["b64"])
    (out / "table_export.pdf").write_bytes(exp)
    tbl_text = PdfReader(io.BytesIO(exp)).pages[tbl_page - 1].extract_text()
    donotscroll_skipped = fill_name not in [i["name"] for i in res["asked"]]
    record(
        "46_noto_cjk_export_and_skip_donotscroll",
        donotscroll_skipped
        and "Hello αΩ ệ ₀₁₂ БДЖ ?" in tbl_text
        and t2_keep_msg in tbl_text
        and "Notes ệ ₀₁₂" in tbl_text
        and "Measured voltage" in tbl_text,
        f"skipped={donotscroll_skipped}",
    )

    _check_mixed_and_table_edits(pg, cov, record, png_path, tbl_page, (fill_name, small_cell, notes_name, t2_keep_msg))


def _rename_pdf_fields(writer, renames):
    """Rename AcroForm field /T names across /AcroForm /Fields and page /Annots."""
    if not renames:
        return
    seen = set()

    def visit(obj):
        if id(obj) in seen:
            return
        seen.add(id(obj))
        cur = str(obj.get("/T", ""))
        if cur in renames:
            obj[NameObject("/T")] = TextStringObject(renames[cur])
        for kid in obj.get("/Kids", []) or []:
            visit(kid.get_object())

    acro = writer.root_object.get(PDF_ACROFORM)
    if acro:
        for fref in acro.get_object().get("/Fields", []) or []:
            visit(fref.get_object())
    for p in writer.pages:
        for aref in p.get(PDF_ANNOTS, []) or []:
            visit(aref.get_object())


def _rename_slot_stamps(writer, slot_renames):
    """Rename slot Stamp annotation /NM entries across all pages."""
    prefix = "form-slot:"
    for p in writer.pages:
        for aref in p.get(PDF_ANNOTS, []) or []:
            d = aref.get_object()
            nm = str(d.get("/NM", ""))
            if nm.startswith(prefix) and nm[len(prefix) :] in slot_renames:
                d[NameObject("/NM")] = TextStringObject(f"{prefix}{slot_renames[nm[len(prefix) :]]}")


def _rename_pdf_slots(writer, slot_renames):
    """Rename slot names in Stamp /NM, /LogbookSlots, and /LogbookImages."""
    if not slot_renames:
        return
    _rename_slot_stamps(writer, slot_renames)
    info = writer._info.get_object()
    slots = json.loads(str(info.get("/LogbookSlots", "[]")))
    for s in slots:
        if s.get("name") in slot_renames:
            s["name"] = slot_renames[s["name"]]
    info[NameObject("/LogbookSlots")] = TextStringObject(json.dumps(slots))
    images = json.loads(str(info.get("/LogbookImages", "{}")))
    new_images = {
        (f"slot:{slot_renames[k[5:]]}" if k.startswith("slot:") and k[5:] in slot_renames else k): (
            {**v, "slot": slot_renames[k[5:]]} if k.startswith("slot:") and k[5:] in slot_renames else v
        )
        for k, v in images.items()
    }
    info[NameObject("/LogbookImages")] = TextStringObject(json.dumps(new_images))


def _write_pdf(writer, path):
    buf = io.BytesIO()
    writer.write(buf)
    path.write_bytes(buf.getvalue())


class _CompatHarness:
    """Builds and verifies dynamic v0, v1, v2, and future v4 compatibility PDFs."""

    def __init__(self, pg, cov, record, out, png_path):
        self.pg = pg
        self.cov = cov
        self.record = record
        self.served_compat = out / "_compat"
        self.served_compat.mkdir(parents=True, exist_ok=True)
        self.viewer_base = pg.url.split("?")[0]
        self.sheet_rel = next(out.glob("_downloads/typst/**/*.pdf")).relative_to(out).as_posix()
        self.png_path = png_path

    def open_url(self, rel_path):
        self.cov.save()
        self.pg.evaluate(IDB_JS, [STORE, "clear", []])
        self.pg.goto(f"{self.viewer_base}?file=../../{rel_path}")
        wait_editor(self.pg)
        if self.pg.locator(SEL_WELCOME).is_visible():
            self.pg.click(SEL_WELCOME)
            self.pg.wait_for_selector(SEL_WELCOME, state="detached", timeout=10000)

    def save_editable_bytes(self):
        with self.pg.expect_download(timeout=30000) as dl:
            self.pg.evaluate("window.typstRenderEditor.saveCopy()")
        return Path(dl.value.path()).read_bytes()

    def upload_photo_to_slot(self, slot_name):
        self.pg.wait_for_selector(f"#lbSlotInsert_{slot_name}", state="visible", timeout=15000)
        self.pg.evaluate("""() => {
            if (!document.getElementById('etCompatFile')) {
                const inp = document.createElement('input');
                inp.type = 'file'; inp.id = 'etCompatFile'; inp.style.display = 'none';
                document.body.appendChild(inp);
            }
            window.typstRenderEditor.setTestFile('etCompatFile');
        }""")
        self.pg.set_input_files("#etCompatFile", str(self.png_path))
        self.pg.evaluate(SLOT_INSERT_JS, slot_name)
        self.pg.wait_for_function(
            "name => !document.body.classList.contains('lb-busy') && !!window.typstRenderEditor.state().images['slot:' + name]",
            arg=slot_name,
            timeout=30000,
        )

    def close_undo(self):
        self.pg.wait_for_selector(SEL_UNDO_CLOSE, state="visible", timeout=30000)
        self.pg.click(SEL_UNDO_CLOSE)

    def check_v0(self):
        """v0 (pre-1.1.4): Text + Image 2x1 with photo & notes, no LogbookPageLayout."""
        pg = self.pg
        self.open_url(self.sheet_rel)
        pg.click(SEL_ADD_PAGE)
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=2, timeout=30000)
        p2_info = page_info_at(pg, 1)
        set_field(pg, p2_info["layout"]["fields"][KEY_TEXT0], "v0 text page body")

        open_advanced_add_page(pg)
        pg.click(SEL_ADD_IMAGE)
        pg.click(SEL_GRID_2X1)
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_TEXT_SM)
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=3, timeout=30000)
        p3_info = page_info_at(pg, 2)
        self.upload_photo_to_slot(p3_info["layout"]["slots"][KEY_IMG0])
        set_field(pg, p3_info["layout"]["fields"][KEY_TEXT1], "v0 image notes")

        w0 = PdfWriter(clone_from=io.BytesIO(self.save_editable_bytes()))
        p3_pid = p3_info["id"]
        for pi in (1, 2):
            if PDF_LAYOUT in w0.pages[pi]:
                del w0.pages[pi][PDF_LAYOUT]
        _rename_pdf_fields(
            w0,
            {
                p2_info["layout"]["fields"][KEY_TEXT0]: "added_text_v0t",
                p3_info["layout"]["fields"][KEY_TEXT1]: "added_notes_v0i",
            },
        )
        _rename_pdf_slots(
            w0,
            {
                p3_info["layout"]["slots"][KEY_IMG0]: f"{p3_pid}_r1c1",
                p3_info["layout"]["slots"]["img:0:r0:c1"]: f"{p3_pid}_r1c2",
            },
        )
        _write_pdf(w0, self.served_compat / "compat_v0.pdf")

        self.open_url("_compat/compat_v0.pdf")
        go_to_page(pg, 2)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector(".lb-simple-panel", state="visible")
        pg.click(ADD_PAGE_OK)
        self.close_undo()
        v0_p2 = page_layout_at(pg, 1)
        v0_p2_val = wait_field_value(pg, v0_p2["fields"][KEY_TEXT0])

        go_to_page(pg, 3)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector("#lbGrid_2x1.lb-chosen", state="visible")
        pg.click(SEL_GRID_2X2)
        pg.click(ADD_PAGE_OK)
        self.close_undo()
        v0_p3 = page_layout_at(pg, 2)
        v0_img_ok = has_slot_image(pg, v0_p3["slots"][KEY_IMG0])
        v0_notes = wait_field_value(pg, v0_p3["fields"][KEY_TEXT1])
        self.record(
            "50a_compat_v0_pre114_edit_roundtrip",
            v0_p2.get("v") == 4
            and v0_p2_val == "v0 text page body"
            and v0_p3.get("v") == 4
            and v0_img_ok
            and v0_notes == "v0 image notes",
            f"p2_v={v0_p2.get('v')}, img={v0_img_ok}, notes={v0_notes!r}",
        )

    def check_v1(self):
        """v1 (1.1.4): Table+Notes AND Mixed numbered Table+Notes+Image edit losslessly into v4."""
        pg = self.pg
        self.open_url(self.sheet_rel)
        open_advanced_add_page(pg)
        pg.click(SEL_ADD_TABLE)
        for _ in range(2):
            pg.click(SEL_ROWS_DEC)
        row_a = "Run A"
        pg.fill(SEL_T0_H0, "Sample")
        pg.fill('.lb-pv-table[data-block-index="0"] .lb-pv-hcell[data-c="2"] .lb-pv-input', "Unit")
        pg.fill(SEL_T0_R0C0, row_a)
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_TEXT_SM)
        pg.click(ADD_PAGE_OK)
        pg.click(ADD_CONFIRM)
        pg.wait_for_function(IDLE_PAGES_JS, arg=2, timeout=30000)
        v1_t_src = page_info_at(pg, 1)
        tf = v1_t_src["layout"]["fields"]
        set_field(pg, tf[KEY_T0_HC1], "Current")
        set_field(pg, tf[KEY_T0_R0C1], "1.2")
        set_field(pg, tf[KEY_T0_R0C2], "mA")
        set_field(pg, tf[KEY_T0_R1C0], "Run B")
        set_field(pg, tf[KEY_TEXT1], "v114 table notes")

        open_advanced_add_page(pg)
        pg.click(SEL_ADD_TABLE)
        for _ in range(2):
            pg.click(SEL_ROWS_DEC)
        pg.click("#lbTableNumbered")
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_TEXT_SM)
        pg.click(SEL_ADD_IMAGE)
        pg.click(ADD_PAGE_OK)
        pg.click(ADD_CONFIRM)
        pg.wait_for_function(IDLE_PAGES_JS, arg=3, timeout=30000)
        v1_m_src = page_info_at(pg, 2)
        mf = v1_m_src["layout"]["fields"]
        set_field(pg, mf[KEY_T0_R0C0], "Mixed v114 cell")
        set_field(pg, mf[KEY_TEXT1], "Mixed v114 notes")
        self.upload_photo_to_slot(v1_m_src["layout"]["slots"][KEY_IMG2])

        w1 = PdfWriter(clone_from=io.BytesIO(self.save_editable_bytes()))
        t_pid, m_pid = v1_t_src["id"], v1_m_src["id"]
        w1.pages[1][NameObject(PDF_LAYOUT)] = TextStringObject(
            json.dumps(
                {
                    "blocks": [
                        {
                            "type": "table",
                            "table": 1,
                            "label": None,
                            "cols": 3,
                            "rows": 2,
                            "largeRows": False,
                            "numbered": False,
                            "headers": ["Sample", "", "Unit"],
                            "rowLabels": [row_a, ""],
                        },
                        {"type": "text", "label": "Notes", "size": "sm"},
                    ]
                }
            )
        )
        w1.pages[2][NameObject(PDF_LAYOUT)] = TextStringObject(
            json.dumps(
                {
                    "blocks": [
                        {
                            "type": "table",
                            "table": 1,
                            "label": None,
                            "cols": 3,
                            "rows": 2,
                            "largeRows": False,
                            "numbered": True,
                            "headers": ["", "", ""],
                            "rowLabels": ["", ""],
                        },
                        {"type": "text", "label": "Notes", "size": "sm"},
                        {"type": "image", "label": None, "cols": 1, "rows": 1},
                    ]
                }
            )
        )
        _rename_pdf_fields(
            w1,
            {
                tf[KEY_T0_HC1]: f"added_tbl_{t_pid}_t1_h_c2",
                tf[KEY_T0_R0C1]: f"added_tbl_{t_pid}_t1_r1c2",
                tf[KEY_T0_R0C2]: f"added_tbl_{t_pid}_t1_r1c3",
                tf[KEY_T0_R1C0]: f"added_tbl_{t_pid}_t1_r2c1",
                tf["tbl:0:r1:c1"]: f"added_tbl_{t_pid}_t1_r2c2",
                tf["tbl:0:r1:c2"]: f"added_tbl_{t_pid}_t1_r2c3",
                tf[KEY_TEXT1]: f"added_text_{t_pid}",
                mf[KEY_T0_R0C0]: f"added_tbl_{m_pid}_t1_r1c1",
                mf[KEY_TEXT1]: f"added_text_{m_pid}",
            },
        )
        _rename_pdf_slots(w1, {v1_m_src["layout"]["slots"][KEY_IMG2]: f"{m_pid}_r1c1"})
        _write_pdf(w1, self.served_compat / "compat_v1.pdf")

        self.open_url("_compat/compat_v1.pdf")
        go_to_page(pg, 2)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector('.lb-pv-table[data-block-index="0"] .lb-pv-table-frame', state="visible")
        v1_hdr0 = pg.input_value(SEL_T0_H0)
        v1_lbl0 = pg.input_value(SEL_T0_R0C0)
        pg.click(SEL_ROWS_INC)
        pg.click(ADD_PAGE_OK)
        pg.click(ADD_CONFIRM)
        self.close_undo()
        v1_t_lay = page_layout_at(pg, 1)
        tf2 = v1_t_lay["fields"]
        v1_tbl_ok = (
            v1_hdr0 == "Sample"
            and v1_lbl0 == row_a
            and v1_t_lay.get("v") == 4
            and v1_t_lay["blocks"][1]["label"] == "Notes"
            and wait_field_value(pg, tf2[KEY_T0_HC1]) == "Current"
            and wait_field_value(pg, tf2[KEY_T0_R0C1]) == "1.2"
            and wait_field_value(pg, tf2[KEY_T0_R0C2]) == "mA"
            and wait_field_value(pg, tf2[KEY_T0_R1C0]) == "Run B"
            and wait_field_value(pg, tf2[KEY_TEXT1]) == "v114 table notes"
        )

        go_to_page(pg, 3)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector(SEL_CARD2_UP, state="visible")
        pg.click(SEL_CARD2_UP)
        pg.click(ADD_PAGE_OK)
        pg.click(ADD_CONFIRM)
        self.close_undo()
        v1_m_lay = page_layout_at(pg, 2)
        v1_mixed_ok = (
            v1_m_lay.get("v") == 4
            and v1_m_lay["blocks"][0]["numbered"] is True
            and [b["type"] for b in v1_m_lay["blocks"]] == ["table", "image", "text"]
            and wait_field_value(pg, v1_m_lay["fields"][KEY_T0_R0C0]) == "Mixed v114 cell"
            and wait_field_value(pg, v1_m_lay["fields"][KEY_TEXT1]) == "Mixed v114 notes"
            and has_slot_image(pg, v1_m_lay["slots"][KEY_IMG2])
        )
        self.record(
            "50b_compat_v1_114_table_and_mixed_edit_roundtrip",
            v1_tbl_ok and v1_mixed_ok,
            f"table_ok={v1_tbl_ok}, mixed_numbered_ok={v1_mixed_ok}",
        )

    def _build_v2_pdf(self):
        pg = self.pg
        self.open_url(self.sheet_rel)
        open_advanced_add_page(pg)
        pg.click(SEL_ADD_TABLE)
        for _ in range(2):
            pg.click(SEL_ROWS_DEC)
        pg.fill(SEL_T0_H0, "Time")
        pg.fill('.lb-pv-table[data-block-index="0"] .lb-pv-hcell[data-c="2"] .lb-pv-input', "State")
        pg.fill(SEL_T0_R0C0, "t0")
        pg.fill('.lb-pv-table[data-block-index="0"] .lb-pv-bcell[data-r="0"][data-c="2"] .lb-pv-input', "mV")
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_TEXT_SM)
        pg.click(ADD_PAGE_OK)
        pg.click(ADD_CONFIRM)
        pg.wait_for_function(IDLE_PAGES_JS, arg=2, timeout=30000)
        v2_t_src = page_info_at(pg, 1)
        set_field(pg, v2_t_src["layout"]["fields"][KEY_T0_HC1], "Signal")
        set_field(pg, v2_t_src["layout"]["fields"][KEY_T0_R0C1], "42")
        set_field(pg, v2_t_src["layout"]["fields"][KEY_TEXT1], "v2 table notes")

        open_advanced_add_page(pg)
        pg.click(SEL_ADD_IMAGE)
        pg.click(SEL_GRID_2X1)
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_TEXT_SM)
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=3, timeout=30000)
        v2_i_src = page_info_at(pg, 2)
        self.upload_photo_to_slot(v2_i_src["layout"]["slots"][KEY_IMG0])
        set_field(pg, v2_i_src["layout"]["fields"][KEY_TEXT1], "v2 image notes")

        open_advanced_add_page(pg)
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_ADD_TEXT)
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=4, timeout=30000)
        v2_x_src = page_info_at(pg, 3)
        set_field(pg, v2_x_src["layout"]["fields"][KEY_TEXT0], "v2 text 1")
        set_field(pg, v2_x_src["layout"]["fields"][KEY_TEXT1], "v2 text 2")

        w2 = PdfWriter(clone_from=io.BytesIO(self.save_editable_bytes()))
        a4_box = ArrayObject([FloatObject(0), FloatObject(0), FloatObject(595.28), FloatObject(841.89)])
        for pi in (1, 2, 3):
            w2.pages[pi][NameObject("/MediaBox")] = a4_box
        w2.pages[1][NameObject(PDF_LAYOUT)] = TextStringObject(
            json.dumps(
                {
                    "v": 2,
                    "kind": "table",
                    "exercise": EX_1,
                    "table": {
                        "tables": [
                            {
                                "id": "0",
                                "cols": 3,
                                "rows": 2,
                                "colIds": ["0", "1", "2"],
                                "rowIds": ["0", "1"],
                                "largeRows": False,
                                "headers": ["Time", "", "State"],
                                "labels": [["t0", "", "mV"], ["", "", ""]],
                            }
                        ],
                        "cur": 0,
                        "notesLabel": "Notes:",
                    },
                    "fields": {
                        **{k: v for k, v in v2_t_src["layout"]["fields"].items() if k.startswith("tbl:")},
                        "notes": v2_t_src["layout"]["fields"][KEY_TEXT1],
                    },
                }
            )
        )
        w2.pages[2][NameObject(PDF_LAYOUT)] = TextStringObject(
            json.dumps(
                {
                    "v": 2,
                    "kind": "image",
                    "exercise": EX_1,
                    "image": {"cols": 2, "rows": 1, "notes": True, "label": "Traces", "notesLabel": "Notes:"},
                    "fields": {"notes": v2_i_src["layout"]["fields"][KEY_TEXT1]},
                    "slots": {
                        "r0:c0": v2_i_src["layout"]["slots"][KEY_IMG0],
                        "r0:c1": v2_i_src["layout"]["slots"]["img:0:r0:c1"],
                    },
                }
            )
        )
        w2.pages[3][NameObject(PDF_LAYOUT)] = TextStringObject(
            json.dumps(
                {
                    "v": 2,
                    "kind": "text",
                    "exercise": EX_1,
                    "text": {"count": 2, "labels": ["Observations", "Conclusion"]},
                    "fields": {
                        KEY_TEXT0: v2_x_src["layout"]["fields"][KEY_TEXT0],
                        KEY_TEXT1: v2_x_src["layout"]["fields"][KEY_TEXT1],
                    },
                }
            )
        )
        v2_path = self.served_compat / "compat_v2.pdf"
        _write_pdf(w2, v2_path)
        return v2_path

    def check_v2_and_v4(self):
        """v2 (1.1.5/1.1.6) edits into v3 keeping A4 size; future v4 disables Edit safely."""
        pg = self.pg
        v2_path = self._build_v2_pdf()
        self.open_url("_compat/compat_v2.pdf")
        go_to_page(pg, 2)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector(SEL_ROWS_INC, state="visible")
        pg.click(SEL_ROWS_INC)
        pg.fill(SEL_BLOCK_LABEL, "Samples")
        pg.click(ADD_PAGE_OK)
        pg.click(ADD_CONFIRM)
        self.close_undo()
        v2_t_lay = page_layout_at(pg, 1)
        v2_tbl_ok = (
            v2_t_lay.get("v") == 4
            and v2_t_lay["blocks"][0]["rowIds"] == ["0", "1", "2"]
            and v2_t_lay["blocks"][0]["label"] == "Samples"
            and v2_t_lay["blocks"][0]["labels"][0][2] == "mV"
            and wait_field_value(pg, v2_t_lay["fields"][KEY_T0_HC1]) == "Signal"
            and wait_field_value(pg, v2_t_lay["fields"][KEY_T0_R0C1]) == "42"
            and wait_field_value(pg, v2_t_lay["fields"][KEY_TEXT1]) == "v2 table notes"
        )

        go_to_page(pg, 3)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector(SEL_GRID_2X2, state="visible")
        pg.click(SEL_GRID_2X2)
        pg.click(ADD_PAGE_OK)
        self.close_undo()
        v2_i_lay = page_layout_at(pg, 2)
        v2_img_ok = (
            v2_i_lay.get("v") == 4
            and v2_i_lay["blocks"][0]["label"] == "Traces"
            and has_slot_image(pg, v2_i_lay["slots"][KEY_IMG0])
            and wait_field_value(pg, v2_i_lay["fields"][KEY_TEXT1]) == "v2 image notes"
        )

        go_to_page(pg, 4)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector(SEL_ADD_TEXT, state="visible")
        pg.click(SEL_ADD_TEXT)
        pg.click(ADD_PAGE_OK)
        self.close_undo()
        v2_x_lay = page_layout_at(pg, 3)
        v2_txt_ok = (
            v2_x_lay.get("v") == 4
            and len(v2_x_lay["blocks"]) == 3
            and v2_x_lay["blocks"][0]["label"] == "Observations"
            and wait_field_value(pg, v2_x_lay["fields"][KEY_TEXT0]) == "v2 text 1"
            and wait_field_value(pg, v2_x_lay["fields"][KEY_TEXT1]) == "v2 text 2"
        )
        ratios = pg.evaluate(
            """() => [1, 2, 3, 4].map((n) => {
              const r = document.querySelector(`.page[data-page-number='${n}']`).getBoundingClientRect();
              return r.width / r.height;
            })"""
        )
        a4_ratio = 595.28 / 841.89
        same_size = abs(ratios[0] - a4_ratio) > 0.1 and all(abs(r - a4_ratio) < 0.01 for r in ratios[1:])
        self.record(
            "50c_compat_v2_115_edit_roundtrip",
            v2_tbl_ok and v2_img_ok and v2_txt_ok and same_size,
            f"tbl={v2_tbl_ok}, img={v2_img_ok}, txt={v2_txt_ok}, ratios={[round(r, 3) for r in ratios]}",
        )

        # v3 (1.1.6): flexible blocks + custom subtitle edit round-trips losslessly into v4.
        self.open_url(self.sheet_rel)
        open_advanced_add_page(pg)
        pg.fill(SEL_SUBTITLE, "v1.1.6 subtitle")
        pg.click(SEL_ADD_IMAGE)
        pg.click(SEL_ADD_TEXT)
        pg.click(SEL_TEXT_SM)
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=2, timeout=30000)
        v3_src = page_info_at(pg, 1)
        self.upload_photo_to_slot(v3_src["layout"]["slots"][KEY_IMG0])
        set_field(pg, v3_src["layout"]["fields"][KEY_TEXT1], "v3 body notes")
        w3 = PdfWriter(clone_from=io.BytesIO(self.save_editable_bytes()))
        v3_lay = json.loads(str(w3.pages[1][PDF_LAYOUT]))
        v3_lay["v"] = 3
        w3.pages[1][NameObject(PDF_LAYOUT)] = TextStringObject(json.dumps(v3_lay))
        _write_pdf(w3, self.served_compat / "compat_v3.pdf")

        self.open_url("_compat/compat_v3.pdf")
        go_to_page(pg, 2)
        pg.click(SEL_EDIT_PAGE)
        pg.wait_for_selector(SEL_SUBTITLE, state="visible")
        v3_sub_loaded = pg.input_value(SEL_SUBTITLE) == "v1.1.6 subtitle"
        pg.fill(SEL_SUBTITLE, "v4 edited subtitle")
        pg.click(ADD_PAGE_OK)
        self.close_undo()
        v3_after = page_layout_at(pg, 1)
        v3_ok = (
            v3_sub_loaded
            and v3_after.get("v") == 4
            and v3_after.get("subtitle") == "v4 edited subtitle"
            and has_slot_image(pg, v3_after["slots"][KEY_IMG0])
            and wait_field_value(pg, v3_after["fields"][KEY_TEXT1]) == "v3 body notes"
        )
        self.record(
            "50c2_compat_v3_116_edit_roundtrip",
            v3_ok,
            f"sub_loaded={v3_sub_loaded}, v={v3_after.get('v')}, sub={v3_after.get('subtitle')!r}",
        )

        w5 = PdfWriter(clone_from=io.BytesIO(v2_path.read_bytes()))
        w5.pages[1][NameObject(PDF_LAYOUT)] = TextStringObject(json.dumps({"v": 5, "blocks": []}))
        _write_pdf(w5, self.served_compat / "compat_v5.pdf")

        self.open_url("_compat/compat_v5.pdf")
        go_to_page(pg, 2)
        fut_disabled = pg.get_attribute(SEL_EDIT_PAGE, "aria-disabled") == "true"
        pg.click(SEL_EDIT_PAGE, force=True)
        fut_no_modal = pg.locator(".lb-modal").count() == 0
        fut_toast = pg.locator(SEL_TOAST, has_text="newer version").count() > 0
        self.record(
            "50d_compat_v5_future_safely_disabled",
            fut_disabled and fut_no_modal and fut_toast,
            f"disabled={fut_disabled}, no_modal={fut_no_modal}, toast={fut_toast}",
        )


def check_toolbar_and_multitab(ctx, pg, cov, record):
    """Checks 51 & 52: toolbar save badge sits beside Export PDF with lb-c2 aria-label sync,
    and multi-tab BroadcastChannel handoff works cleanly with no 3-tab split-brain."""
    # Reset document.hidden / sessionStorage stubs left by check_reloads (49c).
    cov.save()
    pg.reload()
    wait_editor(pg)
    # Ensure we are on an added page (page 2) so Edit/Delete buttons exist in the bar.
    if pg.evaluate(PAGE_COUNT_JS) < 2:
        pg.click(SEL_ADD_PAGE)
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=2, timeout=30000)
    else:
        go_to_page(pg, 2)
    pg.evaluate("window.typstRenderEditor.autosaveNow(false, { force: true }).then(() => true)")
    pg.wait_for_timeout(200)

    badge_pos = pg.evaluate(
        """() => {
            const b = document.getElementById('lbSaveBadge');
            const ex = document.getElementById('lbExport');
            const br = b.getBoundingClientRect();
            const er = ex.getBoundingClientRect();
            return {
                inRight: !!b.closest('.lb-right'),
                gap: er.left - br.right,
                tabindex: b.getAttribute('tabindex'),
            };
        }"""
    )
    orig_name = pg.eval_on_selector(SEL_BAR_NAME, "el => el.textContent")
    pg.eval_on_selector(SEL_BAR_NAME, "el => { el.textContent = '5.1 diode circuits'; }")
    c2_a11y = None
    for w in range(1260, 480, -20):
        pg.set_viewport_size({"width": w, "height": 900})
        pg.wait_for_timeout(100)
        info = pg.evaluate(
            """() => {
                const bar = document.getElementById('lbBar');
                const b = document.getElementById('lbSaveBadge');
                return {
                    w: window.innerWidth,
                    c2: bar.classList.contains('lb-c2'),
                    fontSize: getComputedStyle(b).fontSize,
                    text: b.textContent,
                    ariaLabel: b.getAttribute('aria-label'),
                    dataTip: b.dataset.tip,
                };
            }"""
        )
        if info["c2"]:
            # Also verify page navigation (page 1 -> page 2) syncs aria-label without resize.
            go_to_page(pg, 1)
            pg.wait_for_timeout(150)
            go_to_page(pg, 2)
            pg.wait_for_timeout(150)
            c2_a11y = pg.evaluate(
                """() => {
                    const bar = document.getElementById('lbBar');
                    const b = document.getElementById('lbSaveBadge');
                    return {
                        c2: bar.classList.contains('lb-c2'),
                        fontSize: getComputedStyle(b).fontSize,
                        ariaLabel: b.getAttribute('aria-label'),
                        text: b.textContent,
                        dataTip: b.dataset.tip,
                    };
                }"""
            )
            break
    pg.eval_on_selector(SEL_BAR_NAME, "(el, t) => { el.textContent = t; }", orig_name)
    pg.set_viewport_size({"width": 1280, "height": 900})
    pg.wait_for_timeout(150)
    record(
        "51_toolbar_save_badge_position_and_a11y",
        badge_pos["inRight"]
        and 0 <= badge_pos["gap"] <= 24
        and badge_pos["tabindex"] is None
        and c2_a11y is not None
        and c2_a11y["c2"]
        and c2_a11y["fontSize"] == "0px"
        and c2_a11y["ariaLabel"] == c2_a11y["text"]
        and c2_a11y["dataTip"] == c2_a11y["text"],
        f"pos={badge_pos}, c2={c2_a11y}",
    )

    # 52: Multi-tab BroadcastChannel handoff (3 tabs) — targeted claim & release election.
    url = pg.url
    go_to_page(pg, 1)
    set_field(pg, "name", "Tab1 initial")
    pg.evaluate("window.typstRenderEditor.autosaveNow(false, { force: true }).then(() => true)")
    t2 = ctx.new_page()
    t2.goto(url)
    wait_editor(t2)
    t3 = ctx.new_page()
    t3.goto(url)
    wait_editor(t3)
    t3.wait_for_timeout(300)

    # Tab 1 edits and Tab 2 clicks to claim -> Tab 1 steps down, Tab 2 adopts, Tab 3 stays paused.
    set_field(pg, "name", "From Tab 1")
    t2.mouse.click(200, 200)
    t2.wait_for_function("() => document.querySelector('[name=name]')?.value === 'From Tab 1'", timeout=15000)
    t2.wait_for_timeout(300)
    claim_badges = (
        pg.evaluate(BADGE_TEXT_JS),
        t2.evaluate(BADGE_TEXT_JS),
        t3.evaluate(BADGE_TEXT_JS),
    )
    claim_ok = (
        OTHER_TAB_LABEL in claim_badges[0]
        and OTHER_TAB_LABEL not in claim_badges[1]
        and OTHER_TAB_LABEL in claim_badges[2]
    )

    # Reload Tab 1 while Tab 2 owns so Tab 1 receives 'taken' + shows quiet .lb-tab-note pill,
    # then Tab 1 claims back and adopts Tab 2's edit (clearing the pill).
    set_field(t2, "name", "From Tab 2")
    cov.save()
    pg.reload()
    wait_editor(pg)
    pg.wait_for_selector(SEL_TAB_NOTE, state="visible", timeout=10000)
    tab_note_shown = pg.locator(SEL_TAB_NOTE).count() == 1
    pg.mouse.click(200, 200)
    pg.wait_for_function("() => document.querySelector('[name=name]')?.value === 'From Tab 2'", timeout=15000)
    pg.wait_for_timeout(300)
    tab_note_cleared = pg.locator(SEL_TAB_NOTE).count() == 0
    reclaim_badges = (
        pg.evaluate(BADGE_TEXT_JS),
        t2.evaluate(BADGE_TEXT_JS),
        t3.evaluate(BADGE_TEXT_JS),
    )
    reclaim_ok = (
        tab_note_shown
        and tab_note_cleared
        and OTHER_TAB_LABEL not in reclaim_badges[0]
        and OTHER_TAB_LABEL in reclaim_badges[1]
        and OTHER_TAB_LABEL in reclaim_badges[2]
    )

    # Now Tab 2 claims, then Tab 2 closes (pagehide -> release): strictly ONE of Tab 1 / Tab 3 owns.
    t2.mouse.click(200, 200)
    t2.wait_for_function(f"() => !{BADGE_TEXT_JS}.includes({OTHER_TAB_LABEL!r})", timeout=10000)
    t2.wait_for_timeout(200)
    t2.close()
    pg.wait_for_timeout(600)
    after_close_badges = (
        pg.evaluate(BADGE_TEXT_JS),
        t3.evaluate(BADGE_TEXT_JS),
    )
    owners_after_close = sum(OTHER_TAB_LABEL not in b for b in after_close_badges)
    t3.close()
    record(
        "52_multitab_handoff_and_three_tab_no_split_brain",
        claim_ok and reclaim_ok and owners_after_close == 1,
        f"claim={claim_badges}, reclaim={reclaim_badges}, note={tab_note_shown and tab_note_cleared}, after_close={after_close_badges}",
    )


def check_version_compatibility(pg, cov, record, out, png_path):
    """Build real v0 (pre-1.1.4), v1 (1.1.4), v2 (1.1.5/1.1.6), and future v4 PDFs on the fly
    (no binary PDFs checked into git) and verify Edit-page round-trips in Chromium."""
    harness = _CompatHarness(pg, cov, record, out, png_path)
    harness.check_v0()
    harness.check_v1()
    harness.check_v2_and_v4()
    harness.open_url(harness.sheet_rel)


SHOW_TAB_JS = """() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
}"""
CHECK_UPDATE_HIDDEN_JS = "window.typstRenderEditor.checkForUpdate({ hiddenMs: 300 })"


def _updated_toast(pg):
    return pg.locator(SEL_TOAST, has_text="updated").inner_text(timeout=10000)


def _check_reload_core(pg, cov, record, deploy):
    """Checks 36-40: active update bar, hidden auto-reload, stale once-only, failed-save guard."""
    set_field(pg, "name", "Typed before the update")
    before = pg.evaluate(PLACE_JS)
    deploy("99.0.0")
    found = pg.evaluate(CHECK_UPDATE_JS)
    pg.wait_for_selector(SEL_UPDATE_RELOAD, state="visible", timeout=10000)
    record("36_update_bar_shown", found == "99.0.0", f"found={found!r}")
    cov.save()
    with pg.expect_navigation(timeout=30000):
        pg.click(SEL_UPDATE_RELOAD)
    wait_editor(pg)
    toast = _updated_toast(pg)
    after = pg.evaluate(PLACE_JS)
    record(
        "37_update_keeps_work_and_place",
        field_value(pg, "name") == "Typed before the update" and same_place(before, after) and "99.0.0" in toast,
        f"name={field_value(pg, 'name')!r}; {before} -> {after}; {toast!r}",
    )

    set_field(pg, "name", "Typed before switching tabs")
    deploy("99.0.1")
    pg.evaluate(HIDE_TAB_JS)
    cov.save()
    with pg.expect_navigation(timeout=30000):
        pg.evaluate(f"() => {{ {CHECK_UPDATE_HIDDEN_JS}; }}")
    wait_editor(pg)
    toast = _updated_toast(pg)
    restore_bar = pg.query_selector(SEL_RESTORE)
    record(
        "38_hidden_tab_updates_by_itself",
        field_value(pg, "name") == "Typed before switching tabs" and "99.0.1" in toast and not restore_bar,
        f"name={field_value(pg, 'name')!r}; quiet={not restore_bar}; {toast!r}",
    )

    deploy("99.0.2", bundle=False)
    pg.evaluate(HIDE_TAB_JS)
    cov.save()
    with pg.expect_navigation(timeout=30000):
        pg.evaluate(f"() => {{ {CHECK_UPDATE_HIDDEN_JS}; }}")
    wait_editor(pg)
    claimed = pg.evaluate("[...document.querySelectorAll('.lb-toast')].some(t => t.innerText.includes('updated'))")
    pg.evaluate(HIDE_TAB_JS)
    found = pg.evaluate(CHECK_UPDATE_HIDDEN_JS)
    hidden_no_bar = not pg.query_selector(SEL_UPDATE)
    pg.evaluate(SHOW_TAB_JS)
    pg.wait_for_selector(SEL_UPDATE, state="visible", timeout=10000)
    pg.click(SEL_UPDATE_CLOSE)
    record(
        "39_reloads_by_itself_once_per_release",
        found == "99.0.2" and not claimed and hidden_no_bar and not pg.query_selector(SEL_UPDATE),
        f"no update claimed: {not claimed}; hidden kept restore bar: {hidden_no_bar}; bar shown on visible, then put off with x",
    )

    deploy("99.0.2b", bundle=False)
    pg.evaluate("""() => { IDBObjectStore.prototype.put = function () {
        throw new DOMException('test: the disk is full', 'QuotaExceededError'); }; }""")
    set_field(pg, "name", "Typed while saving fails")
    url = pg.url
    pg.evaluate(CHECK_UPDATE_JS)
    pg.click(SEL_UPDATE_RELOAD)
    toast = pg.locator(SEL_TOAST, has_text="did not reload").inner_text(timeout=15000)
    record(
        "40_unsaved_work_blocks_the_reload",
        pg.url == url and field_value(pg, "name") == "Typed while saving fails",
        toast,
    )
    cov.save()
    pg.reload()
    wait_editor(pg)


def _check_reload_guards(pg, cov, record, deploy):
    """Checks 41-49h: idle reset, Later deferral, focused save, modal/draw/undo/sessionStorage guards."""
    deploy("99.0.3")
    set_field(pg, "name", "Active before update")
    pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 2500 })")
    pg.wait_for_selector(SEL_UPDATE, state="visible", timeout=10000)
    time.sleep(0.5)
    set_field(pg, "name", "Typed while update waited")
    still_here = bool(pg.query_selector(SEL_UPDATE))
    cov.save()
    with pg.expect_navigation(timeout=30000):
        assert pg.url
    wait_editor(pg)
    toast = _updated_toast(pg)
    record(
        "41_visible_tab_idle_reloads",
        still_here
        and field_value(pg, "name") == "Typed while update waited"
        and "99.0.3" in toast
        and not pg.query_selector(SEL_RESTORE),
        f"reset on input={still_here}; name={field_value(pg, 'name')!r}; {toast!r}",
    )

    deploy("99.0.4")
    pg.evaluate(CHECK_UPDATE_HIDDEN_JS)
    pg.wait_for_selector(SEL_UPDATE_CLOSE, state="visible", timeout=10000)
    pg.click(SEL_UPDATE_CLOSE)
    pg.evaluate(HIDE_TAB_JS)
    pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    time.sleep(0.6)
    record(
        "42_later_defers_auto_reload",
        not pg.query_selector(SEL_UPDATE) and not pg.locator(SEL_TOAST, has_text="99.0.4").count(),
        "dismissed bar stayed dismissed even after tab hidden",
    )

    pg.evaluate(SHOW_TAB_JS)
    deploy("99.0.5")
    pg.evaluate(CHECK_UPDATE_JS)
    pg.wait_for_selector(SEL_UPDATE, state="visible", timeout=10000)
    record(
        "49a_newer_release_resets_deferred",
        bool(pg.query_selector(SEL_UPDATE)),
        "99.0.5 offered after 99.0.4 was dismissed",
    )

    pg.fill(SEL_NAME_FIELD, "Focused before reload")
    cov.save()
    with pg.expect_navigation(timeout=30000):
        pg.click(SEL_UPDATE_RELOAD)
    wait_editor(pg)
    record(
        "49b_focused_field_saved_before_reload",
        field_value(pg, "name") == "Focused before reload",
        f"name={field_value(pg, 'name')!r}",
    )

    pg.click(SEL_ADD_PAGE)
    pg.wait_for_selector(ADD_PAGE_OK, state="visible", timeout=10000)
    deploy("99.0.5b", bundle=False)
    pg.evaluate(CHECK_UPDATE_FAST_JS)
    time.sleep(0.4)
    modal_blocked = bool(pg.query_selector(".lb-modal")) and "99.0.5b" not in (pg.evaluate(BODY_TEXT_JS) or "")
    pg.evaluate(CLOSE_UPDATE_JS)
    pg.click("#lbAddCancel")
    record("49d_modal_blocks_autoreload", modal_blocked, "open modal blocked auto-reload without reload loop")

    pg.evaluate(IDB_JS, [STORE, "clear", []])
    deploy("99.0.7")
    pg.evaluate(HIDE_TAB_JS)
    cov.save()
    with pg.expect_navigation(timeout=30000):
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ hiddenMs: 200 })")
    pg.wait_for_function("() => window.typstRenderEditor.state().ready", timeout=30000)
    time.sleep(0.8)
    record(
        "49e_quiet_reload_unedited_no_welcome",
        not pg.query_selector(SEL_WELCOME),
        "quiet update reload on unedited doc did not open welcome modal",
    )

    pg.click(SEL_TOOL_DRAW)
    deploy("99.0.8", bundle=False)
    pg.evaluate(CHECK_UPDATE_FAST_JS)
    time.sleep(0.4)
    draw_blocked = "99.0.8" not in (pg.evaluate(BODY_TEXT_JS) or "") and bool(pg.query_selector(SEL_UPDATE))
    pg.evaluate(CLOSE_UPDATE_JS)
    pg.click(SEL_TOOL_SELECT)
    record("49f_draw_mode_blocks_autoreload", draw_blocked, "Draw mode deferred auto-reload without reload loop")

    deploy("99.0.9")
    pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 2000 })")
    pg.wait_for_selector(SEL_UPDATE, state="visible", timeout=10000)
    time.sleep(0.6)
    pg.evaluate(
        "document.getElementById('viewerContainer').dispatchEvent(new WheelEvent('wheel', { deltaY: 20, bubbles: true }))"
    )
    time.sleep(1.5)
    still_before_idle = bool(pg.query_selector(SEL_UPDATE))
    cov.save()
    with pg.expect_navigation(timeout=30000):
        assert pg.url
    wait_editor(pg)
    toast = _updated_toast(pg)
    record(
        "49g_wheel_resets_idle_and_reloads",
        still_before_idle and "99.0.9" in toast,
        f"stayed before idle={still_before_idle}; {toast!r}",
    )

    undo_before = pg.evaluate(PAGE_COUNT_JS)
    pg.click(SEL_ADD_PAGE)
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=undo_before + 1, timeout=30000)
    pg.click(SEL_EDIT_PAGE)
    pg.wait_for_selector(ADD_PAGE_OK, state="visible")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector(SEL_UNDO_BTN, state="visible", timeout=30000)
    deploy("99.0.8b", bundle=False)
    pg.evaluate(CHECK_UPDATE_FAST_JS)
    pg.wait_for_selector(SEL_UPDATE, state="visible", timeout=10000)
    time.sleep(0.35)
    undo_survived = bool(pg.query_selector(SEL_UNDO)) and "99.0.8b" not in (pg.evaluate(BODY_TEXT_JS) or "")
    pg.evaluate(CLOSE_UPDATE_JS)
    pg.click(SEL_UNDO_CLOSE)
    record(
        "49h_undo_bar_survives_update_bar_and_blocks_reload",
        undo_survived,
        "Undo bar stayed open and deferred auto-reload",
    )

    deploy("99.0.6", bundle=False)
    pg.evaluate(HIDE_TAB_JS)
    pg.evaluate("""() => {
        window.__noReloadSentinel = 1;
        Object.defineProperty(window, 'sessionStorage', {
            configurable: true,
            get: () => ({ getItem: () => null, setItem: () => { throw new Error('blocked'); }, removeItem: () => {} })
        });
        window.typstRenderEditor.checkForUpdate({ hiddenMs: 200 });
    }""")
    time.sleep(0.6)
    stayed = pg.evaluate("window.__noReloadSentinel === 1 && document.hidden === true")
    record("49c_blocked_session_aborts_autoreload", stayed, "did not reload or loop when sessionStorage failed")


def check_reloads(pg, cov, record, version_file):
    """A reload comes back to the same place, and an open editor moves to a newly deployed one."""
    running = json.loads(version_file.read_text(encoding="utf-8"))["version"]
    bundle = pg.evaluate("new URL(document.querySelector('script[type=module]').src).searchParams.get('v')")
    record("33_version_file_written", running == bundle, f"version.json={running!r}, bundle ?v={bundle!r}")

    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click(SEL_ADD_PAGE)
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    pg.evaluate("window.typstRenderEditor.autosaveNow().then(() => true)")
    for _ in range(3):
        pg.click("#lbZoomIn")
    pg.wait_for_function("document.getElementById('lbZoomValue')?.textContent !== '100%'", timeout=10000)
    time.sleep(0.5)
    pg.evaluate(SCROLL_END_JS)
    scroll_pos_js = "document.getElementById('viewerContainer').scrollTop > 0"
    pg.wait_for_function(scroll_pos_js, timeout=10000)
    time.sleep(0.6)
    before = pg.evaluate(PLACE_JS)
    cov.save()
    pg.reload()
    wait_editor(pg)
    pg.wait_for_function(scroll_pos_js, timeout=10000)
    time.sleep(0.3)
    after = pg.evaluate(PLACE_JS)
    record(
        "34_reload_returns_to_place",
        before["page"] != "1" and before["top"] > 0 and same_place(before, after),
        f"{before} -> {after}",
    )

    found = pg.evaluate(CHECK_UPDATE_JS)
    record("35_same_release_no_update", found is None and not pg.query_selector(SEL_UPDATE), f"found={found!r}")

    page = version_file.parent / "viewer.html"
    served_page = page.read_text(encoding="utf-8")
    deploy_ts = time.time()

    def deploy(version, bundle=True):
        """The site now serves `version`; with bundle=False only version.json says so (a stale page)."""
        nonlocal deploy_ts
        deploy_ts += 2.0
        version_file.write_text(json.dumps({"version": version}) + "\n", encoding="utf-8")
        os.utime(version_file, (deploy_ts, deploy_ts))
        if bundle:
            page.write_text(served_page.replace(f"?v={running}", f"?v={version}"), encoding="utf-8")
            os.utime(page, (deploy_ts, deploy_ts))

    try:
        _check_reload_core(pg, cov, record, deploy)
        _check_reload_guards(pg, cov, record, deploy)
    finally:
        version_file.write_text(json.dumps({"version": running}) + "\n", encoding="utf-8")
        page.write_text(served_page, encoding="utf-8")


def write_report(states):
    """Write report.md beside the screenshots; return 0 if every check passed, else 1."""
    lines = [f"# Editor Test Report ({TODAY})", "", "| State | Result | Note |", "|---|---|---|"]
    lines += [f"| `{name}` | **{res}** | {note} |" for name, res, note in states]
    (OUT_DIR / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nREPORT: {OUT_DIR / 'report.md'}")
    all_ok = all(r[1] == "PASS" for r in states)
    print("OVERALL:", "PASS" if all_ok else "FAIL")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(run_suite())
