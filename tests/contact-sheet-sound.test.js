'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  page, parseArgs, measureSound, soundProfile, soundStems, shotGaps, silentSpans, SOUND_HELPERS, planStrip, frameDetail, stripFlags, trustedCell, STRIP_RULES, sheetStem, sheetWidth, soundPicture, soundSummary, beatSummary, shotList, USAGE, levelText, failureText,
} = require('../tools/contact-sheet.js');
const { loadExternal } = require('../tools/piece-input.js');
const { validate, solve } = require('../core/piece.js');
const EXAMPLES = require('../examples/index.js');
const { fakeAudio } = require('./fake-media.js');
const { greyImage, runStrip } = require('./contact-sheet-helpers.js');

const buffer48k = (seconds, wave) => {
  const ch = Float32Array.from({ length: Math.round(seconds * 48000) }, (_, i) => wave(i / 48000));
  return [ch, ch.slice()];
};

const burst = (t, at, hz, a, tau = 0.010) => {
  const u = t - at;
  return u < 0 ? 0 : a * (u < 0.004 ? u / 0.004 : Math.exp(-(u - 0.004) / tau)) * Math.sin(2 * Math.PI * hz * u);
};
// 1 s at 48 kHz: a 1000 Hz burst at 0.2 s and a 4000 Hz one at 0.6 s.
const twoBursts = () => buffer48k(1, (t) => burst(t, 0.2, 1000, 0.8) + burst(t, 0.6, 4000, 0.4));

