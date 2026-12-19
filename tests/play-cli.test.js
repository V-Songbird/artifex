'use strict';

// Scripted sessions: --events and --ticks play an interactive piece's session
// headless, in Node, for still, film, flashes and seeds strips, with no
// play.targets and no session saved in the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PIECE = path.join(ROOT, 'tools/fixtures/play-piece.cjs');
const play = require('../core/play.js');
const { validate } = require('../core/piece.js');
const { loadExternal } = require('../tools/piece-input.js');
const still = require('../tools/still-cli.js');
const film = require('../tools/film-cli.js');
const flash = require('../tools/flash-cli.js');
const sheet = require('../tools/contact-sheet.js');

const ROWS = [[1, 'down', 40, 30], [2, 'up', 40, 30], [5, 'key', 'Enter', true], [6, 'key', 'Enter', false]];

test('a scripted session plays the rows given, for the ticks given, and replays to the same log and digest', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-scripted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'shot.png');
  const target = still.stillTarget(still.parseArgs([PIECE, '--events', JSON.stringify(ROWS), '--ticks', '12', '--at', '0.1', '--out', out]), ROOT);
  const s = target.session;
  assert.equal(s.scripted, true);
  assert.equal(s.auto, undefined);
  assert.equal(s.name, 'shot-auto.session.json');
  assert.equal(s.beside, path.join(dir, 'shot-auto.session.json'));
  assert.equal(target.file, out);
  assert.equal(s.file.ticks, 12);
  assert.deepEqual(s.file.log, ROWS);
  assert.equal(s.file.seed, 1);
  const loaded = loadExternal(PIECE, ROOT).piece;
  // The two marks dropped (the press and Enter) are in the state the session reached.
  assert.equal(play.rerun(loaded, s.file).state.marks.length, 2);
  // Replay reads the session beside the file and runs it again: the same log, so the same digest.
  const again = play.rerun(loaded, JSON.parse(s.text)).save();
  assert.deepEqual(again, s.file);
  assert.equal(play.digest(again.log), play.digest(ROWS));
  assert.equal(s.film.time.duration, 13 / 60);
  // --at 0.1 is tick 6 of the film's 13 frames.
  assert.equal(target.t, 6 / 12);
});

test('still writes a scripted session beside its frame, where replay reads it, holding the log the frame was drawn from', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-scripted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let drawnFrom = null;
  // A stand-in for Edge: the frame's bytes and the manifest the film of the session records.
  const draw = async (target) => {
    drawnFrom = target.session;
    return { bytes: Buffer.from('png'), manifest: { piece: target.name, seed: target.session.file.seed, size: target.piece.size } };
  };
  await still.main([PIECE, '--events', JSON.stringify(ROWS), '--ticks', '9', '--at', '0.05', '--out', 'frame.png'], draw, dir, () => {});
  const kept = JSON.parse(fs.readFileSync(path.join(dir, 'frame-auto.session.json'), 'utf8'));
  assert.deepEqual(kept, drawnFrom.file);
  assert.deepEqual([kept.ticks, kept.log], [9, ROWS]);
  assert.equal(fs.existsSync(path.join(dir, 'frame.png')), true);
});

test('a scripted session reads its rows from a file, ends at the last row without --ticks, and plays --ticks alone with no input, at --seed', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-scripted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rows = path.join(dir, 'taps.json');
  fs.writeFileSync(rows, JSON.stringify(ROWS));
  const fromFile = still.stillTarget(still.parseArgs([PIECE, '--events', rows, '--out', path.join(dir, 'a.png')]), dir).session;
  assert.equal(fromFile.file.ticks, 6);
  assert.deepEqual(fromFile.file.log, ROWS);
  const idle = still.stillTarget(still.parseArgs([PIECE, '--ticks', '30', '--seed', '9', '--out', path.join(dir, 'b.png')]), dir).session;
  assert.equal(idle.file.ticks, 30);
  assert.deepEqual(idle.file.log, []);
  assert.equal(idle.file.seed, 9);
  // Moves within one tick fold to the last, as the page records them, so the saved log is the played one.
  const moves = still.stillTarget(still.parseArgs([PIECE, '--events', '[[1,"move",1,1],[1,"move",2,2]]', '--out', path.join(dir, 'c.png')]), dir).session;
  assert.deepEqual(moves.file.log, [[1, 'move', 2, 2]]);
});

