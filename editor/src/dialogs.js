// SPDX-License-Identifier: AGPL-3.0-or-later
// Dialogs: a small modal, and the questions the editor asks.

import { GENERAL, state } from './state.js';
import { $ } from './util.js';

export function trapFocus(dlg, e) {
  if (e.key !== 'Tab') return;
  const f = [...dlg.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled)')].filter((el) => el.offsetParent !== null);
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  if (e.shiftKey && i <= 0) {
    e.preventDefault();
    f.at(-1).focus();
  } else if (!e.shiftKey && (i === -1 || i === f.length - 1)) {
    e.preventDefault();
    f[0].focus();
  }
}

export function modal(title, body, actions, label) {
  // actions: [{text, primary, danger, id, value}]; resolves with the chosen value (null on cancel)
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const close = (v) => {
      overlay.remove();
      prev?.focus?.();
      resolve(v);
    };
    const buttons = actions.map((x) =>
      $(
        'button',
        {
          type: 'button',
          class: `lb-btn${x.primary ? ' lb-primary' : ''}${x.danger ? ' lb-danger' : ''}`,
          ...(x.id ? { id: x.id } : {}),
          onclick: () => close(typeof x.value === 'function' ? x.value() : x.value),
        },
        x.text,
      ),
    );
    const dlg = $('div', { class: 'lb-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': label || title }, $('h2', {}, title), ...body, $('div', { class: 'lb-modal-actions' }, ...buttons));
    const overlay = $(
      'div',
      {
        class: 'lb-modal-backdrop',
        onclick: (e) => {
          if (e.target === overlay) close(null);
        },
      },
      dlg,
    );
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(null);
      }
      trapFocus(dlg, e);
    });
    document.body.append(overlay);
    (dlg.querySelector('select, input') || buttons[buttons.length - 1]).focus();
  });
}

export const CUSTOM_TITLE = '__lb_custom__';

// The title picker for added pages: document sections (indented), General / other,
// and optionally a "Custom title…" choice.
export function exerciseSelect(preselect, { allowCustom = false } = {}) {
  const seen = new Set();
  const opts = [];
  for (const e of [...state.exercises, { title: GENERAL, label: GENERAL, depth: 0 }]) {
    if (seen.has(e.title)) continue;
    seen.add(e.title);
    const o = $('option', { value: e.title }, `${'\u00a0\u00a0\u00a0\u00a0'.repeat(e.depth || 0)}${e.label || e.title}`);
    if (e.title === preselect) o.selected = true;
    opts.push(o);
  }
  if (allowCustom) {
    const customOpt = $('option', { value: CUSTOM_TITLE }, 'Custom title…');
    if (preselect && !seen.has(preselect)) customOpt.selected = true;
    opts.push(customOpt);
  } else if (preselect && !seen.has(preselect)) {
    const custom = $('option', { value: preselect }, preselect);
    custom.selected = true;
    opts.unshift(custom);
  }
  return $('select', { class: 'lb-select', 'aria-label': 'Page title' }, ...opts);
}

export const askConfirm = (title, text, ok, danger = true) =>
  modal(
    title,
    [$('p', { class: 'lb-modal-text' }, text)],
    [
      { text: 'Cancel', value: false },
      { text: ok, primary: true, danger, id: 'lbConfirmOk', value: true },
    ],
  );

// Ask once, on export, what to do with every answer that does not fit its box.
// Resolves to {name: 'all' | 'overflow' | 'shrink'} or null on cancel.
export function askOverflow(items) {
  const picked = Object.fromEntries(items.map((it) => [it.name, 'overflow']));
  const table = $(
    'div',
    { class: 'lb-overflow-table' },
    $('div', { class: 'lb-ov-head' }, $('span', {}, 'Question'), $('span', {}, 'Move the rest'), $('span', {}, 'Move all'), $('span', {}, 'Shrink text')),
  );
  for (const it of items) {
    const rowBtns = [];
    const optDefs = [
      ['overflow', 'Move the rest', 'lb-ov-overflow', false],
      ['all', 'Move all', 'lb-ov-all', false],
      ['shrink', it.shrinkTo ? `Shrink (${it.shrinkTo} pt)` : 'Too long to shrink', 'lb-ov-shrink', !it.shrinkTo],
    ];
    for (const [val, label, cls, isDisabled] of optDefs) {
      const b = $(
        'button',
        {
          type: 'button',
          class: `lb-ov-btn ${cls}${picked[it.name] === val ? ' lb-on' : ''}`,
          'data-field': it.name,
          'data-choice': val,
          'aria-pressed': String(picked[it.name] === val),
          onclick: () => {
            picked[it.name] = val;
            for (const rb of rowBtns) {
              const active = rb.dataset.choice === val;
              rb.classList.toggle('lb-on', active);
              rb.setAttribute('aria-pressed', String(active));
            }
          },
        },
        label,
      );
      if (isDisabled) b.disabled = true;
      rowBtns.push(b);
    }
    table.append(
      $(
        'div',
        { class: 'lb-ov-row' },
        $('div', { class: 'lb-ov-q' }, $('strong', {}, it.label), $('span', {}, it.extra ? `page ${it.page} · ${it.extra} characters too many` : `page ${it.page}`)),
        ...rowBtns,
      ),
    );
  }
  return modal(
    'Some answers are too long',
    [
      $(
        'p',
        { class: 'lb-modal-text' },
        "Boxes can't grow. Choose what to do with each answer. " + 'Moved text goes to an extra page at the end, after a full stop or a new line. The box says where it continues.',
      ),
      table,
    ],
    [
      { text: 'Cancel', value: null },
      { text: 'Export', primary: true, id: 'lbOverflowOk', value: () => ({ ...picked }) },
    ],
    'Answers that do not fit',
  );
}
