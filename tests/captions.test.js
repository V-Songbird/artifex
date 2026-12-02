'use strict';

// core/captions.js: phrase-aware DP line breaking, CJK kinsoku, binary-searched
// box fit without mid-word splits, mixed-script reading timing with forward and
// backward slack borrowing, and deterministic WebVTT/SRT export.

const test = require('node:test');
const assert = require('node:assert/strict');

const strokeFont = require('../core/stroke-font.js');
const {
  LATIN_CPS,
  CJK_CPS,
  MIN_DURATION,
  readingTime,
  wrapCaption,
  fitCaption,
  timeCaptions,
  toVtt,
  toSrt,
} = require('../core/captions.js');

test('captions: exports default reading-rate constants and computes mixed-script readingTime with 0.7 s floor', () => {
  assert.equal(LATIN_CPS, 15);
  assert.equal(CJK_CPS, 4.5);
  assert.equal(MIN_DURATION, 0.7);

  assert.equal(readingTime(''), 0);
  assert.equal(readingTime('   \n\t  '), 0);
  assert.equal(readingTime('Hi'), 0.7, 'short cue clamps up to 0.7 s floor');
  assert.equal(readingTime('Thirty characters of captions!'), 30 / 15);
  assert.equal(readingTime('こんにちは世界'), 7 / 4.5);
  assert.ok(Math.abs(readingTime('Step 1: 東京駅') - (8 / 15 + 3 / 4.5)) < 1e-12);
  assert.equal(readingTime('  one   two\nthree  '), readingTime('one two three'));
  assert.equal(readingTime('abcde', { latinCps: 10, minDuration: 0 }), 0.5);
  assert.equal(readingTime('漢字', { cjkCps: 2, minDuration: 0 }), 1.0);

  assert.throws(() => readingTime(42), /captions: text must be a string/);
  assert.throws(() => readingTime('hi', { latinCps: 0 }), /captions: latinCps must be a finite number above 0/);
  assert.throws(() => readingTime('hi', { cjkCps: -1 }), /captions: cjkCps must be a finite number above 0/);
  assert.throws(() => readingTime('hi', { minDuration: -0.1 }), /captions: minDuration must be a finite number >= 0/);
  assert.throws(() => readingTime('hi', []), /captions: opts must be an object/);
});

test('captions: wrapCaption uses DP balanced raggedness rather than greedy packing', () => {
  const charMeasure = (s) => s.length;
  // Greedy at width 16 packs "alpha beta gamma" (16) + "delta" (5) -> raggedness 121;
  // DP balances "alpha beta" (10) + "gamma delta" (11) -> raggedness 61.
  const res = wrapCaption('alpha beta gamma delta', 16, { measure: charMeasure, glue: false });
  assert.deepEqual(res.lines, ['alpha beta', 'gamma delta']);
  assert.deepEqual(res.lineWidths, [10, 11]);
  assert.equal(res.width, 11);
  assert.equal(res.overflows, false);

  // Explicit newlines and non-breaking spaces are respected.
  const nb = wrapCaption('First line\nKeep\u00a0together now', 14, { measure: charMeasure, glue: false });
  assert.deepEqual(nb.lines, ['First line', 'Keep\u00a0together', 'now']);
  assert.equal(nb.overflows, false);

  // An atomic token wider than maxWidth is never split mid-word and marks overflow.
  const over = wrapCaption('supercalifragilistic ok', 10, { measure: charMeasure, glue: false });
  assert.deepEqual(over.lines, ['supercalifragilistic', 'ok']);
  assert.equal(over.overflows, true);

  // maxLines marks overflow without dropping text.
  const capped = wrapCaption('alpha beta gamma delta', 12, { measure: charMeasure, glue: false, maxLines: 1 });
  assert.equal(capped.lines.length, 2);
  assert.equal(capped.overflows, true);

  // stroke-font face measurement matches strokeFont.width directly.
  const sf = wrapCaption('AVATAR WAVE', 120, { face: 'sans', kern: true, size: 20 });
  sf.lines.forEach((line, i) => {
    assert.equal(sf.lineWidths[i], strokeFont.width(line, 20, { face: 'sans', kern: true }));
  });
  assert.throws(() => wrapCaption('hi', 100, { face: 'no-such-face' }), /stroke font: no face/);
  assert.throws(() => wrapCaption('hi', 0), /captions: maxWidth must be a finite number above 0/);
  assert.throws(() => wrapCaption('hi', 100, { measure: () => NaN }), /captions: measure must return a finite number >= 0/);
});

