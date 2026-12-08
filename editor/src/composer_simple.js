// SPDX-License-Identifier: AGPL-3.0-or-later
// Declarative Simple-mode preset registry (Text, Image(s), Table) and
// non-destructive Simple <-> Advanced stash/restore state machine.
// Composes shared UI primitives from composer_controls.js.

import { miniIcon, renderCheckRow, renderImageGridPicker, renderLabelInput, renderTableControls, resizeTableBlock } from './composer_controls.js';
import { askConfirm } from './dialogs.js';
import { cleanHeightFrac, defaultImageBlock, defaultTableBlock, defaultTextBlock, maxTableCols, nextBlockId } from './layout.js';
import { $ } from './util.js';

function makeDefaultSimpleTable(ctx, existingTables = [], usedBlocks = existingTables) {
  const id = nextBlockId(usedBlocks);
  const cols = Math.min(3, maxTableCols(ctx.contentW()));
  for (let rows = 4; rows >= 1; rows--) {
    const cand = defaultTableBlock({ id, cols, rows, numbered: false });
    if (ctx.canFit([...existingTables, cand])) return cand;
  }
  return defaultTableBlock({ id, cols, rows: 1, numbered: false });
}

function setSimpleTableCount(st, ctx, count) {
  const nextCount = Math.max(1, Math.min(3, count));
  const tables = [...st.simpleDrafts.tables];
  while (tables.length < nextCount) {
    tables.push(makeDefaultSimpleTable(ctx, tables, [...tables, st.simpleDrafts.tableNotes]));
  }
  if (!ctx.canFit(tables.slice(0, nextCount))) return;
  st.simpleDrafts.tables = tables;
  st.simpleTableCount = nextCount;
  syncSimpleBlocks(st, ctx);
  ctx.onRenderCompose();
}

function canFitSimpleTableCount(st, ctx, count) {
  if (count <= st.simpleTableCount) return true;
  const tables = [...st.simpleDrafts.tables];
  while (tables.length < count) {
    tables.push(makeDefaultSimpleTable(ctx, tables, [...tables, st.simpleDrafts.tableNotes]));
  }
  return ctx.canFit(tables.slice(0, count));
}

