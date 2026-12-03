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
from pypdf import PdfReader
from sphinx.application import Sphinx

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

REPO = Path(__file__).resolve().parent.parent
TODAY = datetime.now().strftime("%Y-%m-%d")
OUT_DIR = REPO / "editor-test" / TODAY
PARK_KEY = "/FORMEditable"  # default label_prefix, see editor/src/config.js
PAGE_COUNT_JS = "window.typstRenderEditor.state().pageInfo.length"
LOGBOOK_FIELDS = "/LogbookFields"  # what the export records, in its Info dict
CONFIRM_OK, ADD_PAGE_OK = "#lbConfirmOk", "#lbAddOk"
ADD_PAGE_BTN, ADD_CONFIRM_BTN = "#lbAddPage", "#lbAddConfirm"
DELETE_PAGE_BTN, PAGE_NUM_INPUT = "#lbDeletePage", "#lbPageNumber"
PRESET_TABLE_BTN, TABLE_ROWS_DEC = "#lbPresetTable", "#lbTableRowsDec"
RESTORE_BAR, TOAST_SEL, HINT_SEL = ".lb-restore", ".lb-toast", ".lb-hint"
UPDATE_BAR, UPDATE_RELOAD_BTN, UPDATE_CLOSE_BTN = "#lbUpdate", "#lbUpdateReload", "#lbUpdateClose"
LAST_PAGE_INFO_JS = "window.typstRenderEditor.state().pageInfo.at(-1)"
CHECK_UPDATE_JS = "window.typstRenderEditor.checkForUpdate()"
TBL_HDR1_SEL = '.lb-pv-hdr-input[data-block="0"][data-col="1"]'
RESTORE_ME, HDR_UIN, VAL_330, VAL_495 = "Restore me", "U_in (V)", "3.30 V", "4.95 V"
REMARKS_TXT = "Observed linear trend."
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

    def record(name, ok, note=""):
        states.append((name, "PASS" if ok else "FAIL", note))
        print(f"[{'PASS' if ok else 'FAIL'}] {name}: {note}", flush=True)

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
                pg.click("#lbToolSelect")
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
                record("03_export_is_flat", "/AcroForm" not in root, "export has no form")
                record(
                    "04_no_live_annotations",
                    all(
                        not any(
                            a.get_object()["/Subtype"] in ("/Widget", "/Ink", "/Stamp")
                            for a in (page.get("/Annots", []) or [])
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
                    loose == ["loose:1-1"] and 'loose="1-1"' in text1,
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

                # Saved work comes back by itself after a reload, and the bar says so.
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
                pg.wait_for_selector(RESTORE_BAR, state="detached", timeout=5000)
                set_field(pg, "name", short_answer)
                saved = pg.evaluate("window.typstRenderEditor.autosaveNow().then(() => true)")
                record(
                    "15_dismissed_bar_autosave_runs", saved and not pg.query_selector(RESTORE_BAR), "x closes the bar"
                )

                record(
                    "16_no_reopen_errors",
                    not any("could not reopen" in e for e in console_errors),
                    "; ".join(console_errors) or "no console errors",
                )

                # Adding an image page should create empty boxes and jump to
                # the new page. Only the per-box Insert image button picks a file.
                pg.evaluate("""() => {
                    const inp = document.createElement('input');
                    inp.type = 'file'; inp.id = 'etImagePageFile'; inp.style.display = 'none';
                    document.body.appendChild(inp);
                    window.typstRenderEditor.setTestFile('etImagePageFile');
                }""")
                pg.set_input_files("#etImagePageFile", str(png_path))
                pages_before_image_page = pg.evaluate(PAGE_COUNT_JS)
                pg.click(ADD_PAGE_BTN)
                pg.wait_for_selector("#lbPresetImage", state="visible")
                pg.click("#lbPresetImage")
                pg.click(ADD_PAGE_OK)  # default 1 x 1 grid + notes for Exercise 1
                pg.wait_for_function(
                    """(n) => !document.body.classList.contains('lb-busy')
                    && window.typstRenderEditor.state().pageInfo.length === n + 1""",
                    arg=pages_before_image_page,
                    timeout=30000,
                )
                image_page = pg.evaluate(LAST_PAGE_INFO_JS)
                image_page_slots = pg.evaluate(
                    """(id) => window.typstRenderEditor.state().slots
                    .filter(s => s.pageId === id).map(s => s.name)""",
                    image_page["id"],
                )
                active_page = pg.input_value(PAGE_NUM_INPUT)
                has_auto_image = pg.evaluate(
                    """(name) =>
                    !!window.typstRenderEditor.state().images['slot:' + name]""",
                    image_page_slots[0],
                )
                record(
                    "17_image_page_added_empty_and_selected",
                    image_page["added"]
                    and image_page["kind"] == "image"
                    and len(image_page_slots) == 1
                    and not has_auto_image
                    and active_page == str(pages_before_image_page + 1),
                    f"page={active_page}, slots={len(image_page_slots)}, auto-filled={has_auto_image}",
                )
                pg.wait_for_selector(f"#lbSlotInsert_{image_page_slots[0]}", state="visible")
                pg.evaluate("slot => window.typstRenderEditor.slotInsert(slot)", image_page_slots[0])
                pg.wait_for_function(
                    """(name) => !document.body.classList.contains('lb-busy')
                    && !!window.typstRenderEditor.state().images['slot:' + name]""",
                    arg=image_page_slots[0],
                    timeout=30000,
                )
                record(
                    "18_image_page_slot_button_inserts_image",
                    pg.evaluate(
                        """(name) => !!window.typstRenderEditor.state().images['slot:' + name]""", image_page_slots[0]
                    ),
                    "image appeared after pressing Insert image",
                )
                check_saves_and_print(pg, cov, record)
                check_editing_flows(pg, cov, record)
                check_flexible_add_page(pg, cov, record, out, base, snap)
                check_reloads(pg, cov, record, out / _editor.URI_PREFIX / "version.json")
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
        toast = pg.locator(TOAST_SEL, has_text="deleted").inner_text(timeout=10000)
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


def check_editing_flows(pg, cov, record):
    """Text pages, dialogs, live hints, exporting from the toolbar, the page overview, zoom,
    downloading an editable copy, and restoring saved work after a reload."""
    # A text page goes at the end and is shown; a page the student added can be deleted.
    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click(ADD_PAGE_BTN)
    # A sub-part's title has a ›, and titles can hold Greek: the heading's embedded font has
    # both, and only a character it lacks (Chinese) becomes ?. The sheet has no sub-part, so
    # the option is renamed.
    pg.eval_on_selector(".lb-modal select", "s => { s.selectedOptions[0].value = 'Exercise 1 › 1.1 Probe – α 中'; }")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    added = pg.evaluate(LAST_PAGE_INFO_JS)
    shown = pg.input_value(PAGE_NUM_INPUT)
    record(
        "22_text_page_added_and_shown",
        added["added"] and added["kind"] == "text" and shown == str(pages + 1),
        f"kind={added['kind']}, page {shown}",
    )
    text_layer = f'.page[data-page-number="{pages + 1}"] .textLayer'
    pg.wait_for_function("(sel) => document.querySelector(sel)?.textContent.includes('Text for')", arg=text_layer)
    heading = pg.eval_on_selector(text_layer, "t => t.textContent")
    record("22a_heading_keeps_font_characters", "Text for: Exercise 1 › 1.1 Probe – α ?" in heading, repr(heading))
    pg.click(DELETE_PAGE_BTN)
    pg.click(CONFIRM_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages, timeout=30000)
    record("23_added_page_deleted", pg.evaluate(PAGE_COUNT_JS) == pages, f"{pages} page(s) again")

    # Live hints follow the box with focus: a full single-line box, and a long answer whose end will move.
    hinted = """() => document.querySelector('[name="name"]')?.dataset.lbHint === '1'
        && document.querySelector('[name="preparation"]')?.dataset.lbHint === '1'"""
    pg.wait_for_function(hinted, timeout=15000)  # hints attach once the page's fields and font are read
    pg.fill('[name="name"]', "W" * 300)
    full = pg.locator(HINT_SEL).inner_text(timeout=5000)
    # The count shows from about 10 left, as "~N characters left": the first hint while the box fills up.
    first = ""
    for k in range(40):
        pg.fill('[name="name"]', "W" * k)
        first = pg.evaluate("document.querySelector('.lb-hint')?.textContent ?? ''")
        if first:
            break
    left = first.removeprefix("~").removesuffix(" characters left")
    count_ok = first == f"~{left} characters left" and left.isdigit() and 0 < int(left) <= 10 and k > 0
    record("24a_count_from_10", count_ok, f"first hint at {k} W: {first!r}")
    pg.fill('[name="preparation"]', "A very long answer. " * 120)
    pg.wait_for_selector(".lb-mirror mark", timeout=5000)
    moving = pg.locator(HINT_SEL).inner_text(timeout=5000)
    record("24_live_hints", "box is full" in full and "Too long" in moving, f"{full!r} / {moving!r}")

    # Exporting from the toolbar asks what to do with the answer that does not fit, then downloads.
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

    # A dialog keeps Tab inside itself, both ways, and Escape cancels it.
    pg.click(ADD_PAGE_BTN)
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

    # The page overview closes and opens again, with a thumbnail of every page.
    states = []
    for _ in range(2):
        pg.click("#lbSidebar")
        pg.wait_for_timeout(300)
        states.append(pg.evaluate("document.body.classList.contains('lb-side-open')"))
    pg.wait_for_function("() => [...document.querySelectorAll('#lbSide canvas')].some(c => c.width > 0)", timeout=10000)
    record("27_page_overview_toggles", states[0] != states[1], f"open after each click: {states}")

    # Zoom buttons and keys: in, out, and back to fitting the page.
    zooms = [pg.inner_text("#lbZoomValue")]
    for act in ["#lbZoomIn", "#lbZoomOut", "Control+=", "Control+-", "Control+0"]:
        if act.startswith("#"):
            pg.click(act)
        else:
            pg.keyboard.press(act)
        pg.wait_for_timeout(300)
        zooms.append(pg.inner_text("#lbZoomValue"))
    record("28_zoom", zooms[1] != zooms[0] and zooms[3] != zooms[2] and zooms[4] != zooms[3], " → ".join(zooms))

    # "Download to keep filling in elsewhere" saves the editable PDF, form and all.
    pg.click("#lbMore")
    with pg.expect_download(timeout=30000) as download:
        pg.click("#lbMenuSave")
    copy = OUT_DIR / "editable_copy.pdf"
    download.value.save_as(copy)
    record("29_download_editable_copy", "/AcroForm" in PdfReader(copy).trailer["/Root"], "the copy keeps its form")

    # After a reload the saved answer is back by itself; "Import PDF" from the
    # bar keeps the imported file and moves that save aside as an older save.
    set_field(pg, "name", RESTORE_ME)
    pg.evaluate("window.typstRenderEditor.autosaveNow(true).then(() => true)")
    cov.save()
    pg.reload()
    wait_editor(pg)
    record("30_restored_after_reload", field_value(pg, "name") == RESTORE_ME, f"name={field_value(pg, 'name')!r}")
    # With work open, Import asks first: "Export first" exports, "Overwrite" picks the file.
    pg.click("#lbRestoreImport")
    with pg.expect_download(timeout=30000) as exported:
        pg.click("#lbImportExport")
        pg.click("#lbOverflowOk")  # the long answer asks where its overflow goes
    record(
        "31_import_offers_export_first",
        exported.value.suggested_filename.endswith(".pdf"),
        exported.value.suggested_filename,
    )
    pg.click("#lbRestoreImport")
    with pg.expect_file_chooser(timeout=10000) as chooser:
        pg.click("#lbImportOverwrite")
    chooser.value.set_files(str(copy))
    pg.locator(TOAST_SEL, has_text="older save").wait_for(timeout=30000)
    wait_editor(pg)
    saves = pg.evaluate(IDB_JS, [STORE, "dump", []])
    older = [k for k in saves if k.startswith("prev:sheet:")]
    record(
        "31_import_from_bar_keeps_the_file",
        field_value(pg, "name") != RESTORE_ME and "sheet" in saves and bool(older),
        f"name={field_value(pg, 'name')!r}; saves={sorted(saves)}",
    )

    # "Start fresh" deletes the save and shows the document as it was served
    # (here the export opened in step 08, so its own answer, not the import's).
    cov.save()
    pg.reload()
    wait_editor(pg)
    imported_name = field_value(pg, "name")
    pg.click("#lbRestoreNo")
    pg.click(CONFIRM_OK)
    pg.wait_for_selector(RESTORE_BAR, state="detached", timeout=10000)
    pg.locator(TOAST_SEL, has_text="fresh").wait_for(timeout=15000)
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


def check_reloads(pg, cov, record, version_file):
    """A reload comes back to the same place, and an open editor moves to a newly deployed one."""
    running = json.loads(version_file.read_text(encoding="utf-8"))["version"]
    bundle = pg.evaluate("new URL(document.querySelector('script[type=module]').src).searchParams.get('v')")
    record("33_version_file_written", running == bundle, f"version.json={running!r}, bundle ?v={bundle!r}")

    # A reload by hand comes back to the same page, zoom and scroll: here
    # partway down an added text page.
    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click(ADD_PAGE_BTN)
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    pg.evaluate("window.typstRenderEditor.autosaveNow().then(() => true)")
    for _ in range(3):
        pg.click("#lbZoomIn")
    time.sleep(0.5)
    pg.evaluate(SCROLL_END_JS)
    time.sleep(0.5)
    before = pg.evaluate(PLACE_JS)
    cov.save()
    pg.reload()
    wait_editor(pg)
    after = pg.evaluate(PLACE_JS)
    record(
        "34_reload_returns_to_place",
        before["page"] != "1" and before["top"] > 0 and same_place(before, after),
        f"{before} -> {after}",
    )

    # Nothing happens while the site serves the release that is running.
    found = pg.evaluate(CHECK_UPDATE_JS)
    record("35_same_release_no_update", found is None and not pg.query_selector(UPDATE_BAR), f"found={found!r}")

    page = version_file.parent / "viewer.html"
    served_page = page.read_text(encoding="utf-8")

    def deploy(version, bundle=True):
        """The site now serves `version`; with bundle=False only version.json says so (a stale page)."""
        version_file.write_text(json.dumps({"version": version}) + "\n", encoding="utf-8")
        if bundle:
            page.write_text(served_page.replace(f"?v={running}", f"?v={version}"), encoding="utf-8")

    try:
        # A tab in use: the bar offers the reload, and the work and place come back.
        set_field(pg, "name", "Typed before the update")
        before = pg.evaluate(PLACE_JS)
        deploy("99.0.0")
        found = pg.evaluate(CHECK_UPDATE_JS)
        pg.wait_for_selector(UPDATE_RELOAD_BTN, state="visible", timeout=10000)
        record("36_update_bar_shown", found == "99.0.0", f"found={found!r}")
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.click(UPDATE_RELOAD_BTN)
        wait_editor(pg)
        toast = pg.locator(TOAST_SEL, has_text="updated").inner_text(timeout=10000)
        after = pg.evaluate(PLACE_JS)
        record(
            "37_update_keeps_work_and_place",
            field_value(pg, "name") == "Typed before the update" and same_place(before, after) and "99.0.0" in toast,
            f"name={field_value(pg, 'name')!r}; {before} -> {after}; {toast!r}",
        )

        # A hidden tab reloads by itself after the hidden idle delay, once its work is saved.
        set_field(pg, "name", "Typed before switching tabs")
        deploy("99.0.1")
        pg.evaluate(HIDE_TAB_JS)
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.evaluate("() => { window.typstRenderEditor.checkForUpdate({ hiddenMs: 300 }); }")
        wait_editor(pg)
        toast = pg.locator(TOAST_SEL, has_text="updated").inner_text(timeout=10000)
        restore_bar = pg.query_selector(RESTORE_BAR)
        record(
            "38_hidden_tab_updates_by_itself",
            field_value(pg, "name") == "Typed before switching tabs" and "99.0.1" in toast and not restore_bar,
            f"name={field_value(pg, 'name')!r}; quiet={not restore_bar}; {toast!r}",
        )

        # A stale page: version.json names a release the page does not load. The
        # tab reloads by itself once, does not claim an update, and from then on
        # only shows the bar, so it cannot reload over and over.
        deploy("99.0.2", bundle=False)
        pg.evaluate(HIDE_TAB_JS)
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.evaluate("() => { window.typstRenderEditor.checkForUpdate({ hiddenMs: 300 }); }")
        wait_editor(pg)
        claimed = pg.evaluate("[...document.querySelectorAll('.lb-toast')].some(t => t.innerText.includes('updated'))")
        pg.evaluate(HIDE_TAB_JS)
        found = pg.evaluate("window.typstRenderEditor.checkForUpdate({ hiddenMs: 300 })")
        pg.wait_for_selector(UPDATE_BAR, state="visible", timeout=10000)
        pg.click(UPDATE_CLOSE_BTN)
        record(
            "39_reloads_by_itself_once_per_release",
            found == "99.0.2" and not claimed and not pg.query_selector(UPDATE_BAR),
            f"no update claimed: {not claimed}; bar shown, then put off with x",
        )

        # Work that cannot be saved is never thrown away by a reload: the bar's
        # Reload says so and the page stays.
        pg.evaluate("""() => { IDBObjectStore.prototype.put = function () {
            throw new DOMException('test: the disk is full', 'QuotaExceededError'); }; }""")
        set_field(pg, "name", "Typed while saving fails")
        url = pg.url
        pg.evaluate(CHECK_UPDATE_JS)
        pg.click(UPDATE_RELOAD_BTN)
        toast = pg.locator(TOAST_SEL, has_text="did not reload").inner_text(timeout=15000)
        record(
            "40_unsaved_work_blocks_the_reload",
            pg.url == url and field_value(pg, "name") == "Typed while saving fails",
            toast,
        )
        cov.save()
        pg.reload()  # drops the broken IndexedDB
        wait_editor(pg)

        # A visible tab waits until typing pauses, resets on new input, and then reloads cleanly.
        deploy("99.0.3")
        set_field(pg, "name", "Active before update")
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 1200 })")
        pg.wait_for_selector(UPDATE_BAR, state="visible", timeout=10000)
        time.sleep(0.3)
        set_field(pg, "name", "Typed while update waited")
        still_here = bool(pg.query_selector(UPDATE_BAR))
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.wait_for_selector(UPDATE_BAR, state="attached")
        wait_editor(pg)
        toast = pg.locator(TOAST_SEL, has_text="updated").inner_text(timeout=10000)
        record(
            "41_visible_tab_idle_reloads",
            still_here
            and field_value(pg, "name") == "Typed while update waited"
            and "99.0.3" in toast
            and not pg.query_selector(RESTORE_BAR),
            f"reset on input={still_here}; name={field_value(pg, 'name')!r}; {toast!r}",
        )

        # Dismissing the bar with Later (x) prevents auto-reload even after switching away.
        deploy("99.0.4")
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ hiddenMs: 300 })")
        pg.wait_for_selector(UPDATE_CLOSE_BTN, state="visible", timeout=10000)
        pg.click(UPDATE_CLOSE_BTN)
        pg.evaluate(HIDE_TAB_JS)
        pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        time.sleep(0.6)
        record(
            "42_later_defers_auto_reload",
            not pg.query_selector(UPDATE_BAR) and not pg.locator(TOAST_SEL, has_text="99.0.4").count(),
            "dismissed bar stayed dismissed even after tab hidden",
        )
    finally:
        version_file.write_text(json.dumps({"version": running}) + "\n", encoding="utf-8")
        page.write_text(served_page, encoding="utf-8")


