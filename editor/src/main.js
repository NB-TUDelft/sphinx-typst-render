// SPDX-License-Identifier: AGPL-3.0-or-later
/* Fill-in editor on pdf.js, shipped with sphinx-typst-render.
 *
 * viewer.js builds the viewer from pdf.js's own components: the pages, form
 * fields, the Draw tool, zoom and print come from there. On top, this adds:
 *   - image boxes: an "Insert image" button on each img_* field; the image is
 *     fitted inside the box and tagged with its section
 *   - its own toolbar, and an Export button that writes a flattened hand-in
 *     PDF with /LogbookFields metadata around every answer;
 *     the export parks its editable layer inside itself, so opening it here
 *     again puts the fields back and the student can keep working on it
 *   - adding and editing Image, Text, and Table pages at the end, and
 *     deleting pages that were added (the document's own pages are locked)
 *   - autosave in the browser (IndexedDB), with an offer to restore
 *
 * Every structural change round-trips through pdf-lib: the viewer's current
 * state (form values and annotations) is saved to bytes, changed, and opened
 * again on the same page. Bookkeeping lives in the PDF itself (Info keys and a
 * page-dictionary flag), so a saved copy can be reopened and edited later.
 */

import { adoptNewerSave, autosaveNow, offerRestore, resetSaveTracker, restoreActiveSaveBadge } from './autosave.js';
import { config } from './config.js';
import { analyse, unparked } from './document.js';
import { exportPdf, flattenedBytes } from './export.js';
import { attachHints, clearLiveUpdates, keepFocusThroughZoom, MAX_ZOOM, onZoom } from './hints.js';
import { setTestFileHook } from './images.js';
import { addPage, deleteCurrentPage } from './pages.js';
import { checkForUpdate, isUpdateReload, reconcileUpdate, returnToPlace, trackPlace, watchForUpdates } from './reload.js';
import { fillSidebar, markCurrent } from './sidebar.js';
import { decoratePage } from './slots.js';
import { AUTOSAVE_MS, app, state } from './state.js';
import { hideTabNote, setSaveBadge, showOtherTabBadge, showTabNote } from './status.js';
import { buildBar, syncMode, syncPage, syncTitle, syncZoom, updatePageButtons } from './toolbar.js';
import { toast } from './util.js';

setInterval(autosaveNow, AUTOSAVE_MS);
state.onIdle = reconcileUpdate;
trackPlace();
watchForUpdates();

// Tell other tabs which document is open here; the later tab turns its autosave off.
// A background tab that is focused or clicked takes ownership back silently: the
// owning tab flushes to IndexedDB and steps down, addressing only the claiming
// tab so 3+ tabs never split-brain. When an owning tab closes, remaining tabs
// run a deterministic focus/tabId tie-break so strictly one tab resumes autosave.
const tabId = Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('-');
const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel(config.storage) : null;
let claiming = false;
let claimTimer = null;
let steppingDown = false;
let ownerRank = null;

const myOwnerRank = () => `${document.hasFocus?.() ? '0' : '1'}:${tabId}`;

function clearClaimTimer() {
  if (claimTimer !== null) {
    clearTimeout(claimTimer);
    claimTimer = null;
  }
}

async function takeOwnership(id, announceRank = null) {
  const outcome = await adoptNewerSave();
  if (!state.saveKey || state.saveKey !== id || outcome === 'deferred') return;
  if (announceRank && ownerRank !== announceRank) return;
  state.otherTab = false;
  hideTabNote();
  restoreActiveSaveBadge();
  if (announceRank) channel?.postMessage({ type: 'owner', id, from: tabId, rank: announceRank });
}

async function stepDownForClaim(id, claimant) {
  if (steppingDown) return;
  steppingDown = true;
  try {
    await autosaveNow(false, { force: true });
    if (!state.saveKey || state.saveKey !== id) return;
    state.otherTab = true;
    ownerRank = null;
    showOtherTabBadge();
    channel?.postMessage({ type: 'stepped-down', id, from: tabId, to: claimant });
  } finally {
    steppingDown = false;
  }
}