test('captions: wrapCaption keeps numbers+units, titles and short articles/prepositions intact', () => {
  const charMeasure = (s) => s.length;

  // Number + unit pairs stay glued across line breaks.
  for (const [text, maxWidth, pair] of [
    ['Move 10 km north', 10, '10 km'],
    ['Runs 24 fps smoothly', 10, '24 fps'],
    ['Wait 3.5 ms before', 10, '3.5 ms'],
    ['Gain 100 % output', 10, '100 %'],
  ]) {
    const glued = wrapCaption(text, maxWidth, { measure: charMeasure });
    assert.ok(glued.lines.some((l) => l.includes(pair)), `${text} keeps "${pair}" together: ${JSON.stringify(glued.lines)}`);
  }

  // Titles/honorifics stay glued to their following token.
  const titleRes = wrapCaption('Ask Dr. Smith about Fig. 3 today', 14, { measure: charMeasure });
  assert.ok(titleRes.lines.some((l) => l.includes('Dr. Smith')), JSON.stringify(titleRes.lines));
  assert.ok(titleRes.lines.some((l) => l.includes('Fig. 3')), JSON.stringify(titleRes.lines));

  // Short articles/prepositions do not dangle at line ends.
  const artRes = wrapCaption('Walk across the bridge in the rain', 14, { measure: charMeasure });
  for (const line of artRes.lines) {
    assert.doesNotMatch(line, /\b(?:the|in|a|an|of|to|on|at|by|el|la|de)$/i, `no dangling function word in "${line}"`);
  }
  const esRes = wrapCaption('Mira el puente de la ciudad', 14, { measure: charMeasure });
  assert.ok(esRes.lines.some((l) => l.includes('el puente')), JSON.stringify(esRes.lines));
  assert.ok(esRes.lines.some((l) => l.includes('de la ciudad')), JSON.stringify(esRes.lines));

  // At width 8, unglued wrapping splits "10" and "km" into 2 lines; glued keeps "10 km" intact.
  const gluedTight = wrapCaption('Move 10 km north', 8, { measure: charMeasure });
  assert.deepEqual(gluedTight.lines, ['Move', '10 km', 'north']);
  const unglued = wrapCaption('Move 10 km north', 8, { measure: charMeasure, glue: false });
  assert.deepEqual(unglued.lines, ['Move 10', 'km north']);

  // Over-wide glued phrases fall back to their constituent words rather than overflowing maxWidth.
  const rain = wrapCaption('in 5 in of rain', 30, { size: 10 });
  assert.equal(rain.overflows, false, `over-wide glued phrase must fall back: ${JSON.stringify(rain)}`);
  assert.ok(rain.lineWidths.every((w) => w <= 30), JSON.stringify(rain.lineWidths));
  assert.equal(rain.lines.join(' '), 'in 5 in of rain');

  const chain = wrapCaption('of the a an the end', 40, { size: 10 });
  assert.equal(chain.overflows, false, `over-wide article chain must fall back: ${JSON.stringify(chain)}`);
  assert.ok(chain.lineWidths.every((w) => w <= 40), JSON.stringify(chain.lineWidths));
  assert.equal(chain.lines.join(' '), 'of the a an the end');

  // Tight pair stays intact when leading-glue chain falls back to fit maxWidth.
  const nested = wrapCaption('to the 10 km mark', 40, { size: 10 });
  assert.equal(nested.overflows, false);
  assert.ok(nested.lines.some((l) => l.includes('10 km')), JSON.stringify(nested.lines));
});

test('captions: wrapCaption breaks CJK text by character while enforcing kinsoku punctuation rules', () => {
  // Default mixed-script heuristic: wide CJK = 1.0 * size, narrow = 0.6 * size.
  const single = wrapCaption('漢a', 100, { size: 10 });
  assert.equal(single.width, 16);

  const jp = '「今日は良い天気ですね」、明日も歩きます。';
  const res = wrapCaption(jp, 60, { size: 10 });
  assert.ok(res.lines.length >= 3, 'breaks CJK across multiple lines');
  assert.equal(res.overflows, false);
  for (const line of res.lines) {
    assert.doesNotMatch(line, /^[、。，．・：；？！）」』】ぁぃぅぇぉっゃゅょゎ]/, `line must not start with closing/small-kana mark: "${line}"`);
    assert.doesNotMatch(line, /[「『（【]$/, `line must not end with opening mark: "${line}"`);
  }
  assert.equal(res.lines.join(''), jp, 'all characters preserved without drops');

  // Direct boundary cases where unguarded 3-char wrapping would violate kinsoku.
  const noStart = wrapCaption('一二三。四五', 30, { size: 10 });
  assert.equal(noStart.overflows, false);
  assert.equal(noStart.lines.join(''), '一二三。四五');
  for (const line of noStart.lines) assert.doesNotMatch(line, /^。/, `no line-start period: ${JSON.stringify(noStart.lines)}`);

  const noEnd = wrapCaption('一二「三四五', 30, { size: 10 });
  assert.equal(noEnd.overflows, false);
  assert.equal(noEnd.lines.join(''), '一二「三四五');
  for (const line of noEnd.lines) assert.doesNotMatch(line, /「$/, `no line-end opening bracket: ${JSON.stringify(noEnd.lines)}`);
});

