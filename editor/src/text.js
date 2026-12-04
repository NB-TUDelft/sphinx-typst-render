// SPDX-License-Identifier: AGPL-3.0-or-later
// Text in form fields and added pages: font fallback chains, line wrapping,
// fitting rules and multi-run drawing shared by export, pages and live hints.
import { beginText, endText, popGraphicsState, pushGraphicsState, rgb, StandardFonts, setFillingColor, setFontAndSize, setTextMatrix, showText } from 'pdf-lib';
import { assetUrl } from './viewer.js';

// Fonts are fetched lazily and cached by path. Regular and Bold start with
// Liberation Sans (Latin, Greek, math, Cyrillic) and fall back to Noto Sans
// only when text uses characters Liberation Sans lacks and Noto Sans has
// (subscripts, more Latin, Greek and Cyrillic; no CJK). Anything else is drawn
// as a stand-in without fetching Noto. Table headers start
// with TimesRomanBold (WinAnsi) before falling back the same way.
const FONT_ASSETS = {
  'lib-reg': 'pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  'lib-bold': 'pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  'noto-reg': 'fonts/NotoSans-Regular.ttf',
  'noto-bold': 'fonts/NotoSans-Bold.ttf',
};
const CHAIN_TIERS = {
  regular: ['lib-reg', 'noto-reg'],
  bold: ['lib-bold', 'noto-bold'],
  serifBold: ['times-bold', 'lib-bold', 'noto-bold'],
};

const fontCache = new Map();
function loadFontAsset(relPath) {
  if (!fontCache.has(relPath)) {
    const p = fetch(assetUrl(relPath))
      .then((r) => {
        if (!r.ok) throw new Error(`could not load font ${relPath}`);
        return r.arrayBuffer();
      })
      .catch((err) => {
        fontCache.delete(relPath);
        throw err;
      });
    fontCache.set(relPath, p);
  }
  return fontCache.get(relPath);
}
// Whether Noto Sans has a character. The build fills in its ranges; without
// them (a plain module import, as in the layout tests) assume it does.
const NOTO_RANGES = typeof __NOTO_RANGES__ === 'undefined' ? null : __NOTO_RANGES__;
export function notoHas(cp) {
  if (!NOTO_RANGES) return true;
  let lo = 0;
  let hi = NOTO_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [first, last] = NOTO_RANGES[mid];
    if (cp < first) hi = mid - 1;
    else if (cp > last) lo = mid + 1;
    else return true;
  }
  return false;
}
const isNoto = (id) => id.startsWith('noto-');

export const loadFieldFont = () => loadFontAsset(FONT_ASSETS['lib-reg']);
export const loadNotoRegular = () => loadFontAsset(FONT_ASSETS['noto-reg']);

// fontkit embeds TrueType/OpenType fonts. Nothing else needs it, so the build
// splits it into a chunk of its own that loads on first use.
const loadFontkit = () => import('@pdf-lib/fontkit').then((m) => m.default);

const standIn = (c) => (/[‐-―]/.test(c) ? '-' : '?');

function collectCodePoints(text) {
  const seen = new Set();
  for (const ch of String(text || '')) {
    if (ch !== '\n' && ch !== '\r') seen.add(ch.codePointAt(0));
  }
  return [...seen];
}

