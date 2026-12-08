// SPDX-License-Identifier: AGPL-3.0-or-later
// Thin coordinator for the "Add page" / "Edit page" composer modal.
// Delegates reusable UI controls to composer_controls.js, live preview and
// table-cell editing to composer_preview.js, Simple-mode presets to
// composer_simple.js, and preview pan/zoom to panzoom.js.

import { miniIcon, renderAddButtons, renderBlockCard, resizeTableBlock } from './composer_controls.js';
import { markPreviewSelection, previewImageGrid, renderPreviewPane } from './composer_preview.js';
import {
  freshSimpleDrafts,
  isSimpleCompatible,
  renderModeSwitch,
  renderSimpleControls,
  seedSimpleFromBlocks,
  syncSimpleBlocks,
  syncSimpleDraftFromBlock,
  tryUpdateSimpleTableBlock,
} from './composer_simple.js';
import { askConfirm, CUSTOM_TITLE, exerciseSelect, trapFocus } from './dialogs.js';
import { liveFont } from './hints.js';
import { defaultImageBlock, layoutPage, MARGIN, normalizeSpec, pageSize, SUBTITLE_MAX, TITLE_MAX } from './layout.js';
import { createPanZoom } from './panzoom.js';
import { GENERAL, state } from './state.js';
import { $ } from './util.js';

const resolvedTitle = (st) => (st.titleMode === 'custom' ? st.customTitle.trim() : st.selectEl?.value || st.exercise);

// In-memory per-document Add-page draft. Keyed by a stable string document id
// (never a PDFDocumentProxy object) so two logbooks never share a draft and old
// PDFs are never retained. The Edit-page composer neither reads nor writes it.
// Written on accidental dismiss (Esc or backdrop click), and discarded on
// explicit Cancel or successful insert.
const addDrafts = new Map();
const addDraftKey = () => state.saveKey || state.id || null;

function snapshotAddDraft(st) {
  return {
    titleMode: st.titleMode,
    exercise: st.exercise,
    customTitle: st.customTitle,
    subtitle: st.subtitle,
    mode: st.mode,
    blocks: structuredClone(st.blocks),
    selected: st.selected,
    simpleKind: st.simpleKind,
    simpleIncludeText: st.simpleIncludeText,
    simpleTableIncludeText: st.simpleTableIncludeText,
    simpleTableCount: st.simpleTableCount,
    simpleDrafts: structuredClone(st.simpleDrafts),
    advancedSnapshot: st.advancedSnapshot ? structuredClone(st.advancedSnapshot) : null,
    simpleOverride: st.simpleOverride,
  };
}

function restoreAddDraft(st, saved) {
  if (saved.mode === 'simple' || saved.mode === 'advanced') st.mode = saved.mode;
  if (Array.isArray(saved.blocks)) st.blocks = structuredClone(saved.blocks);
  if (saved.simpleDrafts) st.simpleDrafts = structuredClone(saved.simpleDrafts);
  if (typeof saved.simpleKind === 'string') st.simpleKind = saved.simpleKind;
  st.simpleIncludeText = Boolean(saved.simpleIncludeText);
  if (typeof saved.simpleTableIncludeText === 'boolean') st.simpleTableIncludeText = saved.simpleTableIncludeText;
  if (Number.isInteger(saved.simpleTableCount)) st.simpleTableCount = Math.max(1, Math.min(3, saved.simpleTableCount));
  st.advancedSnapshot = saved.advancedSnapshot ? structuredClone(saved.advancedSnapshot) : null;
  st.simpleOverride = Boolean(saved.simpleOverride);
  if (typeof saved.subtitle === 'string') st.subtitle = saved.subtitle;
  const savedIdx = Number.isInteger(saved.selected) ? saved.selected : 0;
  st.selected = st.blocks.length ? Math.max(0, Math.min(savedIdx, st.blocks.length - 1)) : -1;
}

function updateBlock(st, ctx, index, patch, fullRender = true) {
  const cur = st.blocks[index];
  let merged;
  if (cur.type === 'table') {
    merged = resizeTableBlock(cur, patch);
  } else if (cur.type === 'image') {
    merged = defaultImageBlock({ ...cur, ...patch, id: cur.id });
  } else {
    merged = { ...cur, ...patch };
  }
  const simpleHandled = tryUpdateSimpleTableBlock(st, index, merged, fullRender, ctx);
  if (simpleHandled !== null) return simpleHandled;

  const next = st.blocks.map((b, i) => (i === index ? merged : b));
  if (!ctx.canFit(next)) return false;
  st.blocks = next;
  syncSimpleDraftFromBlock(st, index, merged);
  if (fullRender) renderCompose(st, ctx);
  return true;
}

