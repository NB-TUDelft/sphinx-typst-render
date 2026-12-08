// SPDX-License-Identifier: AGPL-3.0-or-later
// Autosave of the open document, and the offer to restore saved work.

import { config } from './config.js';
import { askConfirm, modal } from './dialogs.js';
import { documentBytes, reopen } from './document.js';
import { exportPdf } from './export.js';
import { app, state } from './state.js';
import { ensureSaveBadge, setSaveBadge } from './status.js';
import { hasBytes, idb, migrateSaves, olderSaves, PREV } from './storage.js';
import { $, nowIso, toast } from './util.js';

// When this tab last wrote the shared save, and how many bytes it wrote. A tab
// that takes over opens the shared save only when it is newer than that.
let lastWriteTime = null;
let lastWriteLength = 0;

const savedAtLabel = (stamp) => `Saved in this browser ${new Date(stamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

export function resetSaveTracker() {
  lastWriteTime = null;
  lastWriteLength = 0;
}

export function restoreActiveSaveBadge() {
  setSaveBadge(lastWriteTime ? savedAtLabel(lastWriteTime) : 'Autosave on', 'ok');
}

// Whether this browser's save holds the open document as it is now. A
// document with no save key, or autosave off, is never saved.
export function workIsSaved() {
  const doc = app()?.pdfDocument;
  if (!doc || doc !== state.doc || !state.saveKey || state.restorePending || state.wiped) return false;
  if (state.opCount === 0 && doc.annotationStorage.size === 0) return true; // nothing changed
  return state.lastHash === `${doc.annotationStorage.serializable.hash}:${state.opCount}`;
}

export async function autosaveNow(fromTransform = false, { force = false } = {}) {
  const a = app(),
    doc = a?.pdfDocument;
  if (!doc || !state.saveKey || doc !== state.doc) return; // id not (yet) for this document
  if ((state.busy && !fromTransform) || state.restorePending || state.otherTab || state.wiped) return;
  if (state.opCount === 0 && doc.annotationStorage.size === 0) return; // nothing changed yet
  const hash = `${doc.annotationStorage.serializable.hash}:${state.opCount}`;
  if (!force && hash === state.lastHash) return;
  const id = state.saveKey;
  if (!fromTransform) state.busy = true;
  try {
    const bytes = await documentBytes(doc);
    if (a.pdfDocument !== doc || state.saveKey !== id) return;
    const stamp = nowIso();
    await idb.put(id, { bytes, time: stamp, filename: state.filename });
    lastWriteTime = stamp;
    lastWriteLength = bytes.length;
    state.lastHash = hash;
    setSaveBadge(savedAtLabel(stamp), 'ok');
  } catch (err) {
    state.lastHash = null;
    console.warn('[typst-editor] autosave failed', err);
    setSaveBadge('Not saved. Export to keep your work.', 'warn');
  } finally {
    if (!fromTransform) {
      state.busy = false;
      state.onIdle?.();
    }
  }
}

// Saved work for the document that just opened comes back by itself, so a
// student who skips the bar cannot overwrite it with the empty document. The
// bar then says so and offers the other ways on: an older save, an import,
// starting fresh, or a small x to dismiss it.
export async function offerRestore({ quiet = false } = {}) {
  document.querySelectorAll('.lb-restore').forEach((b) => {
    b.remove();
  });
  state.restorePending = false;
  const id = state.saveKey,
    doc = state.doc;
  const imported = app().takeImported();
  try {
    await migrateSaves();
    const rec = await idb.get(id);
    if (state.doc !== doc) return;
    if (imported && id) {
      await keepImport(id, rec, doc);
      ensureSaveBadge('Autosave on', 'ok');
    } else if (hasBytes(rec)) {
      await restoreSaved(id, rec, doc, quiet);
      ensureSaveBadge('Autosave on', 'ok');
    } else if (id && !quiet) void welcome(doc);
    else ensureSaveBadge('Autosave on', 'ok');
  } finally {
    state.ready = true;
  }
}

const fmt = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// A PDF the student imported wins over what this browser had saved: it becomes
// the save, and the earlier save is kept as an older one they can switch back to.
async function keepImport(id, rec, doc) {
  try {
    const bytes = await doc.getData();
    const stamp = nowIso();
    if (hasBytes(rec)) await idb.put(`${PREV}${id}:${rec.time}`, rec);
    await idb.put(id, { bytes, time: stamp, filename: state.filename });
    lastWriteTime = stamp;
    lastWriteLength = bytes.length;
  } catch (err) {
    console.warn('[typst-editor] could not save the import', err);
    return;
  }
  if (hasBytes(rec)) toast(`Your PDF is open. The work this browser had saved (${fmt(rec.time)}) is kept as an older save.`, 7000);
}

async function restoreSaved(id, rec, doc, quiet = false) {
  // Until the saved work is open, autosave must not overwrite it.
  state.restorePending = true;
  const blank = await doc.getData(); // the document as the book serves it, for Start fresh
  let restored = true;
  try {
    await reopen(rec.bytes);
  } catch (err) {
    console.error('[typst-editor] restore', err);
    state.reopening = false;
    restored = false;
    setSaveBadge('Autosave off: your saved work could not be opened', 'warn');
  }
  if (restored) state.restorePending = false;
  if (restored) {
    lastWriteTime = rec.time;
    lastWriteLength = rec.bytes?.length || 0;
  }
  if (quiet && restored) {
    ensureSaveBadge('Autosave on', 'ok');
    return;
  }
  const older = (await olderSaves(id))[0]; // the newest older save, if any
  showRestoreBar({ id, rec, older, blank, restored });
}

// Opens the shared save when it holds newer work than this tab wrote or opened:
// a newer timestamp, or the same stamp with different bytes. Silent (no toast),
// so a tab that takes focus just carries on with the other tab's work.
// Returns 'adopted' when loaded, 'current' when already up to date, or
// 'deferred' when this tab is busy or reopening failed (caller must not take
// ownership yet, to avoid overwriting newer work).
export async function adoptNewerSave() {
  const id = state.saveKey;
  if (!id || !state.doc || state.restorePending || state.busy || state.reopening) return 'deferred';
  const rec = await idb.get(id).catch(() => null);
  if (!hasBytes(rec)) return 'current';
  const newer = !lastWriteTime || String(rec.time) > String(lastWriteTime);
  const sameStampChanged = !!lastWriteTime && String(rec.time) === String(lastWriteTime) && rec.bytes.length !== lastWriteLength;
  if (!newer && !sameStampChanged) return 'current';
  try {
    state.onTransformStart?.();
    await reopen(rec.bytes);
  } catch (err) {
    console.warn('[typst-editor] could not adopt the newer save', err);
    return 'deferred';
  }
  lastWriteTime = rec.time;
  lastWriteLength = rec.bytes.length;
  state.lastHash = null; // the adopted work is new to this tab: let autosave record it
  return 'adopted';
}

// Opens saved bytes again and says how it went.
async function openSaved(bytes, message) {
  state.onTransformStart?.();
  try {
    await reopen(bytes);
    state.restorePending = false;
    toast(message);
  } catch (err) {
    state.reopening = false;
    toast('Could not open that save: ' + err.message);
  }
}

function showRestoreBar({ id, rec, older, blank, restored }) {
  const label = fmt(rec.time);
  const done = () => bar.remove();
  const text = restored
    ? [$('strong', {}, 'Your work is restored'), $('span', {}, `From ${label}`)]
    : [$('strong', {}, 'Your saved work could not be opened'), $('span', {}, `It is from ${label} and stays in this browser.`)];
  // $() skips the older-save button when there is no older save.
  const bar = $(
    'div',
    { class: 'lb-restore', role: 'status' },
    $('div', { class: 'lb-restore-text' }, ...text),
    older &&
      $(
        'button',
        {
          id: 'lbRestoreOlder',
          type: 'button',
          class: 'lb-btn',
          onclick: async () => {
            // Swap: the current save becomes an older save, so nothing is lost.
            done();
            try {
              await idb.put(`${PREV}${id}:${rec.time}`, rec);
              await idb.put(id, older.rec);
              await idb.del(older.key);
            } catch (err) {
              toast('Could not switch saves: ' + err.message);
              return;
            }
            await openSaved(older.rec.bytes, 'Older save restored.');
          },
        },
        `Use older save (${fmt(older.rec.time)})`,
      ),
    $(
      'button',
      {
        id: 'lbRestoreImport',
        type: 'button',
        class: 'lb-btn',
        // The bar stays until the imported file opens, in case the student cancels.
        onclick: () => importPdf(),
      },
      'Import PDF',
    ),
    $(
      'button',
      {
        id: 'lbRestoreNo',
        type: 'button',
        class: 'lb-btn',
        onclick: async () => {
          if (!(await askConfirm('Start fresh?', `Your saved work from ${label} will be deleted from this browser and cannot be recovered.`, 'Start fresh'))) return;
          done();
          await idb.del(id);
          await openSaved(blank, `Started a fresh ${config.noun}.`);
        },
      },
      'Start fresh',
    ),
    $(
      'button',
      {
        id: 'lbRestoreClose',
        type: 'button',
        class: 'lb-restore-close',
        'aria-label': 'Dismiss',
        title: 'Dismiss',
        onclick: done,
      },
      '×',
    ),
  );
  document.body.append(bar);
}

// "Import PDF": a PDF from this computer replaces the open document. When the
// student has work in it, ask first, and offer to export that work before it goes.
export async function importPdf() {
  const doc = app().pdfDocument;
  const hasWork = !!doc && (doc.annotationStorage.size > 0 || state.opCount > 0 || hasBytes(await idb.get(state.saveKey)));
  if (hasWork) {
    const choice = await modal(
      `You have work in this ${config.noun}`,
      [$('p', { class: 'lb-modal-text' }, 'Importing a PDF replaces it. Export it first to keep a copy?')],
      [
        { text: 'Overwrite and import', id: 'lbImportOverwrite', value: 'overwrite' },
        { text: 'Export first', primary: true, id: 'lbImportExport', value: 'export' },
      ],
    );
    if (choice === 'export') {
      await exportPdf();
      return;
    }
    if (choice !== 'overwrite') return;
  }
  app().openFile();
}

// Nothing saved for this document in this browser: a new start, or work from
// another browser, or cookies were cleared. Offer to import a PDF.
let welcomed = false; // once per visit: an imported PDF must not ask again
// Resolves once the student has chosen; offerRestore does not wait for it.
async function welcome(doc) {
  if (welcomed) return;
  welcomed = true;
  state.restorePending = true; // nothing to overwrite, but wait for the choice
  const choice = await modal(
    `New ${config.noun}`,
    [
      $('p', { class: 'lb-modal-text' }, 'Your work is saved in this browser as you go.'),
      $('p', { class: 'lb-modal-text' }, `Started this ${config.noun} in another browser, or cleared your cookies? Import the PDF you downloaded or exported, and carry on from there.`),
    ],
    [
      { text: 'Import PDF', id: 'lbWelcomeImport', value: 'import' },
      { text: 'Start', primary: true, id: 'lbWelcomeStart', value: 'start' },
    ],
  );
  state.restorePending = false;
  ensureSaveBadge('Autosave on', 'ok');
  if (choice === 'import' && state.doc === doc) app().openFile();
}