// Per-PDFDocument resolver so each embedded font is subsetted once per PDF and
// fallback tiers are fetched and embedded only when needed.
export function createFontResolver(pl) {
  const embedded = new Map();
  let fontkitReady = null;

  async function embedTier(id) {
    if (!embedded.has(id)) {
      const p = (async () => {
        let font;
        if (id === 'times-bold') {
          font = await pl.embedFont(StandardFonts.TimesRomanBold);
        } else {
          fontkitReady ||= loadFontkit().then((fk) => pl.registerFontkit(fk));
          await fontkitReady;
          const bytes = await loadFontAsset(FONT_ASSETS[id]);
          font = await pl.embedFont(bytes, { subset: true });
        }
        return { id, font, charset: new Set(font.getCharacterSet()) };
      })();
      embedded.set(id, p);
    }
    return embedded.get(id);
  }

  function makeChain(kind) {
    const tiers = CHAIN_TIERS[kind];
    const loaded = []; // resolved { id, font, charset } in tier order

    async function ensureTier(index, codePoints) {
      const entry = await embedTier(tiers[index]);
      loaded[index] = entry;
      if (index + 1 >= tiers.length) return;
      // Noto is ~630 KB: fetched only for characters it can actually draw.
      const missing = codePoints.filter((cp) => !entry.charset.has(cp) && (!isNoto(tiers[index + 1]) || notoHas(cp)));
      if (missing.length) await ensureTier(index + 1, missing);
    }

    const activeTiers = () => loaded.filter(Boolean);

    function tierFor(ch) {
      const cp = ch.codePointAt(0);
      const list = activeTiers();
      for (const entry of list) {
        if (entry.charset.has(cp)) return { entry, ch };
      }
      const sub = standIn(ch);
      const subCp = sub.codePointAt(0);
      const fallback = list.find((entry) => entry.charset.has(subCp)) || list[0];
      return { entry: fallback, ch: sub };
    }

    function splitRuns(line) {
      const runs = [];
      for (const raw of String(line || '')) {
        const { entry, ch } = tierFor(raw);
        if (!entry) continue;
        const prev = runs.at(-1);
        if (prev && prev.entry === entry) prev.text += ch;
        else runs.push({ entry, font: entry.font, text: ch });
      }
      return runs;
    }

    return {
      ensureFor: (text) => ensureTier(0, collectCodePoints(text)),
      splitRuns,
      widthOfTextAtSize: (line, size) => splitRuns(line).reduce((sum, run) => sum + run.font.widthOfTextAtSize(run.text, size), 0),
      primaryFont: () => activeTiers()[0]?.font,
      sanitize: (text) => {
        const list = activeTiers();
        return [...String(text || '').replace(/\r\n?/g, '\n')].map((c) => (c === '\n' || list.some((e) => e.charset.has(c.codePointAt(0))) ? c : standIn(c))).join('');
      },
    };
  }

  const chains = new Map();
  return {
    chain: (kind = 'regular') => {
      if (!chains.has(kind)) chains.set(kind, makeChain(kind));
      return chains.get(kind);
    },
  };
}

const pageRunFontKeys = new WeakMap();
export function runFontKey(page, font) {
  let byFont = pageRunFontKeys.get(page);
  if (!byFont) {
    byFont = new Map();
    pageRunFontKeys.set(page, byFont);
  }
  if (!byFont.has(font)) byFont.set(font, page.node.newFontDictionary(font.name, font.ref));
  return byFont.get(font);
}

export function drawRuns(page, chain, line, { x, y, size, color }) {
  const runs = chain.splitRuns(line).filter((r) => r.text);
  if (!runs.length) return;
  if (runs.length === 1) {
    page.drawText(runs[0].text, { x, y, size, font: runs[0].font, ...(color ? { color } : {}) });
    return;
  }
  const c = color || rgb(0, 0, 0);
  page.pushOperators(
    pushGraphicsState(),
    setFillingColor(c),
    beginText(),
    setTextMatrix(1, 0, 0, 1, x, y),
    ...runs.flatMap((run) => [setFontAndSize(runFontKey(page, run.font), size), showText(run.font.encodeText(run.text))]),
    endText(),
    popGraphicsState(),
  );
}

// Lines as a textarea shows them: every space counts (leading and repeated
// spaces too), a space at the end of a full line hangs there, and an empty
// paragraph is an empty line.
export function wrapLines(text, font, size, width) {
  const out = [];
  for (const para of text.split('\n')) wrapParagraph(para, font, size, width, out);
  return out;
}
function wrapParagraph(para, font, size, width, out) {
  let line = null; // null: nothing on this line yet
  for (const word of para.split(' ')) {
    const tryLine = line === null ? word : `${line} ${word}`;
    if (font.widthOfTextAtSize(tryLine, size) <= width) {
      line = tryLine;
      continue;
    }
    if (word === '') continue; // extra space at a line end
    if (line) out.push(line);
    line = breakWord(word, font, size, width, out);
  }
  out.push(line ?? '');
}
// A word that starts a line, cut where it is wider than the box: the full
// pieces go to `out`, and the last one, which starts the line, is returned.
function breakWord(word, font, size, width, out) {
  let piece = '';
  for (const ch of word) {
    if (font.widthOfTextAtSize(piece + ch, size) > width && piece) {
      out.push(piece);
      piece = '';
    }
    piece += ch;
  }
  return piece;
}

// Text fitting, shared by the export and the live hints. Boxes never grow:
// text is drawn at the box's own size, and only shrinks when the student
// picks that, never below MIN_PT.
export const MIN_PT = 6,
  PAD = 2,
  LEAD = 1.2;