function moveBlock(st, ctx, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= st.blocks.length) return;
  const next = [...st.blocks];
  [next[index], next[target]] = [next[target], next[index]];
  st.blocks = next;
  st.selected = target;
  renderCompose(st, ctx);
}

function removeBlock(st, ctx, index) {
  st.blocks = st.blocks.filter((_, i) => i !== index);
  st.selected = st.blocks.length ? Math.min(st.selected, st.blocks.length - 1) : -1;
  renderCompose(st, ctx);
}

function addBlock(st, ctx, block) {
  if (!block) return;
  const next = [...st.blocks, block];
  if (!ctx.canFit(next)) return;
  st.blocks = next;
  st.selected = next.length - 1;
  renderCompose(st, ctx);
}

function resetAdvancedBlocks(st, ctx) {
  st.blocks = [];
  st.selected = -1;
  st.simpleOverride = false;
  st.advancedSnapshot = null;
  renderCompose(st, ctx);
}

function renderControlsPane(st, ctx) {
  if (st.mode === 'simple') {
    renderSimpleControls(st, ctx);
    return;
  }
  const clearBtn = $(
    'button',
    {
      id: 'lbAdvClear',
      type: 'button',
      class: 'lb-simple-clear',
      title: 'Clear all blocks',
      onclick: () => resetAdvancedBlocks(st, ctx),
    },
    miniIcon('reset'),
    $('span', {}, 'Reset'),
  );
  if (!st.blocks.length) clearBtn.disabled = true;
  const bar = $('div', { class: 'lb-adv-bar' }, $('span', { class: 'lb-adv-bar-label' }, 'Blocks'), clearBtn);
  const body = st.blocks.length
    ? $('div', { class: 'lb-block-list' }, ...st.blocks.map((b, i) => renderBlockCard(ctx, b, i)))
    : $('p', { class: 'lb-empty-blocks' }, 'No blocks yet. Add a Text, Images, or Table block above.');
  st.controlsEl.replaceChildren(bar, renderAddButtons(ctx), body);
}

function submitBlockReason(st) {
  if (!st.blocks.length) return 'Add at least one block first';
  if (st.titleMode === 'custom' && !st.customTitle.trim()) return 'Enter a custom page title';
  return null;
}

function syncOkButton(st) {
  const btn = st.okBtn;
  if (!btn) return;
  const reason = submitBlockReason(st);
  btn.disabled = Boolean(reason);
  btn.title = reason || '';
}

async function ensureTableLabelsFont(st, out) {
  const tables = out.blocks.filter((b) => b.type === 'table');
  if (!tables.length) return;
  st.font ||= await liveFont().catch(() => null);
  if (st.closed || !st.font) return;
  const allLabels = tables.flatMap((t) => [...t.headers, ...t.labels.flat()]).join('');
  await new Promise((done) => {
    if (!st.font.ensureFor(allLabels, done)) done();
  });
}

async function submitComposer(st) {
  if (st.submitting || st.closed || submitBlockReason(st)) return;
  st.submitting = true;
  try {
    const out = normalizeSpec({
      exercise: resolvedTitle(st),
      subtitle: st.subtitle,
      blocks: structuredClone(st.blocks),
    });
    await ensureTableLabelsFont(st, out);
    if (st.closed) return;
    if (st.checkLoss) {
      const msg = st.checkLoss(out);
      const confirmLabel = st.isEdit ? 'Save changes' : 'Add page';
      if (msg && !(await askConfirm('Some content on this page will be removed', msg, confirmLabel, true))) return;
      if (st.closed) return;
    }
    st.close(out);
  } finally {
    st.submitting = false;
  }
}

function composeOkLabel(hasTable, isEdit) {
  if (hasTable) return 'Continue';
  return isEdit ? 'Save changes' : 'Add page';
}

