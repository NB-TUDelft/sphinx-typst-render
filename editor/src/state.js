// SPDX-License-Identifier: AGPL-3.0-or-later
// State shared by every part of the editor, and the pdf.js viewer it runs in.
import { viewer } from './viewer.js';

export const GENERAL = 'General / other';
export const AUTOSAVE_MS = 3000;
export const KEY = {
  id: 'LogbookId',
  slots: 'LogbookSlots',
  images: 'LogbookImages',
  added: 'LogbookAdded',
  kind: 'LogbookPageKind',
  exercise: 'LogbookExercise',
  pageId: 'LogbookPageId',
  layout: 'LogbookPageLayout',
};

export const app = () => viewer;
export const state = {
  id: null,
  filename: null,
  reopening: false,
  busy: false,
  wiped: false,
  onAnalysed: null,
  onIdle: null,
  onTransformStart: null,
  saveKey: null, // autosave key, see saveKeyOf() in storage.js
  slots: [], // [{name, ordinal, rect:[x1,y1,x2,y2], exercise}]
  pageInfo: [], // per page: {added, kind, exercise, id, layout}
  exercises: [], // [{title, page}] from bookmarks
  images: {}, // metadata log, mirrors Info /LogbookImages
  lastHash: null,
  opCount: 0,
  doc: null, // the pdfDocument that state.id belongs to
  ready: false, // saved work restored, or nothing to restore: the document is the student's
  restorePending: false, // saved work still loading (or failed to): do not overwrite it
  otherTab: false, // same logbook open in another tab: autosave off here
};

// The toolbar's elements, filled in by buildBar() in toolbar.js.
export const ui = {};