export const SIMPLE_PRESETS = [
  {
    id: 'text',
    cardId: 'lbSimpleCardText',
    label: 'Text',
    icon: 'text',
    panelTitle: 'Text page',
    matches: (blocks) => blocks.length === 1 && blocks[0].type === 'text' && blocks[0].size === 'md',
    build: (st) => [st.simpleDrafts.text],
    reset: (st) => {
      st.simpleDrafts.text = defaultTextBlock({ id: st.simpleDrafts.text.id, label: '', size: 'md' });
    },
    renderControls: (st, ctx) => $('div', { class: 'lb-simple-fields' }, renderLabelInput(ctx, st.simpleDrafts.text, 0, 'e.g. Observations, Calculations')),
  },
  {
    id: 'image',
    cardId: 'lbSimpleCardImage',
    label: 'Image(s)',
    icon: 'image',
    panelTitle: 'Image page',
    matches: (blocks) => {
      if (blocks.length === 1) return blocks[0].type === 'image' && cleanHeightFrac(blocks[0].heightFrac) === null;
      if (blocks.length === 2) {
        const [a, b] = blocks;
        return a.type === 'image' && cleanHeightFrac(a.heightFrac) === null && b.type === 'text' && b.size === 'sm';
      }
      return false;
    },
    build: (st) => (st.simpleIncludeText ? [st.simpleDrafts.image, st.simpleDrafts.imageNotes] : [st.simpleDrafts.image]),
    reset: (st) => {
      st.simpleDrafts.image = defaultImageBlock({ id: st.simpleDrafts.image.id, label: '', cols: 1, rows: 1 });
      st.simpleIncludeText = false;
      st.simpleDrafts.imageNotes = defaultTextBlock({ id: st.simpleDrafts.imageNotes.id, label: 'Notes', size: 'sm' });
    },
    renderControls: (st, ctx) => {
      const block = st.simpleDrafts.image;
      const canAddNotes = st.simpleIncludeText || ctx.canFit([st.simpleDrafts.image, st.simpleDrafts.imageNotes]);
      const notesRow = renderCheckRow({
        id: 'lbSimpleIncludeText',
        title: 'Include text box',
        checked: st.simpleIncludeText,
        enabled: canAddNotes,
        disabledTitle: 'No room for a text box on this page.',
        onChange: (checked) => {
          st.simpleIncludeText = checked;
          syncSimpleBlocks(st, ctx);
          ctx.onRenderCompose();
        },
      });
      const notesLabel = st.simpleIncludeText ? renderLabelInput(ctx, st.simpleDrafts.imageNotes, 1, 'e.g. Notes', 'lbSimpleImageNotesLabel', 'Text box title (optional)') : null;
      return $(
        'div',
        { class: 'lb-simple-fields' },
        renderImageGridPicker(ctx, block, 0, { ariaLabel: 'Images on this page' }),
        renderLabelInput(ctx, block, 0, 'e.g. Setup photos'),
        notesRow,
        notesLabel,
      );
    },
  },
  {
    id: 'table',
    cardId: 'lbSimpleCardTable',
    label: 'Table',
    icon: 'table',
    panelTitle: 'Table page',
    // 1-3 unnumbered tables, optionally followed by a medium text box.
    matches: (blocks) => {
      const lastIsMdText = blocks.at(-1)?.type === 'text' && blocks.at(-1).size === 'md';
      const tbls = lastIsMdText ? blocks.slice(0, -1) : blocks;
      return tbls.length >= 1 && tbls.length <= 3 && tbls.every((b) => b.type === 'table' && !b.numbered);
    },
    build: (st, ctx) => {
      const tables = st.simpleDrafts.tables.slice(0, st.simpleTableCount);
      if (!st.simpleTableIncludeText) return tables;
      const withNotes = [...tables, st.simpleDrafts.tableNotes];
      return ctx.canFit(withNotes) ? withNotes : tables;
    },
    reset: (st, ctx) => {
      const cols = Math.min(3, maxTableCols(ctx.contentW()));
      st.simpleTableCount = 1;
      st.simpleTableIncludeText = true;
      st.simpleDrafts.tables = [defaultTableBlock({ id: '0', cols, rows: 4, numbered: false })];
      st.simpleDrafts.tableNotes = defaultTextBlock({ id: '3', label: '', size: 'md' });
    },
    renderControls: (st, ctx) => {
      const countGroup = $(
        'div',
        { class: 'lb-seg lb-seg-compact', role: 'group', 'aria-label': 'Number of tables' },
        ...[1, 2, 3].map((n) => {
          const fits = canFitSimpleTableCount(st, ctx, n);
          const btn = $(
            'button',
            {
              id: `lbSimpleTableCount_${n}`,
              type: 'button',
              class: `lb-seg-btn${st.simpleTableCount === n ? ' lb-on' : ''}`,
              'aria-pressed': String(st.simpleTableCount === n),
              'aria-label': n === 1 ? '1 table' : `${n} tables`,
              onclick: () => setSimpleTableCount(st, ctx, n),
            },
            String(n),
          );
          if (!fits) {
            btn.disabled = true;
            btn.title = 'Not enough room on this page';
          }
          return btn;
        }),
      );

      const countBar = $('div', { class: 'lb-simple-table-bar' }, $('span', { class: 'lb-simple-table-label' }, 'Tables'), countGroup);

      const sections = [];
      for (let i = 0; i < st.simpleTableCount; i++) {
        const tbl = st.simpleDrafts.tables[i];
        const suffix = i === 0 ? '' : `_${i + 1}`;
        const canFitPatch = (patch) => {
          const candTables = st.simpleDrafts.tables.slice(0, st.simpleTableCount).map((t, ti) => (ti === i ? resizeTableBlock(t, patch) : t));
          return ctx.canFit(candTables);
        };
        const body = renderTableControls(ctx, tbl, i, { showNumbered: false, showHint: false, idSuffix: suffix, canFitPatch });
        if (st.simpleTableCount > 1) {
          sections.push($('div', { class: 'lb-simple-table-sec' }, $('div', { class: 'lb-simple-table-title' }, `Table ${i + 1}`), body));
        } else {
          sections.push(body);
        }
      }

      const activeTables = st.simpleDrafts.tables.slice(0, st.simpleTableCount);
      const canAddTableNotes = ctx.canFit([...activeTables, st.simpleDrafts.tableNotes]);
      const hasTableNotes = st.simpleTableIncludeText && canAddTableNotes;
      const notesFoot = $(
        'div',
        { class: 'lb-simple-table-foot' },
        renderCheckRow({
          id: 'lbSimpleTableIncludeText',
          title: 'Include text box below',
          checked: hasTableNotes,
          enabled: canAddTableNotes,
          disabledTitle: 'No room for a text box below these tables.',
          onChange: (checked) => {
            st.simpleTableIncludeText = checked;
            syncSimpleBlocks(st, ctx);
            ctx.onRenderCompose();
          },
        }),
        $('p', { class: 'lb-sub-hint' }, 'Click any cell on the preview to type a fixed heading or label. Blank cells stay fillable.'),
      );

      return $('div', { class: 'lb-simple-table-wrap' }, countBar, ...sections, notesFoot);
    },
  },
];