function renderCompose(st, ctx, focusSel = null) {
  const prevEl = st.dlg?.contains(document.activeElement) ? document.activeElement : null;
  const prevFocusId = prevEl?.id || '';
  st.checking = false;
  st.titleEl.textContent = st.isEdit ? `Edit page ${st.pageNumber}` : 'Add page';
  st.modeWrapEl.replaceChildren(renderModeSwitch(st, ctx));
  st.dlg.classList.remove('lb-check-mode');
  st.headEl.hidden = false;
  st.topRowEl.hidden = false;
  st.controlsEl.hidden = false;
  st.actionsEl.hidden = false;
  st.chkHeadEl.hidden = true;
  st.chkBarEl.hidden = true;
  renderControlsPane(st, ctx);
  renderPreviewPane(st, ctx, false);

  const hasTable = st.blocks.some((b) => b.type === 'table');
  const okLabel = composeOkLabel(hasTable, st.isEdit);
  const okBtn = $(
    'button',
    {
      id: 'lbAddOk',
      type: 'button',
      class: 'lb-btn lb-primary',
      onclick: () => {
        if (submitBlockReason(st)) return;
        if (st.blocks.some((b) => b.type === 'table')) renderCheck(st, ctx);
        else void submitComposer(st);
      },
    },
    okLabel,
  );
  st.okBtn = okBtn;
  syncOkButton(st);
  st.actionsEl.replaceChildren($('button', { id: 'lbAddCancel', type: 'button', class: 'lb-btn', onclick: () => st.close(null, { discardDraft: true }) }, 'Cancel'), okBtn);
  st.chkBarEl.replaceChildren();

  const target =
    (focusSel && st.dlg.querySelector(`${focusSel}:not(:disabled)`)) ||
    (prevFocusId && st.dlg.querySelector(`#${CSS.escape(prevFocusId)}:not(:disabled)`)) ||
    (prevEl && !st.dlg.contains(document.activeElement) ? st.dlg : null);
  target?.focus?.({ preventScroll: true });
}

function renderCheck(st, ctx) {
  st.checking = true;
  st.panZoom.reset();
  st.dlg.classList.add('lb-check-mode');
  st.headEl.hidden = true;
  st.topRowEl.hidden = true;
  st.controlsEl.hidden = true;
  st.actionsEl.hidden = true;
  st.chkHeadEl.hidden = false;
  st.chkBarEl.hidden = false;
  renderPreviewPane(st, ctx, true);
  st.chkBarEl.replaceChildren(
    $('button', { id: 'lbAddBack', type: 'button', class: 'lb-btn', onclick: () => renderCompose(st, ctx, '#lbAddOk') }, 'Go back'),
    $(
      'button',
      {
        id: 'lbAddConfirm',
        type: 'button',
        class: 'lb-btn lb-primary',
        onclick: () => void submitComposer(st),
      },
      st.isEdit ? 'Apply changes' : 'Insert page',
    ),
  );
  document.getElementById('lbAddConfirm')?.focus();
}

function applyHeaderInput(st, ctx, input, key) {
  const prev = st[key];
  const prevLay = layoutPage(ctx.layoutSpec(), st.pageSize);
  st[key] = input.value;
  const nextLay = layoutPage(ctx.layoutSpec(), st.pageSize);
  const grew = nextLay.heading.lines > prevLay.heading.lines || nextLay.heading.subLines > prevLay.heading.subLines;
  if (grew && st.blocks.length > 0 && !nextLay.fits) {
    st[key] = prev;
    input.value = prev;
    return;
  }
  renderControlsPane(st, ctx);
  renderPreviewPane(st, ctx, false);
  syncOkButton(st);
}