test('film, flashes and seeds strips take a scripted session of an interactive piece without play.targets', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-scripted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const args = ['--events', JSON.stringify(ROWS), '--ticks', '20'];
  const ft = film.filmTarget(film.parseArgs([PIECE, ...args, '--out', path.join(dir, 'clip.mp4')]), ROOT);
  assert.equal(ft.session.name, 'clip-auto.session.json');
  assert.equal(ft.session.beside, path.join(dir, 'clip-auto.session.json'));
  assert.equal(ft.session.file.ticks, 20);
  const fl = flash.flashTarget(flash.parseArgs([PIECE, ...args, '--out', path.join(dir, 'count-flashes.png')]), ROOT);
  assert.equal(fl.session.name, 'count-auto.session.json');
  assert.deepEqual(fl.session.file.log, ROWS);
  const parsed = sheet.parseArgs([PIECE, '--frames', '4', ...args]);
  assert.deepEqual(parsed.strip.script, { events: JSON.stringify(ROWS), ticks: 20 });
  const layout = sheet.planStrip(validate(require(PIECE)), parsed.strip);
  assert.equal(layout.cells.length, 4);
  assert.equal(layout.frames, 21);
});

test('scripted sessions: every refusal is named, then the usage line', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-scripted-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'broken.json'), '[');
  fs.writeFileSync(path.join(dir, 'round.session.json'), JSON.stringify(play.session(require(PIECE)).save()));
  const stillOf = (...args) => still.stillTarget(still.parseArgs([PIECE, '--out', path.join(dir, 'x.png'), ...args]), dir);
  const cases = [
    [() => still.parseArgs([PIECE, '--events']), /^Error: still: --events needs a file of \[tick, kind, \.\.\.values\] rows, or the rows as JSON/],
    [() => still.parseArgs([PIECE, '--ticks', '1.5']), /^Error: still: --ticks takes a whole number of ticks from 0 to 216000, got 1\.5\n/],
    [() => still.parseArgs([PIECE, '--ticks', '216001']), /^Error: still: --ticks takes a whole number of ticks from 0 to 216000, got 216001\n/],
    [() => still.parseArgs([PIECE, '--ticks', '2', '--ticks', '3']), /^Error: still: give --ticks only once\n/],
    [() => still.parseArgs([PIECE, '--ticks', '2', '--check']), /^Error: still: give --check only without --events and --ticks/],
    [() => still.parseArgs([PIECE, '--ticks', '2', '--at', '0,1']), /^Error: still: give one --at with --events and --ticks/],
    [() => stillOf('--ticks', '2', '--session', 'round.session.json'), /^Error: still: give --session or --events and --ticks, not both/],
    [() => stillOf('--ticks', '2', '--box', '160x120'), /^Error: still: give --box or --events and --ticks, not both/],
    [() => still.stillTarget(still.parseArgs(['specimen', '--ticks', '2', '--out', path.join(dir, 's.png')]), dir), /^Error: still: specimen declares no play, so --events and --ticks have no session to drive\n/],
    [() => stillOf('--events', 'missing.json'), /^Error: still: --events: no events file at .*missing\.json; give a file/],
    [() => stillOf('--events', 'broken.json'), /^Error: still: --events: .*broken\.json is not JSON: /],
    [() => stillOf('--events', '[1'), /^Error: still: --events is not JSON: /],
    [() => stillOf('--events', '{"log":[]}'), /^Error: still: --events: no events file at /],
    [() => stillOf('--events', '[[1,"tap",1,1]]'), /^Error: still: --events: session: log row 0 has kind "tap"; a row is down, move, up, key or action\n/],
    [() => stillOf('--events', '[[3,"down",1,1],[2,"up",1,1]]'), /^Error: still: --events: session: log row 1 is at tick 2, before row 0's tick 3/],
    [() => stillOf('--events', '[[0,"down",1,1]]'), /^Error: still: --events: session: log row 0 is at tick 0; ticks start at 1\n/],
    [() => stillOf('--events', '[[5,"down",1,1]]', '--ticks', '3'), /^Error: still: --events: session: log row 0 is at tick 5, after the session's 3 ticks\n/],
    [() => stillOf('--events', '[[1,"action","a","b"]]'), /^Error: still: --events: session: log row 0 is a panel action and play-piece declares no play.panel\n/],
    [() => film.filmTarget(film.parseArgs([PIECE, '--ticks', '2', '--reframe', '0:160x120']), dir), /^Error: film: give --reframe or --events and --ticks, not both/],
    [() => flash.flashTarget(flash.parseArgs([PIECE, '--ticks', '2', '--box', '160x120']), dir), /^Error: flashes: give --box or --events and --ticks, not both/],
    [() => sheet.parseArgs([PIECE, '--ticks', '2']), /^Error: seeds: --events and --ticks script a session drawn as a time strip; add --frames/],
    [() => sheet.parseArgs([PIECE, '--frames', '3', '--ticks', '2', '--session', 'round.session.json']), /^Error: seeds: give --session or --events and --ticks, not both/],
  ];
  for (const [run, error] of cases) {
    await t.test(String(error), () => assert.throws(run, error));
  }
});