const presetById = (id) => SIMPLE_PRESETS.find((p) => p.id === id) || SIMPLE_PRESETS[0];

export function isSimpleCompatible(blocks) {
  if (!Array.isArray(blocks) || !blocks.length) return false;
  return SIMPLE_PRESETS.some((p) => p.matches(blocks));
}

export function freshSimpleDrafts(ctx) {
  const cols = Math.min(3, maxTableCols(ctx.contentW()));
  return {
    text: defaultTextBlock({ id: '0', label: '', size: 'md' }),
    image: defaultImageBlock({ id: '0', label: '', cols: 1, rows: 1 }),
    imageNotes: defaultTextBlock({ id: '1', label: 'Notes', size: 'sm' }),
    tables: [defaultTableBlock({ id: '0', cols, rows: 4, numbered: false })],
    tableNotes: defaultTextBlock({ id: '3', label: '', size: 'md' }),
  };
}

export function seedSimpleFromBlocks(st, blocks, ctx) {
  const drafts = freshSimpleDrafts(ctx);
  const firstText = blocks.find((b) => b.type === 'text');
  const firstImg = blocks.find((b) => b.type === 'image');
  const allTables = blocks.filter((b) => b.type === 'table').slice(0, 3);

  if (firstText) drafts.text = defaultTextBlock({ ...firstText, size: 'md' });
  if (firstImg) {
    drafts.image = defaultImageBlock({ ...firstImg, heightFrac: null });
    if (drafts.imageNotes.id === drafts.image.id) {
      drafts.imageNotes = defaultTextBlock({ ...drafts.imageNotes, id: nextBlockId([drafts.image]) });
    }
  }
  if (allTables.length) {
    // Preserve each table's existing block id so Edit-page field bindings stay intact.
    drafts.tables = allTables.map((t) => ({ ...structuredClone(t), numbered: false }));
  }

  const imgWithNotes = blocks.length === 2 && blocks[0].type === 'image' && blocks[1].type === 'text';
  if (imgWithNotes) drafts.imageNotes = defaultTextBlock({ ...blocks[1], size: 'sm' });

  const trailingTableText = allTables.length > 0 && blocks.at(-1)?.type === 'text';
  if (trailingTableText) {
    // Preserve the trailing text block's id so Edit-page notes are not lost.
    drafts.tableNotes = defaultTextBlock({ ...blocks.at(-1), size: 'md' });
  } else if (allTables.some((t) => t.id === drafts.tableNotes.id)) {
    drafts.tableNotes = defaultTextBlock({ ...drafts.tableNotes, id: nextBlockId(drafts.tables) });
  }

  st.simpleDrafts = drafts;
  st.simpleKind = blocks[0]?.type || 'text';
  st.simpleIncludeText = imgWithNotes;
  st.simpleTableIncludeText = allTables.length > 0 ? trailingTableText : true;
  st.simpleTableCount = Math.max(1, Math.min(3, allTables.length || 1));
}

export function syncSimpleBlocks(st, ctx) {
  if (st.mode !== 'simple') return;
  st.blocks = presetById(st.simpleKind).build(st, ctx);
  st.selected = 0;
}

export function syncSimpleDraftFromBlock(st, index, merged) {
  if (st.mode !== 'simple') return;
  if (st.simpleKind === 'text' && index === 0) st.simpleDrafts.text = merged;
  else if (st.simpleKind === 'image' && index === 0) st.simpleDrafts.image = merged;
  else if (st.simpleKind === 'image' && index === 1) st.simpleDrafts.imageNotes = merged;
  else if (st.simpleKind === 'table' && index < st.simpleTableCount) st.simpleDrafts.tables[index] = merged;
  else if (st.simpleKind === 'table' && index === st.simpleTableCount) st.simpleDrafts.tableNotes = merged;
}