function buildHeaderRow(st, ctx, initialTitle, savedDraft = null) {
  const wantCustom = savedDraft?.titleMode === 'custom';
  const select = exerciseSelect(wantCustom ? CUSTOM_TITLE : initialTitle, { allowCustom: true });
  select.id = 'lbAddExercise';
  select.setAttribute('aria-label', 'Page title');
  st.selectEl = select;
  st.titleMode = wantCustom || select.value === CUSTOM_TITLE ? 'custom' : 'premade';
  if (st.titleMode === 'custom') {
    select.value = CUSTOM_TITLE;
    st.customTitle = wantCustom ? savedDraft.customTitle || '' : initialTitle;
  } else {
    st.customTitle = '';
    st.exercise = select.value;
  }

  const customInput = $('input', {
    id: 'lbAddTitleCustom',
    type: 'text',
    class: 'lb-text-input',
    maxlength: String(TITLE_MAX),
    autocomplete: 'off',
    value: st.customTitle,
    placeholder: 'Enter custom page title',
    'aria-label': 'Custom page title',
  });
  customInput.hidden = st.titleMode !== 'custom';
  customInput.addEventListener('input', () => applyHeaderInput(st, ctx, customInput, 'customTitle'));

  select.addEventListener('change', () => {
    st.titleMode = select.value === CUSTOM_TITLE ? 'custom' : 'premade';
    if (st.titleMode === 'premade') st.exercise = select.value;
    customInput.hidden = st.titleMode !== 'custom';
    renderControlsPane(st, ctx);
    renderPreviewPane(st, ctx, false);
    syncOkButton(st);
    if (st.titleMode === 'custom') customInput.focus();
  });

  const subInput = $('input', {
    id: 'lbAddSubtitle',
    type: 'text',
    class: 'lb-text-input',
    maxlength: String(SUBTITLE_MAX),
    autocomplete: 'off',
    value: st.subtitle,
    placeholder: 'Optional subtitle',
    'aria-label': 'Page subtitle',
  });
  subInput.addEventListener('input', () => applyHeaderInput(st, ctx, subInput, 'subtitle'));

  return $(
    'div',
    { class: 'lb-add-meta' },
    $('div', { class: 'lb-field lb-add-title' }, $('label', { for: 'lbAddExercise' }, 'Page title'), select, customInput),
    $('label', { class: 'lb-field lb-add-subtitle' }, $('span', {}, 'Subtitle (optional)'), subInput),
  );
}

function createComposerContext(st) {
  const ctx = {
    pageSize: st.pageSize,
    controlsEl: st.controlsEl,
    getPreviewEl: () => st.previewEl,
    getBlocks: () => st.blocks,
    getSelected: () => st.selected,
    contentW: () => st.pageSize.width - 2 * MARGIN,
    layoutSpec: (blocks = st.blocks) => ({ exercise: resolvedTitle(st) || 'Custom title…', subtitle: st.subtitle, blocks }),
    canFit: (blocks) => layoutPage(ctx.layoutSpec(blocks), st.pageSize).fits,
    canFitBlockPatch: (index, transform) => ctx.canFit(st.blocks.map((b, i) => (i === index ? transform(b) : b))),
    onUpdateBlock: (index, patch, fullRender = true) => updateBlock(st, ctx, index, patch, fullRender),
    onReplaceBlock: (index, nextBlock) => {
      st.blocks = st.blocks.map((b, i) => (i === index ? nextBlock : b));
      syncSimpleDraftFromBlock(st, index, nextBlock);
    },
    onMoveBlock: (index, delta) => moveBlock(st, ctx, index, delta),
    onRemoveBlock: (index) => removeBlock(st, ctx, index),
    onAddBlock: (block) => addBlock(st, ctx, block),
    onSelectBlock: (index) => {
      st.selected = index;
      renderCompose(st, ctx);
    },
    onPreviewSelect: (blockIndex) => {
      if (st.selected === blockIndex) return;
      st.selected = blockIndex;
      renderControlsPane(st, ctx);
      markPreviewSelection(st);
    },
    onPreviewImageGrid: (index, cols, rows) => previewImageGrid(st, ctx, index, cols, rows),
    onRenderPreview: () => renderPreviewPane(st, ctx, false),
    onRenderCompose: (focusSel = null) => renderCompose(st, ctx, focusSel),
  };
  return ctx;
}

