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
// Updates: the build writes version.json beside the bundle. The editor checks
// it (with cache: 'no-cache' so unchanged checks get 304) every ~3 minutes and
// on tab focus (at most once per minute). When it names another release than
// the one running, the editor waits until the student pauses (30 s idle on a
// visible tab, 5 s while hidden), saves the work, re-checks safety, and
// reloads without losing their place. A visible tab also shows a Reload bar.
// Pressing Later (×) defers auto-reload for that release.

import { autosaveNow, workIsSaved } from './autosave.js';
import { finishEditing, whenIdle } from './document.js';
import { app, state } from './state.js';
import { $, toast } from './util.js';
import { assetUrl, RELEASE } from './viewer.js';

export const CHECK_MS = 3 * 60 * 1000;
const JITTER_MS = 15 * 1000;
const VISIBILITY_COOLDOWN_MS = 60 * 1000;
export const IDLE_MS = 30 * 1000;
export const HIDDEN_IDLE_MS = 5 * 1000;
const BUSY_RETRY_MS = 2000;
const OFFER_RETRY_MS = 500;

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
      return sessionStorage.getItem(k) === String(v);
    } catch {
      return false;
    }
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
  if (state.ready && state.saveKey) {
    const live = app().pdfViewer?._location?.pdfOpenParams?.replace(/^#/, '');
    if (live) {
      place = live;
      placeKey = state.saveKey;
    }
  }
  if (place && placeKey) session.set(PLACE + placeKey, place);
}

export function isUpdateReload() {
  return !!RELEASE && session.get(UPDATED) === RELEASE;
}

function showUpdateToast(version) {
  const show = () => toast(`The editor was updated (version ${version}). Your work is as you left it.`, 6000);
  if (!document.hidden) {
    show();
    return;
  }
  const onVisible = () => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', onVisible);
    show();
  };
  document.addEventListener('visibilitychange', onVisible);
}

// After a reload: back to the kept place, and say so if an update caused it.
export function returnToPlace() {
  if (state.saveKey) {
    const kept = session.get(PLACE + state.saveKey);
    session.del(PLACE + state.saveKey);
    const page = Number(/(?:^|&)page=(\d+)/.exec(kept || '')?.[1]);
    if (page >= 1 && page <= app().pagesCount) app().linkService.setHash(kept);
  }
  // Said only when the new release is the one running: a stale cache can
  // serve the old one again.
  const updated = session.get(UPDATED);
  session.del(UPDATED);
  if (updated && updated === RELEASE) showUpdateToast(updated);
}

// ------------------------------------------------------------ updates
let newer = null; // the release on the site, once it differs from this one
let deferred = false; // student dismissed the update bar with "Later"
let lastCheck = 0;
let lastActivity = Date.now();
let hiddenAt = document.hidden ? Date.now() : 0;
let pollTimer = null;
let reloadTimer = null;
let offerTimer = null;
let reloading = null;
const timing = { idleMs: IDLE_MS, hiddenMs: HIDDEN_IDLE_MS };

// Asks the site which release it serves. Returns that release when it differs
// from the running one, else null. Network trouble counts as no update.
export async function checkForUpdate(opts = {}) {
  if (opts.idleMs !== undefined) timing.idleMs = opts.idleMs;
  if (opts.hiddenMs !== undefined) timing.hiddenMs = opts.hiddenMs;
  if (!RELEASE) return null;
  lastCheck = Date.now();
  let served;
  try {
    const res = await fetch(assetUrl('version.json'), { cache: 'no-cache' });
    if (!res.ok) return null;
    served = (await res.json())?.version;
  } catch {
    return null;
  }
  if (typeof served !== 'string' || !served || served === RELEASE) return null;
  if (newer !== served) deferred = false;
  newer = served;
  clearTimeout(pollTimer);
  pollTimer = null;
  if (!deferred) await offerUpdate();
  if (deferred || session.get(TRIED) === newer) schedulePoll();
  return served;
}

function idleElapsed(now) {
  if (document.hidden) {
    if (!hiddenAt) hiddenAt = now;
    return now - Math.max(lastActivity, hiddenAt) >= timing.hiddenMs;
  }
  return now - lastActivity >= timing.idleMs;
}

function canAutoReload() {
  if (!newer || deferred || !state.ready || state.busy || state.reopening) return false;
  if (session.get(TRIED) === newer || document.querySelector('.lb-modal') || document.getElementById('lbEditUndo') || app().pdfViewer.annotationEditorMode > 0) return false;
  return idleElapsed(Date.now());
}

function scheduleAutoReload(minWaitMs = 0) {
  clearTimeout(reloadTimer);
  reloadTimer = null;
  if (!newer || deferred || !state.ready || session.get(TRIED) === newer) return;
  const now = Date.now();
  if (document.hidden && !hiddenAt) hiddenAt = now;
  const idleWait = document.hidden ? Math.max(0, timing.hiddenMs - (now - Math.max(lastActivity, hiddenAt))) : Math.max(0, timing.idleMs - (now - lastActivity));
  const wait = Math.max(minWaitMs, idleWait);
  reloadTimer = setTimeout(() => {
    void reloadIfSaved(true);
  }, wait);
}