// Handles Simple-mode table updates where growing a table may drop the auto-fill text box.
export function tryUpdateSimpleTableBlock(st, index, merged, fullRender, ctx) {
  if (st.mode !== 'simple' || st.simpleKind !== 'table' || index >= st.simpleTableCount) return null;
  const nextTables = st.simpleDrafts.tables.slice(0, st.simpleTableCount).map((t, i) => (i === index ? merged : t));
  if (!ctx.canFit(nextTables)) return false;
  st.simpleDrafts.tables[index] = merged;
  syncSimpleBlocks(st, ctx);
  if (fullRender) ctx.onRenderCompose();
  return true;
}

export async function switchMode(st, nextMode, ctx) {
  if (nextMode === st.mode) return;
  if (nextMode === 'advanced') {
    if (st.simpleOverride && st.advancedSnapshot) {
      st.blocks = structuredClone(st.advancedSnapshot.blocks);
      st.simpleOverride = false;
      st.advancedSnapshot = null;
    } else {
      st.blocks = structuredClone(st.blocks);
    }
    st.selected = st.blocks.length ? 0 : -1;
    st.mode = 'advanced';
    ctx.onRenderCompose('#lbModeAdvanced');
    return;
  }

  if (!isSimpleCompatible(st.blocks)) {
    const ok = await askConfirm(
      'Switch to Simple mode?',
      'Your current Advanced layout will be kept in the background. You can switch back to Advanced anytime to restore it.',
      'Switch to Simple',
      false,
    );
    if (!ok || st.closed) return;
    st.advancedSnapshot = { blocks: structuredClone(st.blocks) };
    st.simpleOverride = true;
  } else {
    st.advancedSnapshot = null;
    st.simpleOverride = false;
  }
  seedSimpleFromBlocks(st, st.blocks, ctx);
  st.mode = 'simple';
  syncSimpleBlocks(st, ctx);
  ctx.onRenderCompose('#lbModeSimple');
}

export function renderModeSwitch(st, ctx) {
  const mk = (id, mode, label) =>
    $(
      'button',
      {
        id,
        type: 'button',
        class: `lb-mode-btn${st.mode === mode ? ' lb-on' : ''}`,
        'aria-pressed': String(st.mode === mode),
        onclick: () => void switchMode(st, mode, ctx),
      },
      label,
    );
  return $(
    'div',
    {
      class: 'lb-mode-switch',
      role: 'group',
      'aria-label': 'Composer mode',
    },
    mk('lbModeSimple', 'simple', 'Simple'),
    mk('lbModeAdvanced', 'advanced', 'Advanced'),
  );
}

export function renderSimpleControls(st, ctx) {
  const activePreset = presetById(st.simpleKind);
  const cardRow = $(
    'div',
    { class: 'lb-simple-cards', role: 'radiogroup', 'aria-label': 'Page type' },
    ...SIMPLE_PRESETS.map((preset) =>
      $(
        'button',
        {
          id: preset.cardId,
          type: 'button',
          role: 'radio',
          'aria-checked': String(st.simpleKind === preset.id),
          class: `lb-simple-card${st.simpleKind === preset.id ? ' lb-on' : ''}`,
          onclick: () => {
            if (st.simpleKind === preset.id) return;
            st.simpleKind = preset.id;
            syncSimpleBlocks(st, ctx);
            ctx.onRenderCompose();
          },
        },
        miniIcon(preset.icon),
        $('strong', {}, preset.label),
      ),
    ),
  );

  const clearBtn = $(
    'button',
    {
      id: 'lbSimpleClear',
      type: 'button',
      class: 'lb-simple-clear',
      title: 'Reset to default',
      onclick: () => {
        activePreset.reset(st, ctx);
        syncSimpleBlocks(st, ctx);
        ctx.onRenderCompose();
      },
    },
    miniIcon('reset'),
    $('span', {}, 'Reset to default'),
  );

  const panel = $('div', { class: 'lb-simple-panel' }, $('div', { class: 'lb-simple-panel-head' }, $('span', {}, activePreset.panelTitle), clearBtn), activePreset.renderControls(st, ctx));

  const note = st.simpleOverride && st.advancedSnapshot ? $('p', { class: 'lb-simple-stash-note' }, 'Your Advanced layout is saved — switch back to Advanced anytime to restore it.') : null;

  st.controlsEl.replaceChildren(...[cardRow, panel, note].filter(Boolean));
}