// Opens the flexible Add/Edit page composer modal.
// Accepts { preselect, initial, pageNumber, checkLoss, pageSize }.
export function askAddPage({ preselect, initial = null, pageNumber = null, checkLoss = null, pageSize: size = null } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const isEdit = Boolean(initial);
    const resolvedSize = pageSize(size?.width, size?.height);
    const initSpec = initial ? normalizeSpec({ ...initial, exercise: initial.exercise || preselect }) : null;
    const draftKey = isEdit ? null : addDraftKey();
    const savedDraft = draftKey !== null ? (addDrafts.get(draftKey) ?? null) : null;
    const initialTitle = savedDraft?.exercise || initSpec?.exercise || preselect || GENERAL;

    const openInSimple = !isEdit || isSimpleCompatible(initSpec.blocks);
    const st = {
      exercise: initialTitle,
      titleMode: 'premade',
      customTitle: '',
      subtitle: (savedDraft?.subtitle ?? initSpec?.subtitle) || '',
      blocks: initSpec ? structuredClone(initSpec.blocks) : [],
      selected: initSpec ? 0 : -1,
      mode: openInSimple ? 'simple' : 'advanced',
      simpleOverride: false,
      advancedSnapshot: null,
      simpleKind: 'text',
      simpleIncludeText: false,
      simpleTableIncludeText: true,
      simpleTableCount: 1,
      simpleDrafts: null,
      isEdit,
      pageNumber,
      checkLoss,
      checking: false,
      closed: false,
      submitting: false,
      font: null,
      pageSize: resolvedSize,
      panZoom: null,
      close: null,
      dlg: null,
      okBtn: null,
      titleEl: $('h2', {}, isEdit ? `Edit page ${pageNumber}` : 'Add page'),
      headEl: null,
      modeWrapEl: $('div', { class: 'lb-add-mode-wrap' }),
      topRowEl: null,
      controlsEl: $('div', { class: 'lb-add-controls' }),
      pvPanEl: $('div', { class: 'lb-add-preview-pan' }),
      previewStageEl: $('div', { class: 'lb-add-preview-stage' }),
      capEl: $('div', { class: 'lb-add-cap' }),
      chkHeadEl: $(
        'div',
        { class: 'lb-chkhd', hidden: '' },
        $('h2', {}, isEdit ? `Check page ${pageNumber} before applying` : 'Check the new page before inserting'),
        $('p', {}, 'This is how the page will look. Fixed headings and labels stay as printed text; empty boxes stay fillable for the student.'),
      ),
      chkBarEl: $('div', { class: 'lb-chkbar', hidden: '' }),
      previewEl: null,
      actionsEl: $('div', { class: 'lb-modal-actions' }),
    };

    const ctx = createComposerContext(st);
    st.headEl = $('div', { class: 'lb-add-head' }, st.titleEl, st.modeWrapEl);
    st.topRowEl = buildHeaderRow(st, ctx, initialTitle, savedDraft);
    st.simpleDrafts = freshSimpleDrafts(ctx);
    if (savedDraft) restoreAddDraft(st, savedDraft);
    if (isEdit && openInSimple) {
      seedSimpleFromBlocks(st, initSpec.blocks, ctx);
    }
    if (st.mode === 'simple') syncSimpleBlocks(st, ctx);

    st.previewStageEl.append(st.pvPanEl);
    st.panZoom = createPanZoom({ stageEl: st.previewStageEl, contentEl: st.pvPanEl });
    const zoomBar = st.panZoom.buildZoomBar();
    st.previewEl = $('div', { class: 'lb-add-preview-wrap' }, zoomBar, st.chkHeadEl, st.previewStageEl, st.capEl, st.chkBarEl);
    const body = $('div', { class: 'lb-add-body' }, st.controlsEl, st.previewEl);
    const scroll = $('div', { class: 'lb-add-scroll' }, st.headEl, st.topRowEl, body);
    st.dlg = $('div', { class: 'lb-modal lb-add-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': isEdit ? 'Edit page' : 'Add page', tabindex: '-1' }, scroll, st.actionsEl);

    // Backdrop dismiss only when the press started on the backdrop itself, so a
    // pointer drag starting inside the modal (e.g. an image height slider)
    // and ending on the backdrop does not discard the composer into a draft.
    let backdropDown = false;
    const overlay = $(
      'div',
      {
        class: 'lb-modal-backdrop',
        onpointerdown: (e) => {
          backdropDown = e.target === overlay;
        },
        onclick: (e) => {
          if (e.target === overlay && backdropDown) st.close(null);
          backdropDown = false;
        },
      },
      st.dlg,
    );

    const onKey = (e) => {
      if ([...document.querySelectorAll('.lb-modal-backdrop')].at(-1) !== overlay) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (st.checking) renderCompose(st, ctx, '#lbAddOk');
        else st.close(null);
      } else {
        trapFocus(st.dlg, e);
      }
    };
    document.addEventListener('keydown', onKey, true);

    st.close = (val, { discardDraft = false } = {}) => {
      if (st.closed) return;
      st.closed = true;
      if (!isEdit && draftKey !== null) {
        if (discardDraft || val?.blocks?.length) addDrafts.delete(draftKey);
        else if (!val) addDrafts.set(draftKey, snapshotAddDraft(st));
      }
      st.panZoom?.destroy?.();
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      prev?.focus?.();
      resolve(val);
    };

    liveFont()
      .then((m) => {
        st.font = m;
      })
      .catch(() => {
        /* fallback: preview still renders without live font metrics */
      });

    renderCompose(st, ctx);
    document.body.append(overlay);
    st.selectEl.focus();
  });
}
