// Phrase-aware caption layout, mixed-script reading timing, and WebVTT/SRT
// sidecar formatting.
//
// Pure and deterministic in Node and browser, with no assumption about what a
// piece depicts. Default text width uses a deterministic mixed-script advance
// heuristic (0.6 * size narrow, 1.0 * size CJK/fullwidth codepoints) so Latin
// and CJK measure identically in Node and browser; callers may pass an explicit
// `measure(str, size)` function or a `core/stroke-font.js` `face`.

'use strict';

const strokeFont = require('./stroke-font.js');

const LATIN_CPS = 15;
const CJK_CPS = 4.5;
const MIN_DURATION = 0.7;

const DEFAULT_SIZE = 16;
const DEFAULT_LEADING = 1.3;
const FIT_ITERATIONS = 40;

// CJK and fullwidth Unicode ranges matching tools/contact-sheet.js recordMarks.
function isWideCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f)
    || (cp >= 0x2e80 && cp <= 0x9fff)
    || (cp >= 0xac00 && cp <= 0xd7a3)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe6f)
    || (cp >= 0xff00 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

// Kinsoku shori: characters that may not open a line (closing/trailing marks,
// small kana) or close a line (opening brackets/quotes and prefix currency).
const NO_LINE_START = new Set([
  ...'、。，．・：；？！゛゜´｀¨ヽヾゝゞ〃仝々〆〇ー—‐’”）〕］｝〉》」』】°′″℃‰％',
  ...'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ',
  ...'.,;:!?)]}',
]);
const NO_LINE_END = new Set([...'‘“（〔［｛〈《「『【([{$¥£€']);

// Prefix titles and labels glued to their following token (case-insensitive).
const TITLES = new Set([
  'dr.', 'mr.', 'mrs.', 'ms.', 'mx.', 'prof.', 'st.', 'sr.', 'sra.', 'srta.',
  'no.', 'fig.', 'eq.', 'ch.', 'vol.', 'vs.', 'rev.', 'gen.', 'col.', 'lt.',
  'sgt.', 'capt.', 'hon.',
]);

// Short articles, determiners and prepositions glued to their following token.
const LEADING_GLUE = new Set([
  'a', 'an', 'the', 'el', 'la', 'los', 'las', 'un', 'una',
  'of', 'in', 'on', 'to', 'at', 'by', 'de',
]);
const MAX_LEADING_CHAIN = 2;

// Case-sensitive 1-letter and symbol units (avoiding false matches like 'a' or 'in').
const UNITS_EXACT = new Set([
  'm', 's', 'g', 'l', 'L', 'h', 'd', 't', 'b', 'B', 'V', 'A', 'W', 'J', 'N', 'K',
  'C', 'F', 'Ω', '%', '°', '°C', '°F', '℃', '℉', '′', '″', '×', 'x', '$', '€', '£', '¥',
]);

// Case-insensitive multi-letter units and compound rate units.
const UNITS_LOWER = new Set([
  'mm', 'cm', 'km', 'nm', 'um', 'µm', 'μm', 'ft', 'yd', 'mi', 'px', 'pt', 'em', 'rem', 'dp', 'vw', 'vh',
  'm²', 'm³', 'km²', 'ml', 'cl', 'dl', 'oz', 'gal', 'mg', 'kg', 'lb', 'lbs', 'ton', 'tons',
  'ns', 'us', 'µs', 'μs', 'ms', 'sec', 'secs', 'min', 'mins', 'hr', 'hrs', 'wk', 'yr', 'yrs',
  'fps', 'cps', 'hz', 'khz', 'mhz', 'ghz', 'bpm', 'rpm', 'mph', 'kph', 'km/h', 'm/s', 'px/s',
  'kb', 'mb', 'gb', 'tb', 'kib', 'mib', 'gib', 'bit/s', 'kbps', 'mbps', 'gbps',
  'db', 'dbfs', 'dbtp', 'lufs', 'mv', 'kv', 'ma', 'mw', 'kw', 'kj', 'pa', 'kpa', 'bar', 'atm',
  'lm', 'lx', 'cd', 'rad', 'deg', 'usd', 'eur', 'gbp', 'jpy', 'mxn', 'cad', 'aud',
]);

const LEADING_PUNCT = /^[("'‘“\[{¡¿]+/;
const TRAILING_PUNCT = /[.,;:!?)"'’”\]}]+$/;
const NUMBER_RE = /^[+\-\u2212]?\d+(?:[.,]\d+)*(?:[–\-]\d+(?:[.,]\d+)*)?$/;

function assertText(text, label = 'text') {
  if (typeof text !== 'string') {
    throw new Error(`captions: ${label} must be a string, got ${text === null ? 'null' : typeof text}`);
  }
}

function assertPositive(value, name) {
  if (!(Number.isFinite(value) && value > 0)) {
    throw new Error(`captions: ${name} must be a finite number above 0, got ${value}`);
  }
}

function assertNonNegative(value, name) {
  if (!(Number.isFinite(value) && value >= 0)) {
    throw new Error(`captions: ${name} must be a finite number >= 0, got ${value}`);
  }
}

function assertOpts(opts) {
  if (opts !== undefined && opts !== null && (typeof opts !== 'object' || Array.isArray(opts))) {
    throw new Error(`captions: opts must be an object, got ${Array.isArray(opts) ? 'array' : typeof opts}`);
  }
  return opts || {};
}

/** Deterministic mixed-script width heuristic matching tools/contact-sheet.js recordMarks. */
function measureDefault(str, size) {
  let units = 0;
  for (const ch of str) units += isWideCodePoint(ch.codePointAt(0)) ? 10 : 6;
  return (units * size) / 10;
}

/** Resolve width measurement from opts: explicit measure fn, stroke-font face, or default heuristic. */
function resolveMeasure(opts) {
  if (opts.measure !== undefined) {
    if (typeof opts.measure !== 'function') {
      throw new Error(`captions: measure must be a function, got ${typeof opts.measure}`);
    }
    const fn = opts.measure;
    return (str, size) => {
      const w = fn(str, size);
      if (!(Number.isFinite(w) && w >= 0)) {
        throw new Error(`captions: measure must return a finite number >= 0, got ${w}`);
      }
      return w;
    };
  }
  if (opts.face !== undefined) {
    // Validate the face name upfront even when the text is empty.
    strokeFont.metrics(opts.face);
    const fontOpts = { face: opts.face, kern: !!opts.kern };
    return (str, size) => strokeFont.width(str, size, fontOpts);
  }
  return measureDefault;
}

/**
 * Reading duration in seconds for `text` using mixed-script reading rates:
 * 15 cps for Latin/narrow characters, 4.5 cps for CJK/wide characters, with a
 * minimum cue floor of 0.7 s for any non-empty text (0 for empty/whitespace).
 */
function readingTime(text, opts) {
  assertText(text);
  const o = assertOpts(opts);
  const latinCps = o.latinCps !== undefined ? o.latinCps : LATIN_CPS;
  const cjkCps = o.cjkCps !== undefined ? o.cjkCps : CJK_CPS;
  const minDuration = o.minDuration !== undefined ? o.minDuration : MIN_DURATION;
  assertPositive(latinCps, 'latinCps');
  assertPositive(cjkCps, 'cjkCps');
  assertNonNegative(minDuration, 'minDuration');

  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized) return 0;

  let latin = 0;
  let cjk = 0;
  for (const ch of normalized) {
    if (isWideCodePoint(ch.codePointAt(0))) cjk++;
    else latin++;
  }
  return Math.max(minDuration, latin / latinCps + cjk / cjkCps);
}

function hasWideChar(word) {
  for (const ch of word) if (isWideCodePoint(ch.codePointAt(0))) return true;
  return false;
}

/**
 * Segment one space-delimited word that contains CJK/wide characters into
 * breakable units respecting kinsoku punctuation rules (no line-start closing
 * or line-end opening punctuation) while keeping Latin runs intact.
 */
function segmentMixedWord(word, leadingJoin) {
  const chars = [...word];
  const atoms = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (isWideCodePoint(ch.codePointAt(0)) || NO_LINE_START.has(ch) || NO_LINE_END.has(ch)) {
      atoms.push(ch);
      i++;
    } else {
      let run = ch;
      i++;
      while (i < chars.length) {
        const next = chars[i];
        if (isWideCodePoint(next.codePointAt(0)) || NO_LINE_START.has(next) || NO_LINE_END.has(next)) break;
        run += next;
        i++;
      }
      atoms.push(run);
    }
  }

  // Merge opening punctuation forward (never ends a line) and closing/small-kana
  // punctuation backward (never starts a line).
  const units = [];
  let pendingPrefix = '';
  for (const atom of atoms) {
    if (atom.length === 1 && NO_LINE_END.has(atom)) {
      pendingPrefix += atom;
    } else if (atom.length === 1 && NO_LINE_START.has(atom)) {
      if (pendingPrefix) {
        if (units.length) units[units.length - 1].text += pendingPrefix + atom;
        else units.push({ text: pendingPrefix + atom, join: leadingJoin });
        pendingPrefix = '';
      } else if (units.length) {
        units[units.length - 1].text += atom;
      } else {
        units.push({ text: atom, join: leadingJoin });
      }
    } else {
      units.push({ text: pendingPrefix + atom, join: units.length === 0 ? leadingJoin : '' });
      pendingPrefix = '';
    }
  }
  if (pendingPrefix) {
    if (units.length) units[units.length - 1].text += pendingPrefix;
    else units.push({ text: pendingPrefix, join: leadingJoin });
  }
  return units;
}

function isNumberToken(token) {
  const stripped = token.replace(LEADING_PUNCT, '');
  return NUMBER_RE.test(stripped);
}

function isUnitToken(token) {
  const stripped = token.replace(TRAILING_PUNCT, '');
  if (!stripped) return false;
  return UNITS_EXACT.has(stripped) || UNITS_LOWER.has(stripped.toLowerCase());
}

function isTitleToken(token) {
  const stripped = token.replace(LEADING_PUNCT, '').toLowerCase();
  return TITLES.has(stripped);
}

function isLeadingGlueToken(token) {
  if (TRAILING_PUNCT.test(token)) return false;
  const stripped = token.replace(LEADING_PUNCT, '').toLowerCase();
  return LEADING_GLUE.has(stripped);
}

/** Tokenize one paragraph into breakable units with optional phrase glue. */
function tokenizeParagraph(paragraph, useGlue) {
  const trimmed = paragraph.replace(/^[ \t\f\v]+|[ \t\f\v]+$/g, '');
  if (!trimmed) return [];
  const rawWords = trimmed.split(/[ \t\f\v]+/);

  const units = [];
  for (let i = 0; i < rawWords.length; i++) {
    const word = rawWords[i];
    const join = i === 0 ? '' : ' ';
    if (hasWideChar(word)) {
      for (const u of segmentMixedWord(word, join)) units.push(u);
    } else {
      units.push({ text: word, join });
    }
  }

  if (!useGlue || units.length < 2) return units;

  // Pass 1: tight pairs — numbers+units and titles/honorifics+following token.
  const tight = [];
  for (let i = 0; i < units.length; i++) {
    let cur = units[i];
    const parts = [units[i]];
    while (i + 1 < units.length && units[i + 1].join === ' ') {
      const next = units[i + 1];
      if ((isNumberToken(cur.text) && isUnitToken(next.text)) || isTitleToken(cur.text)) {
        parts.push(next);
        cur = { text: cur.text + ' ' + next.text, join: cur.join, parts };
        i++;
      } else {
        break;
      }
    }
    tight.push(cur);
  }

  // Pass 2: short articles/determiners/prepositions glued to their following token
  // (capped at MAX_LEADING_CHAIN leading function words so pathological runs stay bounded).
  const glued = [];
  for (let i = 0; i < tight.length; i++) {
    let cur = tight[i];
    const parts = [tight[i]];
    let chain = 0;
    while (
      chain < MAX_LEADING_CHAIN
      && i + 1 < tight.length
      && tight[i + 1].join === ' '
      && isLeadingGlueToken(tight[i].text)
    ) {
      i++;
      parts.push(tight[i]);
      cur = { text: cur.text + ' ' + tight[i].text, join: cur.join, parts };
      chain++;
    }
    glued.push(cur);
  }
  return glued;
}

/**
 * Split any glued unit whose own width exceeds `maxWidth` back into its
 * constituent parts (leading-glue chains first, then tight pairs) so DP wraps
 * within `maxWidth` whenever individual atomic words fit.
 */
function expandOversizedUnits(units, maxWidth, size, measure) {
  const out = [];
  const push = (unit, join) => {
    if (unit.parts && measure(unit.text, size) > maxWidth) {
      for (let k = 0; k < unit.parts.length; k++) {
        push(unit.parts[k], k === 0 ? join : unit.parts[k].join);
      }
    } else {
      out.push(join === unit.join ? unit : { text: unit.text, join });
    }
  };
  for (const u of units) push(u, u.join);
  return out;
}

/** Wrap one tokenized paragraph via O(N^2) DP minimizing (lineCount, squared raggedness). */
function wrapParagraph(rawUnits, maxWidth, size, measure) {
  const units = expandOversizedUnits(rawUnits, maxWidth, size, measure);
  const n = units.length;
  if (n === 0) return { lines: [], lineWidths: [] };

  const bestLines = new Array(n + 1).fill(Infinity);
  const bestCost = new Array(n + 1).fill(Infinity);
  const nextBreak = new Int32Array(n + 1);
  bestLines[n] = 0;
  bestCost[n] = 0;

  for (let i = n - 1; i >= 0; i--) {
    let line = '';
    for (let j = i; j < n; j++) {
      line = j === i ? units[j].text : line + units[j].join + units[j].text;
      const w = measure(line, size);
      if (j > i && w > maxWidth) break;
      const slack = maxWidth - w;
      const candLines = 1 + bestLines[j + 1];
      const candCost = slack * slack + bestCost[j + 1];
      if (candLines < bestLines[i] || (candLines === bestLines[i] && candCost < bestCost[i])) {
        bestLines[i] = candLines;
        bestCost[i] = candCost;
        nextBreak[i] = j + 1;
      }
    }
  }

  const lines = [];
  const lineWidths = [];
  for (let i = 0; i < n;) {
    const end = nextBreak[i];
    let line = units[i].text;
    for (let k = i + 1; k < end; k++) line += units[k].join + units[k].text;
    lines.push(line);
    lineWidths.push(measure(line, size));
    i = end;
  }
  return { lines, lineWidths };
}

/**
 * Phrase-aware O(N^2) dynamic-programming line wrapping minimizing line count
 * and balanced squared raggedness across lines.
 * Returns `{ lines, lineWidths, width, overflows }`.
 */
function wrapCaption(text, maxWidth, opts) {
  assertText(text);
  assertPositive(maxWidth, 'maxWidth');
  const o = assertOpts(opts);
  const size = o.size !== undefined ? o.size : DEFAULT_SIZE;
  assertPositive(size, 'size');
  const maxLines = o.maxLines !== undefined && o.maxLines !== null ? o.maxLines : null;
  if (maxLines !== null && !(Number.isInteger(maxLines) && maxLines >= 1)) {
    throw new Error(`captions: maxLines must be a positive integer, got ${maxLines}`);
  }
  const useGlue = o.glue !== false;
  const measure = resolveMeasure(o);

  if (!text.trim()) {
    return { lines: [], lineWidths: [], width: 0, overflows: false };
  }

  const lines = [];
  const lineWidths = [];
  for (const para of text.split(/\r\n|\r|\n/)) {
    const units = tokenizeParagraph(para, useGlue);
    if (!units.length) continue;
    const wrapped = wrapParagraph(units, maxWidth, size, measure);
    for (let i = 0; i < wrapped.lines.length; i++) {
      lines.push(wrapped.lines[i]);
      lineWidths.push(wrapped.lineWidths[i]);
    }
  }

  let width = 0;
  let lineOverflow = false;
  for (const w of lineWidths) {
    if (w > width) width = w;
    if (w > maxWidth) lineOverflow = true;
  }
  const overflows = lineOverflow || (maxLines !== null && lines.length > maxLines);
  return { lines, lineWidths, width, overflows };
}

/**
 * Binary-search the largest font size in `[minSize, maxSize]` where DP-wrapped
 * caption lines fit `box` (`{ w, h }`) without mid-word splits, with total
 * height `lines.length * size * leadingRatio <= box.h` and optional `maxLines`.
 * Returns `{ size, lines, lineWidths, width, height, leading, fits }`.
 */
function fitCaption(text, box, opts) {
  assertText(text);
  if (!box || typeof box !== 'object' || !(Number.isFinite(box.w) && box.w > 0 && Number.isFinite(box.h) && box.h > 0)) {
    throw new Error('captions: box must be an object with finite positive w and h');
  }
  const o = assertOpts(opts);
  const measure = resolveMeasure(o);
  const leadingRatio = o.leading !== undefined
    ? o.leading
    : (o.face !== undefined ? strokeFont.metrics(o.face).leading : DEFAULT_LEADING);
  assertPositive(leadingRatio, 'leading');
  const maxLines = o.maxLines !== undefined && o.maxLines !== null ? o.maxLines : null;
  if (maxLines !== null && !(Number.isInteger(maxLines) && maxLines >= 1)) {
    throw new Error(`captions: maxLines must be a positive integer, got ${maxLines}`);
  }
  const useGlue = o.glue !== false;

  const naturalMax = box.h / leadingRatio;
  const minSize = o.minSize !== undefined ? o.minSize : Math.min(8, naturalMax);
  const maxSize = o.maxSize !== undefined ? o.maxSize : Math.max(minSize, naturalMax);
  assertPositive(minSize, 'minSize');
  assertPositive(maxSize, 'maxSize');
  if (minSize > maxSize) {
    throw new Error(`captions: minSize (${minSize}) must not exceed maxSize (${maxSize})`);
  }

  if (!text.trim()) {
    return { size: maxSize, lines: [], lineWidths: [], width: 0, height: 0, leading: maxSize * leadingRatio, fits: true };
  }

  // Pre-tokenize paragraphs once so binary search only runs DP + measurement.
  const paragraphs = text.split(/\r\n|\r|\n/)
    .map((para) => tokenizeParagraph(para, useGlue))
    .filter((units) => units.length > 0);

  const layoutAt = (size) => {
    const lines = [];
    const lineWidths = [];
    for (const units of paragraphs) {
      const wrapped = wrapParagraph(units, box.w, size, measure);
      for (let i = 0; i < wrapped.lines.length; i++) {
        lines.push(wrapped.lines[i]);
        lineWidths.push(wrapped.lineWidths[i]);
      }
    }
    let width = 0;
    let lineOverflow = false;
    for (const w of lineWidths) {
      if (w > width) width = w;
      if (w > box.w) lineOverflow = true;
    }
    const leading = size * leadingRatio;
    const height = lines.length * leading;
    const fits = !lineOverflow && height <= box.h && (maxLines === null || lines.length <= maxLines);
    return { size, lines, lineWidths, width, height, leading, fits };
  };

  const atMin = layoutAt(minSize);
  if (!atMin.fits) return atMin;

  const atMax = layoutAt(maxSize);
  if (atMax.fits) return atMax;

  let lo = minSize;
  let hi = maxSize;
  let best = atMin;
  for (let iter = 0; iter < FIT_ITERATIONS; iter++) {
    const mid = (lo + hi) / 2;
    const cand = layoutAt(mid);
    if (cand.fits) {
      lo = mid;
      best = cand;
    } else {
      hi = mid;
    }
  }
  return best;
}

/** Extract non-empty caption lines from a cue's `lines` array or `text` string. */
function cueLines(cue, index) {
  if (!cue || typeof cue !== 'object' || Array.isArray(cue)) {
    throw new Error(`captions: cue ${index} must be an object`);
  }
  let rawLines;
  if (cue.lines !== undefined) {
    if (!Array.isArray(cue.lines)) {
      throw new Error(`captions: cue ${index} lines must be an array of strings`);
    }
    rawLines = [];
    for (let j = 0; j < cue.lines.length; j++) {
      if (typeof cue.lines[j] !== 'string') {
        throw new Error(`captions: cue ${index} lines[${j}] must be a string`);
      }
      for (const part of cue.lines[j].split(/\r\n|\r|\n/)) rawLines.push(part);
    }
  } else if (typeof cue.text === 'string') {
    rawLines = cue.text.split(/\r\n|\r|\n/);
  } else {
    throw new Error(`captions: cue ${index} must have a text string or lines array`);
  }
  const cleaned = rawLines.map((l) => l.trim()).filter((l) => l.length > 0);
  if (!cleaned.length) {
    throw new Error(`captions: cue ${index} must have non-empty text`);
  }
  return cleaned;
}

/**
 * Compute mixed-script reading durations for ordered caption cues, expanding
 * into trailing slack on a forward pass and borrowing backward from leading
 * slack when a cue hits the next cue or `opts.duration`. Preserves monotonic
 * non-overlapping `[start, end]` bounds within `[0, duration]` and reports any
 * remaining reading-time `deficit` per cue.
 */
function timeCaptions(cues, opts) {
  if (!Array.isArray(cues)) {
    throw new Error(`captions: cues must be an array, got ${cues === null ? 'null' : typeof cues}`);
  }
  const o = assertOpts(opts);
  const duration = o.duration !== undefined && o.duration !== null ? o.duration : Infinity;
  if (duration !== Infinity) assertPositive(duration, 'duration');
  const gap = o.gap !== undefined ? o.gap : 0;
  assertNonNegative(gap, 'gap');

  const readOpts = {
    ...(o.latinCps !== undefined && { latinCps: o.latinCps }),
    ...(o.cjkCps !== undefined && { cjkCps: o.cjkCps }),
    ...(o.minDuration !== undefined && { minDuration: o.minDuration }),
  };
  // Validate reading options even when cues is empty.
  readingTime('', readOpts);
  if (cues.length === 0) return [];

  const n = cues.length;
  const starts = new Array(n);
  const authoredEnds = new Array(n);
  const minReads = new Array(n);

  for (let i = 0; i < n; i++) {
    const cue = cues[i];
    const lines = cueLines(cue, i);
    if (!(Number.isFinite(cue.start) && cue.start >= 0)) {
      throw new Error(`captions: cue ${i} start must be a finite number >= 0, got ${cue.start}`);
    }
    if (i > 0 && cue.start < cues[i - 1].start) {
      throw new Error(`captions: cue ${i} start (${cue.start}) must not precede cue ${i - 1} start (${cues[i - 1].start})`);
    }
    if (cue.start > duration) {
      throw new Error(`captions: cue ${i} start (${cue.start}) exceeds duration (${duration})`);
    }
    let authoredEnd = cue.start;
    if (cue.end !== undefined && cue.end !== null) {
      if (!(Number.isFinite(cue.end) && cue.end >= cue.start)) {
        throw new Error(`captions: cue ${i} end must be a finite number >= start (${cue.start}), got ${cue.end}`);
      }
      authoredEnd = cue.end;
    }
    starts[i] = cue.start;
    authoredEnds[i] = authoredEnd;
    minReads[i] = readingTime(lines.join(' '), readOpts);
  }

  // Pass 1: forward expansion into trailing slack (trimming authored overlap excess above minRead).
  const s = new Array(n);
  const e = new Array(n);
  for (let i = 0; i < n; i++) {
    s[i] = i === 0 ? starts[0] : Math.max(starts[i], e[i - 1] + gap);
    const nextCap = i + 1 < n ? starts[i + 1] - gap : duration;
    const keptEnd = Math.min(authoredEnds[i], nextCap);
    e[i] = Math.max(keptEnd, s[i] + minReads[i]);
  }

  // Pass 2: backward slack-borrowing when the final cue exceeds `duration`.
  if (e[n - 1] > duration) {
    for (let i = n - 1; i >= 0; i--) {
      const hi = i === n - 1 ? duration : s[i + 1] - gap;
      if (e[i] > hi) {
        e[i] = hi;
        s[i] = Math.min(s[i], e[i] - minReads[i]);
      }
    }
  }

  // Pass 3: if total required duration + gaps exceeds `duration`, pack
  // proportionally within `[0, duration]` so every cue remains positive and
  // non-overlapping, reporting exact deficits.
  if (s[0] < 0) {
    const usable = duration - (n - 1) * gap;
    if (!(usable > 0)) {
      throw new Error(`captions: duration (${duration}) cannot hold ${n} cues with gap (${gap})`);
    }
    const totalRead = minReads.reduce((a, b) => a + b, 0);
    let cursor = 0;
    for (let i = 0; i < n; i++) {
      const share = totalRead > 0 ? usable * (minReads[i] / totalRead) : usable / n;
      s[i] = cursor;
      e[i] = i === n - 1 ? duration : cursor + share;
      cursor = e[i] + gap;
    }
  }

  return cues.map((cue, i) => {
    const rawDeficit = minReads[i] - (e[i] - s[i]);
    const deficit = rawDeficit > 1e-12 ? rawDeficit : 0;
    return { ...cue, start: s[i], end: e[i], readingTime: minReads[i], deficit };
  });
}

function formatTimestamp(totalMs, sep) {
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  return `${String(hr).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
}

function validateCuesForExport(cues) {
  if (!Array.isArray(cues)) {
    throw new Error(`captions: cues must be an array, got ${cues === null ? 'null' : typeof cues}`);
  }
  const out = [];
  let prevStart = -Infinity;
  let prevStartMs = -1;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const lines = cueLines(cue, i);
    if (!(Number.isFinite(cue.start) && cue.start >= 0)) {
      throw new Error(`captions: cue ${i} start must be a finite number >= 0, got ${cue.start}`);
    }
    if (!(Number.isFinite(cue.end) && cue.end > cue.start)) {
      throw new Error(`captions: cue ${i} end must be a finite number after start (${cue.start}), got ${cue.end}`);
    }
    if (cue.start < prevStart) {
      throw new Error(`captions: cue ${i} start (${cue.start}) must not precede cue ${i - 1} start (${prevStart})`);
    }
    const startMs = Math.round(cue.start * 1000);
    const endMs = Math.round(cue.end * 1000);
    if (startMs < prevStartMs) {
      throw new Error(`captions: cue ${i} start (${cue.start}) must not precede cue ${i - 1} start (${prevStart})`);
    }
    if (endMs <= startMs) {
      throw new Error(`captions: cue ${i} end (${cue.end}) must be after start (${cue.start}) at millisecond precision`);
    }
    prevStart = cue.start;
    prevStartMs = startMs;
    out.push({ startMs, endMs, lines });
  }
  return out;
}

/** Format validated cues as deterministic WebVTT (LF line endings, &, <, > escaped in cue text). */
function toVtt(cues) {
  const valid = validateCuesForExport(cues);
  if (!valid.length) return 'WEBVTT\n';
  const escapeVtt = (l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const blocks = valid.map((c) => {
    const timing = `${formatTimestamp(c.startMs, '.')} --> ${formatTimestamp(c.endMs, '.')}`;
    const body = c.lines.map(escapeVtt).join('\n');
    return `${timing}\n${body}`;
  });
  return `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}

/** Format validated cues as deterministic SubRip / SRT (1-based cue numbers, LF line endings). */
function toSrt(cues) {
  const valid = validateCuesForExport(cues);
  if (!valid.length) return '';
  const blocks = valid.map((c, i) => {
    const timing = `${formatTimestamp(c.startMs, ',')} --> ${formatTimestamp(c.endMs, ',')}`;
    return `${i + 1}\n${timing}\n${c.lines.join('\n')}`;
  });
  return `${blocks.join('\n\n')}\n`;
}

module.exports = {
  LATIN_CPS,
  CJK_CPS,
  MIN_DURATION,
  readingTime,
  wrapCaption,
  fitCaption,
  timeCaptions,
  toVtt,
  toSrt,
};
