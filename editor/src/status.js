// SPDX-License-Identifier: AGPL-3.0-or-later
// The save status next to the Export button.

let badge;

export function bindBadge(el) {
  badge = el;
  syncBadgeA11y();
  // Collapse is CSS-driven (viewport or lb-c2): re-label when it can change.
  if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('resize', syncBadgeA11y);
}

export function setSaveBadge(text, tone = '') {
  if (!badge) return;
  badge.textContent = text;
  badge.dataset.tone = tone;
  syncBadgeA11y();
}

// Second-tab state: autosave is off here because the same work is open elsewhere.
export function showOtherTabBadge() {
  setSaveBadge('Autosave off (open in another tab)', 'warn');
}

// Idle default (e.g. "Autosave on"): fills the badge only while nothing else
// has claimed it, so warn and other-tab states are never overwritten.
export function ensureSaveBadge(text, tone = '') {
  if (!badge || badge.textContent) return;
  setSaveBadge(text, tone);
}

// Quiet second-tab note: a tiny muted pill, not a toast. Shown once when this
// tab steps down because the same document opened elsewhere; hidden the moment
// this tab claims ownership (or after a few seconds). Later handoffs between
// already-open tabs stay completely silent and never show it.
let tabNoteEl = null;
let tabNoteTimer = null;

export function showTabNote(text) {
  hideTabNote();
  if (typeof document === 'undefined') return;
  tabNoteEl = document.createElement('div');
  tabNoteEl.className = 'lb-tab-note';
  tabNoteEl.setAttribute('role', 'status');
  tabNoteEl.textContent = text;
  document.body.append(tabNoteEl);
  tabNoteTimer = setTimeout(hideTabNote, 6000);
}

export function hideTabNote() {
  if (tabNoteTimer !== null) {
    clearTimeout(tabNoteTimer);
    tabNoteTimer = null;
  }
  if (tabNoteEl) {
    tabNoteEl.remove();
    tabNoteEl = null;
  }
}

// The full text is always the tooltip; when the bar collapses the badge to a
// single dot (font-size: 0), it also becomes the spoken label.
export function syncBadgeA11y() {
  if (!badge) return;
  const text = badge.textContent || '';
  badge.title = text;
  badge.dataset.tip = text;
  let collapsed = false;
  try {
    collapsed = globalThis.getComputedStyle?.(badge).fontSize === '0px';
  } catch {
    collapsed = false;
  }
  if (collapsed && text) badge.setAttribute('aria-label', text);
  else badge.removeAttribute('aria-label');
}
