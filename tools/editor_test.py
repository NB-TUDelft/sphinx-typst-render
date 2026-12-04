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
import shutil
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
CONFIRM_OK, ADD_PAGE_OK = "#lbConfirmOk", "#lbAddPageOk"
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
                pg.wait_for_selector(".lb-restore", state="detached", timeout=5000)
                set_field(pg, "name", short_answer)
                saved = pg.evaluate("window.typstRenderEditor.autosaveNow().then(() => true)")
                record(
                    "15_dismissed_bar_autosave_runs", saved and not pg.query_selector(".lb-restore"), "x closes the bar"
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
                edit_hidden_on_template = pg.evaluate("document.getElementById('lbEditPage')?.hidden === true")
                record("17a_edit_button_hidden_on_template", edit_hidden_on_template, "Edit page hidden on template")
                pg.click("#lbAddPage")
                pg.wait_for_selector(ADD_PAGE_OK, state="visible")
                pg.click(ADD_PAGE_OK)  # default 1 x 1 Image grid with notes for Exercise 1
                pg.wait_for_function(
                    """(n) => !document.body.classList.contains('lb-busy')
                    && window.typstRenderEditor.state().pageInfo.length === n + 1""",
                    arg=pages_before_image_page,
                    timeout=30000,
                )
                image_page = pg.evaluate("window.typstRenderEditor.state().pageInfo.at(-1)")
                image_page_slots = pg.evaluate(
                    """(id) => window.typstRenderEditor.state().slots
                    .filter(s => s.pageId === id).map(s => s.name)""",
                    image_page["id"],
                )
                active_page = pg.input_value("#lbPageNumber")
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
                check_add_edit_table_and_fonts(pg, cov, record, out, png_path)
                check_fixture_compatibility(pg, cov, record, out)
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
        toast = pg.locator(".lb-toast", has_text="deleted").inner_text(timeout=10000)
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
    # A text page goes at the end and is shown; a page the student added can be deleted
    # even after typing non-WinAnsi characters (dropPageField handles missing /AP/N).
    # Noto Sans (~630 KB) is fetched only for characters it can draw: not for
    # Chinese, which it lacks, but for the subscript in the heading below.
    noto_requests = []
    pg.on("request", lambda r: noto_requests.append(r.url) if "NotoSans" in r.url else None)
    pg.wait_for_function("() => document.querySelector('[name=\"name\"]')?.dataset.lbHint === '1'", timeout=15000)
    before_cjk = pg.input_value('[name="name"]')
    pg.fill('[name="name"]', "中文")
    pg.wait_for_timeout(500)
    cjk_fetched = len(noto_requests)
    pg.fill('[name="name"]', before_cjk)

    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click("#lbAddPage")
    pg.click("#lbTabText")
    # A sub-part's title has a ›, – , Greek, subscript, and extended Latin: LiberationSans + NotoSans keep all of them.
    pg.eval_on_selector(".lb-modal select", "s => { s.selectedOptions[0].value = 'Exercise 1 › 1.1 Probe – α ₀ ệ'; }")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    added = pg.evaluate("window.typstRenderEditor.state().pageInfo.at(-1)")
    shown = pg.input_value("#lbPageNumber")
    record(
        "22_text_page_added_and_shown",
        added["added"] and added["kind"] == "text" and shown == str(pages + 1),
        f"kind={added['kind']}, page {shown}",
    )
    text_layer = f'.page[data-page-number="{pages + 1}"] .textLayer'
    pg.wait_for_function("(sel) => document.querySelector(sel)?.textContent.includes('Text for')", arg=text_layer)
    heading = pg.eval_on_selector(text_layer, "t => t.textContent")
    record(
        "22a_heading_keeps_font_characters",
        "Text for: Exercise 1 › 1.1 Probe – α ₀ ệ" in heading,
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

    # Live hints follow the box with focus: a full single-line box, and a long answer whose end will move.
    hinted = """() => document.querySelector('[name="name"]')?.dataset.lbHint === '1'
        && document.querySelector('[name="preparation"]')?.dataset.lbHint === '1'"""
    pg.wait_for_function(hinted, timeout=15000)  # hints attach once the page's fields and font are read
    pg.fill('[name="name"]', "W" * 300)
    full = pg.locator(".lb-hint").inner_text(timeout=5000)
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
    moving = pg.locator(".lb-hint").inner_text(timeout=5000)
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
    pg.click("#lbAddPage")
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
    set_field(pg, "name", "Restore me")
    pg.evaluate("window.typstRenderEditor.autosaveNow(true).then(() => true)")
    cov.save()
    pg.reload()
    wait_editor(pg)
    record("30_restored_after_reload", field_value(pg, "name") == "Restore me", f"name={field_value(pg, 'name')!r}")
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
    pg.locator(".lb-toast", has_text="older save").wait_for(timeout=30000)
    wait_editor(pg)
    saves = pg.evaluate(IDB_JS, [STORE, "dump", []])
    older = [k for k in saves if k.startswith("prev:sheet:")]
    record(
        "31_import_from_bar_keeps_the_file",
        field_value(pg, "name") != "Restore me" and "sheet" in saves and bool(older),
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
    pg.wait_for_selector(".lb-restore", state="detached", timeout=10000)
    pg.locator(".lb-toast", has_text="fresh").wait_for(timeout=15000)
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
    pg.fill("#lbPageNumber", str(n))
    pg.keyboard.press("Tab")
    pg.wait_for_function("n => Number(document.getElementById('lbPageNumber').value) === n", arg=n, timeout=10000)


def check_add_edit_table_and_fonts(pg, cov, record, out, png_path):
    """Add page defaults, arbitrary-column table picker, Check step, 1-/2-row DoNotScroll, Noto export, Edit + Undo, and legacy compat."""
    # Add page always opens fresh on an empty default Image 1x1 page.
    pg.click("#lbAddPage")
    pg.click("#lbTabText")
    pg.click("#lbTextCountPlus")
    pg.click("#lbAddPageCancel")
    pg.click("#lbAddPage")
    fresh_ok = pg.evaluate(
        "document.getElementById('lbTabImage')?.classList.contains('lb-on')"
        " && document.getElementById('lbImageNotes')?.checked === true"
        " && document.getElementById('lbImageGridLabel')?.textContent.startsWith('1 × 1')"
    )
    record("43_add_page_opens_fresh", fresh_ok, "always opens on Image 1x1 with notes")

    # Moving over the image grid shows that grid on the page before it is chosen;
    # leaving the grid shows the chosen one again.
    slots_js = "document.querySelectorAll('#lbAddPagePreview .lb-ap-islot').length"
    trying_js = "document.getElementById('lbAddPagePreview').classList.contains('lb-ap-trying')"
    pg.hover("#lbGrid_2x1")
    live = (pg.evaluate(slots_js), pg.evaluate(trying_js))
    pg.hover("#lbAddPageExercise")
    left = (pg.evaluate(slots_js), pg.evaluate(trying_js))
    pg.focus("#lbGrid_2x1")
    by_key = pg.evaluate(slots_js)
    still_1x1 = pg.evaluate("document.getElementById('lbGrid_1x1').classList.contains('lb-chosen')")
    record(
        "43a_image_grid_live_preview",
        live == (2, True) and left == (1, False) and by_key == 2 and still_1x1,
        f"hover={live}, left={left}, focus={by_key}, chosen_kept={still_1x1}",
    )

    # Table tab: 1..3 tables, arbitrary header/body cell editing, auto-width, hard stops, Check step, Back keeps choices.
    pg.click("#lbTabTable")
    # The test sheet is 170 x 135 mm, and added pages take its size: next to the
    # default 5-row table there is no room for a second one until it shrinks.
    small_page_full = pg.get_attribute("#lbTableAdd", "title") == "No room for another table" and pg.is_disabled(
        "#lbTableAdd"
    )
    for _ in range(3):
        pg.click("#lbTableRowsMinus")
    pg.click("#lbTableAdd")
    pg.click("#lbTableTab_0")
    pg.click("#lbTableLarge")
    # Verify tab remove button does not collide with preview text-box positioning,
    # test 1-line header hard-stop, 2-line Large-row preview hard-stop, and dynamic column widths.
    del_pos = pg.evaluate("getComputedStyle(document.getElementById('lbTableDel_0')).position")
    h0 = '.lb-ap-tb[data-t="0"] [data-r="h"][data-c="0"] .lb-ap-inp'
    h1 = '.lb-ap-tb[data-t="0"] [data-r="h"][data-c="1"] .lb-ap-inp'
    r0c0 = '.lb-ap-tb[data-t="0"] [data-r="0"][data-c="0"] .lb-ap-inp'
    r0c2 = '.lb-ap-tb[data-t="0"] [data-r="0"][data-c="2"] .lb-ap-inp'
    pg.fill(h0, "W" * 200)
    preview_stopped = len(pg.input_value(h0)) < 200 and "Cell is full" in (
        pg.evaluate("document.querySelector('.lb-ap-tip')?.textContent ?? ''")
    )
    pg.fill(h0, "R1")
    tip_ok = pg.evaluate("!!document.querySelector('.lb-ap-tip')")
    pg.fill(r0c0, "line 1\nline 2\nline 3")
    two_line_preview_ok = pg.input_value(r0c0).count("\n") <= 1
    pg.fill(h1, "Measured voltage across resistor (mV)")
    pg.fill(r0c0, "Low pass ₀")
    pg.fill(r0c2, "mV")
    r1r2_ok = pg.evaluate("""() => {
        const w0 = document.querySelector('.lb-ap-tb[data-t="0"] [data-r="h"][data-c="0"]').getBoundingClientRect().width;
        const w1 = document.querySelector('.lb-ap-tb[data-t="0"] [data-r="h"][data-c="1"]').getBoundingClientRect().width;
        const c0Filled = document.querySelector('.lb-ap-tb[data-t="0"] [data-r="0"][data-c="0"]').classList.contains('lb-ap-label');
        const c1Blank = document.querySelector('.lb-ap-tb[data-t="0"] [data-r="0"][data-c="1"]').classList.contains('lb-ap-blank');
        const c2Filled = document.querySelector('.lb-ap-tb[data-t="0"] [data-r="0"][data-c="2"]').classList.contains('lb-ap-label');
        return w1 > w0 && c0Filled && c1Blank && c2Filled;
    }""")
    # Stepping Columns down to its minimum bound (3 -> 2) disables the button without losing dialog focus; step back to 3.
    pg.click("#lbTableColsMinus")
    stepper_focus_ok = pg.evaluate(
        "document.getElementById('lbTableColsMinus')?.disabled && !!document.activeElement?.closest('.lb-modal')"
    )
    pg.click("#lbTableColsPlus")
    record(
        "44a_table_r1_r2_and_auto_width",
        small_page_full
        and del_pos != "absolute"
        and stepper_focus_ok
        and tip_ok
        and preview_stopped
        and two_line_preview_ok
        and r1r2_ok,
        f"small_page_full={small_page_full}, del_pos={del_pos!r}, stepper_focus={stepper_focus_ok}, tip={tip_ok}, stopped={preview_stopped}, two_line={two_line_preview_ok}, r1r2={r1r2_ok}",
    )

    # Clicking table 2 in preview selects Table 2 tab.
    pg.click('.lb-ap-tb[data-t="1"]')
    tbl2_selected = pg.evaluate(
        "document.getElementById('lbTableTab_1')?.closest('.lb-ap-tab')?.classList.contains('lb-on') === true"
    )
    pg.click("#lbTableTab_0")
    record("44b_table_preview_click_selects_tab", tbl2_selected, f"tbl2_selected={tbl2_selected}")

    # "Check your table page" step -> Back keeps choices -> Add page inserts.
    pages_before = pg.evaluate(PAGE_COUNT_JS)
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbAddPageConfirm", state="visible")
    check_clean = pg.evaluate("!document.querySelector('.lb-ap-sel') && !document.querySelector('.lb-ap-inp')")
    # The check step looks different: controls gone, the page in the middle of
    # the dialog, and the Go back / Insert page bar right below it.
    check_layout = pg.evaluate("""() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        const dlg = box('.lb-ap-modal'), page = box('#lbAddPagePreview'), bar = box('.lb-ap-chkbar');
        const mid = (r) => r.left + r.width / 2;
        return getComputedStyle(document.querySelector('.lb-ap-left')).display === 'none'
            && Math.abs(mid(page) - mid(dlg)) < 2 && bar.top >= page.bottom && bar.bottom <= dlg.bottom + 1
            && document.getElementById('lbAddPageConfirm').textContent === 'Insert page'
            && document.getElementById('lbAddPageBack').closest('.lb-ap-chkbar') !== null;
    }""")
    check_clean = check_clean and check_layout
    pg.click("#lbAddPageBack")
    back_kept = pg.input_value(h1) == "Measured voltage across resistor (mV)" and pg.input_value(r0c2) == "mV"
    pg.click(ADD_PAGE_OK)
    pg.click("#lbAddPageConfirm")
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_before + 1, timeout=30000)
    tbl_info = pg.evaluate("window.typstRenderEditor.state().pageInfo.at(-1)")
    # An added page takes the worksheet's size (170 x 135 mm here), not A4.
    sizes = pg.evaluate(
        """n => [1, n].map((i) => {
          const r = document.querySelector(`.page[data-page-number='${i}']`).getBoundingClientRect();
          return Math.round((r.width / r.height) * 1000) / 1000;
        })""",
        pages_before + 1,
    )
    record(
        "44_check_table_page_and_insert",
        check_clean
        and back_kept
        and tbl_info["kind"] == "table"
        and len(tbl_info["layout"]["table"]["tables"]) == 2
        and abs(sizes[0] - sizes[1]) < 0.01,
        f"clean={check_clean}, back_kept={back_kept}, page shapes={sizes}",
    )

    # Large-row DoNotScroll: 2-line cap (keeping line 2 across '.!?') + regular 1-line no-scroll + live hint.
    tbl_page = pages_before + 1
    pg.wait_for_selector(
        f'.page[data-page-number="{tbl_page}"] .annotationLayer textarea', state="attached", timeout=15000
    )
    fill_name = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer textarea`)].find(t => t.name.includes('_t0_r0_c1'))?.name",
        tbl_page,
    )
    small_cell = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer input`)].find(t => t.name.includes('_t1_r0_c0'))?.name",
        tbl_page,
    )
    pg.wait_for_function(
        "([a, b]) => document.querySelector(`[name='${a}']`)?.dataset.lbHint === '1' && document.querySelector(`[name='${b}']`)?.dataset.lbHint === '1'",
        arg=[fill_name, small_cell],
        timeout=15000,
    )
    sentence_overflow = "1.2 V. " + "ab " * 45
    pg.fill(f'[name="{fill_name}"]', sentence_overflow)
    capped_val = field_value(pg, fill_name)
    hint_after_cap = pg.evaluate("document.querySelector('.lb-hint')?.textContent ?? ''")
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
    small_hint = pg.evaluate("document.querySelector('.lb-hint')?.textContent ?? ''")
    record(
        "45_large_row_donotscroll_and_hint",
        len("1.2 V. ") + 5 < len(capped_val) < len(sentence_overflow)
        and "1.2 V." in capped_val
        and fits_box["ok"]
        and no_yellow
        and ("characters left" in hint_after_cap or "box is full" in hint_after_cap)
        and 0 < len(small_val) < 100
        and ("characters left" in small_hint or "box is full" in small_hint),
        f"len={len(capped_val)}, fits={fits_box}, small_len={len(small_val)}, hint={hint_after_cap!r}",
    )

    # Noto Sans export: DoNotScroll skipped in overflow, Liberation+Noto glyphs intact, unsupported CJK -> '?',
    # and liveFont() lazily loads LbNoto when typing extended glyphs like 'ệ'.
    set_field(pg, fill_name, "Hello αΩ ệ ₀₁₂ БДЖ 中")
    set_field(pg, small_cell, "Keep table 2 answer")
    noto_loaded = pg.evaluate("[...document.fonts].some(f => f.family === 'LbNoto' && f.status === 'loaded')")
    record("45b_noto_face_loaded_for_extended_latin", noto_loaded, f"noto_loaded={noto_loaded}")
    notes_name = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer textarea`)].find(t => t.name.startsWith('added_tbl_notes_'))?.name",
        tbl_page,
    )
    set_field(pg, notes_name, "Notes ệ ₀₁₂")
    res = pg.evaluate(EXPORT_JS, "overflow")
    exp = base64.b64decode(res["b64"])
    table_export_path = out / "table_export.pdf"
    table_export_path.write_bytes(exp)
    r = PdfReader(io.BytesIO(exp))
    tbl_text = r.pages[tbl_page - 1].extract_text()
    donotscroll_skipped = fill_name not in [i["name"] for i in res["asked"]]
    record(
        "46_noto_cjk_export_and_skip_donotscroll",
        donotscroll_skipped
        and "Hello αΩ ệ ₀₁₂ БДЖ ?" in tbl_text
        and "Keep table 2 answer" in tbl_text
        and "Notes ệ ₀₁₂" in tbl_text
        and "Measured voltage" in tbl_text,
        f"skipped={donotscroll_skipped}",
    )

    # Add an Image page with a photo and notes, then Edit page -> 2x2 lossless -> Undo -> 1x1.
    pages_now = pg.evaluate(PAGE_COUNT_JS)
    pg.click("#lbAddPage")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_now + 1, timeout=30000)
    img_page_num = pages_now + 1
    pg.evaluate("""() => {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.id = 'etEditImgFile'; inp.style.display = 'none';
        document.body.appendChild(inp);
        window.typstRenderEditor.setTestFile('etEditImgFile');
    }""")
    pg.set_input_files("#etEditImgFile", str(png_path))
    slot1 = pg.evaluate(
        "n => window.typstRenderEditor.state().slots.find(s => s.pageId === window.typstRenderEditor.state().pageInfo[n - 1].id)?.name",
        img_page_num,
    )
    pg.evaluate("slot => window.typstRenderEditor.slotInsert(slot)", slot1)
    pg.wait_for_function(
        "name => !document.body.classList.contains('lb-busy') && !!window.typstRenderEditor.state().images['slot:' + name]",
        arg=slot1,
        timeout=30000,
    )
    pg.wait_for_selector(
        f'.page[data-page-number="{img_page_num}"] .annotationLayer textarea', state="attached", timeout=15000
    )
    img_notes = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer textarea`)].find(t => t.name.startsWith('added_notes_'))?.name",
        img_page_num,
    )
    set_field(pg, img_notes, "Keep my photo notes")
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbGrid_2x2", state="visible")
    pg.click("#lbGrid_2x2")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbEditUndoBtn", state="visible", timeout=30000)
    pg.wait_for_selector(
        f'.page[data-page-number="{img_page_num}"] .annotationLayer textarea', state="attached", timeout=15000
    )
    slots_2x2 = pg.evaluate(
        "n => window.typstRenderEditor.state().slots.filter(s => s.pageId === window.typstRenderEditor.state().pageInfo[n - 1].id)",
        img_page_num,
    )
    img_kept = len(slots_2x2) == 4 and pg.evaluate(
        "s => !!window.typstRenderEditor.state().images['slot:' + s]", slots_2x2[0]["name"]
    )
    notes_kept = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer textarea`)].find(t => t.name.startsWith('added_notes_'))?.value === 'Keep my photo notes'",
        img_page_num,
    )
    pg.click("#lbEditUndoBtn")
    pg.wait_for_function(
        "n => !document.body.classList.contains('lb-busy') && window.typstRenderEditor.state().slots.filter(s => s.pageId === window.typstRenderEditor.state().pageInfo[n - 1].id).length === 1",
        arg=img_page_num,
        timeout=30000,
    )
    pg.wait_for_selector(
        f'.page[data-page-number="{img_page_num}"] .annotationLayer textarea', state="attached", timeout=15000
    )
    img_undone = pg.evaluate("s => !!window.typstRenderEditor.state().images['slot:' + s]", slot1)
    notes_undone = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer textarea`)].find(t => t.name.startsWith('added_notes_'))?.value === 'Keep my photo notes'",
        img_page_num,
    )
    record(
        "47a_edit_image_lossless_and_undo",
        img_kept and notes_kept and img_undone and notes_undone,
        f"img_kept={img_kept}, notes_kept={notes_kept}, img_undone={img_undone}, notes_undone={notes_undone}",
    )

    # Add a Text page with typed text so both legacy image and text pages are tested below.
    pages_with_img = pg.evaluate(PAGE_COUNT_JS)
    pg.click("#lbAddPage")
    pg.click("#lbTabText")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages_with_img + 1, timeout=30000)
    legacy_text_page = pages_with_img + 1
    pg.wait_for_selector(
        f'.page[data-page-number="{legacy_text_page}"] .annotationLayer textarea', state="attached", timeout=15000
    )
    legacy_text_field = pg.evaluate(
        "n => document.querySelector(`.page[data-page-number='${n}'] .annotationLayer textarea`)?.name",
        legacy_text_page,
    )
    set_field(pg, legacy_text_field, "Keep legacy text")

    exp_full = base64.b64decode(pg.evaluate(EXPORT_JS, "overflow")["b64"])

    # Edit table page with overwrite warning when converting a filled cell into a fixed label.
    go_to_page(pg, tbl_page)
    pg.click("#lbEditPage")
    pg.wait_for_selector('.lb-ap-tb[data-t="0"] [data-r="0"][data-c="1"] .lb-ap-inp', state="visible")
    pg.fill('.lb-ap-tb[data-t="0"] [data-r="0"][data-c="1"] .lb-ap-inp', "Fixed overwrite")
    pg.click(ADD_PAGE_OK)
    apply_label = pg.text_content("#lbAddPageConfirm")
    pg.click("#lbAddPageConfirm")
    pg.wait_for_selector(CONFIRM_OK, state="visible")
    pg.click(CONFIRM_OK)
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    undo_closed = not pg.query_selector("#lbEditUndo")
    record(
        "47b_edit_table_warns_and_undo_dismisses",
        undo_closed and apply_label == "Apply changes",
        f"warning confirmed and x dismissed undo; confirm label {apply_label!r}",
    )

    # Deleting Table 1 on a 2-table page keeps Table 2's filled answer ("Keep table 2 answer") intact.
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbTableDel_0", state="visible")
    pg.click("#lbTableDel_0")
    pg.click(ADD_PAGE_OK)
    pg.click("#lbAddPageConfirm")
    pg.wait_for_selector("#lbEditUndoBtn", state="visible", timeout=30000)
    t2_kept = field_value(pg, small_cell) == "Keep table 2 answer"
    pg.click("#lbEditUndoBtn")
    pg.wait_for_function(
        "n => !document.body.classList.contains('lb-busy') && window.typstRenderEditor.state().pageInfo[n - 1]?.layout?.table?.tables?.length === 2",
        arg=tbl_page,
        timeout=30000,
    )
    record("47e_edit_delete_table1_keeps_table2_answers", t2_kept, f"table2_kept={t2_kept}")

    # Typing in a field auto-dismisses the 30s edit Undo bar.
    pg.click("#lbEditPage")
    pg.wait_for_selector(ADD_PAGE_OK, state="visible")
    pg.click(ADD_PAGE_OK)
    pg.click("#lbAddPageConfirm")
    pg.wait_for_selector("#lbEditUndoBtn", state="visible", timeout=30000)
    tbl_notes = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer textarea`)].find(t => t.name.startsWith('added_tbl_notes_'))?.name",
        tbl_page,
    )
    set_field(pg, tbl_notes, "Typed dismisses undo")
    undo_auto_gone = not pg.query_selector("#lbEditUndo")
    record("47c_edit_undo_dismisses_on_typing", undo_auto_gone, "typing in field dismissed edit undo bar")

    # Edit page preserves ink drawings made with the Draw tool on that page.
    pg.evaluate(
        "n => document.querySelector(`.page[data-page-number='${n}']`).scrollIntoView({ block: 'center' })", tbl_page
    )
    pg.click("#lbToolDraw")
    layer_sel = f'.page[data-page-number="{tbl_page}"] .annotationEditorLayer.inkEditing'
    pg.wait_for_selector(layer_sel, state="visible", timeout=10000)
    box = pg.locator(layer_sel).bounding_box()
    pg.mouse.move(box["x"] + box["width"] * 0.3, box["y"] + box["height"] * 0.5)
    pg.mouse.down()
    pg.mouse.move(box["x"] + box["width"] * 0.6, box["y"] + box["height"] * 0.55, steps=5)
    pg.mouse.up()
    pg.click("#lbToolSelect")
    go_to_page(pg, tbl_page)
    pg.click("#lbEditPage")
    pg.wait_for_selector(ADD_PAGE_OK, state="visible")
    pg.click(ADD_PAGE_OK)
    pg.click("#lbAddPageConfirm")
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    pg.click("#lbMore")
    with pg.expect_download(timeout=30000) as ink_dl:
        pg.click("#lbMenuSave")
    ink_path = OUT_DIR / "ink_edited.pdf"
    ink_dl.value.save_as(ink_path)
    ink_kept = any(
        a.get_object().get("/Subtype") == "/Ink"
        for a in (PdfReader(ink_path).pages[tbl_page - 1].get("/Annots", []) or [])
    )
    record("47d_edit_keeps_ink_drawing", ink_kept, f"ink_kept={ink_kept}")

    # Reopening exported table PDF on a clean browser unparks its form fields and preserves v2 LogbookPageLayout.
    cov.save()
    pg.evaluate(IDB_JS, [STORE, "del", ["sheet"]])
    pg.goto(pg.url.split("?")[0] + "?file=../../table_export.pdf")
    wait_editor(pg)
    go_to_page(pg, tbl_page)
    pg.wait_for_selector(
        f'.page[data-page-number="{tbl_page}"] .annotationLayer textarea', state="attached", timeout=15000
    )
    v_fill = field_value(pg, fill_name)
    v_small = field_value(pg, small_cell)
    t_len = pg.evaluate(
        "n => window.typstRenderEditor.state().pageInfo[n - 1]?.layout?.table?.tables?.length", tbl_page
    )
    reopen_tbl_ok = v_fill == "Hello αΩ ệ ₀₁₂ БДЖ 中" and v_small == "Keep table 2 answer" and t_len == 2
    record("46b_table_export_reopen_roundtrip", reopen_tbl_ok, f"fill={v_fill!r}, small={v_small!r}, t_len={t_len}")

    # Backward compatibility: pre-1.1.4 image and text pages (no LogbookPageLayout key) reopen, edit, and keep answers.
    from pypdf import PdfWriter

    writer = PdfWriter(io.BytesIO(exp_full))
    for p in writer.pages:
        if "/LogbookPageLayout" in p:
            del p["/LogbookPageLayout"]
    buf = io.BytesIO()
    writer.write(buf)
    (out / "legacy_compat.pdf").write_bytes(buf.getvalue())
    cov.save()
    pg.evaluate(IDB_JS, [STORE, "del", ["sheet"]])
    pg.goto(pg.url.split("?")[0] + "?file=../../legacy_compat.pdf")
    wait_editor(pg)
    go_to_page(pg, img_page_num)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbGrid_1x1.lb-chosen", state="visible")
    pg.click("#lbAddPageCancel")
    img_legacy_val = field_value(pg, img_notes)
    go_to_page(pg, legacy_text_page)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbTabText.lb-on", state="visible")
    text_cnt = pg.inner_text("#lbTextCountVal")
    pg.click("#lbAddPageOk")
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    txt_legacy_val = field_value(pg, legacy_text_field)
    record(
        "48_backward_compat_legacy_page",
        img_legacy_val == "Keep my photo notes" and text_cnt == "1" and txt_legacy_val == "Keep legacy text",
        f"img={img_legacy_val!r}, text_cnt={text_cnt!r}, text={txt_legacy_val!r}",
    )


def check_fixture_compatibility(pg, cov, record, out):
    """Per-release fixture PDFs in tests/fixtures/ (v1.1.3, v1.1.4, v1.1.5) reopen and edit cleanly."""
    fixtures_dir = REPO / "tests" / "fixtures"
    served_fixtures = out / "_fixtures"
    served_fixtures.mkdir(parents=True, exist_ok=True)
    for name in ["added-page-v1.1.3.pdf", "added-page-v1.1.4.pdf", "added-page-v1.1.5.pdf"]:
        shutil.copy2(fixtures_dir / name, served_fixtures / name)

    viewer_base = pg.url.split("?")[0]

    def open_fixture(filename):
        cov.save()
        pg.evaluate(IDB_JS, [STORE, "clear", []])
        pg.goto(f"{viewer_base}?file=../../_fixtures/{filename}")
        wait_editor(pg)
        if pg.locator("#lbWelcomeStart").is_visible():
            pg.click("#lbWelcomeStart")
            pg.wait_for_selector("#lbWelcomeStart", state="detached", timeout=10000)

    # 1.1.3 fixture (v0): Edit Text + Image 2x1 -> upgrades cleanly to v2 preserving values & slot image.
    open_fixture("added-page-v1.1.3.pdf")
    go_to_page(pg, 2)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbTabText.lb-on", state="visible")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    p2_lay = pg.evaluate("window.typstRenderEditor.state().pageInfo[1].layout")
    p2_val = field_value(pg, p2_lay["fields"]["text:0"])

    go_to_page(pg, 3)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbGrid_2x1.lb-chosen", state="visible")
    pg.click("#lbGrid_2x2")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    p3_lay = pg.evaluate("window.typstRenderEditor.state().pageInfo[2].layout")
    p3_img_ok = pg.evaluate("s => !!window.typstRenderEditor.state().images['slot:' + s]", p3_lay["slots"]["r0:c0"])
    p3_notes = field_value(pg, p3_lay["fields"]["notes"])
    record(
        "50a_fixture_v113_edit_preserves_answers",
        p2_lay.get("v") == 2
        and p2_val == "v113 text page body"
        and p3_lay.get("v") == 2
        and p3_img_ok
        and p3_notes == "v113 image notes",
        f"p2_v={p2_lay.get('v')}, img={p3_img_ok}, notes={p3_notes!r}",
    )

    # 1.1.4 fixture (v1): Standard Table+Notes edits losslessly into v2; Mixed page disables Edit with explanation.
    open_fixture("added-page-v1.1.4.pdf")
    go_to_page(pg, 2)
    pg.click("#lbEditPage")
    pg.wait_for_selector('.lb-ap-tb[data-t="0"]', state="visible")
    v1_hdr0 = pg.input_value('.lb-ap-tb[data-t="0"] [data-r="h"][data-c="0"] .lb-ap-inp')
    v1_lbl0 = pg.input_value('.lb-ap-tb[data-t="0"] [data-r="0"][data-c="0"] .lb-ap-inp')
    v1_notes_head = pg.input_value("#lbTableNotesLabel")
    pg.click("#lbTableRowsPlus")  # 2 -> 3 rows (lossless)
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbAddPageConfirm", state="visible")
    pg.click("#lbAddPageConfirm")
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    v1_lay = pg.evaluate("window.typstRenderEditor.state().pageInfo[1].layout")
    fmap = v1_lay["fields"]
    v1_kept = (
        v1_hdr0 == "Sample"
        and v1_lbl0 == "Run A"
        and v1_notes_head == "Notes"
        and v1_lay.get("v") == 2
        and v1_lay["table"].get("notesLabel") == "Notes"
        and field_value(pg, fmap["tbl:0:h:c1"]) == "Current"
        and field_value(pg, fmap["tbl:0:r0:c1"]) == "1.2"
        and field_value(pg, fmap["tbl:0:r0:c2"]) == "mA"
        and field_value(pg, fmap["tbl:0:r1:c0"]) == "Run B"
        and field_value(pg, fmap["tbl:0:r1:c1"]) == "2.4"
        and field_value(pg, fmap["tbl:0:r1:c2"]) == "mA"
        and field_value(pg, fmap["notes"]) == "v114 table notes"
    )
    go_to_page(pg, 3)
    mixed_disabled = pg.get_attribute("#lbEditPage", "aria-disabled") == "true"
    pg.click("#lbEditPage", force=True)
    mixed_no_modal = pg.locator(".lb-modal").count() == 0
    mixed_toast = pg.locator(".lb-toast", has_text="cannot be edited in place").count() > 0
    mixed_cell = pg.evaluate(
        "n => [...document.querySelectorAll(`.page[data-page-number='${n}'] .annotationLayer input`)].find(i => i.value === 'Mixed v114 cell')?.value",
        3,
    )
    record(
        "50b_fixture_v114_edit_table_and_disable_mixed",
        v1_kept and mixed_disabled and mixed_no_modal and mixed_toast and mixed_cell == "Mixed v114 cell",
        f"v1_kept={v1_kept}, notes_head={v1_notes_head!r}, disabled={mixed_disabled}, no_modal={mixed_no_modal}, toast={mixed_toast}",
    )

    # 1.1.5 fixture (v2): Table, Image, Text edit cleanly preserving v2 IDs, fields, slots, and answers.
    open_fixture("added-page-v1.1.5.pdf")
    go_to_page(pg, 2)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbTableRowsPlus", state="visible")
    pg.click("#lbTableRowsPlus")
    pg.fill("#lbTableLabel", "Samples")
    pg.click(ADD_PAGE_OK)
    pg.click("#lbAddPageConfirm")
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    v2_t_lay = pg.evaluate("window.typstRenderEditor.state().pageInfo[1].layout")
    tf = v2_t_lay["fields"]
    v2_tbl_ok = (
        v2_t_lay.get("v") == 2
        and v2_t_lay["table"]["tables"][0]["rowIds"] == ["0", "1", "2"]
        and v2_t_lay["table"]["tables"][0].get("label") == "Samples"
        and field_value(pg, tf["tbl:0:h:c1"]) == "Signal"
        and field_value(pg, tf["tbl:0:r0:c1"]) == "42"
        and field_value(pg, tf["tbl:0:r1:c2"]) == "ERR"
        and field_value(pg, tf["notes"]) == "v115 v2 table notes"
    )
    go_to_page(pg, 3)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbGrid_2x2", state="visible")
    pg.click("#lbGrid_2x2")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    v2_i_lay = pg.evaluate("window.typstRenderEditor.state().pageInfo[2].layout")
    v2_img_ok = (
        pg.evaluate("s => !!window.typstRenderEditor.state().images['slot:' + s]", v2_i_lay["slots"]["r0:c0"])
        and field_value(pg, v2_i_lay["fields"]["notes"]) == "v115 v2 image notes"
    )
    go_to_page(pg, 4)
    pg.click("#lbEditPage")
    pg.wait_for_selector("#lbTextCountPlus", state="visible")
    pg.click("#lbTextCountPlus")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_selector("#lbEditUndoClose", state="visible", timeout=30000)
    pg.click("#lbEditUndoClose")
    v2_x_lay = pg.evaluate("window.typstRenderEditor.state().pageInfo[3].layout")
    v2_txt_ok = (
        field_value(pg, v2_x_lay["fields"]["text:0"]) == "v115 text 1"
        and field_value(pg, v2_x_lay["fields"]["text:1"]) == "v115 text 2"
    )
    # The fixture's sheet is not A4 but its added pages are: an edited page keeps its own size.
    ratios = pg.evaluate(
        """() => [1, 2, 3, 4].map((n) => {
          const r = document.querySelector(`.page[data-page-number='${n}']`).getBoundingClientRect();
          return r.width / r.height;
        })"""
    )
    same_size = abs(ratios[0] - 595.28 / 841.89) > 0.1 and all(abs(r - 595.28 / 841.89) < 0.01 for r in ratios[1:])
    record(
        "50c_fixture_v115_edit_v2_roundtrip",
        v2_tbl_ok and v2_img_ok and v2_txt_ok and same_size,
        f"tbl={v2_tbl_ok}, img={v2_img_ok}, txt={v2_txt_ok}, ratios={[round(r, 3) for r in ratios]}",
    )

    # Return cleanly to the main worksheet before reload checks.
    cov.save()
    pg.evaluate(IDB_JS, [STORE, "clear", []])
    pg.goto(f"{viewer_base}?file=../../" + next(out.glob("_downloads/typst/**/*.pdf")).relative_to(out).as_posix())
    wait_editor(pg)


def check_reloads(pg, cov, record, version_file):
    """A reload comes back to the same place, and an open editor moves to a newly deployed one."""
    running = json.loads(version_file.read_text(encoding="utf-8"))["version"]
    bundle = pg.evaluate("new URL(document.querySelector('script[type=module]').src).searchParams.get('v')")
    record("33_version_file_written", running == bundle, f"version.json={running!r}, bundle ?v={bundle!r}")

    # A reload by hand comes back to the same page, zoom and scroll: here
    # partway down an added text page.
    pages = pg.evaluate(PAGE_COUNT_JS)
    pg.click("#lbAddPage")
    pg.click("#lbTabText")
    pg.click(ADD_PAGE_OK)
    pg.wait_for_function(IDLE_PAGES_JS, arg=pages + 1, timeout=30000)
    pg.evaluate("window.typstRenderEditor.autosaveNow().then(() => true)")
    for _ in range(3):
        pg.click("#lbZoomIn")
    pg.wait_for_function("document.getElementById('lbZoomValue')?.textContent !== '100%'", timeout=10000)
    time.sleep(0.5)
    pg.evaluate(SCROLL_END_JS)
    pg.wait_for_function("document.getElementById('viewerContainer').scrollTop > 0", timeout=10000)
    time.sleep(0.6)
    before = pg.evaluate(PLACE_JS)
    cov.save()
    pg.reload()
    wait_editor(pg)
    pg.wait_for_function("document.getElementById('viewerContainer').scrollTop > 0", timeout=10000)
    time.sleep(0.3)
    after = pg.evaluate(PLACE_JS)
    record(
        "34_reload_returns_to_place",
        before["page"] != "1" and before["top"] > 0 and same_place(before, after),
        f"{before} -> {after}",
    )

    # Nothing happens while the site serves the release that is running.
    found = pg.evaluate("window.typstRenderEditor.checkForUpdate()")
    record("35_same_release_no_update", found is None and not pg.query_selector("#lbUpdate"), f"found={found!r}")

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
        # A tab in use: the bar offers the reload, and the work and place come back.
        set_field(pg, "name", "Typed before the update")
        before = pg.evaluate(PLACE_JS)
        deploy("99.0.0")
        found = pg.evaluate("window.typstRenderEditor.checkForUpdate()")
        pg.wait_for_selector("#lbUpdateReload", state="visible", timeout=10000)
        record("36_update_bar_shown", found == "99.0.0", f"found={found!r}")
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.click("#lbUpdateReload")
        wait_editor(pg)
        toast = pg.locator(".lb-toast", has_text="updated").inner_text(timeout=10000)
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
        toast = pg.locator(".lb-toast", has_text="updated").inner_text(timeout=10000)
        restore_bar = pg.query_selector(".lb-restore")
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
        hidden_no_bar = not pg.query_selector("#lbUpdate")
        pg.evaluate("""() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        pg.wait_for_selector("#lbUpdate", state="visible", timeout=10000)
        pg.click("#lbUpdateClose")
        record(
            "39_reloads_by_itself_once_per_release",
            found == "99.0.2" and not claimed and hidden_no_bar and not pg.query_selector("#lbUpdate"),
            f"no update claimed: {not claimed}; hidden kept restore bar: {hidden_no_bar}; bar shown on visible, then put off with x",
        )

        # Work that cannot be saved is never thrown away by a reload: the bar's
        # Reload says so and the page stays.
        deploy("99.0.2b", bundle=False)
        pg.evaluate("""() => { IDBObjectStore.prototype.put = function () {
            throw new DOMException('test: the disk is full', 'QuotaExceededError'); }; }""")
        set_field(pg, "name", "Typed while saving fails")
        url = pg.url
        pg.evaluate("window.typstRenderEditor.checkForUpdate()")
        pg.click("#lbUpdateReload")
        toast = pg.locator(".lb-toast", has_text="did not reload").inner_text(timeout=15000)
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
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 2500 })")
        pg.wait_for_selector("#lbUpdate", state="visible", timeout=10000)
        time.sleep(0.5)
        set_field(pg, "name", "Typed while update waited")
        still_here = bool(pg.query_selector("#lbUpdate"))
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pass
        wait_editor(pg)
        toast = pg.locator(".lb-toast", has_text="updated").inner_text(timeout=10000)
        record(
            "41_visible_tab_idle_reloads",
            still_here
            and field_value(pg, "name") == "Typed while update waited"
            and "99.0.3" in toast
            and not pg.query_selector(".lb-restore"),
            f"reset on input={still_here}; name={field_value(pg, 'name')!r}; {toast!r}",
        )

        # Dismissing the bar with Later (x) prevents auto-reload even after switching away.
        deploy("99.0.4")
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ hiddenMs: 300 })")
        pg.wait_for_selector("#lbUpdateClose", state="visible", timeout=10000)
        pg.click("#lbUpdateClose")
        pg.evaluate(HIDE_TAB_JS)
        pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        time.sleep(0.6)
        record(
            "42_later_defers_auto_reload",
            not pg.query_selector("#lbUpdate") and not pg.locator(".lb-toast", has_text="99.0.4").count(),
            "dismissed bar stayed dismissed even after tab hidden",
        )

        # A newer release (99.0.5) resets deferred and shows the bar when visible.
        pg.evaluate("""() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        }""")
        deploy("99.0.5")
        pg.evaluate("window.typstRenderEditor.checkForUpdate()")
        pg.wait_for_selector("#lbUpdate", state="visible", timeout=10000)
        record(
            "49a_newer_release_resets_deferred",
            bool(pg.query_selector("#lbUpdate")),
            "99.0.5 offered after 99.0.4 was dismissed",
        )

        # Active focused field (without blur) is saved by saveNow() before reload.
        pg.fill('[name="name"]', "Focused before reload")
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.click("#lbUpdateReload")
        wait_editor(pg)
        record(
            "49b_focused_field_saved_before_reload",
            field_value(pg, "name") == "Focused before reload",
            f"name={field_value(pg, 'name')!r}",
        )

        # An open modal prevents auto-reload without spinning, and closing it lets reload finish later.
        pg.click("#lbAddPage")
        pg.wait_for_selector(ADD_PAGE_OK, state="visible", timeout=10000)
        deploy("99.0.5b", bundle=False)
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 100 })")
        time.sleep(0.4)
        modal_blocked = bool(pg.query_selector(".lb-modal")) and "99.0.5b" not in (
            pg.evaluate("document.body.innerText") or ""
        )
        pg.evaluate("document.getElementById('lbUpdateClose')?.click()")
        pg.click("#lbAddPageCancel")
        record(
            "49d_modal_blocks_autoreload",
            modal_blocked,
            "open modal blocked auto-reload without reload loop",
        )

        # Quiet update reload on an unedited document suppresses the New logbook welcome modal.
        pg.evaluate(IDB_JS, [STORE, "clear", []])
        deploy("99.0.7")
        pg.evaluate(HIDE_TAB_JS)
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pg.evaluate("window.typstRenderEditor.checkForUpdate({ hiddenMs: 200 })")
        pg.wait_for_function("() => window.typstRenderEditor.state().ready", timeout=30000)
        time.sleep(0.8)
        no_welcome = not pg.query_selector("#lbWelcomeStart")
        record(
            "49e_quiet_reload_unedited_no_welcome",
            no_welcome,
            "quiet update reload on unedited doc did not open welcome modal",
        )

        # Draw mode (annotationEditorMode > 0) blocks auto-reload without spinning.
        pg.click("#lbToolDraw")
        deploy("99.0.8", bundle=False)
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 100 })")
        time.sleep(0.4)
        draw_blocked = "99.0.8" not in (pg.evaluate("document.body.innerText") or "") and bool(
            pg.query_selector("#lbUpdate")
        )
        pg.evaluate("document.getElementById('lbUpdateClose')?.click()")
        pg.click("#lbToolSelect")
        record("49f_draw_mode_blocks_autoreload", draw_blocked, "Draw mode deferred auto-reload without reload loop")

        # Wheel/scroll activity resets the visible-tab idle timer before reload.
        deploy("99.0.9")
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 2000 })")
        pg.wait_for_selector("#lbUpdate", state="visible", timeout=10000)
        time.sleep(0.6)
        pg.evaluate(
            "document.getElementById('viewerContainer').dispatchEvent(new WheelEvent('wheel', { deltaY: 20, bubbles: true }))"
        )
        time.sleep(1.5)
        still_before_idle = bool(pg.query_selector("#lbUpdate"))
        cov.save()
        with pg.expect_navigation(timeout=30000):
            pass
        wait_editor(pg)
        toast = pg.locator(".lb-toast", has_text="updated").inner_text(timeout=10000)
        record(
            "49g_wheel_resets_idle_and_reloads",
            still_before_idle and "99.0.9" in toast,
            f"stayed before idle={still_before_idle}; {toast!r}",
        )

        # Edit Undo bar survives #lbUpdate showing and blocks auto-reload while open.
        undo_before = pg.evaluate(PAGE_COUNT_JS)
        pg.click("#lbAddPage")
        pg.click("#lbTabText")
        pg.click(ADD_PAGE_OK)
        pg.wait_for_function(IDLE_PAGES_JS, arg=undo_before + 1, timeout=30000)
        pg.click("#lbEditPage")
        pg.wait_for_selector(ADD_PAGE_OK, state="visible")
        pg.click(ADD_PAGE_OK)
        pg.wait_for_selector("#lbEditUndoBtn", state="visible", timeout=30000)
        deploy("99.0.8b", bundle=False)
        pg.evaluate("window.typstRenderEditor.checkForUpdate({ idleMs: 100 })")
        pg.wait_for_selector("#lbUpdate", state="visible", timeout=10000)
        time.sleep(0.35)
        undo_survived = bool(pg.query_selector("#lbEditUndo")) and "99.0.8b" not in (
            pg.evaluate("document.body.innerText") or ""
        )
        pg.evaluate("document.getElementById('lbUpdateClose')?.click()")
        pg.click("#lbEditUndoClose")
        record(
            "49h_undo_bar_survives_update_bar_and_blocks_reload",
            undo_survived,
            "Undo bar stayed open and deferred auto-reload",
        )

        # Blocked sessionStorage aborts auto-reload so stale cached viewer.html cannot loop.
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
        record(
            "49c_blocked_session_aborts_autoreload",
            stayed,
            "did not reload or loop when sessionStorage failed",
        )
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