function handlePeerOwner(data) {
  if (state.otherTab && !ownerRank) return;
  // An already-established owner (!state.otherTab && !ownerRank) outranks any election candidate.
  const mine = ownerRank || '!';
  if (typeof data.rank === 'string' && data.rank < mine) {
    state.otherTab = true;
    ownerRank = null;
    showOtherTabBadge();
  } else {
    channel?.postMessage({ type: 'taken', id: state.saveKey, from: tabId, to: data.from });
  }
}

function handleChannelMessage({ data }) {
  if (!data || data.id !== state.saveKey || !state.saveKey || data.from === tabId) return;
  if (data.to && data.to !== tabId) return;
  if (data.type === 'hello' && !state.otherTab) {
    channel.postMessage({ type: 'taken', id: state.saveKey, from: tabId, to: data.from });
    return;
  }
  if (data.type === 'taken' && !state.otherTab) {
    state.otherTab = true;
    ownerRank = null;
    showOtherTabBadge();
    showTabNote('Open in another tab — click anywhere to switch autosave here');
    return;
  }
  if (data.type === 'owner') {
    handlePeerOwner(data);
    return;
  }
  if (data.type === 'claim' && !state.otherTab) {
    void stepDownForClaim(state.saveKey, data.from);
    return;
  }
  if (data.type === 'stepped-down' && state.otherTab && data.to === tabId) {
    clearClaimTimer();
    claiming = false;
    ownerRank = null;
    hideTabNote();
    void takeOwnership(state.saveKey);
    return;
  }
  if (data.type === 'release' && state.otherTab) {
    const id = state.saveKey;
    const rank = myOwnerRank();
    ownerRank = rank;
    channel.postMessage({ type: 'owner', id, from: tabId, rank });
    void takeOwnership(id, rank);
  }
}

if (channel) channel.onmessage = handleChannelMessage;

// Focus or click claims ownership of autosave; the handoff itself stays silent.
function claimOwnership() {
  if (!state.otherTab || !state.saveKey || claiming || !channel) return;
  claiming = true;
  const id = state.saveKey;
  channel.postMessage({ type: 'claim', id, from: tabId });
  hideTabNote(); // claiming dismisses the quiet note at once; the handoff itself stays silent
  clearClaimTimer();
  claimTimer = setTimeout(() => {
    claimTimer = null;
    claiming = false;
    // No owner answered (e.g. two tabs opened at once, so nobody owns it):
    // take ownership via deterministic tie-break instead of staying paused.
    if (state.otherTab && state.saveKey === id) {
      const rank = myOwnerRank();
      ownerRank = rank;
      void takeOwnership(id, rank);
    }
  }, 2000);
}
globalThis.addEventListener('focus', claimOwnership);
globalThis.addEventListener('pointerdown', claimOwnership, true);
// An owning tab that closes releases ownership, so one remaining tab resumes silently.
globalThis.addEventListener('pagehide', () => {
  if (channel && state.saveKey && !state.otherTab) channel.postMessage({ type: 'release', id: state.saveKey, from: tabId });
});

