'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  page, parseArgs, planStrip, measureFrame, sheetStem, refuseSheet, USAGE, HELP_ALL, contactList, CONTACT_WINDOW, MAX_CONTACTS, recordMarks, paintOrder, layerSwaps, partCover, figureFill, silhouette, PAINT, armatureList, jointFaults, armatureText, ARMATURE_RULES,
} = require('../tools/contact-sheet.js');
const { playheads, drawFrame } = require('../core/render.js');
const { loadExternal } = require('../tools/piece-input.js');
const { validate, solve } = require('../core/piece.js');
const { pose } = require('../core/armature.js');
const EXAMPLES = require('../examples/index.js');
const { nullSurface } = require('../tools/bench.js');
const { fakeCanvas } = require('./fake-media.js');
const { near, runStrip, touchingExternal, touching } = require('./contact-sheet-helpers.js');

const rodChain = (bends = [], { lengths = [40, 40], root = [0, 0, 0], ...more } = {}) => ({
  name: 'chain', view: {}, front: false, limits: {}, reasons: {}, planted: null, ...more,
  segments: pose(root, { forward: [0, 1, 0], side: [1, 0, 0] }, lengths.map((length, i) => ({ length, radius: [4, 3], ...bends[i] }))),
});

describe('contact sheet: marks and figures', { concurrency: true }, () => {
test('contact sheet: --contacts shows two frames before to three after each contact of a list in the built state, each contact starting a row', () => {
  const args = parseArgs(['stride', '--contacts', 'falls', '--png']);
  assert.deepEqual(args.strip, { frames: null, at: null, scale: null, loupe: null, shots: false, sound: false, contacts: 'falls' });
  const p = validate(EXAMPLES.stride);
  const falls = solve(p, p.seed).state.falls;
  assert.deepEqual(contactList(p, 'falls'), falls.map((f) => ({ frame: f.frame, count: 1, point: { x: f.x, y: f.y } })), 'one entry a fall, in frame order, at its heel');
  const strip = planStrip(p, args.strip);
  assert.deepEqual(CONTACT_WINDOW, [-2, -1, 0, 1, 2, 3]);
  assert.deepEqual(strip.cells.map((cell) => [cell.contact, cell.offset, cell.frame]),
    falls.flatMap((f, k) => CONTACT_WINDOW.map((d) => [k + 1, d, f.frame + d])), 'every fall is at least two frames in and three from the end');
  assert.equal(strip.contacts, falls.length);
  assert.equal(strip.columns, 3, 'three 640-pixel cells to a row, so a contact takes two rows');
  assert.equal(planStrip(p, { contacts: 'falls', scale: 0.3 }).columns, 6, 'narrower cells put a whole contact on one row');
  assert.equal(sheetStem(['stride'], [], null, null, args.strip), path.join(__dirname, '..', 'out', 'stride-contacts-falls'));
  assert.equal(sheetStem(['cues'], [], null, null, { contacts: 'cues.hits', seed: 7 }), path.join(__dirname, '..', 'out', 'cues-contacts-cues.hits-seed7'), 'each list has a strip of its own');
  // Lists whose names differ only in case write files whose names differ in more
  // than case, so neither replaces the other on Windows or default macOS.
  const folded = ['falls', 'Falls', 'FALLS', 'cues.Hits'].map((key) => path.basename(sheetStem(['stride'], [], null, null, { contacts: key })).toLowerCase());
  assert.equal(new Set(folded).size, 4, `case-folded stems collide: ${folded.join(', ')}`);
  assert.equal(folded[0], 'stride-contacts-falls', 'an all-lowercase list keeps its plain name');
  const cues = validate(EXAMPLES.cues);
  assert.deepEqual(contactList(cues, 'cues.hits').map((c) => c.frame), solve(cues, cues.seed).state.cues.hits.map((h) => h.frame), 'a dotted path reaches a nested list');
  const t = touching();
  assert.deepEqual(contactList(t, 'cues.contacts'), [{ frame: 3, count: 2, point: { x: 100, y: 100 } }, { frame: 12, count: 1, point: { x: 900, y: 600 } }],
    'contacts on one frame are one entry, with the first point');
  assert.deepEqual(contactList(t, 'pointed'), [{ frame: 5, count: 2, point: { x: 900, y: 600 } }], 'a frame whose first contact has no point takes the first point among its contacts');
  assert.deepEqual(planStrip(t, { contacts: 'late' }).cells.map((cell) => [cell.offset, cell.frame]), [[-2, 21], [-1, 22], [0, 23]], 'a contact on the last frame shows only the frames that exist');
  // Contacts on the first, a middle and the last frame: each starts a grid row,
  // its contact frame in the column it holds in a whole contact.
  const ends = planStrip(t, { contacts: 'ends' });
  assert.equal(ends.columns, 3);
  assert.deepEqual(ends.cells.map((cell) => [cell.contact, cell.offset, cell.column]),
    [[1, 0, 3], [1, 1, undefined], [1, 2, undefined], [1, 3, undefined], [2, -2, 1], [2, -1, undefined], [2, 0, undefined], [2, 1, undefined], [2, 2, undefined], [2, 3, undefined], [3, -2, 1], [3, -1, undefined], [3, 0, undefined]],
    'a contact cut short by the start begins at column 3, so the next contact begins a new row');
  assert.deepEqual(planStrip(t, { contacts: 'ends', scale: 0.3 }).cells.filter((cell) => cell.column).map((cell) => cell.column), [3, 1, 1], 'at six columns the same columns');
  assert.ok(strip.cells.every((cell, i) => cell.column === (cell.offset === -2 ? 1 : undefined)), 'a whole contact starts at column 1');
  const html = page(['cues'], 0, 1, [], null, null, { contacts: 'cues.hits' });
  assert.match(html, /'contact ' \+ cell\.contact \+ \(cell\.offset < 0/);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  const { elements } = runStrip({ contacts: 'cues.hits' }, {}, 'cues');
  const labels = elements.filter((el) => el.className === 'values').map((el) => el.textContent);
  assert.deepEqual(labels.slice(0, 6).map((l) => l.split(' · ')[0]), ['contact 1, 2 before', 'contact 1, 1 before', 'contact 1', 'contact 1, 1 after', 'contact 1, 2 after', 'contact 1, 3 after']);
  assert.match(labels[2], /^contact 1 · frame 4 · 0\.167 s$/);
  assert.match(elements.find((el) => el.className === 'note').textContent, / 42 shown around 7 contact frames at seed /);
  const figures = elements.filter((el) => el.tag === 'figure' && el.children.some((c) => c.tag === 'canvas'));
  assert.deepEqual(figures.map((el) => el.style.gridColumnStart), labels.map((_, i) => (i % 6 ? undefined : 1)), 'each contact\'s first figure starts a grid row');
});

test('contact sheet: the strip page crops each contact cell around its contact and places a cut-short contact in its column', () => {
  const external = touchingExternal();
  // A small cell keeps the draws cheap; the crop and note numbers come from the tool's own plan.
  const small = { scale: 0.1 };
  const plan = planStrip(touching(), { contacts: 'cues.contacts', loupe: true, ...small });
  const { w, h, W, H } = plan.loupe;
  assert.deepEqual([plan.width, plan.height, W, H], [96, 64, 1920, 1280]);
  const { elements, draws } = runStrip({ contacts: 'cues.contacts', loupe: true, ...small }, {}, 'touching', [], 0, external);
  // The film canvas is 1920 wide; each cell's crop is the nine-argument drawImage from it.
  const crops = draws.filter((d) => d.args.length === 9 && d.args[0].width === W).map((d) => d.args.slice(1));
  assert.equal(crops.length, 12, 'six cells a contact, two contacts');
  // Around (100, 100) and (900, 600) at the film's scale 2, a crop w x h centred there, held inside the frame.
  assert.deepEqual(crops, [...Array(6).fill([200 - w / 2, 200 - h / 2, w, h, 0, 0, w, h]), ...Array(6).fill([1800 - w / 2, 1200 - h / 2, w, h, 0, 0, w, h])],
    'the first contact\'s cells are cut around (100, 100), the second\'s around (900, 600), both held inside the frame');
  const captions = elements.filter((el) => el.tag === 'figcaption' && typeof el.textContent === 'string' && el.textContent.startsWith('100% of'));
  assert.equal(captions.filter((el) => el.textContent.endsWith('around the contact at (100, 100)')).length, 6);
  assert.equal(captions.filter((el) => el.textContent.endsWith('around the contact at (900, 600)')).length, 6);
  const note = elements.find((el) => el.className === 'note').textContent;
  assert.match(note, new RegExp(` 12 shown around 2 contact frames at seed 1, ${plan.width} px wide \\(scale ${plan.scale}\\), each with a 100% crop of the ${W} × ${H} film around each contact’s point, or \\(480, 320\\) for a contact without one · `));
  const plain = runStrip({ contacts: 'ends', loupe: true, ...small }, {}, 'touching', [], 0, external);
  assert.match(plain.elements.find((el) => el.className === 'note').textContent, /film around \(480, 320\) · /, 'no contact with a point, no mention of one');
  const figures = plain.elements.filter((el) => el.tag === 'figure' && el.children.some((c) => c.tag === 'canvas'));
  assert.deepEqual(figures.map((el) => el.style.gridColumnStart), [3, undefined, undefined, undefined, 1, undefined, undefined, undefined, undefined, undefined, 1, undefined, undefined]);
  assert.equal(plain.draws.filter((d) => d.args.length === 9 && d.args[0].width === W).length, 13, 'every cell of a contact without a point is cropped at the centre');
  // --loupe x,y names the author's point: every cell is cut there and no caption names a contact's point.
  const named = runStrip({ contacts: 'cues.contacts', loupe: { x: 10, y: 10 }, ...small }, {}, 'touching', [], 0, external);
  assert.deepEqual([...new Set(named.draws.filter((d) => d.args.length === 9 && d.args[0].width === W).map((d) => JSON.stringify(d.args.slice(1))))], [JSON.stringify([0, 0, w, h, 0, 0, w, h])]);
  const namedCaptions = named.elements.filter((el) => el.tag === 'figcaption' && typeof el.textContent === 'string' && el.textContent.startsWith('100% of'));
  assert.equal(namedCaptions.length, 12);
  assert.ok(namedCaptions.every((el) => !el.textContent.includes('around the contact at')), 'a crop cut around the named point names no contact');
});

test('contact sheet: --contacts refuses a list it cannot show, by name', () => {
  const cascade = validate(EXAMPLES.cascade), t = touching();
  const hits = solve(cascade, cascade.seed).state.hits, onFrames = new Set(hits.map((h) => h.frame)).size;
  assert.ok(onFrames > MAX_CONTACTS);
  assert.throws(() => contactList(cascade, 'hits'), new RegExp(`--contacts hits lists ${hits.length} contacts on ${onFrames} frames, and a strip shows up to ${MAX_CONTACTS} contact frames; name a shorter list, such as the planned contacts, or pick frames with --at`));
  assert.throws(() => contactList(cascade, 'nothing'), /--contacts nothing names nothing in cascade's built state; name a list of contacts, each on a frame or at seconds/);
  assert.throws(() => contactList(cascade, 'bodies'), /--contacts bodies names no list in cascade's built state/);
  assert.throws(() => contactList(t, 'cues.shots'), /--contacts cues\.shots: entry \[0\] has no whole frame or finite seconds/);
  assert.throws(() => contactList(t, 'broken'), /--contacts broken: entry \[1\] has no whole frame or finite seconds/);
  assert.throws(() => contactList({ ...t, time: { ...t.time, duration: 1 } }, 'late'), /--contacts late: entry \[0\] is on frame 23, outside touching's 12 frames/);
  assert.throws(() => planStrip(validate(EXAMPLES.specimen), { contacts: 'x' }), /specimen is a still; a time strip needs a timeline/);
  for (const bad of [['stride', '--contacts'], ['stride', '--contacts', '--png'], ['stride', '--contacts', 'a b']]) {
    assert.throws(() => parseArgs(bad), /--contacts needs the name of a list in the built state, dotted for a nested one, such as falls or cues\.hits/, bad.join(' '));
  }
  assert.throws(() => parseArgs(['stride', '--contacts', 'falls', '--contacts', 'falls']), /use --contacts only once/);
  for (const bad of [['--frames', '3'], ['--at', '1'], ['--shots']]) {
    assert.throws(() => parseArgs(['stride', '--contacts', 'falls', ...bad]), /--contacts shows the frames around each contact; drop --frames, --at or --shots/, bad.join(' '));
  }
});

test('contact sheet: --contacts with --loupe crops each cell around its contact, unless --loupe names a point', () => {
  const t = touching();
  const around = planStrip(t, { contacts: 'cues.contacts', loupe: true });
  assert.deepEqual(around.loupe, { x: 480, y: 320, scale: 2, W: 1920, H: 1280, w: 640, h: 427, sx: 640, sy: 427 }, 'the strip keeps the centre crop for a contact without a point');
  const first = around.cells.filter((cell) => cell.contact === 1), second = around.cells.filter((cell) => cell.contact === 2);
  assert.deepEqual(first.map((cell) => cell.loupe), first.map(() => ({ sx: 0, sy: 0 })), 'a crop around (100, 100) at scale 2 is held inside the frame');
  assert.deepEqual([...new Set(second.map((cell) => JSON.stringify(cell.loupe)))], ['{"sx":1280,"sy":853}'], 'a crop around (900, 600) is held inside the far corner');
  assert.deepEqual(first.map((cell) => cell.point), first.map(() => ({ x: 100, y: 100 })));
  assert.ok(planStrip(t, { contacts: 'cues.contacts', loupe: { x: 10, y: 10 } }).cells.every((cell) => cell.loupe === undefined), 'a named point is the author\'s choice');
  assert.ok(planStrip(t, { contacts: 'late', loupe: true }).cells.every((cell) => cell.loupe === undefined && cell.point === undefined), 'no point, no crop of its own');
  const html = page(['readout'], 3, 1, [], null, null, { frames: 3, loupe: true });
  assert.match(html, /sx = cell\.loupe \? cell\.loupe\.sx : L\.sx/);
  assert.match(html, /around the contact at \(/);
});

test('contact sheet: --contacts reads a simulation\'s contact log kept in the built state, each impact a contact with a crop around its point', () => {
  const { simulate } = require('../core/sim.js');
  // Two discs dropped onto a floor, the second held for half a second: each
  // lands and bounces once more, four impacts on four frames.
  const p = validate({
    name: 'drops', size: { w: 600, h: 400 }, seed: 1, time: { duration: 2, hz: 24 },
    build: [['fall', (s) => {
      s.run = simulate({
        frames: 48, hz: 24, gravity: [0, 900], restitution: 0.3, quiet: 120,
        particles: [{ x: 200, y: 50, radius: 10 }, { x: 400, y: 100, radius: 10, hold: 0.5 }],
        walls: [{ from: [0, 250], to: [600, 250] }],
      });
    }]],
    draw(g, s, t, clock) { for (let i = 0; i < 2; i++) { const [x, y] = s.run.at(clock.frame, i); g.beginPath(); g.arc(x, y, 10, 0, 7); g.fill(); } },
  });
  const log = solve(p, p.seed).state.run.contacts;
  assert.deepEqual(log.map((c) => [c.a, c.wall, c.x, c.y]), [[0, 0, 200, 250], [0, 0, 200, 250], [1, 0, 400, 250], [1, 0, 400, 250]], 'each disc lands on the floor and bounces once more');
  const list = contactList(p, 'run.contacts');
  assert.deepEqual(list, log.map((c) => ({ frame: c.frame, count: 1, point: { x: c.x, y: c.y } })), 'one contact an impact, on the frame that first shows it, at its point');
  assert.deepEqual(list.map((c) => c.frame), [16, 25, 26, 34]);
  const strip = planStrip(p, { contacts: 'run.contacts', loupe: true });
  assert.equal(strip.contacts, 4);
  assert.deepEqual(strip.cells.map((cell) => [cell.contact, cell.frame]), list.flatMap((c, k) => CONTACT_WINDOW.map((d) => [k + 1, c.frame + d])),
    'the frames around two impacts one frame apart are each shown in their own row');
  const { scale, w, h } = strip.loupe;
  assert.equal(scale, 3.2);
  assert.deepEqual(strip.cells.map((cell) => [cell.point, cell.loupe]), list.flatMap((c) => CONTACT_WINDOW.map(() => [c.point, { sx: Math.round(c.point.x * scale - w / 2), sy: Math.round(c.point.y * scale - h / 2) }])),
    'every cell is cropped centred on its impact, which lies inside the frame');
  assert.deepEqual([...new Set(strip.cells.map((cell) => JSON.stringify(cell.loupe)))], ['{"sx":320,"sy":587}', '{"sx":960,"sy":587}']);
});

test('contact sheet: recordMarks lists each paint call in order with its style, width, box and starts in surface units', () => {
  const marks = recordMarks({ w: 100, h: 100 }, (g) => {
    g.save(); g.translate(10, 10); g.scale(2, 2);
    g.strokeStyle = '#111'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(10, 10); g.stroke();
    g.fillStyle = 'red'; g.fillRect(5, 5, 10, 10);
    g.lineTo(0, 12); g.stroke();
    g.beginPath(); g.arc(20, 20, 5, 0, 7); g.fill();
    g.beginPath(); g.moveTo(1, 1); g.quadraticCurveTo(2, 2, 3, -30); g.moveTo(4, 4); g.stroke();
    g.drawImage({ width: 4, height: 4 }, 30, 30);
    g.fillText('x', 50, 50);
    g.beginPath(); g.fill();
    g.restore();
  });
  assert.deepEqual(marks, [
    { index: 0, op: 'stroke', style: '#111', width: 4, box: [8, 8, 32, 32], starts: [[10, 10]], composite: 'source-over' },
    { index: 1, op: 'fillRect', style: 'red', width: 0, box: [20, 20, 40, 40], starts: [], composite: 'source-over' },
    { index: 2, op: 'stroke', style: '#111', width: 4, box: [8, 8, 32, 36], starts: [[10, 10]], composite: 'source-over' },
    { index: 3, op: 'fill', style: 'red', width: 0, box: [40, 40, 60, 60], starts: [], composite: 'source-over' },
    { index: 4, op: 'stroke', style: '#111', width: 4, box: [10, -52, 20, 20], starts: [[12, 12], [18, 18]], composite: 'source-over' },
    { index: 5, op: 'drawImage', style: null, width: 0, box: [70, 70, 78, 78], starts: [], composite: 'source-over' },
    { index: 6, op: 'fillText', style: 'red', width: 0, box: [110, 94, 122, 114], starts: [], composite: 'source-over', text: 'x' },
  ], 'a rectangle or raster call leaves the path being built alone, and an empty path paints nothing');
  // An arc or an ellipse spans only the points its sweep passes, not its whole circle.
  const swept = recordMarks({ w: 100, h: 100 }, (g) => {
    g.lineWidth = 2;
    g.beginPath(); g.arc(50, 50, 10, Math.PI, 2 * Math.PI); g.stroke();
    g.beginPath(); g.arc(50, 50, 10, 0, Math.PI / 2); g.fill();
    g.beginPath(); g.arc(50, 50, 10, 0, Math.PI / 2, true); g.fill();
    g.beginPath(); g.ellipse(50, 50, 20, 10, 0, 0, Math.PI); g.fill();
    g.save(); g.translate(50, 50);
    g.beginPath(); g.ellipse(0, 0, 20, 5, Math.PI / 2, 0, 2 * Math.PI); g.fill();
    g.rotate(Math.PI / 2); g.beginPath(); g.arc(0, 0, 10, 0, Math.PI / 2); g.fill();
    g.restore();
  }).map((m) => m.box.map((v) => Math.round(v * 1e6) / 1e6 + 0));
  assert.deepEqual(swept, [
    [39, 39, 61, 51], [50, 50, 60, 60], [40, 40, 60, 60], [30, 50, 70, 60], [45, 30, 55, 70], [40, 50, 50, 60],
  ], 'a brow arc, a quarter, its anticlockwise complement, a half ellipse, a rotated ellipse and an arc under a rotation');
  // The raster state a vector surface refuses is taken, scoped by save and
  // restore, and each mark keeps the composite mode it was painted with.
  const composited = recordMarks({ w: 100, h: 100 }, (g) => {
    g.font = 'bold 20px serif';
    assert.deepEqual(g.measureText('abc'), { width: 36 }, 'a stand-in width from the font size');
    g.save();
    g.globalCompositeOperation = 'destination-over'; g.filter = 'blur(2px)'; g.shadowBlur = 6; g.shadowOffsetX = 2; g.shadowOffsetY = -2;
    assert.equal(g.globalCompositeOperation, 'destination-over'); assert.equal(g.shadowBlur, 6);
    g.fillStyle = g.createPattern({ width: 2, height: 2 }, 'repeat'); g.fillRect(0, 0, 10, 10);
    g.fillStyle = g.createConicGradient(0, 50, 50); g.fillStyle.addColorStop(0, 'red'); g.fillRect(10, 10, 10, 10);
    g.restore();
    assert.equal(g.globalCompositeOperation, 'source-over'); assert.equal(g.filter, 'none'); assert.equal(g.shadowOffsetY, 0);
    g.globalCompositeOperation = 'multiply'; g.fillStyle = 'blue'; g.fillRect(20, 20, 10, 10);
  });
  assert.deepEqual(composited.map((m) => [m.composite, m.style && m.style.pattern ? 'pattern' : m.style && m.style.stops ? 'gradient' : m.style]),
    [['destination-over', 'pattern'], ['destination-over', 'gradient'], ['multiply', 'blue']]);
  // A raster-only piece: pixel-field clears nothing but creates and puts pixels.
  const pf = validate(EXAMPLES['pixel-field']), solved = solve(pf, pf.seed);
  const raster = recordMarks(pf.size, (g) => {
    g.clearRect(0, 0, pf.size.w, pf.size.h);
    assert.equal(g.getImageData(0, 0, 2, 3).data.length, 24, 'read back as transparent pixels');
    drawFrame(g, pf, solved, playheads(pf)[0]);
  });
  assert.deepEqual(raster.map((m) => [m.op, m.box]), [['putImageData', [0, 0, pf.size.w, pf.size.h]]], 'the frame is one putImageData the size of the surface');
  // A sprite finds no canvas and paints its marks one by one.
  const sprites = loadExternal(path.join(__dirname, 'fixtures', 'sprite-film.cjs')).piece, sp = validate(sprites), ss = solve(sp, sp.seed);
  const ops = recordMarks(sp.size, (g) => drawFrame(g, sp, ss, playheads(sp)[1])).map((m) => m.op);
  assert.ok(ops.length > 60 && !ops.includes('drawImage') && ops.includes('fill') && ops.includes('stroke'), `${ops.length} marks, ${new Set(ops).size} kinds`);
});

test('contact sheet: recordMarks tracks transformed fillText and strokeText bounds, font/align/baseline scoping, CJK widths, maxWidth and mark.text', () => {
  const roundBox = (box) => box.map((v) => Math.round(v * 1e6) / 1e6 + 0);
  const marks = recordMarks({ w: 200, h: 200 }, (g) => {
    assert.equal(g.font, '10px sans-serif');
    assert.equal(g.textAlign, 'start');
    assert.equal(g.textBaseline, 'alphabetic');
    // Default 10px, start, alphabetic: 'ab' has width 12, height 10, y0 = 20 - 8 = 12.
    g.fillStyle = '#111';
    g.fillText('ab', 10, 20);
    // Font parsing (decimal px, uppercase PX, fallback when px missing).
    g.font = 'italic bold 12.5px serif';
    assert.equal(g.measureText('ab').width, 15);
    g.font = '20PX sans-serif';
    assert.equal(g.measureText('a').width, 12);
    g.font = 'bold serif';
    assert.equal(g.measureText('a').width, 6, 'missing px falls back to 10px');
    // textAlign variants at 20px, top baseline, 'abcd' width 48.
    g.font = '20px sans-serif';
    g.textBaseline = 'top';
    for (const align of ['left', 'start', 'center', 'right', 'end']) {
      g.textAlign = align;
      g.fillText('abcd', 100, 50);
    }
    // textBaseline variants at 20px, left align, 'a' width 12.
    g.textAlign = 'left';
    for (const baseline of ['top', 'hanging', 'middle', 'alphabetic', 'ideographic', 'bottom']) {
      g.textBaseline = baseline;
      g.fillText('a', 0, 100);
    }
    // Wide CJK / kana / Hangul / fullwidth / Ext-B (1.0 em) vs Latin (0.6 em).
    g.textBaseline = 'top';
    const mixed = '漢aあ한Ａ𠀀';
    assert.equal(g.measureText(mixed).width, 112);
    g.fillText(mixed, 0, 0);
    // maxWidth clamping and skip on <= 0 or NaN.
    g.textAlign = 'center';
    g.fillText('abcdef', 10, 0, 30);
    g.fillText('ab', 10, 0, 100);
    g.fillText('skip0', 10, 0, 0);
    g.fillText('skipNeg', 10, 0, -5);
    g.fillText('skipNaN', 10, 0, NaN);
    g.strokeText('skipStroke', 10, 0, 0);
    // save/restore scoping of font, textAlign, textBaseline.
    g.font = '20px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.save();
    g.font = '40px monospace'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    assert.deepEqual([g.font, g.textAlign, g.textBaseline], ['40px monospace', 'right', 'bottom']);
    g.restore();
    assert.deepEqual([g.font, g.textAlign, g.textBaseline], ['20px serif', 'center', 'middle']);
    // CTM (translate + rotate 90deg + scale 2x) on all 4 corners + strokeText width widening.
    g.save();
    g.translate(100, 100); g.rotate(Math.PI / 2); g.scale(2, 2);
    g.font = '10px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
    g.strokeStyle = '#c00'; g.lineWidth = 2;
    g.strokeText('ab', 0, 0);
    g.restore();
    // Non-text mark keeps no text property.
    g.fillRect(0, 0, 5, 5);
  });
  assert.deepEqual(roundBox(marks[0].box), [10, 12, 22, 22]);
  assert.equal(marks[0].text, 'ab');
  assert.deepEqual(marks.slice(1, 6).map((m) => roundBox(m.box)), [
    [100, 50, 148, 70], [100, 50, 148, 70], [76, 50, 124, 70], [52, 50, 100, 70], [52, 50, 100, 70],
  ], 'left/start, center and right/end alignment');
  assert.deepEqual(marks.slice(6, 12).map((m) => roundBox(m.box)), [
    [0, 100, 12, 120], [0, 98, 12, 118], [0, 90, 12, 110], [0, 84, 12, 104], [0, 82, 12, 102], [0, 80, 12, 100],
  ], 'top, hanging, middle, alphabetic, ideographic and bottom baselines');
  assert.deepEqual(roundBox(marks[12].box), [0, 0, 112, 20]);
  assert.equal(marks[12].text, '漢aあ한Ａ𠀀');
  assert.deepEqual(roundBox(marks[13].box), [-5, 0, 25, 20], 'maxWidth clamps and re-centres');
  assert.deepEqual(roundBox(marks[14].box), [-2, 0, 22, 20], 'maxWidth larger than natural width leaves it alone');
  assert.equal(marks[15].op, 'strokeText');
  assert.equal(marks[15].text, 'ab');
  assert.equal(marks[15].width, 4);
  assert.deepEqual(roundBox(marks[15].box), [78, 98, 102, 126], 'rotated and scaled corners widened by half stroke width');
  assert.equal(marks[16].op, 'fillRect');
  assert.equal(Object.hasOwn(marks[16], 'text'), false, 'non-text marks carry no text property');
  // reset() restores default text state and clears prior marks.
  const afterReset = recordMarks({ w: 100, h: 100 }, (g) => {
    g.font = '30px serif'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    g.fillText('gone', 50, 50);
    g.reset();
    assert.deepEqual([g.font, g.textAlign, g.textBaseline], ['10px sans-serif', 'start', 'alphabetic']);
    g.fillText('kept', 0, 10);
  });
  assert.equal(afterReset.length, 1);
  assert.equal(afterReset[0].text, 'kept');
  assert.deepEqual(roundBox(afterReset[0].box), [0, 2, 24, 12]);
});

test('contact sheet: Path2D polyfill and recordMarks support SVG paths, CanvasPath methods, addPath matrices, clip, evenodd, active-path isolation and module/build caching', (t) => {
  const roundBox = (box) => box.map((v) => Math.round(v * 1e6) / 1e6 + 0);
  const roundStarts = (starts) => starts.map((pt) => pt.map((v) => Math.round(v * 1e6) / 1e6 + 0));

  // 1. Constructors, deep clone isolation, CanvasPath methods and refusals.
  const base = new Path2D();
  base.moveTo(0, 0);
  base.lineTo(10, 0);
  base.quadraticCurveTo(15, 5, 10, 10);
  base.bezierCurveTo(6, 14, 4, 14, 0, 10);
  base.arcTo(-4, 5, 0, 0, 3);
  base.closePath();
  const cloned = new Path2D(base);
  base.lineTo(500, 500);
  cloned.rect(20, 0, 10, 5);
  cloned.roundRect(20, 10, 10, 8, [2, { x: 3, y: 2 }]);
  assert.throws(() => base.arc(0, 0, -1, 0, 1), RangeError);
  assert.throws(() => base.ellipse(0, 0, 2, -1, 0, 0, 1), RangeError);
  assert.throws(() => base.arcTo(0, 0, 1, 1, -2), RangeError);
  assert.throws(() => base.roundRect(0, 0, 10, 10, -1), RangeError);
  assert.throws(() => base.roundRect(0, 0, 10, 10, []), RangeError);

  const cloneMarks = recordMarks({ w: 200, h: 200 }, (g) => {
    g.fillStyle = '#246';
    g.fill(cloned);
  });
  assert.equal(cloneMarks.length, 1);
  assert.deepEqual(roundBox(cloneMarks[0].box), [-4, 0, 30, 18], 'mutating original Path2D after clone does not affect clone');
  assert.deepEqual(roundStarts(cloneMarks[0].starts), [[0, 0]]);

  // 2. Rotated + scaled CTM at fill/stroke time, evenodd fillRule, and active default-path isolation.
  const unit = new Path2D();
  unit.moveTo(0, 0);
  unit.lineTo(10, 0);
  unit.lineTo(10, 5);
  unit.closePath();

  const isolated = recordMarks({ w: 300, h: 300 }, (g) => {
    g.beginPath();
    g.moveTo(1, 2);
    g.lineTo(9, 2);

    g.save();
    g.translate(100, 50);
    g.rotate(Math.PI / 2);
    g.scale(2, 3);
    g.fillStyle = 'crimson';
    g.fill(unit, 'evenodd');
    g.strokeStyle = 'navy';
    g.lineWidth = 2;
    g.stroke(unit);
    g.restore();

    // Active default path on g must still hold moveTo(1,2)->lineTo(9,2) and accept more segments.
    g.lineTo(9, 12);
    g.fillStyle = 'olive';
    g.fill();
    g.fill('evenodd');
    g.fill(new Path2D());
  });
  assert.equal(isolated.length, 4, 'empty Path2D records no mark and active default path survives Path2D fill/stroke');
  // Under translate(100,50) * rotate(90deg) * scale(2,3): (u,v) -> (100 - 3*v, 50 + 2*u).
  // (0,0)->(100,50), (10,0)->(100,70), (10,5)->(85,70) => box [85, 50, 100, 70].
  assert.deepEqual(roundBox(isolated[0].box), [85, 50, 100, 70]);
  assert.equal(isolated[0].fillRule, 'evenodd');
  assert.deepEqual(roundStarts(isolated[0].starts), [[100, 50]]);
  // Stroke width scales by sqrt(|det|) = sqrt(6) * 2.
  const hw = Math.sqrt(6);
  assert.deepEqual(roundBox(isolated[1].box), roundBox([85 - hw, 50 - hw, 100 + hw, 70 + hw]));
  assert.equal(Object.hasOwn(isolated[1], 'fillRule'), false);
  assert.deepEqual(roundBox(isolated[2].box), [1, 2, 9, 12], 'active default path was neither cleared nor mutated');
  assert.deepEqual(roundStarts(isolated[2].starts), [[1, 2]]);
  assert.equal(Object.hasOwn(isolated[2], 'fillRule'), false);
  assert.equal(isolated[3].fillRule, 'evenodd');

  // 3. SVG path parser: M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z, scientific notation & glued signs/flags.
  const svgQuarter = new Path2D('M 60 50 A 10 10 0 0 1 50 60');
  const svgCompressed = new Path2D('m1e1-2e1l10.5-5.5.5.5h4v15c2 0 4 2 4 4s2 4 4 4q2-2 4 0t4 0a5 5 0 010 10z l 5 5');
  const svgRotatedLargeArc = new Path2D('M 40 50 A 20 10 30 1 0 60 50');
  const svgScaledRadii = new Path2D('M 0 0 A 2 2 0 0 1 20 0');
  const svgMarks = recordMarks({ w: 200, h: 200 }, (g) => {
    g.fillStyle = '#333';
    g.fill(svgQuarter);
    g.fill(svgCompressed);
    g.fill(svgRotatedLargeArc);
    g.fill(svgScaledRadii);
  });
  assert.deepEqual(roundBox(svgMarks[0].box), [50, 50, 60, 60], 'SVG A sweep=1 quarter arc matches exact swept quadrant');
  assert.deepEqual(roundStarts(svgMarks[0].starts), [[60, 50]]);
  // Compressed path starts at (10, -20), steps to (20.5,-25.5) and (21,-25), sweeps right semicircle at x=41+5=46 to y=8, closes, then l 5 5.
  assert.deepEqual(roundStarts(svgMarks[1].starts), [[10, -20]]);
  assert.deepEqual(roundBox(svgMarks[1].box), [10, -25.5, 46, 8]);
  assert.ok(svgMarks[2].box[2] - svgMarks[2].box[0] > 30 && svgMarks[2].box[3] - svgMarks[2].box[1] > 15, 'rotated large SVG arc spans full rotated ellipse');
  assert.deepEqual(roundBox(svgMarks[3].box), [0, -10, 20, 0], 'under-sized SVG arc radii scale up per F.6.6.3 to a radius-10 semicircle');

  // 4. addPath with DOMMatrix2DInit ({a..f} and {m11..m42}), self-addPath, and CTM composition.
  const leaf = new Path2D();
  leaf.arc(0, 0, 5, 0, Math.PI / 2);
  const branch = new Path2D();
  branch.addPath(leaf, { a: 2, d: 4, e: 10, f: 20 });
  leaf.lineTo(999, 999);
  const tree = new Path2D();
  tree.addPath(branch, { m11: 1, m22: 1, m41: 5, m42: -10 });
  tree.addPath(leaf, { a: NaN }); // non-finite matrix is a spec no-op
  const selfDup = new Path2D('M 0 0 L 4 0');
  selfDup.addPath(selfDup, { e: 10, f: 6 });

  assert.throws(() => tree.addPath('not-a-path'), TypeError);
  assert.throws(() => tree.addPath(leaf, 'not-an-object'), TypeError);
  assert.throws(() => tree.addPath(leaf, { a: 1, m11: 2 }), TypeError);

  const matrixMarks = recordMarks({ w: 200, h: 200 }, (g) => {
    g.save();
    g.translate(3, 7);
    g.scale(2, 2);
    g.lineWidth = 1;
    g.strokeStyle = '#123';
    g.stroke(tree);
    g.restore();
    g.fill(selfDup);
  });
  // leaf quadrant [0..5, 0..5] -> branch [10..20, 20..40] -> tree [15..25, 10..30] -> CTM*2+(3,7) [33..53, 27..67], stroke width 2 (half=1) => [32, 26, 54, 68].
  assert.equal(matrixMarks[0].width, 2, 'stroke width scales by context CTM, not addPath matrix');
  assert.deepEqual(roundBox(matrixMarks[0].box), [32, 26, 54, 68]);
  assert.deepEqual(roundBox(matrixMarks[1].box), [0, 0, 14, 6]);
  assert.deepEqual(roundStarts(matrixMarks[1].starts), [[0, 0], [10, 6]]);

  // 5. clip(path?, fillRule?) locks CTM at clip time, preserves active path, intersects nested clips, and scopes via save/restore/reset.
  const windowClip = new Path2D();
  windowClip.rect(0, 0, 20, 10);
  const clippedMarks = recordMarks({ w: 200, h: 200 }, (g) => {
    assert.throws(() => g.fill('bad-rule'), TypeError);
    assert.throws(() => g.clip(windowClip, 'bad-rule'), TypeError);
    assert.throws(() => g.stroke('not-a-path'), TypeError);

    g.beginPath();
    g.moveTo(5, 5);
    g.lineTo(15, 15);

    g.save();
    g.translate(10, 20);
    g.scale(2, 3);
    g.clip(windowClip, 'evenodd'); // surface clip [10, 20, 50, 50]
    g.setTransform(1, 0, 0, 1, 0, 0); // changing CTM after clip keeps clip locked in surface space
    g.fillStyle = 'teal';
    g.fillRect(0, 0, 100, 100); // clipped to [10, 20, 50, 50]
    g.fillRect(60, 60, 20, 20); // completely outside clip -> skipped
    g.restore();

    // Active default path [5, 5, 15, 15] survived clip(windowClip) and restore() lifted the clip.
    g.fillStyle = 'gold';
    g.fill();
  });
  assert.equal(clippedMarks.length, 2);
  assert.deepEqual(roundBox(clippedMarks[0].box), [10, 20, 50, 50]);
  assert.deepEqual(roundBox(clippedMarks[1].box), [5, 5, 15, 15]);

  // 6. External piece constructing Path2D at module scope AND caching Path2D in build().
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-path2d-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pieceFile = path.join(dir, 'cached-path2d.cjs');
  fs.writeFileSync(pieceFile, [
    "const MODULE_BADGE = new Path2D('M 2 4 L 12 4 L 12 14 Z');",
    'module.exports = {',
    "  name: 'cached-path2d', size: { w: 100, h: 80 }, seed: 1, time: { duration: 0.2, hz: 10 },",
    '  build: [["cache", (s) => {',
    '    const hull = new Path2D();',
    '    hull.moveTo(20, 10); hull.lineTo(60, 10); hull.lineTo(50, 30); hull.closePath();',
    '    s.hull = hull;',
    '  }]],',
    '  draw(g, s, t) {',
    '    g.fillStyle = "#345"; g.fill(MODULE_BADGE);',
    '    g.save(); g.translate(t * 10, 0); g.fillStyle = "#963"; g.fill(s.hull, "evenodd"); g.restore();',
    '  },',
    '};',
  ].join('\n'));
  const saved = globalThis.Path2D;
  delete globalThis.Path2D;
  let ext;
  try {
    ext = loadExternal(pieceFile);
  } finally {
    if (typeof globalThis.Path2D !== 'function' && saved) globalThis.Path2D = saved;
  }
  const p = validate(ext.piece), solved = solve(p, p.seed);
  assert.equal(solved.stages.error, null);
  const heads = playheads(p);
  const f0 = recordMarks(p.size, (g) => drawFrame(g, p, solved, heads[0]));
  const f1 = recordMarks(p.size, (g) => drawFrame(g, p, solved, heads[1]));
  assert.deepEqual(f0.map((m) => [m.op, roundBox(m.box), m.fillRule || null]), [
    ['fill', [2, 4, 12, 14], null],
    ['fill', [20, 10, 60, 30], 'evenodd'],
  ]);
  assert.deepEqual(roundBox(f1[1].box), [30, 10, 70, 30], 'cached build() Path2D transforms cleanly per frame');
});

test('contact sheet: paintOrder counts each thing\'s marks behind and in front of another where they meet, and layerSwaps names the frames that mix or swap them', () => {
  const box = (x, y) => [x, y, x + 10, y + 10];
  const marks = [
    { index: 0, op: 'fill', style: 'a', box: box(0, 0) }, { index: 1, op: 'fill', style: 'b', box: box(5, 5) },
    { index: 2, op: 'fill', style: 'a', box: box(8, 8) }, { index: 3, op: 'fill', style: 'a', box: box(50, 50) },
    { index: 4, op: 'fill', style: 'c', box: box(0, 0) },
  ];
  const things = { a: (m) => m.style === 'a', b: (m) => m.style === 'b', c: (m) => m.style === 'c' };
  assert.deepEqual(paintOrder(marks, things), {
    'a/b': { behind: 1, front: 1, mixed: true }, 'a/c': { behind: 2, front: 0, mixed: false }, 'b/c': { behind: 1, front: 0, mixed: false },
  }, 'the mark at (50, 50) meets no mark of another thing and says nothing');
  assert.deepEqual(paintOrder(marks, { b: things.b, bc: (m) => m.style !== 'a' }), { 'b/bc': { behind: 1, front: 0, mixed: false } },
    'a mark both tests pick is not compared with itself');
  const under = marks.map((m) => (m.style === 'b' ? { ...m, composite: 'destination-over' } : m));
  assert.deepEqual(paintOrder(under, things)['a/b'], { behind: 0, front: 2, mixed: false }, 'a destination-over mark goes under the source-over marks it meets, painted before or after it');
  assert.deepEqual(paintOrder(under.map((m) => ({ ...m, composite: 'destination-over' })), things)['a/b'], { behind: 1, front: 1, mixed: true },
    'between destination-over marks the earlier one is in front');
  const t = touching(), solved = solve(t, t.seed);
  const squares = { red: (m) => m.style === '#f00', blue: (m) => m.style === '#00f', green: (m) => m.style === '#0f0' };
  assert.deepEqual(layerSwaps(t, solved, [0, 2, 4], squares), [], 'the same order on every frame shown');
  assert.deepEqual(layerSwaps(t, solved, [0, 1, 3, 4], squares), [
    { frame: 1, pair: 'red/blue', behind: 0, front: 1, why: 'swapped' }, { frame: 4, pair: 'red/blue', behind: 1, front: 0, why: 'swapped' },
  ], 'a side change is named on the frame it shows, and the green square meets neither');
});

test('test fake canvas: reset() clears the pixels and returns the styles to their defaults, as a browser\'s does', () => {
  const ctx = fakeCanvas({ width: 4, height: 4 }, nullSurface).getContext('2d');
  ctx.fillStyle = '#f00'; ctx.globalAlpha = 0.5; ctx.fillRect(0, 0, 4, 4);
  assert.equal(ctx.canvas.pixels.some((v) => v), true, 'the fill painted');
  ctx.reset();
  assert.equal(ctx.canvas.pixels.some((v) => v), false, 'reset() left pixels painted');
  assert.deepEqual([ctx.fillStyle, ctx.globalAlpha], ['#000000', 1]);
});

test('contact sheet: partCover gives each named part its share of the frame and the share marks drawn after it cover', () => {
  // Frame 0 paints red, then blue over red's right half; odd frames swap them. Green stands apart.
  const ctx = fakeCanvas({ width: 960, height: 640 }, nullSurface).getContext('2d');
  const t = touching(), solved = solve(t, t.seed);
  const draw = (f) => (g) => drawFrame(g, t, solved, playheads(t)[f]);
  const parts = [{ name: 'red', styles: ['#f00'] }, { name: 'blue', styles: ['#00f'] }, { name: 'green', styles: ['#0f0'] }, { name: 'none', styles: ['#123456'] }];
  assert.deepEqual(partCover(ctx, draw(0), parts), [
    { name: 'red', share: 0.0651, covered: 0.5 }, { name: 'blue', share: 0.0651, covered: 0 },
    { name: 'green', share: 0.0163, covered: 0 }, { name: 'none', share: 0, covered: null },
  ], 'blue, painted after red, covers half of it; nothing covers blue or green; a part that paints nothing has no cover');
  assert.deepEqual(partCover(ctx, draw(1), parts.slice(0, 2)).map((p) => p.covered), [0, 0.5], 'the swapped frame');
  assert.deepEqual(partCover(ctx, draw(0), [{ name: 'both', styles: ['#f00', '#00f'] }]), [{ name: 'both', share: 0.0977, covered: 0 }], 'a part\'s own marks never cover it');
  const red = (g) => { g.fillStyle = '#f00'; g.fillRect(100, 100, 10, 10); };
  const one = (paint) => partCover(ctx, paint, [{ name: 'red', styles: ['#f00'] }])[0].covered;
  assert.equal(one((g) => { g.fillStyle = '#808080'; g.fillRect(0, 0, 960, 640); red(g); }), 0, 'a mark painted before the part lies under it');
  assert.equal(one((g) => { g.fillStyle = '#808080'; g.fillRect(0, 0, 960, 640); g.globalCompositeOperation = 'multiply'; red(g); }), 0, 'the part counts as opaque whatever it composites with');
  const translucent = one((g) => { red(g); g.fillStyle = 'rgba(0, 0, 255, 0.25)'; g.fillRect(0, 0, 960, 640); });
  assert.ok(Math.abs(translucent - 0.25) < 0.01, `a quarter-opaque mark over the part covers a quarter of it, got ${translucent}`);
  for (const colour of ['oklch(0.6 0.2 30 / 0.25)', 'lab(50 40 20 / 25%)', 'color(display-p3 0 0 1 / 0.25)', 'rgba(0, 0, 255, 0.25)']) {
    const c = one((g) => { red(g); g.fillStyle = colour; g.fillRect(0, 0, 960, 640); });
    assert.ok(Math.abs(c - 0.25) < 0.01, `a quarter-opaque ${colour} over the part covers a quarter of it, got ${c}`);
  }
  assert.equal(one((g) => { red(g); g.fillStyle = 'oklch(0.6 0.2 30 / none)'; g.fillRect(0, 0, 960, 640); }), 0, 'an alpha of none paints nothing');
  const image = (size) => one((g) => { red(g); g.drawImage(size, 0, 0); });
  assert.equal(image({ displayWidth: 960, displayHeight: 640, codedWidth: 1, codedHeight: 1 }), 1, 'a VideoFrame draws at its display size');
  assert.equal(image({ naturalWidth: 960, naturalHeight: 640, width: 1, height: 1 }), 1, 'an image draws at its natural size');
  assert.equal(image({ videoWidth: 960, videoHeight: 640, width: 0, height: 0 }), 1, 'a video draws at its own size');
  // Measured in Edge 155: an SVG <image> with no width attribute (width 0) draws at its file's size, and a file with none at the canvas's.
  assert.equal(image({ width: { baseVal: { value: 0 } }, height: { baseVal: { value: 0 } } }), 1, 'an SVG image with no width attribute counts as the canvas, not as 0');
  // Measured in Edge 155: an <img> holding an SVG with no size reads 300 x 150 natural pixels but draws at the canvas's size.
  const beyond = (img) => one((g) => { g.fillStyle = '#f00'; g.fillRect(500, 300, 10, 10); g.drawImage(img, 0, 0); });
  assert.equal(beyond({ currentSrc: 'a.svg', naturalWidth: 300, naturalHeight: 150, width: 300, height: 150 }), 1, 'an SVG <img> with no size of its own counts as the canvas, not as 300 x 150');
  assert.equal(beyond({ currentSrc: 'a.png', naturalWidth: 300, naturalHeight: 150 }), 0, 'a 300 x 150 raster image counts at its natural size');
  // Measured in Edge 155: an <img> holding an SVG with only a viewBox of 1:1 reads 150 x 150 natural pixels but draws 640 x 640 on a 960 x 640 canvas.
  assert.equal(beyond({ currentSrc: 'a.svg', naturalWidth: 150, naturalHeight: 150 }), 1, 'an SVG <img> with only a viewBox counts fitted inside the canvas, not as 150 x 150');
  const edge = (img) => one((g) => { g.fillStyle = '#f00'; g.fillRect(645, 300, 10, 10); g.drawImage(img, 0, 0); });
  assert.equal(edge({ currentSrc: 'data:image/svg+xml,<svg viewBox="0 0 100 100"/>', naturalWidth: 150, naturalHeight: 150 }), 0, 'and no wider than its fitted 640 x 640');
  // Measured in Edge 155: a data: SVG draws at the size its root <svg> gives, whatever natural size it reads.
  const at = (x, y, img) => one((g) => { g.fillStyle = '#f00'; g.fillRect(x, y, 10, 10); g.drawImage(img, 0, 0); });
  const svg = (attrs) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" ' + attrs + '><rect width="10" height="10"/></svg>');
  assert.equal(at(500, 300, { currentSrc: svg('width="300" height="150"'), naturalWidth: 300, naturalHeight: 150 }), 0, 'a data: SVG really 300 x 150 counts at 300 x 150, not as the canvas');
  assert.equal(at(500, 300, { currentSrc: 'data:image/svg+xml;base64,' + btoa('<svg width="300" height="150"/>'), naturalWidth: 300, naturalHeight: 150 }), 0, 'and read from base64');
  assert.equal(at(500, 300, { currentSrc: svg('width="200" height="150"'), naturalWidth: 200, naturalHeight: 150 }), 0, 'a data: SVG really 150 tall counts at its size, not fitted inside the canvas');
  assert.equal(at(500, 300, { currentSrc: svg('width="200"'), naturalWidth: 200, naturalHeight: 150 }), 0, 'a data: SVG with only a width counts as 200 x 640, the canvas height, not fitted inside the canvas');
  assert.equal(at(500, 500, { currentSrc: svg('viewBox="0 0 200 100"'), naturalWidth: 300, naturalHeight: 150 }), 0, 'a data: SVG with a 2:1 viewBox counts fitted as 960 x 480, not as the canvas');
  assert.equal(at(500, 100, { currentSrc: svg('viewBox="0 0 400 100"'), naturalWidth: 300, naturalHeight: 75 }), 1, 'a data: SVG with a 4:1 viewBox counts fitted as 960 x 240, not as 300 x 75');
  assert.equal(at(500, 50, { currentSrc: svg('height="100"'), naturalWidth: 300, naturalHeight: 100 }), 1, 'a data: SVG with only a height counts as 960 x 100, the canvas width, not as 300 x 100');
  assert.equal(at(500, 100, { currentSrc: 'data:image/svg+xml,<svg width="100%" viewBox="0 0 400 100"/>', naturalWidth: 300, naturalHeight: 75 }), 1, 'a data: SVG with a bare % in it reads leniently, as Edge does, and counts fitted as 960 x 240');
  assert.equal(at(0, 0, { currentSrc: svg('width="200" height="100" viewBox="0 0 0 100"'), naturalWidth: 200, naturalHeight: 100 }), 0, 'a data: SVG whose viewBox has a zero width draws nothing and covers nothing');
  // Measured in Edge 155: these root forms draw the whole canvas or their set size.
  assert.equal(at(500, 300, { currentSrc: svg('viewbox="0 0 400 100"'), naturalWidth: 300, naturalHeight: 75 }), 1, 'a lowercase viewbox is no viewBox and draws the whole canvas');
  assert.equal(at(500, 300, { currentSrc: svg('viewBox="a b 400 100"'), naturalWidth: 300, naturalHeight: 75 }), 1, 'a viewBox with a word in it is ignored and draws the whole canvas');
  assert.equal(at(500, 300, { currentSrc: svg('WIDTH="200" HEIGHT="100"'), naturalWidth: 300, naturalHeight: 150 }), 1, 'uppercase WIDTH and HEIGHT are no lengths and draw the whole canvas');
  assert.equal(at(500, 300, { currentSrc: 'data:image/svg+xml,' + encodeURIComponent('<SVG xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>'), naturalWidth: 300, naturalHeight: 150 }), 1, 'an uppercase SVG root tag is no svg root and draws the whole canvas');
  assert.equal(at(500, 300, { currentSrc: svg('width="300" height="150" viewBox="0 0 10 10" preserveAspectRatio="none"'), naturalWidth: 300, naturalHeight: 150 }), 0, 'both lengths with preserveAspectRatio none draw at those lengths');
  assert.equal(at(500, 300, { href: { baseVal: svg('width="200" height="100"') }, width: { baseVal: { value: 0 } }, height: { baseVal: { value: 0 } } }), 0, 'an SVG <image> holding a data: SVG of 200 x 100 counts at that size, not as the canvas');
  assert.equal(image({ width: 960, height: 640 }), 1, 'a canvas draws at its width and height');
  const seen = [];
  partCover(ctx, (g) => seen.push(g.canvas), [{ name: 'red', styles: ['#f00'] }]);
  assert.deepEqual(seen, [undefined, undefined], 'each pass draws on a surface without a canvas, so layers and sprites paint mark by mark');
  const serialized = new Function('PAINT', 'return (' + partCover.toString() + ')')(JSON.parse(JSON.stringify(PAINT)));
  assert.equal(JSON.stringify(serialized(ctx, draw(0), parts)), JSON.stringify(partCover(ctx, draw(0), parts)), 'it runs serialized beside PAINT, as the strip page runs it');
  // A piece that leaves a save and a translate unbalanced skews no later pass, part or cell.
  const unbalanced = (g) => { red(g); g.fillStyle = '#808080'; g.fillRect(100, 100, 5, 10); g.save(); g.translate(2000, 0); };
  const twice = [{ name: 'first', styles: ['#f00'] }, { name: 'again', styles: ['#f00'] }];
  for (const cell of [partCover(ctx, unbalanced, twice), partCover(ctx, unbalanced, twice)]) {
    assert.deepEqual(cell.map(({ share, covered }) => [share, covered]), [[0.0002, 0.5], [0.0002, 0.5]]);
  }
  // measureFrame counts every paint call partCover sorts by style.
  const paints = ['fill', 'fillRect', 'fillText', 'stroke', 'strokeRect', 'strokeText', 'drawImage', 'putImageData'], calls = paints.concat('beginPath', 'save', 'clip');
  const stub = { canvas: { width: 1, height: 1 }, getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }) };
  for (const key of calls) stub[key] = () => {};
  assert.equal(measureFrame(stub, (g) => calls.forEach((key) => g[key]())).markCount, paints.length);
});

test('contact sheet: partCover keeps the operators that decide which pixels show and counts a blend mode as source-over', () => {
  // A 10 by 10 canvas that fills whole-pixel rectangles, premultiplied, with the Porter-Duff operators; any other operator throws.
  // copy here replaces only the rectangle, where a browser also clears the rest of the canvas.
  const px = new Float64Array(400), kept = [], KEYS = ['fillStyle', 'globalAlpha', 'globalCompositeOperation'];
  const OPS = {
    'source-over': (s, d, sa) => s + d * (1 - sa), 'destination-over': (s, d, sa, da) => s * (1 - da) + d, 'destination-out': (s, d, sa) => d * (1 - sa), 'source-atop': (s, d, sa, da) => s * da + d * (1 - sa),
    'source-in': (s, d, sa, da) => s * da, 'source-out': (s, d, sa, da) => s * (1 - da), 'destination-in': (s, d, sa) => d * sa, 'destination-atop': (s, d, sa, da) => s * (1 - da) + d * sa,
    xor: (s, d, sa, da) => s * (1 - da) + d * (1 - sa), copy: (s) => s,
  };
  const ctx = {
    canvas: { width: 10, height: 10 }, fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, globalCompositeOperation: 'source-over', shadowColor: '', filter: 'none',
    save() { kept.push(KEYS.map((k) => this[k])); },
    restore() { const s = kept.pop(); KEYS.forEach((k, i) => { this[k] = s[i]; }); },
    reset() { px.fill(0); },
    fillRect(x, y, w, h) {
      const m = /^rgba\(0, 0, 0, ([\d.]+)\)$/.exec(this.fillStyle), a = (m ? Number(m[1]) : 1) * this.globalAlpha, c = this.fillStyle === '#ffffff' ? a : 0;
      const op = OPS[this.globalCompositeOperation];
      for (let j = y; j < y + h; j++) {
        for (let i = x; i < x + w; i++) {
          const p = (j * 10 + i) * 4, da = px[p + 3];
          [c, c, c, a].forEach((s, k) => { px[p + k] = op(s, px[p + k], a, da); });
        }
      }
    },
    getImageData() {
      const data = new Uint8ClampedArray(400);
      for (let p = 0; p < 400; p += 4) {
        for (let k = 0; k < 3; k++) data[p + k] = px[p + 3] ? (px[p + k] / px[p + 3]) * 255 : 0;
        data[p + 3] = px[p + 3] * 255;
      }
      return { data };
    },
  };
  const part = (g, op = 'source-over') => { g.globalCompositeOperation = op; g.fillStyle = '#f00'; g.fillRect(0, 0, 5, 10); g.globalCompositeOperation = 'source-over'; };
  const mark = (op, style, rect = [0, 0, 10, 10]) => (g) => { g.globalCompositeOperation = op; g.fillStyle = style; g.fillRect(...rect); g.globalCompositeOperation = 'source-over'; };
  const cover = (...paints) => partCover(ctx, (g) => paints.forEach((p) => p(g)), [{ name: 'part', styles: ['#f00'] }])[0];
  assert.deepEqual(cover(part, mark('source-over', '#808080', [0, 0, 5, 5])), { name: 'part', share: 0.5, covered: 0.5 }, 'a later source-over mark covers what it hits');
  assert.equal(cover(part, mark('destination-over', '#808080')).covered, 0, 'a later destination-over mark goes under the part');
  assert.equal(cover(part, mark('destination-out', '#808080', [0, 0, 5, 5])).covered, 0.5, 'a later destination-out mark erases the part\'s pixels it hits');
  near(cover(part, mark('destination-out', 'rgba(9, 9, 9, 0.5)')).covered, 0.5, 'a half-opaque destination-out mark erases half of each pixel', 0.01);
  assert.deepEqual(cover(mark('source-over', '#808080', [0, 0, 5, 5]), (g) => part(g, 'destination-over')), { name: 'part', share: 0.5, covered: 0.5 },
    'a part drawn destination-over goes under the marks painted before it, and its share is its own shape');
  assert.equal(cover((g) => part(g, 'source-atop')).covered, 1, 'a part drawn source-atop over empty canvas does not show, with no later mark');
  assert.equal(cover(mark('source-over', '#808080', [0, 0, 5, 5]), (g) => part(g, 'source-atop')).covered, 0.5, 'a source-atop part shows only over the earlier mark');
  const earlier = mark('source-over', '#808080', [0, 0, 5, 5]);
  assert.equal(cover(earlier, (g) => part(g, 'destination-atop')).covered, 0.5, 'a destination-atop part is hidden where an earlier mark lies');
  assert.equal(cover(earlier, (g) => part(g, 'source-out')).covered, 0.5, 'a source-out part is hidden where an earlier mark lies');
  assert.equal(cover(earlier, (g) => part(g, 'xor')).covered, 0.5, 'an xor part is hidden where an earlier mark lies');
  assert.equal(cover(earlier, (g) => part(g, 'source-in')).covered, 0.5, 'a source-in part shows only over the earlier mark');
  assert.equal(cover(earlier, (g) => part(g, 'destination-in')).covered, 1, 'a destination-in part never shows');
  assert.equal(cover(earlier, (g) => part(g, 'destination-out')).covered, 1, 'a destination-out part never shows');
  assert.equal(cover(mark('source-over', '#808080'), (g) => part(g, 'copy')).covered, 0, 'a copy part shows whole over an earlier mark');
  assert.equal(cover((g) => part(g, 'copy'), earlier).covered, 0.5, 'a copy part is covered only by later marks');
  near(cover(mark('source-over', 'rgba(9, 9, 9, 0.25)'), (g) => part(g, 'destination-over')).covered, 0.25, 'under a quarter-opaque earlier mark, a quarter is covered', 0.01);
  near(cover(part, mark('multiply', 'rgba(255, 255, 255, 0.5)')).covered, 0.5, 'a later blend-mode mark covers as source-over at its alpha', 0.01);
  assert.equal(cover((g) => part(g, 'multiply'), mark('screen', '#000000', [0, 0, 5, 5])).covered, 0.5, 'a blend-mode part and a later blend-mode mark both count as source-over');
});

test('contact sheet: --part names a part by its colours on a time strip with --json, and is refused anywhere else', async (t) => {
  assert.deepEqual(parseArgs(['readout', '--at', '2', '--part', 'red=#f00', '--part', 'lead=#ff0000+rgba(255, 0, 0, 0.5)', '--json']).strip.parts,
    [{ name: 'red', styles: ['#f00'] }, { name: 'lead', styles: ['#ff0000', 'rgba(255, 0, 0, 0.5)'] }]);
  assert.ok(!('parts' in parseArgs(['readout', '--at', '2']).strip), 'a strip without --part keeps its shape');
  const refusals = [
    [['readout', '--at', '2', '--json', '--part'], /--part needs a name and the colour its marks are painted with, such as red=#f00, several colours joined by \+, got nothing/],
    [['readout', '--at', '2', '--json', '--part', 'red'], /--part needs a name and the colour .* got red$/m],
    [['readout', '--at', '2', '--json', '--part', '=#f00'], /--part needs a name and the colour .* got =#f00$/m],
    [['readout', '--at', '2', '--json', '--part', 'red=#f00+'], /--part needs a name and the colour .* got red=#f00\+$/m],
    [['readout', '--at', '2', '--json', '--part', 'red=#f00', '--part', 'red=#00f'], /use --part red only once/],
    [['drift', '--part', 'red=#f00', '--json'], /--part reads the frames of a time strip; add --frames, --at, --shots or --contacts/],
    [['readout', '--at', '2', '--part', 'red=#f00'], /--part reports in the sheet's JSON; add --json/],
  ];
  for (const [bad, message] of refusals) {
    await t.test(bad.join(' '), () => assert.throws(() => parseArgs(bad), (e) => message.test(e.message) && e.message.startsWith('seeds: ') && e.message.endsWith(USAGE)));
  }
});

test('contact sheet: a --part strip page measures each part on every drawn cell, and a plain strip page carries no measure', () => {
  assert.doesNotMatch(page(['readout'], 3, 1, [], null, null, { frames: 3 }), /function partCover\(/);
  const parts = [{ name: 'red', styles: ['#f00'] }];
  assert.deepEqual(planStrip(touching(), { at: [0], parts }).parts, parts);
  const html = page(['touching'], 2, 1, [], touchingExternal(), null, { at: [0, 0.125], parts });
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  // The stand-in canvases read back transparent pixels, so the part paints nothing there.
  const { window } = runStrip({ at: [0, 0.125], parts }, {}, 'touching', [], 2, touchingExternal());
  const cells = JSON.parse(JSON.stringify(window.__sheet.cells));
  assert.equal(cells.length, 2);
  for (const cell of cells) {
    assert.equal(cell.error, null);
    assert.ok(!('partsError' in cell), cell.partsError);
    assert.deepEqual(cell.parts, [{ name: 'red', share: 0, covered: null }]);
  }
  assert.ok(runStrip({ frames: 3 }).window.__sheet.cells.every((cell) => !('parts' in cell)), 'a strip without --part adds no key');
});

test('contact sheet: --figure names a figure by its colours on any time strip and is refused anywhere else', async (t) => {
  assert.deepEqual(parseArgs(['readout', '--at', '2', '--figure', 'body=#f00+#00f']).strip.figures, [{ name: 'body', styles: ['#f00', '#00f'] }], 'it needs no --json');
  assert.deepEqual(parseArgs(['readout', '--at', '2', '--figure', 'a=#f00', '--figure', 'b=#0f0', '--png']).strip.figures.map((f) => f.name), ['a', 'b']);
  assert.ok(!('figures' in parseArgs(['readout', '--at', '2']).strip), 'a strip without --figure keeps its shape');
  const refusals = [
    [['readout', '--at', '2', '--figure'], /--figure needs a name and the colours its painted fill and contour strokes use, such as body=#b07a5a\+#2a2320, several colours joined by \+, got nothing/],
    [['readout', '--at', '2', '--figure', 'body'], /--figure needs a name and the colours .* got body$/m],
    [['readout', '--at', '2', '--figure', '=#f00'], /--figure needs a name and the colours .* got =#f00$/m],
    [['readout', '--at', '2', '--figure', 'body=#f00+'], /--figure needs a name and the colours .* got body=#f00\+$/m],
    [['readout', '--at', '2', '--figure', 'body=#f00', '--figure', 'body=#00f'], /use --figure body only once/],
    [['drift', '--figure', 'body=#f00'], /--figure reads the frames of a time strip; add --frames, --at, --shots or --contacts/],
  ];
  for (const [bad, message] of refusals) {
    await t.test(bad.join(' '), () => assert.throws(() => parseArgs(bad), (e) => message.test(e.message) && e.message.startsWith('seeds: ') && e.message.endsWith(USAGE)));
  }
});

test('contact sheet: silhouette reads gaps, holes, pinholes, widths and the plumb line of a flat fill', () => {
  // RGBA with alpha 255 inside each [x, y, w, h] rectangle.
  const mask = (w, h, rects) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (const [rx, ry, rw, rh] of rects) for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) data[4 * (y * w + x) + 3] = 255;
    return data;
  };
  // A trunk and an arm hung from its shoulder by a bridge, 3 pixels apart, open below the hand; 2 cell and 3 film pixels per unit.
  const trunk = [10, 5, 10, 30], arm = [23, 5, 3, 20], shoulder = [20, 5, 3, 3];
  const open = silhouette(mask(40, 40, [trunk, arm, shoulder]), 40, 40, 2, 3);
  assert.deepEqual(open.gaps, [{ x: 10, y: 4, w: 1.5, h: 8.5, area: 12.75, widest: 4.5, closed: false }], 'one open lens, its widest run in film pixels');
  assert.deepEqual([open.area, open.box, open.pinholes], [(300 + 60 + 9) / 4, [5, 2.5, 13, 17.5], 0]);
  // The first tenth's row crosses the trunk and the arm: its width spans both, its widest run is the trunk's alone.
  assert.deepEqual([open.widths[0], open.runs[0], open.widths[8], open.runs[8]], [8, 5, 5, 5], 'a part beside the rest widens the span, never the widest run');
  const shut = silhouette(mask(40, 40, [trunk, arm, shoulder, [20, 22, 3, 3]]), 40, 40, 1, 2);
  assert.deepEqual(shut.gaps.map((g) => [g.x, g.y, g.w, g.h, g.widest, g.closed]), [[20, 8, 3, 14, 6, true]], 'an arm joined at both ends closes a hole');
  // A one-pixel hole is a pinhole, not a gap; a smaller open notch is neither.
  const holed = mask(30, 30, [[5, 5, 20, 20]]);
  holed[4 * (15 * 30 + 15) + 3] = 0;
  assert.deepEqual([silhouette(holed, 30, 30, 1, 1).gaps, silhouette(holed, 30, 30, 1, 1).pinholes], [[], 1]);
  assert.equal(silhouette(mask(10, 10, []), 10, 10, 1, 1), null, 'nothing inside');
  // A wide block over a narrow one: the widths at tenths of the box, and the plumb line over the narrow support.
  const tee = silhouette(mask(30, 10, [[0, 0, 30, 5], [10, 5, 10, 5]]), 30, 10, 1, 1);
  assert.deepEqual(tee.widths, [30, 30, 30, 30, 10, 10, 10, 10, 10]);
  assert.deepEqual(tee.runs, tee.widths, 'an unbroken row runs its whole span');
  assert.deepEqual(tee.plumb, { x: 15, from: 10, to: 20, over: true });
  // A mass that hangs past its foot.
  const leaning = silhouette(mask(40, 10, [[20, 0, 20, 8], [0, 8, 4, 2]]), 40, 10, 1, 1);
  assert.deepEqual([leaning.plumb.from, leaning.plumb.to, leaning.plumb.over], [0, 4, false]);
  assert.deepEqual(new Function('return (' + silhouette.toString() + ')')()(mask(40, 40, [trunk, arm, shoulder]), 40, 40, 2, 3), open, 'it runs serialized, as the strip page runs it');
});

test('contact sheet: figureFill paints only the figure\'s colours, opaque, on a surface without a canvas', () => {
  const ctx = fakeCanvas({ width: 960, height: 640 }, nullSurface).getContext('2d');
  const t = touching(), solved = solve(t, t.seed);
  const draw = (g) => drawFrame(g, t, solved, playheads(t)[0]);
  const inside = (data) => { let n = 0; for (let i = 3; i < data.length; i += 4) if (data[i] >= 128) n++; return n; };
  const red = figureFill(ctx, draw, ['#f00']);
  assert.equal(inside(red.data), 200 * 200, 'the whole red square, though blue is painted over half of it');
  assert.equal(partCover(ctx, draw, [{ name: 'red', styles: ['#f00'] }])[0].share, +(inside(red.data) / (960 * 640)).toFixed(4));
  assert.equal(red.data[4 * (150 * 960 + 350) + 3], 0, 'the blue square is left out');
  assert.equal(red.data[4 * (150 * 960 + 250) + 3], 255, 'opaque where the figure is');
  assert.deepEqual(silhouette(red.data, 960, 640, 1, 2), { area: 40000, box: [100, 100, 300, 300], gaps: [], pinholes: 0, widths: Array(9).fill(200), runs: Array(9).fill(200), plumb: { x: 200, from: 100, to: 300, over: true } });
  assert.equal(inside(figureFill(ctx, draw, ['#f00', '#00f']).data), 200 * 300, 'two colours make one figure');
  const seen = [];
  figureFill(ctx, (g) => seen.push(g.canvas), ['#f00']);
  assert.deepEqual(seen, [undefined]);
  const serialized = new Function('PAINT', 'return (' + figureFill.toString() + ')')(JSON.parse(JSON.stringify(PAINT)));
  const again = serialized(ctx, draw, ['#f00']).data, direct = figureFill(ctx, draw, ['#f00']).data;
  assert.equal(again.length, direct.length);
  assert.equal(again.findIndex((v, i) => v !== direct[i]), -1, 'it runs serialized beside PAINT, as the strip page runs it');
});

test('contact sheet: a --figure strip page measures each figure on every drawn cell and draws a flat-fill view; a plain strip page carries neither', () => {
  assert.doesNotMatch(page(['readout'], 3, 1, [], null, null, { frames: 3 }), /function silhouette\(/);
  const figures = [{ name: 'red', styles: ['#f00'] }];
  const layout = planStrip(touching(), { at: [0], figures });
  assert.deepEqual(layout.figures, figures);
  assert.equal(layout.film, 2, 'film pixels per design unit, for widest');
  assert.ok(!('figures' in planStrip(touching(), { at: [0] })));
  const html = page(['touching'], 2, 1, [], touchingExternal(), null, { at: [0, 0.125], figures });
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  // The stand-in canvases read back transparent pixels, so the figure paints nothing there.
  const { window, elements } = runStrip({ at: [0, 0.125], figures }, {}, 'touching', [], 2, touchingExternal());
  const cells = JSON.parse(JSON.stringify(window.__sheet.cells));
  assert.equal(cells.length, 2);
  for (const cell of cells) {
    assert.equal(cell.error, null);
    assert.ok(!('figuresError' in cell), cell.figuresError);
    assert.deepEqual(cell.figures, [{ name: 'red', area: 0, box: null, gaps: [], pinholes: 0, widths: null, runs: null, plumb: null, widthStep: null }]);
  }
  const captions = elements.filter((el) => el.tag === 'figcaption' && /^flat fill /.test(el.textContent || ''));
  assert.deepEqual(captions.map((el) => el.textContent), ['flat fill red: nothing painted', 'flat fill red: nothing painted'], 'one flat-fill caption per cell');
  // Real pixels: each read of a canvas fills a 50-pixel-tall rectangle 10 pixels wider than its last read, so the figure
  // canvas, read once per cell, widens by 10 pixels a cell: widthStep 10 / 50 against the previous cell, null where a shot opens.
  const reads = new Map();
  const widening = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4), n = reads.get(canvas) || 0;
    reads.set(canvas, n + 1);
    for (let y = 0; y < Math.min(h, 50); y++) for (let x = 0; x < Math.min(w, 10 * (n + 1)); x++) d[4 * (y * w + x) + 3] = 255;
    return d;
  };
  const shot = JSON.parse(JSON.stringify(runStrip({ at: [5.5, 5.9, 6, 6.5], figures }, {}, 'readout', [], 3, null, null, null, null, widening).window.__sheet.cells));
  assert.ok(shot.every((cell) => !('figuresError' in cell)), shot.map((cell) => cell.figuresError).join());
  assert.deepEqual(shot.map((cell) => cell.figures[0].widthStep), [null, 0.2, null, 0.2], 'the previous cell compared, divided by the box height, and reset where shot rest opens');
  assert.ok(runStrip({ frames: 3 }).window.__sheet.cells.every((cell) => !('figures' in cell)), 'a strip without --figure adds no key');
  assert.match(sheetStem(['touching'], [], touchingExternal(), null, { at: [0], figures }), /-at\+figure$/);
});

test('contact sheet: --armature takes no value on any time strip and is refused anywhere else', () => {
  assert.equal(parseArgs(['readout', '--at', '2', '--armature']).strip.armature, true);
  assert.ok(!('armature' in parseArgs(['readout', '--at', '2']).strip), 'a strip without --armature has no armature key');
  assert.throws(() => parseArgs(['readout', '--at', '2', '--armature', '--armature']), { message: `seeds: use --armature only once\n${USAGE}` });
  assert.throws(() => parseArgs(['readout', '--armature']), { message: `seeds: --armature reads the frames of a time strip; add --frames, --at, --shots or --contacts\n${USAGE}` });
  assert.match(sheetStem(['readout'], [], null, null, { at: [0], armature: true }), /-at\+armature$/);
  assert.ok(HELP_ALL.includes('[--figure name=colour[+colour...]]... [--armature] '));
});

test('contact sheet: jointFaults names a front-view joint off its line, a joint past its limit, a segment changing length and a planted end sliding', () => {
  const kinds = (faults) => faults.map((f) => [f.frame, f.kind, f.joint ?? f.segment ?? f.end, f.value]);
  assert.deepEqual(jointFaults([[rodChain([], { front: true })]]), [], 'a straight chain');
  // A twist of a quarter turn puts the bend in the picture plane: the joint leaves the line by tan(bend / 2) / 2 of the span.
  const sideways = [{}, { twist: Math.PI / 2, bend: 0.5 }];
  assert.deepEqual(kinds(jointFaults([[rodChain(sideways, { front: true })]])), [[0, 'line', 1, +(Math.tan(0.25) / 2).toFixed(3)]]);
  assert.deepEqual(jointFaults([[rodChain(sideways, { front: true, reasons: { 1: 'reason' } })]]), [], 'a pose reason exempts the joint');
  assert.deepEqual(jointFaults([[rodChain(sideways)]]), [], 'no front view, no line rule');
  assert.deepEqual(jointFaults([[rodChain([{}, { bend: 0.5 }], { front: true })]]), [], 'a bend in depth stays on the line in a front view');
  assert.deepEqual(kinds(jointFaults([[rodChain([{}, { bend: 0.8 }], { limits: { 1: 0.5 } })]])), [[0, 'limit', 1, 0.8]]);
  assert.deepEqual(jointFaults([[rodChain([{}, { bend: 0.4 }], { limits: { 1: 0.5 } })]]), [], 'within its limit');
  const stretched = [[rodChain()], [rodChain([], { lengths: [44, 40] })]];
  assert.deepEqual(kinds(jointFaults(stretched)), [[1, 'length', 0, 0.1]]);
  const slid = [[rodChain([], { planted: 'end' })], [rodChain([], { planted: 'end', root: [3, 0, 0] })]];
  assert.deepEqual(kinds(jointFaults(slid)), [[1, 'slide', 'end', 3]]);
  assert.deepEqual(jointFaults(slid.map((f) => f.map((c) => ({ ...c, planted: 'start' })))).map((f) => f.value), [3], 'a planted start');
  assert.deepEqual(jointFaults([[rodChain([], { planted: 'start' })], slid[1]]), [], 'planted at another end the frame before');
  assert.deepEqual(jointFaults(stretched, [1]), [], 'a shot that opens on the frame is not compared with the frame before');
  assert.deepEqual(jointFaults(slid, [1]), []);
  assert.deepEqual(jointFaults([[], stretched[1]]), [], 'a chain missing the frame before');
  assert.deepEqual(jointFaults([[rodChain([], { lengths: [44, 40, 40] })], stretched[1]]), [], 'another segment count the frame before');
  assert.deepEqual(jointFaults([[{ ...rodChain(), name: 'other' }], stretched[1]]), [], 'another name the frame before');
});

test('contact sheet: armatureList refuses an armature it cannot read, by name', () => {
  const rod = (more = {}) => ({ ...rodChain(), name: 'rod', ...more });
  const refusal = (armature, cause) => {
    const p = validate({ name: 'rig', size: { w: 100, h: 50 }, seed: 1, time: { duration: 0.2, hz: 10 },
      build: [['rig', (s) => { s.cues = armature === undefined ? {} : { armature }; }]], draw() {} });
    assert.throws(() => planStrip(p, { frames: 2, armature: true }), { message: `seeds: ${cause}\n${USAGE}` }, cause);
  };
  refusal(undefined, '--armature reads one armature per frame from state.cues.armature, and rig keeps none there');
  refusal([[rod()]], '--armature reads one armature per frame from state.cues.armature, and rig keeps 1 for its 2 frames');
  refusal([{}, null], '--armature: state.cues.armature entry [0] is not a list of chains');
  refusal([null, [{ ...rod(), name: '' }]], '--armature: state.cues.armature entry [1] chain [0] needs a name of its own');
  refusal([[rod(), rod()], null], '--armature: state.cues.armature entry [0] chain [1] needs a name of its own');
  const [a, b] = rod().segments;
  refusal([[rod({ segments: [a, { ...b, start: [2, 40, 0] }] })], null],
    '--armature: state.cues.armature entry [0] chain rod: segment 1 starts 2 from where segment 0 ends; a chain\'s segments join end to start, as pose returns them');
  refusal([[rod({ segments: [{ ...a, end: a.start }] })], null], '--armature: state.cues.armature entry [0] chain rod: project: segment 0 has zero length; give it an end apart from its start');
  refusal([[rod({ limits: { 2: 1 } })], null], '--armature: state.cues.armature entry [0] chain rod: limits names joint 2, and a chain of 2 segments bends at joint 1');
  refusal([[rod({ limits: { 1: 4 } })], null], '--armature: state.cues.armature entry [0] chain rod: limits [1] takes the largest bend in radians, above 0 and at most pi, got 4');
  refusal([[rod({ reasons: { 1: ' ' } })], null], '--armature: state.cues.armature entry [0] chain rod: reasons [1] takes a pose reason, a non-empty string, got " "');
  refusal([[rod({ planted: 'middle' })], null], '--armature: state.cues.armature entry [0] chain rod: takes planted: \'start\', \'end\' or no planted, got planted: "middle"');
  refusal([[rod({ front: 1 })], null], '--armature: state.cues.armature entry [0] chain rod: takes front: true, false or no front, got front: 1');
  const p = validate({ name: 'rig', size: { w: 100, h: 50 }, seed: 1, time: { duration: 0.2, hz: 10 }, build: [['rig', (s) => { s.cues = { armature: [null, [rod()]] }; }]], draw() {} });
  const list = armatureList(p, solve(p, 1).state);
  assert.deepEqual(list.map((chains) => chains.map((c) => [c.name, c.front, c.planted])), [[], [['rod', false, null]]], 'null is a frame with nothing posed');
});

test('contact sheet: an --armature strip carries each cell\'s projected armature and faults, draws the overlay under the cell, and prints the faults per frame', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-armature-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rig-strip.cjs');
  // Three frames of one chain; frame 1 bends sideways in the picture.
  fs.writeFileSync(file, "const { pose, project } = require('artifex/core/armature.js');\n"
    + "const rod = (f) => ({ name: 'rod', front: true, segments: pose([50, 5, 0], { forward: [0, 1, 0], side: [1, 0, 0] }, [{ length: 20, radius: [3, 2] }, { length: 20, radius: [2, 1], twist: f === 1 ? Math.PI / 2 : 0, bend: f === 1 ? 0.6 : 0 }]) });\n"
    + "module.exports = { name: 'rig-strip', size: { w: 100, h: 50 }, seed: 1, time: { duration: 0.3, hz: 10 },"
    + " build: [['rig', (s) => { s.cues = { armature: [0, 1, 2].map((f) => [rod(f)]) }; }]],"
    + ' draw(g, s, t, clock) { for (const ch of s.cues.armature[clock.frame]) for (const sg of project(ch.segments).segments) { g.lineWidth = 4; g.beginPath(); g.moveTo(sg.a[0], sg.a[1]); g.lineTo(sg.b[0], sg.b[1]); g.stroke(); } } };\n');
  const external = loadExternal(file);
  const at = [0, 0.1, 0.2];
  const layout = planStrip(validate(external.piece), { at, armature: true });
  assert.deepEqual(layout.armature.rules, ARMATURE_RULES);
  assert.deepEqual(layout.armature.faults.map((f) => [f.frame, f.chain, f.kind, f.joint]), [[1, 'rod', 'line', 1]]);
  assert.deepEqual(layout.cells.map((c) => c.armature.faults.length), [0, 1, 0]);
  const [first] = layout.cells[0].armature.chains[0].segments;
  assert.deepEqual([first.a, first.b, first.sections.length], [[50, 5], [50, 25], 2], 'projected in design units');
  assert.deepEqual(first.sections[0], { centre: [50, 5], major: 3, minor: 0, angle: 0 });
  const { window, elements } = runStrip({ at, armature: true }, {}, 'rig-strip', [], 3, external);
  const sheet = JSON.parse(JSON.stringify(window.__sheet));
  assert.deepEqual(sheet.cells.map((c) => [c.error, c.armature.length]), [[null, 0], [null, 1], [null, 0]]);
  assert.equal(sheet.strip.armature.faults.length, 1);
  const captions = elements.filter((el) => el.tag === 'figcaption' && /^armature: /.test(el.textContent || ''));
  assert.deepEqual(captions.map((el) => [el.textContent, el.className]), [
    ['armature: 1 chain · no joint faults', undefined],
    ['armature: 1 chain · 1 joint fault: rod joint 1 off its line', 'flag'],
    ['armature: 1 chain · no joint faults', undefined],
  ]);
  assert.ok(JSON.parse(JSON.stringify(runStrip({ at }, {}, 'rig-strip', [], 3, external).window.__sheet.cells)).every((c) => !('armature' in c)), 'a strip without --armature adds no key');
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), file, '--at', at.join(','), '--armature'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\narmature: 1 of 3 frames with joint faults \(rules: line 0\.05 of the span in a front view, length 0\.01, slide 0\.5 design units\)\nframe 1 \(0\.100 s\): rod joint 1 leaves the line between its neighbours by 0\.\d+ of their span in a front view, with no pose reason\n/);
  // The printed lines stop at 24 frames.
  const many = armatureText(Array.from({ length: 30 }, (_, frame) => ({ frame, chain: 'rod', kind: 'limit', joint: 1, value: 1, rule: 0.5 })), 30, 10);
  assert.equal(many.length, 26);
  assert.equal(many[1], 'frame 0 (0.000 s): rod joint 1 bends 1 rad, past its limit of 0.5');
  assert.equal(many[25], '... and 6 more frames with joint faults; --json lists every one in strip.armature.faults');
  assert.deepEqual(armatureText([], 3, 10), ['armature: no joint faults on 3 frames']);
  assert.equal(armatureText([{ frame: 0, chain: 'rod', kind: 'slide', end: 'start', value: 2, rule: 0.5 }], 1, null)[1], 'the still: rod planted start slides 2 design units since the frame before');
});

test('contact sheet: a --figure or --part colour the canvas rejects is refused, and a figure that cannot be filled says why under its cell', () => {
  // A canvas that, as a browser's, keeps the style set before a colour it rejects.
  const takes = (s) => s !== 'nocolour';
  let style = '#000000';
  const ctx = { canvas: { width: 2, height: 2 }, save() {}, restore() {}, reset() {}, getImageData: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16) }) };
  Object.defineProperty(ctx, 'fillStyle', { get: () => style, set: (s) => { if (takes(s)) style = s; } });
  const FIGURE = 'seeds: --figure takes colours the canvas reads, such as #b07a5a or rgba(176, 122, 90, 0.5), got nocolour';
  const PART = 'seeds: --part takes colours the canvas reads, such as #f00 or rgba(255, 0, 0, 0.5), got nocolour';
  assert.throws(() => figureFill(ctx, () => {}, ['#f00', 'nocolour']), (e) => e.refusal === true && e.message === FIGURE);
  assert.throws(() => partCover(ctx, () => {}, [{ name: 'red', styles: ['nocolour'] }]), (e) => e.refusal === true && e.message === PART);
  // On the strip page: each cell keeps the error, the figure's says it under the cell, and the sheet carries the refusal.
  const strip = (option) => {
    const { window, elements } = runStrip({ at: [0, 0.125], ...option }, {}, 'touching', [], 2, touchingExternal(), null, null, null, null, null, null, takes);
    return { sheet: JSON.parse(JSON.stringify(window.__sheet)), elements };
  };
  const drawn = strip({ figures: [{ name: 'red', styles: ['nocolour'] }] });
  assert.deepEqual(drawn.sheet.cells.map((cell) => [cell.figuresError, 'figures' in cell]), [[FIGURE, false], [FIGURE, false]]);
  assert.deepEqual(drawn.elements.filter((el) => el.tag === 'figcaption' && /^flat fill /.test(el.textContent || '')).map((el) => el.textContent),
    ['flat fill failed: ' + FIGURE, 'flat fill failed: ' + FIGURE], 'shown under each cell, so the page and its PNG say it');
  assert.throws(() => refuseSheet(drawn.sheet), (e) => e.message === FIGURE + '\n' + USAGE);
  const parted = strip({ parts: [{ name: 'red', styles: ['nocolour'] }] });
  assert.deepEqual(parted.sheet.cells.map((cell) => cell.partsError), [PART, PART]);
  assert.throws(() => refuseSheet(parted.sheet), (e) => e.message === PART + '\n' + USAGE);
});

test('contact sheet: stride keeps every plant on one side of the walker on every frame shown, and cascade its discs over its ledges', () => {
  const WOOD = ['#c98549', '#8a5a38'];
  const p = validate(EXAMPLES.stride), frames = [0, 14, 60, 150];
  const plant = (m) => m.op === 'stroke' && /^#[0-9a-f]{6}$/.test(m.style) && (Math.abs(m.width - 1.3) < 1e-9 || Math.abs(m.width - 1.6) < 1e-9);
  const root = (m) => Math.max(...m.starts.map((s) => s[1]));
  for (const seed of [1, 2, 3, 4]) {
    const solved = solve(p, seed);
    // The sole's underside is 4 under the ground line: a plant rooted above it
    // is painted behind the walker, one rooted at or below it in front.
    const ground = Math.max(...solved.state.poses[0].feet.map((ft) => ft.heel[1]));
    const figure = (m) => m.op === 'stroke' && WOOD.includes(m.style);
    const marks = recordMarks(p.size, (g) => drawFrame(g, p, solved, playheads(p)[14]));
    assert.ok(marks.filter(plant).length > 20 && marks.filter(figure).length > 10, `seed ${seed}: ${marks.length} marks`);
    assert.deepEqual(layerSwaps(p, solved, frames, { figure, near: (m) => plant(m) && root(m) >= ground + 4, far: (m) => plant(m) && root(m) < ground + 4 }), [], `seed ${seed}`);
    const asOne = layerSwaps(p, solved, frames, { figure, plants: plant });
    assert.ok(asOne.length > 0 && asOne.every((o) => o.pair === 'figure/plants'), `seed ${seed}: plants taken as one thing lie on both sides of the walker: ${JSON.stringify(asOne)}`);
  }
  const c = validate(EXAMPLES.cascade), solved = solve(c, c.seed);
  const colours = new Set(solved.state.bodies.discs.map((d) => d.colour));
  const things = { discs: (m) => m.op === 'fill' && colours.has(m.style), edges: (m) => m.op === 'stroke' && m.width === 1.5 };
  const order = paintOrder(recordMarks(c.size, (g) => drawFrame(g, c, solved, playheads(c)[100])), things)['discs/edges'];
  assert.ok(order.front > 0 && order.behind === 0, `the discs lie on the ledges on frame 100: ${JSON.stringify(order)}`);
  assert.deepEqual(layerSwaps(c, solved, [0, 40, 100, 160, 215], things), []);
});
});