LAYOUT_CHECK_JS = """() => {
  const lp = window.typstRenderEditor.layoutPage;
  const A4 = { width: 595.28, height: 841.89 };
  const SMALL = { width: 481.89, height: 382.68 };
  const valid = (lay) => {
    if (!lay.fits || !lay.items.length) return false;
    let prevBottom = lay.contentTop + 1;
    for (const it of lay.items) {
      const [x1, y1, x2, y2] = it.rect;
      if (x1 < 39.9 || x2 > lay.W - 39.9 || y1 < 39.9 || y2 > prevBottom) return false;
      if (it.type === 'text' && y2 - y1 < 59.9) return false;
      prevBottom = y1 - 11.9;
    }
    return true;
  };
  const cases = [
    lp({ exercise: 'Ex 1', blocks: [{ type: 'text', size: 'md' }] }, A4),
    lp({ exercise: 'Ex 1', blocks: [{ type: 'text', size: 'sm' }, { type: 'text', size: 'lg' }, { type: 'text', size: 'md' }] }, A4),
    lp({ exercise: 'Ex 1', blocks: [{ type: 'image', cols: 3, rows: 6 }, { type: 'text', label: 'Notes', size: 'sm' }] }, A4),
    lp({ exercise: 'Ex 1', blocks: [{ type: 'table', cols: 4, rows: 5, largeRows: false }, { type: 'table', cols: 3, rows: 3, largeRows: true }, { type: 'text', label: 'Notes', size: 'sm' }] }, A4),
    lp({ exercise: 'Ex 1', blocks: [{ type: 'table', cols: 3, rows: 2, label: 'Data' }, { type: 'image', cols: 2, rows: 1 }, { type: 'text', label: 'Notes', size: 'sm' }] }, SMALL),
  ];
  const plainTbl = lp({ exercise: 'Ex 1', blocks: [{ type: 'table', cols: 4, rows: 2, rowLabels: ['', ''] }] }, A4).items[0];
  const labeledTbl = lp({ exercise: 'Ex 1', blocks: [{ type: 'table', cols: 4, rows: 2, rowLabels: ['Very long sample condition label (25 C)', ''] }] }, A4).items[0];
  const numTbl = lp({ exercise: 'Ex 1', blocks: [{ type: 'table', cols: 3, rows: 2, numbered: true }] }, A4).items[0];
  const tooFull = lp({ exercise: 'Ex 1', blocks: [{ type: 'table', cols: 3, rows: 15, largeRows: true }, { type: 'table', cols: 3, rows: 15, largeRows: true }] }, A4);
  return {
    allValid: cases.every(valid),
    widensFirstCol: labeledTbl.colWidths[0] > plainTbl.colWidths[0],
    narrowNumCol: numTbl.colWidths[0] === 26 && numTbl.headerCells[0].text === '#' && numTbl.bodyCells[0].text === '1',
    rejectsOverflow: !tooFull.fits,
  };
}"""