// Shows the Reload bar (when visible) and schedules the idle auto-reload when not deferred.
async function offerUpdate() {
  clearTimeout(offerTimer);
  offerTimer = null;
  if (!newer) return;
  if (!state.ready || state.busy || state.reopening) {
    offerTimer = setTimeout(() => {
      void offerUpdate();
    }, OFFER_RETRY_MS);
    return;
  }
  if (!document.hidden) showUpdateBar();
  if (!deferred) scheduleAutoReload();
}

// Reloads into the new release once the work is saved. Without a save, nothing
// happens and the caller says so. A reload by itself is tried once per release
// in this tab, so a stale cache cannot make it reload over and over.
async function reloadIfSaved(byItself) {
  if (reloading) {
    if (byItself) return reloading;
    if (await reloading) return true;
  }
  reloading = doReload(byItself).finally(() => {
    reloading = null;
  });
  return reloading;
}

async function doReload(byItself) {
  if (byItself && !canAutoReload()) {
    if (newer && !deferred) scheduleAutoReload(BUSY_RETRY_MS);
    return false;
  }
  if (state.otherTab || !(await saveNow())) {
    if (byItself && !state.otherTab && newer && !deferred) scheduleAutoReload(BUSY_RETRY_MS);
    return false;
  }
  if (byItself && !canAutoReload()) {
    if (newer && !deferred) scheduleAutoReload(BUSY_RETRY_MS);
    return false;
  }
  keepPlace();
  if (!session.set(TRIED, newer) && byItself) return false;
  session.set(UPDATED, newer);
  location.reload();
  return true;
}

// Saves the work now, waiting a little for a save or page change already
// running, committing any active field or drawing, and reporting whether it is saved.
async function saveNow() {
  if (!(await whenIdle(10000))) return false;
  finishEditing(true);
  await autosaveNow(false, { force: true });
  return workIsSaved();
}

function showUpdateBar() {
  if (document.getElementById('lbUpdate') || state.restorePending) return;
  // The restore bar comes back after the reload; one bar at a time.
  document.querySelectorAll('.lb-restore').forEach((b) => {
    b.remove();
  });
  const reloadBtn = $(
    'button',
    {
      id: 'lbUpdateReload',
      type: 'button',
      class: 'lb-btn lb-primary',
      onclick: async () => {
        reloadBtn.disabled = true;
        if (await reloadIfSaved(false)) return;
        reloadBtn.disabled = false;
        toast(
          state.otherTab ? 'This tab does not save (it is open in another tab). Reload from the other tab.' : 'Your work could not be saved, so the editor did not reload. Export your work first.',
          8000,
        );
      },
    },
    'Reload',
  );
  const bar = $(
    'div',
    { id: 'lbUpdate', class: 'lb-restore', role: 'status' },
    $('div', { class: 'lb-restore-text' }, $('strong', {}, 'A new version of the editor is ready'), $('span', {}, 'Reload to use it. Your work and your place come back with it.')),
    reloadBtn,
    $(
      'button',
      {
        id: 'lbUpdateClose',
        type: 'button',
        class: 'lb-restore-close',
        'aria-label': 'Later',
        title: 'Later',
        onclick: () => {
          deferred = true;
          clearTimeout(reloadTimer);
          reloadTimer = null;
          bar.remove();
          schedulePoll();
        },
      },
      '×',
    ),
  );
  document.body.append(bar);
}

const nextPollDelay = () => CHECK_MS + Math.round((Math.random() * 2 - 1) * JITTER_MS);

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = null;
  if (newer && !deferred && session.get(TRIED) !== newer) return;
  pollTimer = setTimeout(() => {
    checkForUpdate()
      .catch((err) => console.warn('[typst-editor] update check', err))
      .finally(() => schedulePoll());
  }, nextPollDelay());
}

function onActivity(e) {
  if (e.target?.closest?.('#lbUpdate')) return;
  lastActivity = Date.now();
  if (newer && !deferred && !document.hidden) void offerUpdate();
}

function onVisibilityChange() {
  if (document.hidden) {
    hiddenAt = Date.now();
    if (newer && !deferred) void offerUpdate();
    return;
  }
  hiddenAt = 0;
  if (newer && !deferred) {
    void offerUpdate();
    if (session.get(TRIED) !== newer) return;
  }
  if (Date.now() - lastCheck >= VISIBILITY_COOLDOWN_MS) {
    checkForUpdate().catch((err) => console.warn('[typst-editor] update check', err));
  }
}

// Checks when the tab is shown again (with cooldown) and every ~3 minutes.
export function watchForUpdates() {
  for (const ev of ['input', 'keydown', 'pointerdown', 'scroll']) document.addEventListener(ev, onActivity, true);
  document.addEventListener('wheel', onActivity, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  schedulePoll();
}