test('captions: fitCaption binary-searches font size to fit box without mid-word splits', () => {
  const text = 'Measured 24 fps across the chamber';
  const box = { w: 220, h: 90 };
  const fit = fitCaption(text, box, { minSize: 8, maxSize: 48 });

  assert.equal(fit.fits, true);
  assert.ok(fit.size >= 8 && fit.size <= 48);
  assert.ok(fit.width <= box.w);
  assert.ok(fit.height <= box.h);
  assert.equal(fit.leading, fit.size * 1.3);
  assert.equal(fit.height, fit.lines.length * fit.leading);
  assert.ok(fit.lineWidths.every((w) => w <= box.w));
  assert.equal(fit.lines.join(' '), text, 'no words dropped or split mid-word');
  assert.ok(fit.lines.some((l) => l.includes('24 fps')), 'phrase glue preserved in fitCaption');

  // Slightly larger size would not fit the box.
  if (fit.size + 0.05 <= 48) {
    const probeSize = fit.size + 0.05;
    const probeWrap = wrapCaption(text, box.w, { size: probeSize });
    assert.ok(probeWrap.overflows || probeWrap.lines.length * probeSize * 1.3 > box.h, 'binary search finds tight upper bound');
  }

  // stroke-font face uses strokeFont.metrics(face).leading when opts.leading is omitted.
  const sfFit = fitCaption('Hello world', { w: 200, h: 80 }, { face: 'mono', minSize: 6, maxSize: 40 });
  assert.equal(sfFit.fits, true);
  assert.equal(sfFit.leading, sfFit.size * strokeFont.metrics('mono').leading);

  // maxLines forces a smaller size than unconstrained fit.
  const oneLine = fitCaption(text, box, { minSize: 4, maxSize: 48, maxLines: 1 });
  assert.equal(oneLine.fits, true);
  assert.equal(oneLine.lines.length, 1);
  assert.ok(oneLine.size < fit.size);

  // Impossible box returns fits: false at minSize without splitting an atomic word.
  const impossible = fitCaption('Extraordinarilylongword', { w: 40, h: 100 }, { minSize: 12, maxSize: 32 });
  assert.equal(impossible.fits, false);
  assert.equal(impossible.size, 12);
  assert.deepEqual(impossible.lines, ['Extraordinarilylongword']);

  // Empty text fits trivially.
  const empty = fitCaption('   ', box, { minSize: 8, maxSize: 40 });
  assert.deepEqual(empty, { size: 40, lines: [], lineWidths: [], width: 0, height: 0, leading: 40 * 1.3, fits: true });

  // Glued leading-article chains fall back so fitCaption does not shrink font size unnecessarily.
  const gluedFit = fitCaption('to the end of the line in a box', { w: 60, h: 120 }, { minSize: 6, maxSize: 30 });
  const ungluedFit = fitCaption('to the end of the line in a box', { w: 60, h: 120 }, { minSize: 6, maxSize: 30, glue: false });
  assert.equal(gluedFit.fits, true);
  assert.ok(gluedFit.size >= ungluedFit.size - 0.5, `glued size ${gluedFit.size} should not shrink far below unglued ${ungluedFit.size}`);

  assert.throws(() => fitCaption('hi', { w: 0, h: 10 }), /captions: box must be an object/);
  assert.throws(() => fitCaption('hi', box, { minSize: 30, maxSize: 10 }), /captions: minSize \(30\) must not exceed maxSize \(10\)/);
});