def _check_layout_engine(pg, record):
    res = pg.evaluate(LAYOUT_CHECK_JS)
    record(
        "43_layout_engine_exhaustive",
        res["allValid"] and res["widensFirstCol"] and res["narrowNumCol"] and res["rejectsOverflow"],
        str(res),
    )


def _check_mixed_table_page(pg, cov, record, out, base, snap):
    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click(ADD_PAGE_BTN)
    pg.wait_for_selector(PRESET_TABLE_BTN, state="visible")
    pg.click(PRESET_TABLE_BTN)
    # Adjust table dimensions (2 rows, test col +/-, set heading, type inline headers & row label).
    pg.click(TABLE_ROWS_DEC)
    pg.click(TABLE_ROWS_DEC)
    pg.click("#lbTableColsInc")
    pg.click("#lbTableColsDec")
    pg.check("#lbTableNumbered")
    pg.fill("#lbBlockLabel", "Samples – α")
    pg.fill('.lb-pv-hdr-input[data-block="0"][data-col="0"]', "Sample")
    pg.fill(TBL_HDR1_SEL, HDR_UIN)
    pg.fill('.lb-pv-row-input[data-block="0"][data-row="0"]', "Run α")
    # Clicking a data cell in the preview pops up the guidance hint.
    pg.click('.lb-pv-data-cell[data-block="0"][data-row="0"][data-col="1"]')
    cell_hint = pg.locator(".lb-pv-cell-hint").inner_text(timeout=5000)
    snap(pg, "04_add_page_composer")

    # Select Notes text block, toggle sizes, remove it, add Image (2x1) + Text, and reorder.
    pg.click('.lb-block-card[data-block-index="1"] .lb-block-select')
    pg.click("#lbTextSize_lg")
    pg.click("#lbTextSize_sm")
    pg.click('.lb-block-card[data-block-index="1"] [data-act="remove"]')
    pg.click("#lbAddBlockImage")
    pg.click("#lbGrid_2x1")
    pg.click("#lbAddBlockText")
    pg.fill("#lbBlockLabel", "Remarks")
    pg.click("#lbTextSize_sm")
    pg.click('.lb-block-card[data-block-index="2"] [data-act="move-up"]')
    pg.click('.lb-block-card[data-block-index="1"] [data-act="move-down"]')

    # Table page opens "Check your table page"; Back keeps every choice.
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector(ADD_CONFIRM_BTN, state="visible")
    check_mode = pg.get_attribute(".lb-page-preview", "data-mode")
    check_inputs = pg.locator(".lb-page-preview input, .lb-page-preview textarea").count()
    snap(pg, "05_add_page_check")
    pg.click("#lbAddBack")
    kept_hdr = pg.input_value(TBL_HDR1_SEL)
    record(
        "44_composer_mix_reorder_and_check",
        "once the page is added" in cell_hint and check_mode == "check" and check_inputs == 0 and kept_hdr == HDR_UIN,
        f"hint={cell_hint!r}, check_inputs={check_inputs}, kept_hdr={kept_hdr!r}",
    )

    # Confirm and verify the inserted mixed page (table + 2x1 images + text).
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM_BTN)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    info = pg.evaluate(LAST_PAGE_INFO_JS)
    pid = info["id"]
    slots = pg.evaluate("id => window.typstRenderEditor.state().slots.filter(s => s.pageId === id).length", pid)
    text_layer = f'.page[data-page-number="{pages + 1}"] .textLayer'
    pg.wait_for_function("(sel) => document.querySelector(sel)?.textContent.includes('Run α')", arg=text_layer)
    page_txt = pg.eval_on_selector(text_layer, "t => t.textContent")
    record(
        "45_mixed_table_page_inserted",
        info["added"]
        and info["kind"] == "mixed"
        and slots == 2
        and len(info.get("layout", {}).get("blocks", [])) == 3
        and info["layout"]["blocks"][0].get("numbered") is True
        and "#" in page_txt
        and "Samples – α" in page_txt
        and HDR_UIN in page_txt
        and "Run α" in page_txt,
        f"kind={info['kind']}, slots={slots}, blocks={len(info.get('layout', {}).get('blocks', []))}",
    )

    # Fill data cells, blank column header, and text box; export & reopen.
    hdr3 = f"added_tbl_{pid}_t1_h_c3"
    cell_12 = f"added_tbl_{pid}_t1_r1c2"
    cell_21 = f"added_tbl_{pid}_t1_r2c1"
    cell_22 = f"added_tbl_{pid}_t1_r2c2"
    txt_id = f"added_text_{pid}"
    set_field(pg, hdr3, "R (Ω)")
    set_field(pg, cell_12, VAL_330)
    set_field(pg, cell_21, "Run β")
    set_field(pg, cell_22, VAL_495)
    set_field(pg, txt_id, REMARKS_TXT)
    snap(pg, "06_mixed_table_filled")

    exp = base64.b64decode(pg.evaluate(EXPORT_JS, "overflow")["b64"])
    r = PdfReader(io.BytesIO(exp))
    lf = json.loads(r.metadata[LOGBOOK_FIELDS])
    exp_txt = r.pages[pages].extract_text()
    export_ok = (
        lf["fields"].get(cell_12) == VAL_330
        and lf["fields"].get(cell_22) == VAL_495
        and lf["fields"].get(hdr3) == "R (Ω)"
        and lf["fields"].get(txt_id) == REMARKS_TXT
        and lf["pages"][pages].get("layout", {}).get("blocks", [{}])[0].get("headers") == ["Sample", HDR_UIN, ""]
        and f'name="{cell_12}"' in exp_txt
    )

    # Clear the browser save before reopening the exported file so the values
    # are proven to come from the export's parked editable layer.
    pg.evaluate(
        """async (name) => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open(name, 1);
            r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        await new Promise((res, rej) => { const t = db.transaction('autosave', 'readwrite');
            t.objectStore('autosave').delete('sheet'); t.oncomplete = res; t.onerror = () => rej(t.error); });
        db.close();
    }""",
        STORE,
    )
    (out / "mixed_export.pdf").write_bytes(exp)
    cov.save()
    pg.goto(f"{base}/_static/typst-editor/viewer.html?file=../../mixed_export.pdf")
    wait_editor(pg)
    pg.fill(PAGE_NUM_INPUT, str(pages + 1))
    pg.keyboard.press("Enter")
    pg.wait_for_selector(f'[name="{cell_12}"]', state="attached", timeout=15000)
    reopen_ok = (
        field_value(pg, cell_12) == VAL_330
        and field_value(pg, cell_22) == VAL_495
        and field_value(pg, txt_id) == REMARKS_TXT
    )
    record(
        "46_table_data_export_and_reopen",
        export_ok and reopen_ok,
        f"export_ok={export_ok}, reopen_ok={reopen_ok}",
    )