describe('contact sheet: sound', { concurrency: true }, () => {
test('contact sheet: a soundtrack picture puts a tone in the log-frequency row holding it, at its level', () => {
  // 1500 Hz is bin 128 of the 4096-point transform at 48 kHz, so its level is exact.
  const pic = soundPicture(buffer48k(1, (t) => 0.5 * Math.sin(2 * Math.PI * 1500 * t)), 48000, 50, 96);
  assert.deepEqual([pic.from, pic.to, pic.seconds], [40, 16000, 1]);
  const row = Math.floor((96 * Math.log(1500 / 40)) / Math.log(16000 / 40));
  // Columns whose transform lies inside the buffer; at its ends the window is padded with silence.
  for (const c of [12, 25, 37]) {
    const column = Array.from(pic.spectrum.subarray(c * 96, (c + 1) * 96));
    assert.equal(column.indexOf(Math.max(...column)), row, `column ${c}: the loudest row holds 1500 Hz`);
    assert.ok(Math.abs(column[row] + 6.02) < 0.05, `column ${c}: a sine of amplitude 0.5 reads -6 dB, not ${column[row]}`);
    assert.ok(column[row - 8] < -60 && column[row + 8] < -60, `column ${c}: a third of an octave away the tone is gone`);
  }
  assert.ok(Math.abs(pic.rms[25] + 9.03) < 0.05, 'its RMS is -9 dBFS');
  assert.ok(Math.abs(pic.high[25] - 0.5) < 0.01 && Math.abs(pic.low[25] + 0.5) < 0.01, 'the waveform spans the sine');
  // The same tone in one channel only, and in antiphase: levels are the channels' mean power.
  const [left] = buffer48k(1, (t) => 0.5 * Math.sin(2 * Math.PI * 1500 * t));
  const one = soundPicture([left, new Float32Array(left.length)], 48000, 50, 96), anti = soundPicture([left, left.map((v) => -v)], 48000, 50, 96);
  assert.ok(Math.abs(one.rms[25] + 12.04) < 0.05 && Math.abs(one.spectrum[25 * 96 + row] + 9.03) < 0.05, 'one channel of two is half the power, -3 dB, not -6');
  assert.ok(Math.abs(anti.rms[25] + 9.03) < 0.05 && Math.abs(anti.spectrum[25 * 96 + row] + 6.02) < 0.05 && anti.high[25] > 0.49, 'antiphase does not cancel');
});

test('contact sheet: a soundtrack picture refuses a track with no samples, and its summary is its peak and envelope range', () => {
  for (const channels of [[], [new Float32Array(0), new Float32Array(0)]]) {
    assert.throws(() => soundPicture(channels, 48000, 50, 16), { message: 'the soundtrack holds no samples, so there is nothing to draw' });
  }
  const pic = soundPicture(buffer48k(2, (t) => (t < 1.25 ? 0.1 : 0.8) * Math.sin(2 * Math.PI * 220 * t)), 48000, 200, 16);
  const { peakDb, rmsDb } = soundSummary(pic);
  assert.ok(Math.abs(peakDb - 20 * Math.log10(0.8)) < 0.01, `the peak reads the louder part, ${peakDb}`);
  assert.deepEqual(rmsDb, { min: Math.min(...pic.rms), max: Math.max(...pic.rms) });
  assert.deepEqual(soundSummary({ columns: 1, low: [0], high: [0], rms: [-120] }), { peakDb: -240, rmsDb: { min: -120, max: -120 } }, 'silence');
});

test('contact sheet: shotList reads state.cues.shots, null when a piece keeps none', () => {
  const p = validate(EXAMPLES.readout);
  assert.deepEqual(shotList(p), solve(p, p.seed).state.cues.shots);
  assert.equal(shotList(validate(EXAMPLES.cascade)), null);
});

test('contact sheet: a shot list holding a null entry or an unnamed shot is invalid, so --sound draws no cuts and --shots refuses it by name', () => {
  // shots() in core/time.js refuses an empty name too.
  const holes = { null: (l) => [...l, null], undefined: (l) => [...l, undefined], "''": (l) => [{ ...l[0], name: '' }, ...l.slice(1)] };
  for (const [hole, edit] of Object.entries(holes)) {
    const p = validate({ ...EXAMPLES.readout, build: [...EXAMPLES.readout.build, ['leave a hole', (s) => { s.cues = { shots: edit(s.cues.shots) }; }]] });
    assert.equal(shotList(p), null, String(hole));
    assert.deepEqual(planStrip(p, { frames: 3, sound: true }).sound.cuts, [], String(hole));
    assert.throws(() => planStrip(p, { shots: true }), /--shots reads readout's shot list from state\.cues\.shots, the list shots\(\) returns, and readout keeps none there/, String(hole));
  }
});

test('contact sheet: a soundtrack picture shows a gain step in its envelope at the time it happens', () => {
  // Amplitude 0.1 until 1.25 s, then 0.8: -23 dBFS RMS, then -4.9.
  const pic = soundPicture(buffer48k(2, (t) => (t < 1.25 ? 0.1 : 0.8) * Math.sin(2 * Math.PI * 220 * t)), 48000, 200, 64);
  assert.ok(Math.abs(pic.rms[50] + 23.01) < 0.1 && Math.abs(pic.rms[180] + 4.94) < 0.1, `${pic.rms[50]} and ${pic.rms[180]}`);
  const rise = pic.rms.findIndex((db) => db > -14);
  // Column c's middle is (c + 0.5) * 10 ms; the 50 ms envelope reaches the step 25 ms early.
  assert.ok(Math.abs((rise + 0.5) * 0.01 - 1.25) <= 0.03, `the envelope rises at column ${rise}`);
  assert.ok(pic.high[124] < 0.11 && pic.high[125] > 0.7, 'the waveform steps in the column holding 1.25 s');
});

test('contact sheet: --sound lays the soundtrack under a strip on one time axis, with the frames shown and the shot cuts', () => {
  const args = parseArgs(['readout', '--frames', '9', '--sound', '--png']);
  assert.equal(args.strip.sound, true);
  assert.equal(sheetStem(['readout'], [], null, null, args.strip), path.join(__dirname, '..', 'out', 'readout-frames-sound'));
  const p = validate(EXAMPLES.readout), strip = planStrip(p, args.strip);
  const across = 3 * 642 + 2 * 14;
  assert.equal(sheetWidth(9, [], strip), 48 + across, 'the soundtrack is as wide as a row of cells');
  assert.deepEqual(strip.sound.marks, strip.cells.map((cell) => ({ frame: cell.frame, x: Math.min(across - 1, Math.round((cell.frame / 168) * across)) })));
  const film = solve(p, p.seed).state.cues.shots;
  assert.deepEqual(strip.sound.cuts, film.slice(1).map((s) => ({ shot: s.name, frame: s.start, x: Math.round((s.start / 168) * across) })));
  assert.equal(planStrip(p, { frames: 9 }).sound, undefined, 'a strip without --sound has no soundtrack');
  assert.deepEqual(planStrip(validate(EXAMPLES.cascade), { frames: 3, sound: true }).sound.cuts, [], 'a piece with no shot list has no cuts');
  assert.throws(() => planStrip(validate(EXAMPLES.drift), { frames: 3, sound: true }), /--sound draws drift's soundtrack, and drift declares no sound/);
  assert.throws(() => parseArgs(['readout', '--sound']), /--sound belong to a time strip/);
  assert.doesNotMatch(page(['readout'], 3, 1, [], null, null, { frames: 3 }), /soundPicture/, 'the plain strip page is unchanged');
  assert.match(page(['readout'], 3, 1, [], null, null, { frames: 3, sound: true }), /function soundProfile\(/, 'the --sound page measures its events');
});

test('contact sheet: a --sound strip page draws the rendered soundtrack before it offers window.__sheet', async () => {
  const { Context } = fakeAudio();
  const { window, cells } = runStrip({ frames: 3, sound: true }, { OfflineAudioContext: Context, Promise, Float32Array, Float64Array, Math });
  assert.equal(window.__sheet, undefined, 'the sheet waits for its soundtrack');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(window.__sheet.cells.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(window.__sheet.sound)), { error: null, level: { measured: { lufs: null, dbtp: null }, gain: 0, lufs: null, dbtp: null }, seconds: 7, peakDb: -240, rmsDb: { min: -120, max: -120 },
    silences: [{ from: 0, to: 7 }], profile: { events: [], median: { attackMs: null, decayMs: null, centroidHz: null, octaves: null } } },
    'a silent render is levelled as the export levels it, and reads as silence with no sound events');
  assert.ok(cells.some((c) => c.width === 3 * 642 + 2 * 14 && c.height === 16 + 128 + 6 + 192 + 18), 'the soundtrack canvas');
});

test('contact sheet: beatSummary gives each beat its span, peak, change and, with sound, its events and 50 ms RMS level', () => {
  // Beat 2 shares beat 3's frame, so its span is empty; the peak is the first beat at intensity 1.
  const beats = [{ frame: 0, intensity: 0.2 }, { frame: 10, intensity: 1 }, { frame: 20, intensity: 1 }, { frame: 20, intensity: 0.3 }];
  const cells = [{ frame: 0, change: null, error: null }, { frame: 4, change: 1, error: null }, { frame: 8, change: 3, error: null },
    { frame: 12, change: 9, error: null }, { frame: 16, change: 5, error: 'x' }, { frame: 24, change: null, error: null }, { frame: 28, change: 4, error: null }];
  // The cell at 24 follows a failed cell, so it counts nothing.
  // 30 columns of 0.1 s: -40 dB in beat 0, -10 in beat 1, -30 in beat 3 with one column at -20.
  const rms = Float32Array.from({ length: 30 }, (_, c) => (c < 10 ? -40 : c < 20 ? -10 : c === 25 ? -20 : -30));
  const sound = { seconds: 3, rms, events: [{ seconds: 0.5, peakDb: -30 }, { seconds: 1.2, peakDb: -6 }, { seconds: 1.5, peakDb: -8 }] };
  const span = (frame, end, intensity, peak) => ({ frame, end, seconds: frame / 10, endSeconds: end / 10, intensity, peak });
  const lumas = cells.map(() => true);
  assert.deepEqual(beatSummary(beats, 30, 10, cells, lumas, sound), [
    { ...span(0, 10, 0.2, false), cells: 2, change: { max: 3, median: 2 }, events: 1, loudestDb: -30, rmsDb: { max: -40, median: -40 } },
    { ...span(10, 20, 1, true), cells: 1, change: { max: 9, median: 9 }, events: 2, loudestDb: -6, rmsDb: { max: -10, median: -10 } },
    { ...span(20, 20, 1, false), cells: 0, change: { max: null, median: null }, events: 0, loudestDb: null, rmsDb: { max: null, median: null } },
    { ...span(20, 30, 0.3, false), cells: 1, change: { max: 4, median: 4 }, events: 0, loudestDb: null, rmsDb: { max: -20, median: -30 } },
  ]);
  const silent = beatSummary(beats, 30, 10, cells, lumas, null);
  assert.ok(silent.every((b) => !('events' in b) && !('loudestDb' in b) && !('rmsDb' in b)), 'without sound a beat has no sound fields');
  for (const bad of [null, {}, [], [{ frame: 10, intensity: 1 }, { frame: 5, intensity: 1 }], [{ frame: 1.5, intensity: 1 }], [{ frame: 31, intensity: 1 }], [{ frame: 0 }]]) {
    assert.equal(beatSummary(bad, 30, 10, cells, lumas, sound), null, JSON.stringify(bad));
  }
  const serialized = new Function(trustedCell.toString() + '\nreturn (' + beatSummary.toString() + ')')();
  assert.equal(JSON.stringify(serialized(beats, 30, 10, cells, lumas, sound)), JSON.stringify(beatSummary(beats, 30, 10, cells, lumas, sound)), 'it runs serialized, as the strip page runs it');
  // The parameters stay positional: a swapped call is not refused by name, it throws a TypeError.
  assert.throws(() => beatSummary(beats, 30, 10, cells, sound, lumas), TypeError, 'sound before lumas');
  assert.throws(() => beatSummary(beats, 30, 10, cells, null, lumas), TypeError, 'no sound, lumas in its slot');
});

test('contact sheet: beatSummary counts a change across a beat edge in the more intense beat, so a peak keeps its onset and its drop', () => {
  // The peak spans frames 10 to 20. The cell at 12 measures its onset from frame 6 and the cell
  // at 24 its drop from frame 18; the middles of both pairs (9 and 21) lie outside the peak.
  const beats = [{ frame: 0, intensity: 0.2 }, { frame: 10, intensity: 1 }, { frame: 20, intensity: 0.2 }];
  const cells = [0, 6, 12, 18, 24, 30].map((frame, k) => ({ frame, change: [null, 1, 9, 3, 8, 2][k], error: null }));
  const lumas = cells.map(() => true);
  assert.deepEqual(beatSummary(beats, 36, 10, cells, lumas, null).map((b) => [b.cells, b.change]),
    [[1, { max: 1, median: 1 }], [3, { max: 9, median: 8 }], [1, { max: 2, median: 2 }]]);
  // Between equal beats the change counts in the later one, the beat holding the cell.
  beats[1].intensity = 0.2;
  assert.deepEqual(beatSummary(beats, 36, 10, cells, lumas, null).map((b) => b.cells), [1, 2, 2]);
});

test('contact sheet: beatSummary ignores the change of a raw cell that follows a failed cell', () => {
  // The cell at 12 follows the failed cell at 8 and carries a change of 50; it counts nothing, as stripFlags treats it for holds.
  const beats = [{ frame: 0, intensity: 0.2 }, { frame: 10, intensity: 1 }];
  const cells = [{ frame: 0, change: null, error: null }, { frame: 8, change: 2, error: 'x' }, { frame: 12, change: 50, error: null }, { frame: 16, change: 3, error: null }];
  assert.deepEqual(beatSummary(beats, 20, 10, cells, cells.map(() => true), null).map((b) => [b.cells, b.change.max]), [[0, null], [1, 3]]);
});

test('contact sheet: beatSummary and stripFlags trust the same cells, so a cell with no luma counts no change and breaks a hold', () => {
  // Eight still frames, one a second; the cell at 3 has no luma, as a cell the page never measured.
  const cells = Array.from({ length: 8 }, (_, i) => ({ frame: i, seconds: i, t: i, detail: 5, error: null }));
  const lumas = cells.map(() => frameDetail(greyImage(160, 80, () => 50)).luma);
  lumas[3] = null;
  cells.forEach((c, i) => { c.change = i ? i : null; });
  // Beat 0 keeps the changes at 1 and 2; beat 1 those at 5, 6 and 7, not the cell at 4 after the untrusted one.
  // Asserted before stripFlags runs, which reads the luma of every cell it trusts.
  const beats = [{ frame: 0, intensity: 0.2 }, { frame: 4, intensity: 1 }];
  assert.deepEqual(beatSummary(beats, 8, 1, cells, lumas, null).map((b) => [b.cells, b.change.max]), [[2, 2], [3, 7]]);
  stripFlags(cells, lumas, STRIP_RULES);
  assert.deepEqual([cells[3].hold, cells[4].hold], [null, null], 'the cell with no luma and the cell after it are not judged');
});

test('contact sheet: beatSummary gives a beat that holds no shown cell no change, even a peak between two cells', () => {
  // The peak spans frames 10 to 14, inside the gap between the cells at 0 and 20,
  // so the change at 20 is measured between two quiet frames and counts in beat 14.
  const beats = [{ frame: 0, intensity: 0.2 }, { frame: 10, intensity: 1 }, { frame: 14, intensity: 0.2 }];
  const cells = [0, 20, 30].map((frame, k) => ({ frame, change: [null, 7, 1][k], error: null }));
  assert.deepEqual(beatSummary(beats, 40, 10, cells, cells.map(() => true), null).map((b) => [b.frame, b.end, b.cells, b.change.max]),
    [[0, 10, 0, null], [10, 14, 0, null], [14, 40, 2, 7]]);
});

test('contact sheet: beatSummary cuts each RMS column at its beat, so a quiet beat never reads its neighbour\'s hit', () => {
  // 3 s at 1000 Hz: -60 dB for the first second, then a full-scale hit; 40 ms columns,
  // so the last column of beat 0 (middle 0.98 s) has a 50 ms window reaching 5 ms into the hit.
  const rate = 1000, samples = Float32Array.from({ length: 3 * rate }, (_, i) => (i < rate ? 0.001 : 1) * (i % 2 ? 1 : -1));
  const squares = new Float64Array(samples.length + 1);
  samples.forEach((s, i) => { squares[i + 1] = squares[i] + s * s; });
  const pic = soundPicture([samples], rate, 75, 4, squares);
  const sound = { seconds: pic.seconds, rms: pic.rms, events: [], squares };
  const [quiet, loud] = beatSummary([{ frame: 0, intensity: 0.2 }, { frame: 10, intensity: 1 }], 30, 10, [], [], sound);
  assert.deepEqual(quiet.rmsDb, { max: -60, median: -60 });
  assert.deepEqual(loud.rmsDb, { max: 0, median: 0 });
});

test('contact sheet: a strip of a film that keeps cues.beats adds window.__sheet.beats, with its sound fields under --sound', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-beats-'));
  try {
    const file = path.join(dir, 'beats-film.cjs');
    fs.writeFileSync(file, "module.exports = { name: 'beats-film', size: { w: 64, h: 36 }, seed: 1, time: { duration: 2, hz: 12 },"
      + " build: [['plan', (s) => { s.cues = { beats: [{ frame: 0, intensity: 0.2 }, { frame: 8, intensity: 1 }, { frame: 16, intensity: 0.3 }] }; }]],"
      + " draw(g) { g.fillStyle = '#888'; g.fillRect(0, 0, 64, 36); }, sound() {} };\n");
    const external = loadExternal(file);
    // Frames 0, 5, 9, 14, 18 and 23; the first cell has no change, and the
    // cells at 9 and 18, whose changes cross into or out of the peak, count in it.
    const { window } = runStrip({ frames: 6 }, {}, 'beats-film', [], 0, external);
    // Copied out of the page's realm, so deepEqual compares plain values.
    const sheet = JSON.parse(JSON.stringify(window.__sheet));
    assert.deepEqual(sheet.beats.map((b) => [b.frame, b.end, b.peak, b.cells]), [[0, 8, false, 1], [8, 16, true, 3], [16, 24, false, 1]]);
    sheet.beats.forEach((b, i) => {
      const inside = [[1], [2, 3, 4], [5]][i].map((k) => sheet.cells[k].change);
      assert.equal(b.change.max, Math.max(...inside), `beat at frame ${b.frame}`);
    });
    const heard = runStrip({ frames: 6, sound: true }, { OfflineAudioContext: fakeAudio().Context, Promise, Float32Array, Float64Array, Math }, 'beats-film', [], 0, external);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(heard.window.__sheet.sound.error, null);
    assert.deepEqual(JSON.parse(JSON.stringify(heard.window.__sheet.beats)).map((b) => [b.events, b.loudestDb, b.rmsDb]), Array(3).fill([0, null, { max: -120, median: -120 }]), 'a silent soundtrack');
    assert.ok(!('beats' in runStrip({ frames: 3 }).window.__sheet), 'a piece that keeps no beats gets no beats key');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contact sheet: on fixtures/peak-film.cjs a --sound strip gives each beat its level, with the peak 3 dB over the quiet beats and the bed heard without an event', async () => {
  const external = loadExternal(path.join(__dirname, 'fixtures', 'peak-film.cjs'));
  // runStrip's canvases read back transparent pixels, so every change here is
  // 0: the peak's change.max and its 2x margin are checked only by hand in Edge
  // (docs/knowledge/command-line-tools.md gives the command and the numbers).
  // The fixture plays one computed buffer straight into the destination, so
  // copying each started buffer into the output renders it as Web Audio does.
  const { Context, record } = fakeAudio();
  class Mixing extends Context {
    async startRendering() {
      const out = await super.startRendering();
      for (const n of record.nodes.filter((x) => x.kind === 'bufferSource' && x.at !== null)) {
        const at = Math.round(n.at * this.sampleRate);
        for (let c = 0; c < out.numberOfChannels; c++) out.getChannelData(c).set(n.buffer.getChannelData(c).subarray(0, out.length - at), at);
      }
      return out;
    }
  }
  const { window } = runStrip({ frames: 18, sound: true }, { OfflineAudioContext: Mixing, Promise, Float32Array, Float64Array, Math }, 'peak-film', [], 0, external);
  await new Promise((resolve) => setImmediate(resolve));
  const sheet = JSON.parse(JSON.stringify(window.__sheet));
  assert.equal(sheet.sound.error, null);
  assert.deepEqual(sheet.beats.map((b) => [b.frame, b.end, b.intensity, b.peak]), [[0, 18, 0.2, false], [18, 36, 0.5, false], [36, 54, 1, true], [54, 72, 0.3, false]]);
  const [bed, , peak, settle] = sheet.beats, loudest = Math.max(...sheet.sound.profile.events.map((e) => e.peakDb));
  assert.equal(peak.loudestDb, loudest, 'the peak beat holds the loudest event');
  for (const quiet of [bed, settle]) {
    assert.ok(peak.loudestDb >= (quiet.loudestDb ?? -60) + 3, `the peak's loudest event is 3 dB over the beat at frame ${quiet.frame}`);
    assert.ok(quiet.rmsDb.max <= peak.rmsDb.max - 3, `the beat at frame ${quiet.frame} sits 3 dB under the peak's level`);
  }
  assert.equal(settle.events, 0, 'the hum alone is no event');
  assert.ok(settle.rmsDb.median > -40, `but its level is heard: ${settle.rmsDb.median} dB`);
});

test('contact sheet: soundStems splits film-scaffold sound rows into events, bed voices and ambience', () => {
  // Row 1 is the film scaffold's caused, swept voice held 0.8 s; row 2 a hit held 3 s; row 3 the scaffold's bed.
  const rows = [{ at: 0, voice: { pitch: 220 } }, { at: 1, voice: { attack: 0.2, hold: 0.8 } }, { at: 2, voice: { attack: 0.005, hold: 3 } },
    { at: 0, voice: { attack: 1.5, hold: 1 } }, { at: 0, voice: { attack: 0.5 } },
    { at: 0, ambience: { length: 2 } }, { at: 0, role: 'music', voice: { attack: 1, hold: 3 } }, { at: 1, role: 'sting', voice: {} }];
  const at = (stems) => Object.fromEntries(Object.entries(stems).map(([k, v]) => [k, v.map((r) => rows.indexOf(r))]));
  assert.deepEqual(at(soundStems(rows)), { events: [0, 1, 2], bed: [3, 4], ambience: [5] }, 'a voice that swells in over 0.5 s or more is a bed, a held caused voice is not; music and stings are in no stem');
  for (const none of [[], null, [{ at: 1 }], 'rows', [rows[0], null]]) assert.equal(soundStems(none), null, JSON.stringify(none));
  const alone = new Function(`return (${soundStems.toString()});`)();
  assert.deepEqual(at(alone(rows)), at(soundStems(rows)), 'it runs serialized');
});

test('contact sheet: shotGaps gives each shot its loudest event, bed and ambience level and flags a gap short of the guide', () => {
  // The running sum of a constant-amplitude signal's power, `amp(i)` per sample.
  const squares = (n, amp) => { const s = new Float64Array(n + 1); for (let i = 0; i < n; i++) s[i + 1] = s[i] + amp(i) ** 2; return s; };
  const spans = [{ shot: 'a', start: 0, end: 10 }, { shot: 'b', start: 10, end: 20 }];
  const stems = { rate: 1000, events: squares(2000, (i) => (i < 1000 ? 1 : 0)), bed: squares(2000, () => 0.1), ambience: squares(2000, () => 0.3) };
  const [a, b] = shotGaps(spans, 10, stems);
  assert.deepEqual(a, { shot: 'a', start: 0, end: 10, eventsDb: 0, bedDb: -20, ambienceDb: -10.5, bedGapDb: 20, ambienceGapDb: 10.5, short: ['ambience'] });
  assert.deepEqual(b, { shot: 'b', start: 10, end: 20, eventsDb: null, bedDb: -20, ambienceDb: -10.5, bedGapDb: null, ambienceGapDb: null, short: [] });
  const loud = shotGaps(spans, 10, { ...stems, bed: squares(2000, () => 0.4), ambience: squares(2000, () => 0) })[0];
  assert.deepEqual([loud.bedGapDb, loud.ambienceDb, loud.ambienceGapDb, loud.short], [8, null, null, ['bed']], 'a bed 8 dB under is short; a silent ambience is none');
  // A span shorter than 50 ms is measured whole: 10 loud samples of 30.
  assert.equal(shotGaps([{ shot: 'c', start: 0, end: 3 }], 100, { ...stems, events: squares(2000, (i) => (i < 10 ? 1 : 0)) })[0].eventsDb, -4.8);
  const alone = new Function(`return (${shotGaps.toString()});`)();
  assert.equal(JSON.stringify(alone(spans, 10, stems)), JSON.stringify(shotGaps(spans, 10, stems)), 'it runs serialized');
});

test('contact sheet: silentSpans lists each stretch of 0.5 s or more under -60 dBFS, at the start, between sounds and at the end', () => {
  const squares = (n, amp) => { const s = new Float64Array(n + 1); for (let i = 0; i < n; i++) s[i + 1] = s[i] + amp(i) ** 2; return s; };
  // At 1000 Hz: silent to 1 s, a sound, a 0.3 s gap, a sound, a 0.6 s gap, a sound to 3 s.
  const gappy = squares(3000, (i) => (i < 1000 || (i >= 1500 && i < 1800) || (i >= 2200 && i < 2800) ? 0 : 0.5));
  assert.deepEqual(silentSpans(gappy, 1000), [{ from: 0, to: 1 }, { from: 2.2, to: 2.8 }], 'the 0.3 s gap is a rest, not listed');
  assert.deepEqual(silentSpans(squares(2000, () => 0), 1000), [{ from: 0, to: 2 }], 'a silent track is one stretch');
  assert.deepEqual(silentSpans(squares(2000, (i) => (i < 1300 ? 0.5 : 0)), 1000), [{ from: 1.3, to: 2 }], 'a stretch reaching the end ends with the track');
  assert.deepEqual(silentSpans(squares(1000, () => 0.0005), 1000), [{ from: 0, to: 1 }], 'about -66 dBFS is under the floor');
  assert.deepEqual(silentSpans(squares(1000, () => 0.002), 1000), [], 'about -54 dBFS is above it');
  assert.deepEqual(silentSpans(new Float64Array(1), 1000), [], 'no samples, no stretch');
  const alone = new Function(`return (${silentSpans.toString()});`)();
  assert.equal(JSON.stringify(alone(gappy, 1000)), JSON.stringify(silentSpans(gappy, 1000)), 'it runs serialized');
});

test('contact sheet: a --sound strip shades a plain piece\'s silent opening and the gap between its sounds and lists them in sound.silences', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-silence-'));
  try {
    const file = path.join(dir, 'silence-film.cjs');
    // One square wave over [1, 1.5), [1.8, 2.2) and [2.8, 3) s, and no cues.sounds.
    fs.writeFileSync(file, "module.exports = { name: 'silence-film', size: { w: 64, h: 36 }, seed: 1, time: { duration: 3, hz: 12 },"
      + " draw(g) { g.fillStyle = '#888'; g.fillRect(0, 0, 64, 36); },"
      + " sound(ctx) { const b = ctx.createBuffer(2, ctx.length, ctx.sampleRate);"
      + " for (const [from, to] of [[1, 1.5], [1.8, 2.2], [2.8, 3]]) for (let c = 0; c < 2; c++) { const d = b.getChannelData(c);"
      + " for (let i = Math.round(from * ctx.sampleRate); i < Math.round(to * ctx.sampleRate); i++) d[i] = i % 2 ? -0.5 : 0.5; }"
      + " const n = ctx.createBufferSource(); n.buffer = b; n.connect(ctx.destination); n.start(0); } };\n");
    const external = loadExternal(file);
    const { Context, record } = fakeAudio();
    class Mixing extends Context {
      constructor(...args) { super(...args); this.first = record.nodes.length; }
      async startRendering() {
        const out = await super.startRendering();
        for (const n of record.nodes.slice(this.first).filter((x) => x.kind === 'bufferSource' && x.at !== null)) {
          for (let c = 0; c < out.numberOfChannels; c++) { const o = out.getChannelData(c), d = n.buffer.getChannelData(c); for (let i = 0; i < o.length; i++) o[i] += d[i]; }
        }
        return out;
      }
    }
    const { window, elements, draws } = runStrip({ frames: 6, sound: true }, { OfflineAudioContext: Mixing, Promise, Float32Array, Float64Array, Math }, 'silence-film', [], 0, external);
    for (let i = 0; i < 50 && !window.__sheet; i++) await new Promise((resolve) => setImmediate(resolve));
    const sheet = JSON.parse(JSON.stringify(window.__sheet));
    assert.equal(sheet.sound.error, null);
    assert.deepEqual(sheet.sound.silences, [{ from: 0, to: 1 }, { from: 2.2, to: 2.8 }]);
    const lines = elements.filter((el) => el.tag === 'p' && /^silent /.test(el.textContent || ''));
    assert.deepEqual(lines.map((el) => el.className), ['note flag', 'note flag']);
    assert.match(lines[0].textContent, /^silent 0\.00 to 1\.00 s, from the first frame/);
    assert.match(lines[1].textContent, /^silent 2\.20 to 2\.80 s, between sounds/);
    const shaded = draws.filter((d) => d.fill === 'rgba(120,190,255,0.18)');
    const W = shaded.length && shaded[0].canvas.width;
    assert.deepEqual(shaded.map((d) => d.args), [[0, 16, Math.round(W / 3), 128], [Math.round((2.2 / 3) * W), 16, Math.round((2.8 / 3) * W) - Math.round((2.2 / 3) * W), 128]],
      'each stretch is shaded across the waveform panel');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contact sheet: a --sound strip of a piece that keeps film-scaffold sounds renders events, bed and ambience apart and reports each shot\'s gaps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-gaps-'));
  try {
    const file = path.join(dir, 'gaps-film.cjs');
    // Each row plays one constant-amplitude buffer from `from` to `to` seconds, as
    // the film scaffold's sound() plays exactly the rows in s.cues.sounds.
    fs.writeFileSync(file, "module.exports = { name: 'gaps-film', size: { w: 64, h: 36 }, seed: 1, time: { duration: 2, hz: 12 },"
      + " build: [['plan', (s) => { s.cues = { shots: [{ name: 'a', start: 0, end: 12 }, { name: 'b', start: 12, end: 24 }], sounds: ["
      + " { at: 0.25, voice: { pitch: 220 }, from: 0.25, to: 0.45, amp: 1 }, { at: 0, voice: { attack: 1, hold: 1 }, from: 0, to: 2, amp: 0.2 },"
      + " { at: 0, ambience: { length: 2 }, from: 0, to: 2, amp: 0.15 }, { at: 0, role: 'music', voice: { hold: 2 }, from: 0, to: 2, amp: 0.9 }] }; }]],"
      + " draw(g) { g.fillStyle = '#888'; g.fillRect(0, 0, 64, 36); },"
      + " sound(ctx, s) { for (const r of s.cues.sounds) { const b = ctx.createBuffer(2, ctx.length, ctx.sampleRate);"
      + " for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = Math.round(r.from * ctx.sampleRate); i < Math.round(r.to * ctx.sampleRate); i++) d[i] = i % 2 ? -r.amp : r.amp; }"
      + " const n = ctx.createBufferSource(); n.buffer = b; n.connect(ctx.destination); n.start(0); } } };\n");
    const external = loadExternal(file);
    const { Context, record } = fakeAudio();
    // Sums the buffer sources started on this context only: the page renders four in turn.
    class Mixing extends Context {
      constructor(...args) { super(...args); this.first = record.nodes.length; }
      async startRendering() {
        const out = await super.startRendering();
        for (const n of record.nodes.slice(this.first).filter((x) => x.kind === 'bufferSource' && x.at !== null)) {
          for (let c = 0; c < out.numberOfChannels; c++) { const o = out.getChannelData(c), d = n.buffer.getChannelData(c); for (let i = 0; i < o.length; i++) o[i] += d[i]; }
        }
        return out;
      }
    }
    const { window, elements } = runStrip({ frames: 6, sound: true }, { OfflineAudioContext: Mixing, Promise, Float32Array, Float64Array, Math }, 'gaps-film', [], 0, external);
    for (let i = 0; i < 50 && !window.__sheet; i++) await new Promise((resolve) => setImmediate(resolve));
    const sheet = JSON.parse(JSON.stringify(window.__sheet));
    assert.equal(sheet.sound.error, null);
    assert.equal(sheet.sound.gapsError, undefined);
    assert.equal(record.contexts.length, 4, 'the mix, then the events, the bed and the ambience');
    assert.deepEqual(sheet.sound.gaps, [
      { shot: 'a', start: 0, end: 12, eventsDb: 0, bedDb: -14, ambienceDb: -16.5, bedGapDb: 14, ambienceGapDb: 16.5, short: ['ambience'] },
      { shot: 'b', start: 12, end: 24, eventsDb: null, bedDb: -14, ambienceDb: -16.5, bedGapDb: null, ambienceGapDb: null, short: [] },
    ]);
    const lines = elements.filter((el) => el.tag === 'p' && /^shot /.test(el.textContent || ''));
    assert.deepEqual(lines.map((el) => el.className), ['note flag', 'note']);
    assert.match(lines[0].textContent, /^shot a: events 0\.0 dBFS; bed 14\.0 dB under \(guide 10 to 20\); ambience 16\.5 dB under \(guide 20 or more\); ambience short of the guide/);
    assert.match(lines[1].textContent, /^shot b: events no event voice;/);
    assert.ok(sheet.sound.peakDb > -240, 'the soundtrack above is still the whole mix');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contact sheet: a sound profile gives each event its attack, decay to -20 dB, octave shares and centroid', () => {
  const { events, median } = soundProfile(twoBursts(), 48000);
  assert.equal(events.length, 2, JSON.stringify(events.map((e) => e.seconds)));
  // The envelope is the power over 5 ms around each millisecond, so the event
  // sits about where the 4 ms rise ends, and the 5 ms window adds up to 5 ms to
  // the attack. The decay runs from there, the rise's last dB about 3 ms before
  // the peak, to 20 dB under the peak, 23 ms after it.
  for (const [e, at, hz] of [[events[0], 0.204, 1000], [events[1], 0.604, 4000]]) {
    assert.ok(Math.abs(e.seconds - at) <= 0.006, `peak at ${e.seconds} s, not ${at}`);
    assert.ok(e.attackMs >= 4 && e.attackMs <= 9, `attack ${e.attackMs} ms`);
    assert.ok(Math.abs(e.decayMs - 26) <= 2, `decay to -20 dB ${e.decayMs} ms`);
    assert.ok(e.octaves[hz] > 0.9, `${hz} Hz holds ${e.octaves[hz]} of the power`);
    const sum = Object.values(e.octaves).reduce((s, v) => s + v, 0);
    assert.ok(Math.abs(sum - 1) <= 0.01, `shares sum to ${sum}`);
    assert.ok(Math.abs(e.centroidHz - hz) <= hz * 0.05, `centroid ${e.centroidHz} Hz`);
  }
  assert.deepEqual(Object.keys(events[0].octaves), ['31', '63', '125', '250', '500', '1000', '2000', '4000', '8000', '16000']);
  assert.ok(events[0].peakDb - events[1].peakDb > 5, 'the louder burst peaks higher');
  assert.ok(Math.abs(median.decayMs - 26) <= 2 && median.attackMs === +((events[0].attackMs + events[1].attackMs) / 2).toFixed(1), JSON.stringify(median));
  assert.ok(Math.abs(median.octaves['1000'] - 0.5) <= 0.05, 'a band\'s median share is over every event');
  // The span is not tapered at its start, so a bright onset keeps its share: a
  // 2 ms white-noise click, with about 94% of its power above the 2000 Hz
  // band's lower edge (1414 Hz), before a 200 Hz tail.
  let state = 1;
  const noise = Float32Array.from({ length: 96 }, () => { state = (state * 16807) % 2147483647; return state / 2147483647 * 2 - 1; });
  const [struck] = buffer48k(1, (t) => { const u = t - 0.2; return u < 0 ? 0 : 0.5 * Math.exp(-u / 0.03) * Math.sin(2 * Math.PI * 200 * u); });
  noise.forEach((v, i) => { struck[9600 + i] += 0.9 * v; });
  const clickShare = noise.reduce((s, v) => s + (0.9 * v) ** 2, 0) / struck.reduce((s, v) => s + v * v, 0);
  const [hit] = soundProfile([struck], 48000).events;
  const bright = ['2000', '4000', '8000', '16000'].reduce((s, key) => s + hit.octaves[key], 0);
  assert.ok(bright >= 0.85 * clickShare && bright <= clickShare, `bands from 2000 Hz hold ${bright}, the click ${clickShare.toFixed(3)} of the power`);
  // A sound that rises and then holds its level peaks where its rise ends, not
  // at whichever ripple of its sustain stands highest: a tone, a chord and white
  // noise, each a 4 ms rise at 0.3 s held to 0.7 s, give one event with the
  // same attack as a burst and a decay through the hold.
  const held = (t) => { const u = t - 0.3; return u < 0 || u > 0.4 ? 0 : Math.min(1, u / 0.004); };
  state = 1;
  for (const [name, wave] of [
    ['a held tone', (t) => 0.5 * Math.sin(2 * Math.PI * 1000 * t)],
    ['a held chord', (t) => 0.3 * [262, 330, 392].reduce((s, hz) => s + Math.sin(2 * Math.PI * hz * t), 0)],
    ['held noise', () => { state = (state * 16807) % 2147483647; return state / 2147483647 - 0.5; }],
  ]) {
    const found = soundProfile(buffer48k(1, (t) => held(t) * wave(t)), 48000).events;
    assert.equal(found.length, 1, `${name}: events at ${JSON.stringify(found.map((e) => e.seconds))}`);
    assert.ok(found[0].attackMs >= 4 && found[0].attackMs <= 9, `${name}: attack ${found[0].attackMs} ms`);
    assert.ok(Math.abs(found[0].decayMs - 400) <= 10, `${name}: decay ${found[0].decayMs} ms through the hold`);
  }
  // A sound that does not rise sharply is no event: tones faded in over 300 ms,
  // down to 15 Hz, whose ripple in the 5 ms envelope the 25 ms mean evens out, and silence.
  for (const hz of [15, 20, 27, 30, 60, 220]) {
    assert.deepEqual(soundProfile(buffer48k(2, (t) => Math.min(1, t / 0.3) * 0.5 * Math.sin(2 * Math.PI * hz * t)), 48000).events, [], `${hz} Hz tone`);
  }
  const none = { events: [], median: { attackMs: null, decayMs: null, centroidHz: null, octaves: null } };
  assert.deepEqual(soundProfile(buffer48k(1, () => 0), 48000), none, 'silence');
  assert.deepEqual(soundProfile([], 48000), none, 'no channels');
  // Levels are the channels' mean power, so antiphase does not cancel.
  const [left] = twoBursts();
  const anti = soundProfile([left, left.map((v) => -v)], 48000).events;
  assert.deepEqual(anti.map((e) => [e.seconds, e.decayMs]), events.map((e) => [e.seconds, e.decayMs]));
});

test('contact sheet: a sound profile measures the event itself over a bed, after an earlier tail and in a track that starts with sound', () => {
  const hit = (t, at, a = 0.8, hz = 4000, tau = 0.01) => burst(t, at, hz, a, tau);
  const alone = soundProfile(buffer48k(2.5, (t) => hit(t, 1.5) + hit(t, 2)), 48000).events;
  // A 200 Hz bed 14 dB under the hits, faded in over 1 s: each hit is measured
  // from where it rises out of the bed to where it falls back into it, not from
  // the bed's own -20 dB point a second earlier or over 170 ms of bed.
  const bed = soundProfile(buffer48k(2.5, (t) => Math.min(1, t) * 0.16 * Math.sin(2 * Math.PI * 200 * t) + hit(t, 1.5) + hit(t, 2)), 48000).events;
  assert.deepEqual(bed.map((e) => e.seconds), alone.map((e) => e.seconds), 'the bed adds no event and moves none');
  for (const e of bed) {
    assert.ok(e.attackMs <= 10, `attack ${e.attackMs} ms over the bed, ${alone[0].attackMs} alone`);
    assert.equal(e.decayMs, null, 'the bed holds the envelope within 20 dB of the peak');
    assert.ok(e.octaves['4000'] >= 0.85 && e.octaves['250'] <= 0.1, `over the bed 4000 Hz holds ${e.octaves['4000']}, 250 Hz ${e.octaves['250']}`);
    assert.ok(Math.abs(e.centroidHz - 4000) <= 500, `centroid ${e.centroidHz} Hz over the bed`);
  }
  // A bright hit over a loud low bed, the 4000 Hz hit at 0.8 over a steady 40 Hz
  // bed at 0.3, rises only about 9 dB in the whole signal but far more in its
  // first difference: it is an event where the same hit alone is, its attack
  // within 1 ms and most of its power at 4000 Hz.
  const [lone] = soundProfile(buffer48k(1, (t) => hit(t, 0.3)), 48000).events;
  // The hit alone is measured as before the first difference was looked at: its
  // peak 3 ms after the 4 ms rise, attack 5 ms, decay 26 ms, all its power at 4000 Hz.
  assert.ok(lone.seconds === 0.303 && Math.abs(lone.peakDb + 6.5) <= 0.1 && lone.attackMs === 5 && Math.abs(lone.decayMs - 26) <= 1
    && lone.octaves['4000'] >= 0.99 && Math.abs(lone.centroidHz - 4000) <= 10, `the hit alone: ${JSON.stringify(lone)}`);
  const loud = soundProfile(buffer48k(1, (t) => 0.3 * Math.sin(2 * Math.PI * 40 * t) + hit(t, 0.3)), 48000).events;
  assert.equal(loud.length, 1, `a bright hit over a loud low bed: events at ${JSON.stringify(loud.map((e) => e.seconds))}`);
  assert.ok(Math.abs(loud[0].seconds - lone.seconds) <= 0.002 && Math.abs(loud[0].attackMs - lone.attackMs) <= 1 && loud[0].octaves['4000'] >= 0.6,
    `a bright hit over a loud low bed: ${JSON.stringify(loud[0])}, alone ${JSON.stringify(lone)}`);
  // The same at 0.8, 0.3, 0.2 and 0.1, whose whole signal tops the bed's
  // ripple at some onsets or none, at onsets across a period of the ripple and
  // at the first sample: one event each, where the hit alone peaks, its attack within 2 ms.
  for (const a of [0.8, 0.3, 0.2, 0.1]) {
    for (const at of [0, 0.3, 0.3031, 0.3063, 0.3094, 0.3125]) {
      const [quiet] = soundProfile(buffer48k(1, (t) => hit(t, at, a)), 48000).events;
      const found = soundProfile(buffer48k(1, (t) => 0.3 * Math.sin(2 * Math.PI * 40 * t) + hit(t, at, a)), 48000).events;
      assert.ok(found.length === 1 && Math.abs(found[0].seconds - quiet.seconds) <= 0.002 && Math.abs(found[0].attackMs - quiet.attackMs) <= 2,
        `a ${a} hit at ${at} s over a loud low bed: ${JSON.stringify(found.map((e) => [e.seconds, e.attackMs]))}, alone ${[quiet.seconds, quiet.attackMs]}`);
    }
  }
  // The same hit over a low hit's decaying tail, a 50 Hz hit at 0.9 with an
  // amplitude tau of 30 or 60 ms, then a 6 kHz hit at 0.1 or 0.05, 60 or 100 ms
  // later, outside the low hit's 50 ms and under its tail at 100 ms: two events.
  for (const tau of [0.03, 0.06]) {
    for (const [a, dt] of [[0.1, 0.06], [0.05, 0.06], [0.1, 0.1], [0.05, 0.1]]) {
      const found = soundProfile(buffer48k(1, (t) => hit(t, 0.2, 0.9, 50, tau) + hit(t, 0.2 + dt, a, 6000, 0.008)), 48000).events;
      assert.ok(found.length === 2 && found[0].seconds === 0.204 && Math.abs(found[1].seconds - 0.204 - dt) <= 0.002,
        `a ${a} 6 kHz hit ${dt} s after a 50 Hz hit with tau ${tau}: ${JSON.stringify(found.map((e) => [e.seconds, e.attackMs]))}`);
    }
  }
  // The first difference adds no event of its own: the bed starting at any
  // phase, its first sample 0 or 0.3, and the bed cut off, dropped to a third,
  // raised to three times its level, flipped in phase or cut to an equal 60 Hz
  // tone on a non-zero sample mid-track, one step in the first difference, are
  // no events, whether the whole signal's power falls, holds or rises across them.
  for (const phase of [0, Math.PI / 2]) {
    assert.deepEqual(soundProfile(buffer48k(1, (t) => 0.3 * Math.sin(2 * Math.PI * 40 * t + phase)), 48000).events, [], `a steady 40 Hz bed at phase ${phase}`);
  }
  for (const after of [0, 1 / 3, 3, -1]) {
    assert.deepEqual(soundProfile(buffer48k(1, (t) => (t < 0.5062 ? 1 : after) * 0.3 * Math.sin(2 * Math.PI * 40 * t)), 48000).events, [], `a 40 Hz bed stepping to ${after} of its level mid-track`);
  }
  assert.deepEqual(soundProfile(buffer48k(1, (t) => 0.3 * Math.sin(2 * Math.PI * (t < 0.5062 ? 40 : 60) * t)), 48000).events, [], 'a 40 Hz bed cut to a 60 Hz tone at its level mid-track');
  // A hit that starts abruptly over the bed is one event at either phase: on a
  // sample away from zero (cos) it opens with one step, as a cut does, and then sounds.
  for (const [hz, a] of [[1000, 0.1], [1000, 0.2], [500, 0.2]]) {
    for (const [phase, wave] of [['cos', Math.cos], ['sin', Math.sin]]) {
      const abrupt = soundProfile(buffer48k(1, (t) => 0.3 * Math.sin(2 * Math.PI * 40 * t) + (t < 0.3 ? 0 : a * Math.exp(-(t - 0.3) / 0.010) * wave(2 * Math.PI * hz * (t - 0.3)))), 48000).events;
      assert.ok(abrupt.length === 1 && Math.abs(abrupt[0].seconds - 0.3) < 0.01, `an abrupt ${hz} Hz hit at ${a}, ${phase} onset: events at ${JSON.stringify(abrupt.map((e) => e.seconds))}`);
    }
  }
  // A 250 Hz hit whose tail (power down 20 dB in 138 ms) is still within 20 dB of
  // the 4000 Hz hit 100 ms later: the second event starts where it rises out of the tail.
  const [, tailed] = soundProfile(buffer48k(1, (t) => hit(t, 0.2, 0.4, 250, 0.06) + hit(t, 0.3)), 48000).events;
  assert.ok(tailed.attackMs <= 10, `attack ${tailed.attackMs} ms after a tail`);
  assert.ok(tailed.octaves['4000'] >= 0.95 && tailed.octaves['250'] <= 0.05, `after a tail 4000 Hz holds ${tailed.octaves['4000']}, 250 Hz ${tailed.octaves['250']}`);
  assert.ok(Math.abs(tailed.centroidHz - 4000) <= 200, `centroid ${tailed.centroidHz} Hz after a tail`);
  // Sound already there at the track's start that holds its level is no event:
  // room tone 45 dB under two hits, or a steady bed. A hit that starts at the
  // first sample or a few ms in is one, as is a hit 30 ms in.
  let state = 7;
  const noise = () => { state = (state * 16807) % 2147483647; return (state / 2147483647) * 2 - 1; };
  const times = (events) => events.map((e) => e.seconds);
  assert.deepEqual(times(soundProfile(buffer48k(2, (t) => 0.0045 * noise() + hit(t, 0.5) + hit(t, 1.2)), 48000).events), [0.503, 1.204], 'room tone from the first sample');
  assert.deepEqual(times(soundProfile(buffer48k(1, (t) => 0.16 * Math.sin(2 * Math.PI * 200 * t) + hit(t, 0.5)), 48000).events), [0.503], 'a bed from the first sample');
  for (const [at, peak] of [[0, 0.004], [0.002, 0.005], [0.005, 0.009], [0.008, 0.011]]) {
    assert.deepEqual(times(soundProfile(buffer48k(1, (t) => hit(t, at) + hit(t, 0.5)), 48000).events), [peak, 0.503], `a hit ${at * 1000} ms in`);
  }
  const [first] = soundProfile(buffer48k(0.5, (t) => hit(t, 0, 0.8, 800, 0.05)), 48000).events;
  assert.ok(first && first.attackMs <= 6 && Math.abs(first.decayMs - 118) <= 3 && first.octaves['1000'] >= 0.9, `an 800 Hz one-shot from the first sample: ${JSON.stringify(first)}`);
  assert.deepEqual(times(soundProfile(buffer48k(1, (t) => hit(t, 0.03) + hit(t, 0.5)), 48000).events), [0.034, 0.503], 'a hit 30 ms in');
  // A hit at the first sample over a steady 200 Hz bed is measured over the
  // level it falls back to, as the same hit 300 ms in is, not over silence:
  // each octave's share within 0.02 of the later hit's.
  const bedTone = (t) => 0.16 * Math.sin(2 * Math.PI * 200 * t);
  const [atStart] = soundProfile(buffer48k(1, (t) => bedTone(t) + hit(t, 0)), 48000).events;
  const [later] = soundProfile(buffer48k(1, (t) => bedTone(t) + hit(t, 0.3)), 48000).events;
  assert.ok(atStart && later, 'both hits over the bed are events');
  for (const key of Object.keys(later.octaves)) {
    assert.ok(Math.abs(atStart.octaves[key] - later.octaves[key]) <= 0.02, `${key} Hz: ${atStart.octaves[key]} at the first sample, ${later.octaves[key]} 300 ms in`);
  }
  // A long one-shot trimmed to its hit, an 800 Hz decay with tau 0.5 s (power
  // down 8.7 dB in 500 ms), is an event, while a bed or noise that holds 1 s and
  // then fades out is none.
  const [long] = soundProfile(buffer48k(2, (t) => hit(t, 0, 0.8, 800, 0.5)), 48000).events;
  assert.ok(long && long.seconds <= 0.006 && Math.abs(long.decayMs - 1154) <= 10 && long.octaves['1000'] >= 0.9, `a long one-shot from the first sample: ${JSON.stringify(long)}`);
  // The same long one-shot over a 200 Hz bed (falling back into it after
  // about 1.3 s) is measured at the first sample as it is 300 ms in: its decay
  // and octave shares alike, its attack within 1 ms.
  const quietBed = (t) => 0.05 * Math.sin(2 * Math.PI * 200 * t);
  const [longStart] = soundProfile(buffer48k(2, (t) => quietBed(t) + hit(t, 0, 0.8, 800, 0.5)), 48000).events;
  const [longLater] = soundProfile(buffer48k(2.3, (t) => quietBed(t) + hit(t, 0.3, 0.8, 800, 0.5)), 48000).events;
  assert.ok(longStart && longLater && Math.abs(longStart.attackMs - longLater.attackMs) <= 1 && longStart.decayMs === longLater.decayMs, `a long one-shot over a bed: ${JSON.stringify(longStart)} at the first sample, ${JSON.stringify(longLater)} 300 ms in`);
  for (const key of Object.keys(longLater.octaves)) {
    assert.ok(Math.abs(longStart.octaves[key] - longLater.octaves[key]) <= 0.02, `${key} Hz: ${longStart.octaves[key]} at the first sample, ${longLater.octaves[key]} 300 ms in`);
  }
  // A hit at the first sample followed by a second before the first has fallen
  // 12 dB, a flam (800 Hz, tau 60 ms, then 30 ms at 0.1 s), or by three more
  // 90 ms apart, a roll, alone or over the bed: the first hit is still an event,
  // and over the bed each hit of the roll is one, as it is alone.
  const flam = (t) => burst(t, 0, 800, 0.8, 0.06) + burst(t, 0.1, 800, 0.5, 0.03);
  const roll = (t) => [0, 0.09, 0.18, 0.27].reduce((sum, at) => sum + burst(t, at, 800, 0.8, 0.04), 0);
  assert.deepEqual(times(soundProfile(buffer48k(1, flam), 48000).events), [0.004], 'a flam at the first sample');
  assert.deepEqual(times(soundProfile(buffer48k(1, (t) => bedTone(t) + flam(t)), 48000).events), [0.004], 'a flam at the first sample over a bed');
  assert.deepEqual(times(soundProfile(buffer48k(1, (t) => bedTone(t) + roll(t)), 48000).events), [0.004, 0.095, 0.184, 0.275], 'a roll at the first sample over a bed');
  const fade = (t) => (t < 1 ? 1 : Math.max(0, 2 - t));
  assert.deepEqual(times(soundProfile(buffer48k(2.5, (t) => fade(t) * bedTone(t)), 48000).events), [], 'a bed that holds, then fades');
  assert.deepEqual(times(soundProfile(buffer48k(2.5, (t) => fade(t) * 0.2 * noise()), 48000).events), [], 'noise that holds, then fades');
  // A bed that fades steadily from its first sample, over 2, 5 or 20 s, falls
  // 12 dB from its peak, so it counts as one event at the start, its decay
  // ending 20 dB under the peak, at 90% of the fade.
  for (const s of [2, 5, 20]) {
    const events = soundProfile(buffer48k(s, (t) => (1 - t / s) * bedTone(t)), 48000).events;
    assert.deepEqual(events.map((e) => [e.seconds, e.decayMs]), [[0.002, s * 900]], `a bed fading out over ${s} s from the first sample`);
  }
});

test('contact sheet: --sound-reference needs --sound, --json and a sound file', async (t) => {
  assert.deepEqual(parseArgs(['readout', '--frames', '3', '--sound', '--json', '--sound-reference', 'ref.mp3']).soundReference, { file: 'ref.mp3' });
  assert.equal('soundReference' in parseArgs(['readout', '--frames', '3', '--sound', '--json']), false, 'without it the args are unchanged');
  const strip = ['readout', '--frames', '3'];
  const refusals = [
    [[...strip, '--sound', '--json', '--sound-reference', 'ref.txt'], '--sound-reference needs a sound file: .wav, .mp3, .m4a, .aac, .ogg, .opus or .flac, got ref.txt'],
    [[...strip, '--sound', '--json', '--sound-reference'], '--sound-reference needs a sound file: .wav, .mp3, .m4a, .aac, .ogg, .opus or .flac, got nothing'],
    [[...strip, '--sound', '--json', '--sound-reference', 'a.wav', '--sound-reference', 'b.wav'], 'use --sound-reference only once'],
    [[...strip, '--json', '--sound-reference', 'a.wav'], '--sound-reference is measured beside the strip\'s soundtrack; add --sound'],
    [[...strip, '--sound', '--sound-reference', 'a.wav'], '--sound-reference reports its profile in the sheet\'s JSON; add --json'],
  ];
  for (const [bad, cause] of refusals) {
    await t.test(bad.join(' '), () => assert.throws(() => parseArgs(bad), { message: `seeds: ${cause}\n${USAGE}` }));
  }
});

test('contact sheet: soundProfile serialized after SOUND_HELPERS runs alone and matches the direct call', () => {
  const channels = twoBursts();
  const alone = new Function(`${SOUND_HELPERS}\nreturn (${soundProfile.toString()});`)();
  assert.equal(JSON.stringify(alone(channels, 48000)), JSON.stringify(soundProfile(channels, 48000)));
});

test('contact sheet: levelText says the film export\'s level, and runs alone as the page serializes it', () => {
  const alone = new Function(`return (${levelText.toString()});`)();
  for (const [level, said] of [
    [{ lufs: null, gain: 0, limited: 0 }, 'silent, kept as rendered'],
    [{ lufs: -14, gain: 3.2, limited: 0 }, 'gain 3.2 dB, -14 LUFS'],
    [{ lufs: -14.1, gain: 9.5, limited: 4.6 }, 'gain 9.5 dB, limited by up to 4.6 dB, -14.1 LUFS'],
  ]) {
    assert.equal(levelText(level), said);
    assert.equal(alone(level), said);
  }
  assert.match(page(['readout'], 3, 1, [], null, null, { frames: 3, sound: true }), /levelText\(L\)/);
});

test('contact sheet: failureText names each distinct error with the cells it hit, at most three', () => {
  const cell = (seed, frame, error) => ({ name: 'p', seed, frame, seconds: frame / 24, error });
  const strip = { strip: { hz: 24 }, cells: [cell(1, 0, 'a'), cell(1, 12, null), cell(1, 24, 'a'), cell(1, 36, 'b')] };
  assert.deepEqual(failureText(strip), ['failed: a -- p seed 1 frame 0 (0.000 s), p seed 1 frame 24 (1.000 s)', 'failed: b -- p seed 1 frame 36 (1.500 s)']);
  const sweep = { strip: null, cells: ['a', 'b', 'c', 'd', 'e'].map((e, i) => ({ name: 'p', seed: i + 1, error: e })), sound: { error: 's' } };
  assert.deepEqual(failureText(sweep), ['failed: a -- p seed 1', 'failed: b -- p seed 2', 'failed: c -- p seed 3', '... and 3 more distinct errors; --json gives each cell\'s in cells[].error']);
  assert.deepEqual(failureText({ strip: null, cells: [], sound: { error: 'no sound' } }), ['failed: no sound -- the soundtrack']);
  // A --param sweep draws every cell at one seed: its values tell the failed cells apart.
  const swept = { strip: null, cells: [0.25, 0.5, 0.75].map((x) => ({ name: 'p', seed: 1, params: { x, mode: 'a' }, error: x > 0.3 ? 'a' : null })) };
  assert.deepEqual(failureText(swept), ['failed: a -- p seed 1 x=0.5 mode=a, p seed 1 x=0.75 mode=a']);
});

test('contact sheet: the --sound strip page\'s sound functions run alone and match the direct calls', () => {
  // The source the page puts between stripFlags and its main function, run with nothing else.
  const html = page(['readout'], 3, 1, [], null, null, { frames: 3, sound: true });
  const from = html.indexOf(stripFlags.toString()) + stripFlags.toString().length, to = html.indexOf('(function () {\n  var req');
  assert.ok(from > 0 && to > from, 'the page holds its sound code after stripFlags');
  const run = new Function(`${html.slice(from, to)}\nreturn function (channels) { return [soundPicture(channels, 48000, 50, 96), soundProfile(channels, 48000)]; };`)();
  const channels = twoBursts();
  const alone = JSON.stringify(run(channels)), direct = JSON.stringify([soundPicture(channels, 48000, 50, 96), soundProfile(channels, 48000)]);
  // Compared by equality and length, so a failure prints no large value.
  assert.ok(alone === direct, `standalone ${alone.length} characters, direct ${direct.length}`);
});

test('contact sheet: --sound-reference is decoded in Edge and measured as the soundtrack is, and nothing of it is kept', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-sound-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'x.wav');
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 4]));
  const channels = twoBursts();
  // The page's expressions run in one context standing in for Edge, whose decoder hands back the two bursts.
  const edgeWith = (decode) => async (html, options, work) => {
    assert.deepEqual([...options.file], [1, 2, 3, 4], 'the file reaches the page only as the bytes served at /file');
    const context = vm.createContext({
      location: { protocol: 'http:' }, document: { readyState: 'complete' },
      fetch: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }),
      OfflineAudioContext: class { decodeAudioData() { return decode(); } },
    });
    const client = { send: async (method, { expression }) => ({ result: { value: await vm.runInContext(expression, context) } }) };
    return work(client, { errors: [], phase: null });
  };
  const decoded = { numberOfChannels: 2, sampleRate: 48000, length: 48000, duration: 1, getChannelData: (i) => channels[i] };
  const sound = await measureSound(file, undefined, edgeWith(async () => decoded));
  assert.deepEqual(sound, { file: 'x.wav', bytes: 4, seconds: 1, rate: 48000, channels: 2, profile: soundProfile(channels, 48000) });
  await assert.rejects(measureSound(file, undefined, edgeWith(async () => { throw new Error('Unable to decode audio data'); })),
    /^Error: seeds: --sound-reference cannot decode x\.wav: Unable to decode audio data\n/);
  await assert.rejects(measureSound(file, undefined, edgeWith(async () => ({ ...decoded, length: 0, duration: 0, getChannelData: () => new Float32Array(0) }))),
    /^Error: seeds: --sound-reference x\.wav holds no samples\n/);
  await assert.rejects(measureSound(path.join(dir, 'missing.wav'), undefined, edgeWith(async () => decoded)), /--sound-reference cannot read .*missing\.wav: ENOENT/);
  // The strip page carries those numbers into window.__sheet.sound.reference, even when its soundtrack fails.
  const reference = { ...sound, file: 'a</script>.wav' };
  for (const fails of [false, true]) {
    const { Context } = fakeAudio();
    const html = page(['readout'], 3, 1, [], null, null, { frames: 3, sound: true }, null, null, null, reference);
    assert.doesNotMatch(html, /a<\/script>/, 'the file name cannot close the page script');
    const { window } = runStrip({ frames: 3, sound: true }, { OfflineAudioContext: fails ? class { constructor() { throw new Error('no audio'); } } : Context, Promise, Float32Array, Float64Array, Math },
      'readout', [], 3, null, null, null, null, null, reference);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(window.__sheet.sound.error !== null, fails, String(window.__sheet.sound.error));
    assert.deepEqual(JSON.parse(JSON.stringify(window.__sheet.sound.reference)), reference, fails ? 'a failed soundtrack' : 'a drawn soundtrack');
  }
});
});