test('captions: timeCaptions enforces mixed-script reading floors with forward expansion and backward slack borrowing', () => {
  // Forward expansion into trailing slack.
  const inputForward = [
    { start: 0, text: 'Fifteen chars!!' }, // 1.0 s
    { start: 0.5, text: 'Next' },          // 0.7 s
  ];
  const fwd = timeCaptions(inputForward, { duration: 5 });
  assert.equal(inputForward[1].start, 0.5, 'input cues are not mutated');
  assert.equal(fwd[0].start, 0);
  assert.equal(fwd[0].end, 1);
  assert.equal(fwd[1].start, 1);
  assert.equal(fwd[1].end, 1.7);
  assert.equal(fwd[0].deficit, 0);
  assert.equal(fwd[1].deficit, 0);

  // Backward slack borrowing when final cue hits film duration.
  const back = timeCaptions([
    { start: 2.0, text: 'One' },                            // 0.7 s
    { start: 3.5, text: 'Thirty characters of captions!' }, // 2.0 s
  ], { duration: 4.0 });
  assert.ok(Math.abs(back[0].start - 1.3) < 1e-12);
  assert.ok(Math.abs(back[0].end - 2.0) < 1e-12);
  assert.ok(Math.abs(back[1].start - 2.0) < 1e-12);
  assert.ok(Math.abs(back[1].end - 4.0) < 1e-12);
  assert.equal(back[0].deficit, 0);
  assert.equal(back[1].deficit, 0);

  // Authored overlap excess above readingTime is trimmed cleanly without shifting cue 1.
  const trimmed = timeCaptions([
    { start: 0, end: 5, text: 'Short' },
    { start: 1.5, text: 'Second' },
  ], { duration: 6 });
  assert.equal(trimmed[0].end, 1.5);
  assert.equal(trimmed[1].start, 1.5);

  // Over-packed timeline packs proportionally within [0, duration] and reports exact deficits.
  const packed = timeCaptions([
    { start: 0, text: 'Twelve chars' },      // 12 / 15 = 0.8 s
    { start: 0.5, text: '十八文字の日本語字幕です' }, // 12 / 4.5 = 2.6667 s
  ], { duration: 2.0, gap: 0.1 });
  assert.equal(packed[0].start, 0);
  assert.ok(packed[0].end > packed[0].start);
  assert.ok(Math.abs(packed[1].start - (packed[0].end + 0.1)) < 1e-12);
  assert.equal(packed[1].end, 2.0);
  assert.ok(packed[0].deficit > 0 && packed[1].deficit > 0);
  assert.ok(Math.abs((packed[0].end - packed[0].start) + (packed[1].end - packed[1].start) - 1.9) < 1e-12);

  assert.deepEqual(timeCaptions([]), []);
  assert.throws(() => timeCaptions('bad'), /captions: cues must be an array/);
  assert.throws(() => timeCaptions([{ start: 2, text: 'a' }, { start: 1, text: 'b' }]), /must not precede/);
  assert.throws(() => timeCaptions([{ start: 5, text: 'a' }], { duration: 4 }), /exceeds duration/);
  assert.throws(() => timeCaptions([{ start: 0, text: 'a' }, { start: 0.2, text: 'b' }], { duration: 0.5, gap: 0.6 }), /cannot hold 2 cues with gap/);
});

test('captions: toVtt and toSrt format deterministic LF output, ms rollover, VTT escaping and refuse invalid cues', () => {
  assert.equal(toVtt([]), 'WEBVTT\n');
  assert.equal(toSrt([]), '');

  const cues = [
    { start: 0, end: 1.5, lines: ['Line one', 'A --> B', 'x < 5 and y > 3 & z'] },
    { start: 59.9996, end: 3599.9996, text: 'Rollover\r\nsecond line' },
  ];
  const vtt = toVtt(cues);
  const srt = toSrt(cues);
  assert.equal(vtt, toVtt(cues), 'deterministic VTT');
  assert.equal(srt, toSrt(cues), 'deterministic SRT');
  assert.equal(vtt.includes('\r'), false, 'LF-only VTT');
  assert.equal(srt.includes('\r'), false, 'LF-only SRT');

  assert.equal(vtt, [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:01.500',
    'Line one',
    'A --&gt; B',
    'x &lt; 5 and y &gt; 3 &amp; z',
    '',
    '00:01:00.000 --> 01:00:00.000',
    'Rollover',
    'second line',
    '',
  ].join('\n'));

  assert.equal(srt, [
    '1',
    '00:00:00,000 --> 00:00:01,500',
    'Line one',
    'A --> B',
    'x < 5 and y > 3 & z',
    '',
    '2',
    '00:01:00,000 --> 01:00:00,000',
    'Rollover',
    'second line',
    '',
  ].join('\n'));

  for (const fn of [toVtt, toSrt]) {
    assert.throws(() => fn(null), /captions: cues must be an array/);
    assert.throws(() => fn([{ start: -1, end: 1, text: 'a' }]), /start must be a finite number >= 0/);
    assert.throws(() => fn([{ start: 1, end: 1, text: 'a' }]), /end must be a finite number after start/);
    assert.throws(() => fn([{ start: 1.0001, end: 1.0002, text: 'a' }]), /at millisecond precision/);
    assert.throws(() => fn([{ start: 2, end: 3, text: 'a' }, { start: 1, end: 4, text: 'b' }]), /must not precede/);
    assert.throws(() => fn([{ start: 0, end: 1, text: '   ' }]), /must have non-empty text/);
    assert.throws(() => fn([{ start: 0, end: 1, lines: [123] }]), /lines\[0\] must be a string/);
  }
});