def _check_large_rows_table(pg, record):
    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click(ADD_PAGE_BTN)
    pg.wait_for_selector(PRESET_TABLE_BTN, state="visible")
    pg.click(PRESET_TABLE_BTN)
    pg.click('.lb-block-card[data-block-index="1"] [data-act="remove"]')
    pg.click(TABLE_ROWS_DEC)
    pg.click(TABLE_ROWS_DEC)
    pg.check("#lbTableLargeRows")
    pg.fill('.lb-pv-hdr-input[data-block="0"][data-col="0"]', "Item")
    pg.fill(TBL_HDR1_SEL, "Details")
    pg.fill('.lb-pv-row-input[data-block="0"][data-row="0"]', "Line 1\nLine 2")
    pg.click(ADD_PAGE_OK)
    pg.click(ADD_CONFIRM_BTN)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)

    info = pg.evaluate(LAST_PAGE_INFO_JS)
    pid = info["id"]
    cell = f"added_tbl_{pid}_t1_r1c2"
    pg.wait_for_function(
        "(name) => document.querySelector(`[name=\"${name}\"]`)?.dataset.lbHint === '1'",
        arg=cell,
        timeout=15000,
    )
    too_long = "Long measurement note " * 40
    pg.fill(f'[name="{cell}"]', too_long)
    kept = field_value(pg, cell)
    no_hint = pg.locator(HINT_SEL).count() == 0
    pg.keyboard.press("Tab")
    time.sleep(0.2)
    asked = [i["name"] for i in pg.evaluate(EXPORT_JS, "overflow")["asked"]]
    record(
        "47_large_rows_do_not_scroll",
        info["kind"] == "table"
        and info["layout"]["blocks"][0]["largeRows"]
        and 10 < len(kept) < len(too_long)
        and no_hint
        and cell not in asked,
        f"kept={len(kept)}/{len(too_long)}, no_hint={no_hint}, asked={asked}",
    )

    # Delete both added pages cleanly (proves filled table + mixed pages delete cleanly)
    # and return to page 1 so the reload suite starts on a clean single-page sheet.
    pg.click(DELETE_PAGE_BTN)
    pg.click(CONFIRM_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages, timeout=30000)
    pg.click(DELETE_PAGE_BTN)
    pg.click(CONFIRM_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages - 1, timeout=30000)
    record(
        "48_filled_table_and_mixed_pages_deleted",
        pg.evaluate(PAGE_COUNT_JS) == pages - 1,
        f"back to {pages - 1} page(s)",
    )


def check_flexible_add_page(pg, cov, record, out, base, snap):
    """Flexible Add page composer: pure layout, mixed table/image/text page, and Large rows DoNotScroll."""
    _check_layout_engine(pg, record)
    _check_mixed_table_page(pg, cov, record, out, base, snap)
    _check_large_rows_table(pg, record)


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
