// SPDX-License-Identifier: AGPL-3.0-or-later
// Reloading without losing the student's place, and moving an open editor to
// a newly deployed one.
//
// Back to the same place: before the page goes, the viewer's place (page,
// zoom and scroll, as pdf.js's own #page=&zoom= link) is kept in this tab's
// sessionStorage, and once the document and its saved work are open again,
// the viewer goes back there. So any reload, by hand or by the update below,
// comes back where the student was.
//
// Updates: the build writes version.json beside the bundle. The editor reads
// it, bypassing the cache, when its tab is shown again and every few minutes.
// When it names another release than the one running, the work is saved
// first; then a hidden tab reloads by itself, and a tab in use shows a bar
// with a Reload button, so nobody is interrupted while typing. A tab whose
// work is not saved (autosave off in a second tab, or the save failed) never
// reloads by itself. A static site cannot push, so this is the editor asking.

import { autosaveNow, workIsSaved } from './autosave.js';
import { app, state } from './state.js';
import { $, toast } from './util.js';
import { assetUrl, RELEASE } from './viewer.js';

export const CHECK_MS = 5 * 60 * 1000;
const PLACE = 'typst-editor:place:';
const UPDATED = 'typst-editor:updated';
const TRIED = 'typst-editor:update-tried';

// sessionStorage can be missing or full (private windows); the place is a nicety.
const session = {
  get: (k) => {
    try {
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      sessionStorage.setItem(k, v);
    } catch {}
  },
  del: (k) => {
    try {
      sessionStorage.removeItem(k);
    } catch {}
  },
};

// ------------------------------------------------------------ the place
let place = null; // pdf.js's latest view, as "page=2&zoom=125,-8,790"
let placeKey = null; // the save it belongs to

export function trackPlace() {
  app().eventBus.on('updateviewarea', ({ location }) => {
    if (!state.ready || !state.saveKey || !location?.pdfOpenParams) return;
    place = location.pdfOpenParams.replace(/^#/, '');
    placeKey = state.saveKey;
  });
  globalThis.addEventListener('pagehide', keepPlace);
}

function keepPlace() {
  if (place && placeKey) session.set(PLACE + placeKey, place);
}

// After a reload: back to the kept place, and say so if an update caused it.
export function returnToPlace() {
  if (!state.saveKey) return;
  const kept = session.get(PLACE + state.saveKey);
  session.del(PLACE + state.saveKey);
  const page = Number(/(?:^|&)page=(\d+)/.exec(kept || '')?.[1]);
  if (page >= 1 && page <= app().pagesCount) app().linkService.setHash(kept);
  // Said only when the new release is the one running: a stale cache can
  // serve the old one again.
  const updated = session.get(UPDATED);
  session.del(UPDATED);
  if (updated && updated === RELEASE) toast(`The editor was updated (version ${updated}). Your work is as you left it.`, 6000);
}

// ------------------------------------------------------------ updates
let newer = null; // the release on the site, once it differs from this one

// Asks the site which release it serves. Returns that release when it differs
// from the running one, else null. Network trouble counts as no update.
export async function checkForUpdate() {
  if (!RELEASE) return null;
  let served;
  try {
    const res = await fetch(assetUrl('version.json'), { cache: 'no-store' });
    if (!res.ok) return null;
    served = (await res.json())?.version;
  } catch {
    return null;
  }
  if (typeof served !== 'string' || !served || served === RELEASE) return null;
  newer = served;
  await offerUpdate();
  return served;
}

// Saves, then reloads by itself if the tab is hidden, or shows the bar.
async function offerUpdate() {
  if (!state.ready || state.busy || state.reopening) return; // tried again at the next check
  if (document.hidden && (await reloadIfSaved(true))) return;
  showUpdateBar();
}

// Reloads into the new release once the work is saved. Without a save, nothing
// happens and the caller says so. A reload by itself is tried once per release
// in this tab, so a stale cache cannot make it reload over and over.
async function reloadIfSaved(byItself) {
  // Not by itself in the middle of something: a dialog open, or the Draw tool on.
  if (byItself && (session.get(TRIED) === newer || document.querySelector('.lb-modal') || app().pdfViewer.annotationEditorMode > 0)) return false;
  if (state.otherTab || !(await saveNow())) return false;
  keepPlace();
  session.set(TRIED, newer);
  session.set(UPDATED, newer);
  location.reload();
  return true;
}

// Saves the work now, waiting a little for a save or page change already
// running, and says whether the save holds the document as it is.
async function saveNow() {
  for (let i = 0; i < 40 && state.busy; i++) await new Promise((resolve) => setTimeout(resolve, 250));
  await autosaveNow();
  return workIsSaved();
}

function showUpdateBar() {
  if (document.getElementById('lbUpdate')) return;
  // The restore bar comes back after the reload; one bar at a time.
  document.querySelectorAll('.lb-restore').forEach((b) => {
    b.remove();
  });
  const bar = $(
    'div',
    { id: 'lbUpdate', class: 'lb-restore', role: 'status' },
    $('div', { class: 'lb-restore-text' }, $('strong', {}, 'A new version of the editor is ready'), $('span', {}, 'Reload to use it. Your work and your place come back with it.')),
    $(
      'button',
      {
        id: 'lbUpdateReload',
        type: 'button',
        class: 'lb-btn lb-primary',
        onclick: async () => {
          if (await reloadIfSaved(false)) return;
          toast(
            state.otherTab ? 'This tab does not save (it is open in another tab). Reload from the other tab.' : 'Your work could not be saved, so the editor did not reload. Export your work first.',
            8000,
          );
        },
      },
      'Reload',
    ),
    $(
      'button',
      {
        id: 'lbUpdateClose',
        type: 'button',
        class: 'lb-restore-close',
        'aria-label': 'Later',
        title: 'Later',
        onclick: () => bar.remove(),
      },
      '×',
    ),
  );
  document.body.append(bar);
}

// Checks when the tab is shown again and every few minutes; a tab being hidden
// with an update waiting reloads then, out of the student's way.
export function watchForUpdates() {
  const check = () => {
    checkForUpdate().catch((err) => console.warn('[typst-editor] update check', err));
  };
  setInterval(check, CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) check();
    else if (newer) offerUpdate().catch((err) => console.warn('[typst-editor] update', err));
  });
}
