// SPDX-License-Identifier: AGPL-3.0-or-later
// Small DOM helpers used throughout.

export const $ = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids) if (kid != null && kid !== false) el.append(kid);
  return el;
};
export function svgIcon(paths, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = paths;
  return s;
}
export const nowIso = () => new Date().toISOString();
// Runs `fn` on each item in turn, each after the last has finished: for work
// that must not overlap, because it would race or hold too much at once.
export const inSequence = (items, fn) => items.reduce((done, item) => done.then(() => fn(item)), Promise.resolve());
export const toast = (msg, ms = 3500) => {
  document.querySelectorAll('.lb-toast').forEach((old) => {
    old.remove();
  }); // one message at a time
  const t = $('div', { class: 'lb-toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
};

export function pickFile(accept = 'image/*', multiple = false) {
  return new Promise((resolve) => {
    const input = $('input', { type: 'file', accept, class: 'lb-hidden-input', ...(multiple ? { multiple: '' } : {}) });
    input.addEventListener('change', () => {
      resolve(multiple ? [...input.files] : input.files[0] || null);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve(null);
      input.remove();
    });
    document.body.append(input);
    input.click();
  });
}