async function onDocumentLoaded() {
  const a = app();
  clearLiveUpdates();
  const fresh = !state.reopening; // a file the student opened, not our own rewrite
  if (fresh) {
    // New document: per-document bookkeeping starts over.
    state.onTransformStart?.();
    resetSaveTracker();
    clearClaimTimer();
    claiming = false;
    ownerRank = null;
    state.doc = null;
    state.filename = a.filename || 'document.pdf';
    state.opCount = 0;
    state.lastHash = null;
    state.otherTab = false;
    hideTabNote();
    state.ready = false;
  }
  const doc = a.pdfDocument;
  if (fresh) {
    const editable = await unparked(doc).catch((err) => {
      console.error('[typst-editor] could not reopen the export', err);
      return null;
    });
    if (editable && a.pdfDocument === doc) {
      await a.open({ data: editable, filename: state.filename });
      toast(`Opened your exported ${config.noun}. You can keep working on it.`, 6000);
      return;
    }
  }
  await analyse();
  if (a.pdfDocument !== doc) return; // another file was opened meanwhile
  state.doc = doc;
  buildBar();
  syncTitle();
  updatePageButtons();
  for (let i = 1; i <= a.pagesCount; i++) decoratePage(i);
  fillSidebar();
  state.reopening = false;
  if (state.onAnalysed) {
    state.onAnalysed();
    state.onAnalysed = null;
  }
  if (fresh) {
    setSaveBadge('');
    if (channel) channel.postMessage({ type: 'hello', id: state.saveKey, from: tabId });
    await offerRestore({ quiet: isUpdateReload() });
    if (a.pdfDocument === state.doc) returnToPlace();
  }
  reconcileUpdate();
}

// Ctrl+S downloads nothing: the work saves itself in this browser, Export PDF
// makes the hand-in file, and the menu downloads a copy to keep filling in elsewhere.
globalThis.addEventListener(
  'keydown',
  (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toast('No need to save: your work saves itself in this browser. Use Export PDF to hand it in.', 5000);
    }
  },
  true,
);

const bus = app().eventBus;
bus.on('scalechanging', ({ scale }) => {
  if (scale > MAX_ZOOM + 1e-6) {
    app().pdfViewer.currentScale = MAX_ZOOM;
    return;
  } // pdf.js itself goes to 1000 %
  keepFocusThroughZoom();
  syncZoom();
  onZoom();
});
bus.on('pagesloaded', () => {
  syncPage();
  syncZoom();
});
bus.on('annotationeditormodechanged', ({ mode }) => {
  syncMode(mode);
  reconcileUpdate();
});
bus.on('documentloaded', () =>
  onDocumentLoaded().catch((err) => {
    console.error('[typst-editor]', err);
    state.reopening = false;
    if (state.onAnalysed) state.onAnalysed(); // do not leave a waiting action hanging
  }),
);
bus.on('pagerendered', ({ pageNumber }) => decoratePage(pageNumber));
bus.on('annotationlayerrendered', ({ pageNumber }) => attachHints(pageNumber));
bus.on('pagechanging', () => {
  updatePageButtons();
  markCurrent();
});
bus.on('documenterror', ({ error }) => toast(`Could not open that file: ${error.message}`, 8000));

// Read-only state and a file hook for automated tests.
globalThis.typstRenderEditor = {
  state: () =>
    structuredClone({
      id: state.id,
      ready: state.ready,
      slots: state.slots,
      exercises: state.exercises,
      pageInfo: state.pageInfo,
      images: state.images,
    }),
  // Takes the id of a file input, so test drivers in sandboxes need not pass a function.
  setTestFile: (id) =>
    setTestFileHook((all) => {
      const f = document.getElementById(id)?.files || [];
      return all ? [...f] : f[0] || null;
    }),
  autosaveNow,
  checkForUpdate,
  exportPdf,
  saveCopy: () => app().saveCopy(),
  // Export bytes with a scripted overflow choice ('all' | 'overflow' | 'shrink'), and the items it was asked about.
  exportBytesWith: async (pick) => {
    let asked = [];
    const b = await flattenedBytes((items) => {
      asked = items.map((i) => ({ name: i.name, page: i.page, extra: i.extra, shrinkTo: i.shrinkTo }));
      return Object.fromEntries(items.map((i) => [i.name, pick]));
    });
    return { bytes: b, asked };
  },
  addPage,
  deleteCurrentPage,
  slotInsert: (name) => document.querySelector(`.lb-slot[data-slot="${name}"] [data-act="slot-insert"]`)?.click(),
};

buildBar();
try {
  await app().start();
} catch (err) {
  console.error('[typst-editor]', err);
  toast(`Could not open the ${config.noun}: ${err.message}`, 10000);
}