export const boxOf = (rect) => {
  const x1 = Math.min(rect[0], rect[2]),
    x2 = Math.max(rect[0], rect[2]);
  const y1 = Math.min(rect[1], rect[3]),
    y2 = Math.max(rect[1], rect[3]);
  return { x1, x2, y1, y2, w: x2 - x1, h: y2 - y1 };
};
// The `count` numbers in front of the operator `op` in a DA string such as
// "/Helv 12 Tf 0 0.5 0 rg", or null. Split on whitespace rather than matched
// with a regular expression, which (`[\d.]+\s+`) backtracks on long digit runs.
const operands = (da, op, count) => {
  const tokens = (da || '').trim().split(/\s+/);
  const at = tokens.indexOf(op);
  if (at < count) return null;
  const numbers = tokens.slice(at - count, at).map(Number);
  return numbers.every(Number.isFinite) ? numbers : null;
};
export const daSize = (da) => operands(da, 'Tf', 1)?.[0] || 0;
export const startSize = (ff, sizeDA, h) => sizeDA || (ff & 4096 ? 10 : Math.min(12, (h - 2) / 1.2));
export const fitsAt = (font, text, multi, w, h, size, extraLines = 0, maxLines = 0) => {
  if (!multi) return font.widthOfTextAtSize(text.replaceAll('\n', ' '), size) <= w - 2 * PAD;
  const lines = wrapLines(text, font, size, w - 2 * PAD).length;
  if (maxLines > 0 && lines > maxLines) return false;
  return (lines + extraLines) * size * LEAD <= h - 2 * PAD;
};
// Largest size from `start` down to MIN_PT (1 pt integer steps) at which the text fits; null if none.
export function fitSize(font, text, multi, w, h, start, extraLines = 0, maxLines = 0) {
  if (fitsAt(font, text, multi, w, h, start, extraLines, maxLines)) return start;
  for (let s = Math.floor(start) - (Math.floor(start) === start ? 1 : 0); s >= MIN_PT; s -= 1) {
    if (fitsAt(font, text, multi, w, h, s, extraLines, maxLines)) return s;
  }
  return null;
}
// Where a too-long answer is cut: after the last ".", "!", "?" or line break whose text
// still fits (leaving `extraLines` free for the reference); else the last space; else 0.
// A longer start never fits better than a shorter one, so a binary search
// finds the last cut that fits: a handful of tries instead of one per word,
// which kept long answers from freezing the page on every keystroke and zoom.
export function splitPoint(font, text, w, h, size, extraLines) {
  const ok = (n) => fitsAt(font, text.slice(0, n).trimEnd(), true, w, h, size, extraLines);
  const lastOk = (cuts) => {
    let lo = 0,
      hi = cuts.length - 1,
      best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ok(cuts[mid])) {
        best = cuts[mid];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return best;
  };
  return lastOk([...text.matchAll(/[.!?](?=\s|$)|\n/g)].map((m) => m.index + 1)) || lastOk([...text.matchAll(/\s+/g)].map((m) => m.index));
}

// A field's value painted into its box: `field` holds its rect, value, DA
// string, flags (ff) and alignment (q), as the export reads them.
export function drawFieldText(page, chain, { rect, value, da, ff, q }, opts = {}) {
  const { x1, x2, y1, y2, w, h } = boxOf(rect);
  const text = chain.sanitize(value);
  let color = rgb(0, 0, 0);
  const fill = operands(da, 'rg', 3),
    grey = operands(da, 'g', 1);
  if (fill) color = rgb(...fill);
  else if (grey) color = rgb(grey[0], grey[0], grey[0]);
  const xFor = (line, size) => {
    const tw = chain.widthOfTextAtSize(line, size);
    if (q === 1) return x1 + (w - tw) / 2; // centred
    if (q === 2) return x2 - PAD - tw; // right-aligned
    return x1 + PAD;
  };
  const start = startSize(ff, daSize(da), h);
  const red = rgb(0.75, 0, 0);
  if (ff & 4096) {
    // multi-line
    const size = opts.size || fitSize(chain, text, true, w, h, start, opts.ref ? 1 : 0) || MIN_PT;
    const lines = text ? wrapLines(text, chain, size, w - 2 * PAD) : [];
    const yAt = (i) => y2 - PAD - size * (0.9 + LEAD * i);
    lines.forEach((line, i) => {
      if (line && yAt(i) >= y1) drawRuns(page, chain, line, { x: xFor(line, size), y: yAt(i), size, color });
    });
    if (opts.ref) {
      const rs = Math.min(9, size);
      drawRuns(page, chain, opts.ref, { x: x1 + PAD, y: Math.max(y1 + PAD, yAt(lines.length) + (size - rs) * 0.9), size: rs, color: red });
    }
  } else {
    const line = text.replaceAll('\n', ' ');
    const size = opts.size || fitSize(chain, line, false, w, h, start) || MIN_PT;
    drawRuns(page, chain, line, { x: xFor(line, size), y: y1 + h / 2 - size * 0.35, size, color });
  }
}
