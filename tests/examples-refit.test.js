'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert');

const { validate, solve: rawSolve, clockAt, atBox } = require('../core/piece.js');
const { renderVector, drawFrame, playheads } = require('../core/render.js');
const EXAMPLES = { refit: require('../examples/refit.js') };

const validatedRefit = validate(EXAMPLES.refit);
const solveCache = new Map();
function solve(piece, seed = piece.seed, params = undefined) {
  const key = JSON.stringify([piece.size, piece.reframe || null, seed, params || null]);
  let entry = solveCache.get(key);
  if (!entry) {
    entry = rawSolve(piece, seed, params);
    solveCache.set(key, entry);
  }
  return {
    ...entry,
    state: {
      ...entry.state,
      things: entry.state.things.map((th) => ({ ...th })),
    },
  };
}

describe('examples: refit', { concurrency: true }, () => {
test('refit: a narrower box holds fewer of the same things, each inside it and clear of the rest', () => {
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  assert.ok(p.boxes, 'refit declares the boxes it accepts');
  const piles = [1280, 960, 720, 405].map((w) => {
    const s = solve(atBox(p, { w, h: 720 }), p.seed).state;
    const things = refitHeld(s, s.frames.length - 1);
    refitLoses(s, things, `${w} wide`);
    return { w, things };
  });
  const counts = piles.map((s) => s.things.length);
  for (let k = 1; k < counts.length; k++) assert.ok(counts[k] < counts[k - 1], `holds ${counts.join(', ')} as the box narrows`);

  // Thing i is thing i at every box: only where it rests may differ.
  const wide = new Map(piles[0].things.map((th) => [th.i, th]));
  for (const th of piles[3].things) {
    const same = wide.get(th.i);
    if (same) for (const k of ['r', 'kind', 'fill', 'spin']) assert.equal(th[k], same[k], `thing ${th.i}.${k}`);
  }
  assert.ok(piles[3].things.filter((th) => wide.has(th.i)).length > piles[3].things.length * 0.8, 'the narrow pile is mostly the wide one\'s things');

  for (const s of piles) refitSettled(s.things, s.w, 720);
});

/**
 * The fill of a still box stops when the container is full, so nothing lands
 * over the rim and vanishes: nothing falls in only to vanish.
 */
function refitLoses(s, things, label) {
  const gone = s.things.filter((th) => th.gone < Infinity);
  assert.equal(gone.length, 0, `${gone.length} things vanish at ${label}, ${gone.slice(0, 5).map((th) => `${th.i} at frame ${th.gone}`).join(', ')}: the fill overfilled the container`);
}

/** The things refit holds at frame f, released and not gone, each with where it stands. */
function refitHeld(s, f) {
  const snap = s.frames[f];
  return s.things.flatMap((th, k) => (th.born <= f && th.gone > f ? [{ ...th, x: snap[3 * k], y: snap[3 * k + 1] }] : []));
}

/**
 * Every thing refit holds at the end of a still box w by h has landed inside
 * the walls, clear of the rest: no two overlap by more than `slack`. The
 * walls are lines that move with the box, and a solved pile keeps a hair of
 * overlap, more at the floor of a deep pile: both well
 * under the ink.
 */
function refitSettled(things, w, h, slack = 4) {
  const c = { x0: 40, x1: w - 40, rim: 100, floor: h - 76 };
  for (const [n, a] of things.entries()) {
    assert.ok(a.landed < Infinity, `thing ${a.i} is still falling when the film ends at ${w} x ${h}`);
    assert.ok(a.x - a.r >= c.x0 - 2 && a.x + a.r <= c.x1 + 2, `thing ${a.i} crosses a wall at ${w} x ${h}`);
    assert.ok(a.y >= c.rim && a.y + a.r <= c.floor + 2, `thing ${a.i} is above the rim or below the floor at ${w} x ${h}`);
    for (const b of things.slice(n + 1)) {
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r - slack, `things ${a.i} and ${b.i} overlap at ${w} x ${h}`);
    }
  }
}

/**
 * The factor refit scales its things by at a box: the root of the ratio of
 * its container's room to the default box's, times the fourth root of the
 * ratio of its height to the default's, never under one.
 */
const refitScale = ({ w, h }) => Math.max(1, Math.sqrt((w - 80) * (h - 176) / ((1280 - 80) * (720 - 176)) * Math.sqrt((h - 176) / (720 - 176))));

test('refit: a roomier or taller box scales its things up by one continuous factor, its largest holding about half as many, its tallest narrow one fewer than at their size; a short roomy box keeps them at their size; its default box at its smallest grain holds many more; and each fills within the film and comes to rest', () => {
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const plain = solve(atBox(p, { w: 1280, h: 720 })).state;
  const alone = refitHeld(plain, plain.frames.length - 1).length;
  const big = { w: p.boxes.w[1], h: p.boxes.h[1] };
  // The largest box's container has this much more room than the default
  // one's and is this much taller; its things are scaled by the root of the
  // one and the fourth root of the other, so that the fewer, bigger things,
  // falling and settling through a taller box, cost the solve about what
  // the default pile does. The tallest narrow box has less room but is
  // taller, so the factor comes to a quarter more; a short roomy box's
  // factor would come to less than one, so its things keep their size.
  assert.ok(refitScale(big) > 2.9 && refitScale({ w: 405, h: 1920 }) > 1.2 && refitScale({ w: 405, h: 1920 }) < 1.3 && refitScale({ w: 1920, h: 540 }) === 1, 'the boxes exercise the factor above one, between one and the largest, and at one');
  for (const [label, box, params] of [['the largest box', big, undefined], ['the tallest narrow box', { w: 405, h: 1920 }, undefined], ['a short roomy box', { w: 1920, h: 540 }, undefined], ['grain 0.6', { w: 1280, h: 720 }, { grain: 0.6 }]]) {
    const s = solve(atBox(p, box), p.seed, params).state;
    const last = s.frames.length - 1;
    const things = refitHeld(s, last);
    if (params) assert.ok(things.length > 2.2 * alone, `${label} holds ${things.length} things, the default box ${alone}`);
    else if (box === big) assert.ok(things.length > 0.4 * alone && things.length < 0.75 * alone, `${label} holds ${things.length} things, the default box ${alone}`);
    else if (box.h === 1920) assert.ok(things.length < 0.85 * alone * (box.w - 80) * (box.h - 176) / ((1280 - 80) * (720 - 176)), `${label} holds ${things.length} things, the default box ${alone}: its things were not scaled up`);
    if (!params) for (const th of things.slice(0, 20)) assert.ok(Math.abs(th.r - plain.things[th.i].r * refitScale(box)) < 1e-9, `thing ${th.i} is ${th.r} wide at ${label}, ${plain.things[th.i].r} at the default box, for a factor of ${refitScale(box)}`);
    const released = Math.max(...s.things.map((th) => th.born));
    assert.ok(released < 0.8 * last, `${label} is still taking things at frame ${released} of ${last}`);
    refitLoses(s, things, label);
    // A pile this deep presses the small things at its floor together by a
    // few units more than the default box's pile does.
    refitSettled(things, box.w, box.h, 8);
  }
  // The factor changes with the box without a jump: two tall boxes ten units
  // apart in width, one with a hair less room than the default box and one
  // with a hair more, scale their things within two percent of each other.
  const [under, over] = [450, 460].map((w) => { const th = solve(atBox(p, { w, h: 1920 }), p.seed).state.things[0]; return th.r / plain.things[th.i].r; });
  assert.ok(under > 1.2 && over / under < 1.02 && over / under > 1, `the things are scaled ${under} times at 450 x 1920 and ${over} times at 460 x 1920`);
});

test('refit: a film whose timeline visits a box far smaller than its frame scales its things only as far as that box still takes the smallest of them, takes nothing out of the air as the box closes, and ends with some held', () => {
  // The largest box would scale the things up almost threefold, too big
  // for the smallest box's container, 160 by 64, to hold any; at grain 1.6
  // the scale is cut to what fits one of the smallest things with its
  // clearance in it, and the solve is cheap. The box closes eightfold in a
  // seventh of the film, heaving the whole pile up: what it throws out
  // goes at the rim, and what is still falling in lands.
  const keys = [{ t: 0, w: 1920, h: 1920 }, { t: 0.3, w: 1920, h: 1920 }, { t: 0.45, w: 240, h: 240 }, { t: 1, w: 240, h: 240 }];
  const { solved, frames } = refitTravels(keys, { grain: 1.6 });
  const s = solved.state;
  const last = frames.length - 1;
  const fit = (64 - 16) / (2 * 14 * 1.6);
  assert.ok(fit > 1 && fit < 1.1, `the smallest box fits a scale of ${fit}`);
  for (const th of s.things) assert.ok(th.r <= 44 * 1.6 * fit + 1e-9, `thing ${th.i} is ${th.r} wide, scaled past what the smallest box takes`);
  // The smallest box stands centred in the frame.
  const things = refitHeld(s, last).map((th) => ({ ...th, x: th.x - 840, y: th.y - 840 }));
  assert.ok(things.length >= 1 && things.length <= 6, `the smallest box ends holding ${things.length} things`);
  refitSettled(things, 240, 240, 8);
});

test('refit: a box that closes fast under a tall box stops the rain in time to land before the walls move, so nothing is jammed into a column above the rim or taken in one flash', () => {
  // The largest box closes eightfold in a seventh of the film, a pile of
  // hundreds of things into a container that will hold four. The rain
  // stops a second and a half before the walls move, when its last drop
  // can still land; left falling, it jammed between the closing walls into
  // a column above the rim, sixty things deep and crushed into each other,
  // and went in one frame when the rising pile reached it.
  const keys = [{ t: 0, w: 1920, h: 1920 }, { t: 0.3, w: 1920, h: 1920 }, { t: 0.45, w: 240, h: 240 }, { t: 1, w: 240, h: 240 }];
  const { frames, frame } = refitTravels(keys);
  let column = 0;
  let flash = 0;
  for (let f = frame(0.3) + 1; f <= frame(0.45); f++) {
    const { at, box } = frames[f];
    const above = [...at].filter(([, q]) => q.scale === 1 && q.y < box.rim).length;
    const going = [...at].filter(([id, q]) => q.scale < 1 && frames[f - 1].at.get(id)?.scale === 1).length;
    column = Math.max(column, above);
    flash = Math.max(flash, going);
  }
  assert.ok(column <= 35, `${column} things stand above the rim in one frame as the box closes`);
  assert.ok(flash <= 40, `${flash} things start to vanish in one frame as the box closes`);
});

test('refit: a box that narrows before the first thing could land releases nothing until it stops, then fills, and nothing vanishes', () => {
  // The default box loses a third of its width in a tenth of the film,
  // from the twentieth frame, before a thing released on the first could
  // land: the rain waits for the walls to stop, since a thing falling in
  // beside a closing wall would be pushed or squeezed, and then fills the
  // narrower box. Nothing vanishes.
  const keys = [{ t: 0, w: 1280, h: 720 }, { t: 0.08, w: 1280, h: 720 }, { t: 0.2, w: 800, h: 720 }, { t: 1, w: 800, h: 720 }];
  const { solved, frames, frame } = refitTravels(keys);
  const vanished = new Set();
  for (const { at } of frames) for (const [id, q] of at) if (q.scale < 1) vanished.add(id);
  assert.equal(vanished.size, 0, `${[...vanished].join(', ')} vanish while the box narrows early`);
  const first = Math.min(...solved.state.things.map((th) => th.born));
  assert.ok(first >= frame(0.2) && first <= frame(0.2) + 2, `the first thing is released at frame ${first}, the box narrowing from ${frame(0.08) + 1} to ${frame(0.2)}`);
  const held = (f) => [...frames[f].at].filter(([, q]) => q.scale === 1 && q.y >= frames[f].box.rim).length;
  assert.ok(held(frames.length - 1) > 150, `it holds ${held(frames.length - 1)} things at the end`);
});

test('refit: a film that starts in a box the fit bound scales its smallest things exactly to fills that box, whatever rounding the bound leaves', () => {
  // A container 87 tall at grain 1.21 scales the smallest things to 48 high
  // less a hair of rounding, exactly the room less a release's clearance:
  // a release check that asked for the room to the last bit took nothing
  // for the whole of the small box.
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 600, h: 263 }, { t: 0.5, w: 600, h: 263 }, { t: 1, w: 1920, h: 1920 }];
  for (const grain of [1, 1.21]) {
    const s = solve(atBox(p, keys), p.seed, { grain }).state;
    // The smallest thing is about 12 wide at grain 1; a release asks for the
    // room of one 14 wide, the smallest fourth, plus 16 of clearance.
    const scale = Math.min(...s.things.map((th) => th.r)) / 12;
    assert.ok(Math.abs(2 * 14 * scale + 16 - 87) < 0.1, `the things are scaled ${scale} times at grain ${grain}, not to the small box's room`);
    const held = refitHeld(s, Math.round(0.48 * (s.frames.length - 1))).length;
    assert.ok(held >= 5, `the small box holds ${held} things at grain ${grain} before the box grows`);
  }
});

test('refit: a film scales its things for the roomiest box its timeline visits, never for its frame, so one between a short box and a tall one scales them for the tall one and holds about as many as those boxes do', () => {
  // The frame, 1920 by 1920, has five times the default box's room and
  // would scale the things more than threefold; the tall box the timeline
  // visits has less room than the default and scales them by a quarter.
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 1920, h: 300 }, { t: 0.3, w: 1920, h: 300 }, { t: 0.5, w: 405, h: 1920 }, { t: 1, w: 405, h: 1920 }];
  const s = solve(atBox(p, keys), p.seed).state;
  const last = s.frames.length - 1;
  const scale = refitScale({ w: 405, h: 1920 });
  for (const th of s.things) assert.ok(th.r <= 44 * scale + 1e-9 && th.r >= 12 * scale - 1e-9, `thing ${th.i} is ${th.r} wide on the timeline, scaled for its frame`);
  // The short box's rain stops in time to land before the box narrows, a
  // second and a half before, so it holds over half of what the still box,
  // whose things are at their size, holds of things this much bigger.
  const short = refitHeld(s, Math.round(0.3 * last)).length;
  const tall = refitHeld(s, last).length;
  const still = solve(atBox(p, { w: 1920, h: 300 }), p.seed).state;
  const alone = refitHeld(still, still.frames.length - 1).length;
  assert.ok(short > 0.5 * alone / (scale * scale) && tall > 120, `the film holds ${short} things in the short box, which alone holds ${alone} at their size, and ${tall} in the tall one`);
});

test('refit: the things waiting to fall in stand no higher over the frame than the container is tall and a half, so nothing enters the frame faster than a fall from there', () => {
  // A film scaled for the largest box that opens in a narrow tall one and
  // widens to the largest while its first fill still rains: its big things
  // queue over the container faster than they fall in, and the queue
  // reaches the height the rule allows, where the rest wait. Each thing is
  // kept from the frame it is released on, a frame of fall below where it
  // was released.
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 405, h: 1920 }, { t: 0.1, w: 1920, h: 1920 }, { t: 1, w: 1920, h: 1920 }];
  const s = solve(atBox(p, keys), p.seed, { grain: 1.6 }).state;
  const height = 1920 - 100 - 76;
  const released = s.things.map((th, k) => ({ th, y: s.frames[th.born][3 * k + 1] }));
  const highest = Math.min(...released.map((q) => q.y));
  assert.ok(highest < -1.2 * height, `the highest release stands ${-highest / height} container heights over the frame: the queue never reaches the rule`);
  for (const { th, y } of released) assert.ok(y >= -1.5 * height, `thing ${th.i} is released ${-y / height} container heights over the frame`);
  // Entering the frame, a thing moves no further in a frame than a fall
  // from that height brings it to.
  const fastest = Math.sqrt(2 * 3200 * (1.5 * height + 2 * 44 * 1.6)) / 30;
  s.things.forEach((th, k) => {
    for (let f = th.born + 1; f < s.frames.length && th.gone > f; f++) {
      if (s.frames[f][3 * k + 1] + th.r <= 0) continue;
      const step = s.frames[f][3 * k + 1] - s.frames[f - 1][3 * k + 1];
      assert.ok(step <= fastest + 1, `thing ${th.i} enters the frame at ${step} units a frame at frame ${f}`);
      break;
    }
  });
});

test('refit: while its box moves it releases at most one thing a frame, none while the box narrows, and loses none of those', () => {
  const { atBox, clockAt } = require('../core/piece.js');
  const { playheads } = require('../core/render.js');
  const p0 = validate(EXAMPLES.refit);
  // Its own film widens after the first fill, where nothing is released:
  // things grow in place, as many a frame as find a place, since they come
  // from nothing; a box that widens from the start, while the container
  // first fills, rains.
  const filling = [{ t: 0, w: 405, h: 720 }, { t: 0.25, w: 1280, h: 720 }, { t: 1, w: 1280, h: 720 }];
  for (const keys of [null, filling]) {
    const p = keys ? atBox(p0, keys) : p0;
    const s = solve(p, p0.seed).state;
    const boxes = playheads(p).map((t) => clockAt(p, t).box);
    const moving = boxes.map((b, f) => f > 0 && (b.w !== boxes[f - 1].w || b.h !== boxes[f - 1].h));
    const narrowing = boxes.map((b, f) => f > 0 && (b.w < boxes[f - 1].w || b.h < boxes[f - 1].h));
    const born = new Map();
    for (const th of s.things) born.set(th.born, [...(born.get(th.born) || []), th]);
    let rained = 0;
    for (let f = 1; f < boxes.length; f++) {
      const came = born.get(f) || [];
      const released = came.filter((th) => !th.grows);
      if (moving[f]) rained += released.length;
      if (moving[f]) assert.ok(released.length <= 1, `${released.length} things are released at frame ${f} while the box moves`);
      if (narrowing[f]) assert.equal(came.length, 0, `${came.length} things come at frame ${f} while the box narrows, to be squeezed out`);
    }
    const moved = moving.filter(Boolean).length;
    const narrowed = narrowing.filter(Boolean).length;
    assert.ok(keys ? rained > 30 : moved > 60 && narrowed > 20, `the box moves on ${moved} frames and narrows on ${narrowed}, and ${rained} things are released while it moves`);
    // What arrives while the box widens lands and stays.
    const came = s.things.filter((th) => moving[th.born]);
    const lost = came.filter((th) => th.gone < Infinity);
    assert.ok(came.length > 30, `${came.length} things arrive while the box widens`);
    assert.equal(lost.length, 0, `${lost.map((th) => th.i).join(', ')} of the ${came.length} things that arrive while the box widens are lost`);
  }
  // A box that narrows while its first fill waits takes nothing on its last
  // narrowing frame either, where no narrowing still to come holds the rain
  // back, only the narrowing itself.
  const early = atBox(p0, [{ t: 0, w: 1280, h: 720 }, { t: 0.08, w: 1280, h: 720 }, { t: 0.2, w: 800, h: 720 }, { t: 1, w: 800, h: 720 }]);
  const boxes = playheads(early).map((t) => clockAt(early, t).box);
  const narrows = (f) => f > 0 && (boxes[f].w < boxes[f - 1].w || boxes[f].h < boxes[f - 1].h);
  assert.ok(boxes.filter((b, f) => narrows(f)).length > 20, 'the early box narrows over more than twenty frames');
  const squeezed = solve(early, p0.seed).state.things.filter((th) => narrows(th.born));
  assert.equal(squeezed.length, 0, `${squeezed.map((th) => `thing ${th.i} at frame ${th.born}`).join(', ')} come while the early box narrows, to be squeezed out`);
});

test('refit: its shortest, smallest, lowest and narrowest declared boxes each fill early in the film with the things that fit them, at every grain, the narrow tall ones at the strongest grip too', () => {
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  for (const grain of [0.6, 1, 1.6]) {
    for (const [w, h] of [[1920, 240], [240, 240], [1280, 300], [240, 1920], [405, 1920]]) {
      // A channel a few of its biggest things wide packs loosest at the
      // strongest grip, where things heap up its walls: counted on at the
      // packing of a wide box, its fill landed four things over the rim.
      for (const grip of h > 1000 ? [undefined, 1.2] : [undefined]) {
        const label = `${w} x ${h} at grain ${grain}${grip ? ` and grip ${grip}` : ''}`;
        const s = solve(atBox(p, { w, h }), p.seed, { grain, ...(grip ? { grip } : {}) }).state;
        const last = s.frames.length - 1;
        const things = refitHeld(s, last);
        // Well over one thing per column as wide as the widest thing: a
        // thing too tall for the room is passed over, not waited for, and
        // the room beside a thing narrower than the column takes another.
        assert.ok(things.length > 1.5 * (w - 80) / (88 * grain), `${label} holds ${things.length} things`);
        const released = Math.max(...s.things.map((th) => th.born));
        const landed = Math.max(...things.map((th) => th.landed));
        assert.ok(released < 0.5 * last && landed < 0.7 * last, `${label} takes its last thing at frame ${released} and the last lands at ${landed}, of ${last}`);
        refitLoses(s, things, label);
        refitSettled(things, w, h, 8);
      }
    }
  }
});

test('refit: a full container in a still box takes nothing more as its pile packs closer, even at its strongest grip, where it heaps', () => {
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  // A wide, short box of small things at the strongest grip: the heaped pile
  // settles slowly, opening room for a small thing every few frames, which a
  // rain that followed that room would fill until the film's end, at the
  // cost of solving the whole pile for every drop.
  const s = solve(atBox(p, { w: 1920, h: 720 }), p.seed, { grain: 0.6, grip: 1.2 }).state;
  const last = s.frames.length - 1;
  const things = refitHeld(s, last);
  const released = Math.max(...s.things.map((th) => th.born));
  assert.ok(released < 0.55 * last, `the full container takes its last thing at frame ${released} of ${last}`);
  // Nor does anything appear in it after its first fill: the room its pile
  // opens as it packs closer stays open.
  const late = s.things.filter((th) => th.grows);
  assert.equal(late.length, 0, `${late.length} things appear after the first fill, the first at frame ${late[0]?.born}, as the pile packs closer`);
  refitLoses(s, things, 'a wide box at the strongest grip');
  refitSettled(things, 1920, 720, 8);
});

test('refit: a still box holds its pile only once nothing in it moves a unit a frame, which comes within two seconds and a half of the last thing landing even for a heap at the strongest grip', () => {
  // Tall boxes of small things at the strongest grip: once every thing has
  // landed the heap goes on slipping for a while, a few things a unit or
  // more a frame, and a thing deep in the largest box's pile pops a few
  // units now and then for two seconds. Solved to the end of the film it
  // would cost more than any other box; held a second after the last
  // landing, as it once was, it froze things still moving three units a
  // frame.
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  for (const box of [{ w: 720, h: 1200 }, { w: 1920, h: 1920 }]) {
    const s = solve(atBox(p, box), p.seed, { grain: 0.6, grip: 1.2 }).state;
    const last = s.frames.length - 1;
    const landed = Math.max(...s.things.map((th) => th.landed).filter(Number.isFinite));
    assert.ok(landed > 60 && landed < last - 70, `the last thing lands at frame ${landed} of ${last} in ${box.w} x ${box.h}`);
    // The last frame the pile moved on, and the furthest any thing moved
    // over that frame: counts and a maximum, never the frames themselves.
    const differs = (f) => { let n = 0; for (let i = 0; i < s.frames[f].length; i++) if (s.frames[f][i] !== s.frames[f - 1][i] && !(Number.isNaN(s.frames[f][i]) && Number.isNaN(s.frames[f - 1][i]))) n++; return n; };
    const furthest = (f) => { let m = 0; for (let k = 0; k < s.things.length; k++) m = Math.max(m, Math.hypot(s.frames[f][3 * k] - s.frames[f - 1][3 * k], s.frames[f][3 * k + 1] - s.frames[f - 1][3 * k + 1]) || 0); return m; };
    let moved = last;
    while (moved > 0 && !differs(moved)) moved--;
    assert.ok(moved > landed && moved <= landed + 76, `the pile moves until frame ${moved}, the last thing having landed at ${landed}, in ${box.w} x ${box.h}`);
    assert.ok(furthest(moved) < 1, `the pile is held at frame ${moved} with a thing still moving ${furthest(moved)} a frame in ${box.w} x ${box.h}`);
  }
});

test('refit: an SVG drawn at another box is that box, and its recipe names it', () => {
  const { atBox } = require('../core/piece.js');
  const out = renderVector(atBox(validate(EXAMPLES.refit), { w: 405, h: 720 }), { t: 1 });
  assert.match(out.svg, /^<svg xmlns="[^"]+" width="405" height="720" viewBox="0 0 405 720"/);
  assert.deepEqual(out.manifest.size, { w: 405, h: 720 });
});

test('refit: its film casts the box\'s soft shadow down and to the right on the frame around a smaller box', () => {
  const p = validate(EXAMPLES.refit);
  const solved = solve(p, p.seed);
  const t = playheads(p)[150];
  const box = clockAt(p, t).box;
  assert.ok(box.w < p.size.w, `frame 150 shows a box ${box.w} wide inside the ${p.size.w}-wide frame`);
  const shadow = [];
  const g = new Proxy({ globalAlpha: 1 }, {
    get: (o, k) => (k in o ? o[k] : k === 'fillRect' ? (...r) => { if (o.globalAlpha < 1) shadow.push(r); } : () => {}),
  });
  drawFrame(g, p, solved, t);
  assert.ok(shadow.length >= 2, `${shadow.length} translucent layers under the box`);
  for (const [x, y, w, h] of shadow) {
    assert.ok(x > box.x && y > box.y && x - box.x < 30 && y - box.y < 30 && w === box.w && h === box.h, `a shadow layer ${w} x ${h} at ${x}, ${y} for a box at ${box.x}, ${box.y}`);
  }
});

/**
 * Every frame of refit along a box timeline, its own unless `keys` names
 * another, at its own params unless `params` sets some: where each thing,
 * named by its fill, is drawn, at what scale (1, or shrinking away as it
 * vanishes or growing in), and the box of the frame with its walls, rim and
 * floor in the frame; `landed` holds the frame each thing came to rest on,
 * and `growing(id, f)` whether thing `id` is growing in at frame f, having
 * appeared after the first fill.
 */
const refitFramesCache = new Map();
function refitFrames(keys, params) {
  const cacheKey = JSON.stringify([keys || null, params || null]);
  if (refitFramesCache.has(cacheKey)) return refitFramesCache.get(cacheKey);
  const p = keys ? atBox(validatedRefit, keys) : validatedRefit;
  assert.ok(p.reframe, 'refit plays a box timeline');
  const solved = solve(p, p.seed, params);
  const radius = new Map();
  const landed = new Map();
  const grown = new Map();
  for (const th of solved.state.things) { th.fill = 'id' + th.i; radius.set(th.fill, th.r); landed.set(th.fill, th.landed); if (th.grows) grown.set(th.fill, th.born); }
  const growing = (id, f) => grown.has(id) && f < grown.get(id) + 5;
  const frames = playheads(p).map((t) => {
    const at = new Map();
    let last = null;
    let scale = 1;
    const g = new Proxy({}, {
      get: (o, k) => (k in o ? o[k] : k === 'translate' ? (x, y) => { last = { x, y }; } : k === 'scale' ? (s) => { scale = s; } : () => {}),
      set: (o, k, v) => {
        if (k === 'fillStyle' && String(v).startsWith('id') && last) { at.set(v, { ...last, scale }); last = null; scale = 1; }
        o[k] = v;
        return true;
      },
    });
    drawFrame(g, p, solved, t);
    const box = clockAt(p, t).box;
    return { t, at, box: { ...box, left: box.x + 40, right: box.x + box.w - 40, rim: box.y + 100, floor: box.y + box.h - 76 } };
  });
  // The things drawn whole in the container at frame f.
  const held = (f) => [...frames[f].at].filter(([, q]) => q.scale === 1 && q.y >= frames[f].box.rim).map(([id]) => id);
  const out = { p, solved, radius, landed, grown, growing, frames, held, frame: (t) => Math.round(t * (frames.length - 1)) };
  refitFramesCache.set(cacheKey, out);
  return out;
}

/**
 * Along a box timeline every thing stays inside the walls of the moment, once
 * landed never stands with its centre over the rim, and travels between
 * frames: it comes in falling from above the frame in the first fill, or
 * after it appears growing whole inside the container, and leaves only by
 * shrinking away where the walls squeezed it over the rim, having landed
 * first and touching what reaches the floor or a wall, never in mid-air;
 * and the rain stops in
 * time to land before the walls close, so nothing is in the air when they
 * move.
 */
function refitTravels(keys, params) {
  const drawn = refitFrames(keys, params);
  const { solved, radius, landed, growing, frames } = drawn;
  const widest = Math.max(...radius.values());
  // Whether thing `id`'s contact reaches the floor or a wall at frame f, as
  // the solve has them: it is under 2 from one, or from a thing that is, and
  // so on, chained through every thing there at that frame, a thing taken
  // that frame included, one taken before not. A wall is touched only where
  // it is drawn, from the floor to 14 over the rim: above that a thing
  // beside the wall line is in the air. Two things flung up together touch
  // each other and nothing else, so neither is grounded.
  const { things, frames: solvedFrames } = solved.state;
  const index = new Map(things.map((th, k) => [th.fill, k]));
  const groundedSets = new Map();
  const grounded = (id, f) => {
    if (!groundedSets.has(f)) {
      const { box } = frames[f];
      const fr = solvedFrames[f];
      const present = things.map((th, k) => k).filter((k) => !Number.isNaN(fr[3 * k + 1]));
      const set = new Set(present.filter((k) => {
        const r = things[k].r;
        const up = Math.max(0, box.rim - 14 - fr[3 * k + 1]);
        return Math.min(box.floor - fr[3 * k + 1] - r, Math.hypot(fr[3 * k] - box.left, up) - r, Math.hypot(box.right - fr[3 * k], up) - r) < 2;
      }));
      const stack = [...set];
      while (stack.length) {
        const k = stack.pop();
        for (const j of present) if (!set.has(j) && Math.hypot(fr[3 * j] - fr[3 * k], fr[3 * j + 1] - fr[3 * k + 1]) - things[k].r - things[j].r < 2) { set.add(j); stack.push(j); }
      }
      groundedSets.set(f, set);
    }
    return groundedSets.get(f).has(index.get(id));
  };
  for (const [f, { t, at, box }] of frames.entries()) {
    for (const [id, { x, y, scale }] of at) {
      // A thing growing in or shrinking away is drawn at its scale, from
      // its contact: its drawn disc is what stays inside the walls.
      const r = radius.get(id) * scale;
      // The walls are lines that move with the box: a thing the pile presses
      // against one sits a hair into it. A thing shrinking away goes from
      // the top of the pile, within two of the widest things of the rim,
      // and is drawn touching its lowest contact, the floor, a wall or a
      // thing's drawn disc, kept inside the walls and the box as they go
      // on moving; it had landed by the frame it went, never falling in
      // through the air, alone, beside another falling thing, beside a wall
      // or bouncing off the pile, unless the bounce flings it up out of the
      // frame, where it goes as it leaves; and it goes touching what reaches
      // the floor or a wall, never in mid-air: a landed thing a squeeze
      // flings up, alone or with others it touches, flies on, whole, until
      // it touches the pile or a wall again.
      if (scale < 1 && !growing(id, f)) {
        assert.ok(y - r < box.rim + 88, `${id} vanishes at y ${y} at t ${t}, deep in the pile, not squeezed out at its top`);
        // Taken inside the box, it stays inside the box as the top comes
        // down; taken above it, flung out, it stays where it was taken.
        // Which it was is where the solve took it, whole.
        const g = things[index.get(id)].gone;
        const inside = solvedFrames[g][3 * index.get(id) + 1] - radius.get(id) >= frames[g].box.y;
        if (inside) assert.ok(y - r >= box.y - 2, `${id} shrinks away at y ${y} at t ${t}, above its box's top at ${box.y}`);
        // It shrinks from its lowest contact, so on every frame it shrinks
        // its drawn disc touches, within 2, the floor, a wall where it is
        // drawn, a drawn thing, whole or itself shrinking, or the box's top
        // that came down on it: it never floats off what held it. One the
        // solve took above the frame shrinks out of sight.
        // What it shrinks from, recorded as `from`, is of what it touched
        // within 2 as it went the one whose contact point is lowest: the
        // floor (-1), a wall where it is drawn, level with its centre or at
        // its lip for one over the lip (-2 left, -3 right), or a thing;
        // another it touched is taken only when that lowest is a thing
        // going on the same frame that shrinks, directly or through others,
        // from it, so that following `from` from thing to thing never leads
        // back to it: two that go together never each shrink from the
        // other, tied to nothing else.
        const k = index.get(id);
        const tied = (o) => {
          for (let c = things[o].from, n = 0; c >= 0 && n < things.length; c = things[c].from, n++) if (c === k) return true;
          return false;
        };
        if (f === g && grounded(id, g)) {
          const fr = solvedFrames[g];
          const [wx, wy, wr] = [fr[3 * k], fr[3 * k + 1], radius.get(id)];
          const lip = Math.max(0, frames[g].box.rim - 14 - wy);
          const contacts = [[-1, frames[g].box.floor - wy - wr, wy + wr], [-2, Math.hypot(wx - frames[g].box.left, lip) - wr, wy + lip], [-3, Math.hypot(frames[g].box.right - wx, lip) - wr, wy + lip]];
          things.forEach((o, j) => {
            const d = Math.hypot(fr[3 * j] - wx, fr[3 * j + 1] - wy);
            if (j !== k && !Number.isNaN(fr[3 * j])) contacts.push([j, d - wr - o.r, wy + wr * (fr[3 * j + 1] - wy) / d]);
          });
          const touching = contacts.filter(([, gap]) => gap < 2);
          const lowest = touching.reduce((m, c) => (c[2] > m[2] ? c : m), [undefined, 0, -Infinity]);
          if (lowest[0] >= 0 && tied(lowest[0])) assert.ok(touching.some(([j]) => j === things[k].from), `${id} goes at t ${t} shrinking from ${things[k].from}, which it does not touch`);
          else assert.equal(things[k].from, lowest[0], `${id} goes at t ${t} shrinking from ${things[k].from}, not from its lowest contact ${lowest[0]}, which does not shrink from it`);
          assert.ok(!(things[k].from >= 0) || !tied(things[k].from), `${id} goes at t ${t} shrinking from ${things[k].from}, which shrinks from it in turn`);
        }
        if (solvedFrames[g][3 * index.get(id) + 1] + radius.get(id) >= 0) {
          const up = Math.max(0, box.rim - 14 - y);
          let touch = Math.min(box.floor - y - r, Math.hypot(x - box.left, up) - r, Math.hypot(box.right - x, up) - r, inside ? y - r - box.y : Infinity);
          // A thing that shrinks from it, directly or through others, is
          // placed by it, so touching one does not hold it.
          for (const [o, q] of at) if (o !== id && !(things[index.get(o)].gone <= f && tied(index.get(o))))touch = Math.min(touch, Math.hypot(q.x - x, q.y - y) - r - radius.get(o) * q.scale);
          assert.ok(touch < 2, `${id} shrinks away ${f - g} frames after it goes at ${x.toFixed(1)}, ${y.toFixed(1)} at t ${t}, ${touch.toFixed(1)} from everything drawn: it floats off what held it`);
        }
        if (f && frames[f - 1].at.get(id)?.scale === 1) {
          assert.ok(landed.get(id) <= f || y + r < 0, `${id} vanishes in mid-air at ${x}, ${y} at t ${t}, never having landed`);
          if (y + r >= 0) assert.ok(grounded(id, f), `${id} vanishes in mid-air at ${x}, ${y} at t ${t}, touching nothing that reaches the floor or a wall`);
        }
      }
      assert.ok(x - r >= box.left - 2 && x + r <= box.right + 2 && y + r <= box.floor + 2, `${id} is outside the walls at t ${t}`);
      if (scale === 1 && landed.get(id) <= f && y < box.rim) assert.ok(!grounded(id, f), `${id} landed at frame ${landed.get(id)} and stands at y ${y}, over the rim at ${box.rim}, at t ${t}, touching what reaches the floor or a wall`);
    }
    if (!f) continue;
    const before = frames[f - 1].at;
    for (const [id, q] of at) {
      const o = before.get(id);
      if (!o && growing(id, f)) { assert.ok(q.y - radius.get(id) >= box.rim - 1e-9 && q.scale < 0.2, `${id} appears at y ${q.y} at scale ${q.scale} at t ${t}, not growing from nothing under the rim`); continue; }
      if (!o) { assert.ok(q.y - radius.get(id) < 80, `${id} appears at y ${q.y} at t ${t}, not from above the frame`); continue; }
      // A fast squeeze pops a thing up by about a widest thing and a half
      // in one frame, never further.
      assert.ok(Math.abs(q.x - o.x) <= 2 * widest && Math.hypot(q.x - o.x, q.y - o.y) <= 3 * widest, `${id} jumps from ${o.x}, ${o.y} to ${q.x}, ${q.y} at t ${t}`);
    }
    for (const [id, o] of before) {
      if (!at.has(id)) assert.ok(o.scale < 1, `${id} is cut out at t ${t} instead of shrinking away`);
    }
  }
  // The rain stops in time for its last drop to land before the walls
  // close, and no more than two seconds and a third before, the margin a
  // fall through the tallest box takes: at every frame on which the box
  // narrows, every thing released has landed.
  const narrowing = frames.map(({ box }, f) => f > 0 && (box.w < frames[f - 1].box.w || box.h < frames[f - 1].box.h));
  for (const [f, narrows] of narrowing.entries()) {
    if (!narrows) continue;
    const released = solved.state.things.filter((th) => th.born < f);
    const air = released.filter((th) => th.landed >= f);
    assert.equal(air.length, 0, `${air.length} of the ${released.length} things released are still in the air at t ${frames[f].t}, as the box narrows: ${air.slice(0, 5).map((th) => `${th.fill} released at frame ${th.born}`).join(', ')}`);
    if (!narrowing[f - 1] && released.length) assert.ok(Math.max(...released.map((th) => th.born)) >= f - 70, `the rain stops at frame ${Math.max(...released.map((th) => th.born))}, long before the box narrows at ${f}`);
  }
  return drawn;
}

test('refit: along its box timeline every thing stays inside the walls, falls in from above and leaves only by vanishing over the rim', () => {
  refitTravels();
});

test('refit: at its strongest grip, where the pile heaps, nothing rests over the rim along its box timeline', () => {
  refitTravels(null, { grip: 1.2 });
});

test('refit: at every corner of its params, the smallest and the biggest things at the loosest and the strongest grip, every thing stays inside the walls, falls in from above and leaves only by vanishing over the rim along its box timeline', () => {
  // The smallest things at no grip rain in densest and roll furthest
  // beside the closing walls, where a thing falling in touches a wall above
  // the rim without standing on anything.
  for (const grain of [0.6, 1.6]) for (const grip of [0, 1.2]) refitTravels(null, { grain, grip });
});

test('refit: a box that widens while the container is still filling loses nothing, keeps taking things and ends as full as a box of that size', () => {
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 405, h: 720 }, { t: 0.1, w: 405, h: 720 }, { t: 0.3, w: 1280, h: 720 }, { t: 1, w: 1280, h: 720 }];
  const { solved, frames } = refitTravels(keys);
  const last = frames.length - 1;
  const held = (f) => [...frames[f].at].filter(([, q]) => q.scale === 1 && q.y >= frames[f].box.rim).length;
  // Its first fill is not over until the box stands still and is full, so
  // it rains on after the box widens and nothing grows in place.
  const { things } = solved.state;
  const grew = things.filter((th) => th.grows).length;
  const stops = Math.round(0.3 * last);
  const rained = things.filter((th) => !th.grows && th.born > stops).length;
  assert.ok(grew === 0 && rained > 100, `widened while filling, ${grew} things grow in place and ${rained} rain in after the box stops`);
  // The box only grew, so nothing is squeezed out, and nothing falls in
  // only to vanish.
  const vanished = new Set();
  for (const { at } of frames) for (const [id, q] of at) if (q.scale < 1) vanished.add(id);
  assert.equal(vanished.size, 0, `${[...vanished].join(', ')} vanish while the box only grows`);
  const start = Math.round(0.1 * last);
  assert.ok(held(Math.round(0.3 * last)) > held(start) && held(last) > held(Math.round(0.3 * last)), `it holds ${held(start)}, ${held(Math.round(0.3 * last))} and ${held(last)} things as the box widens`);
  const plain = solve(atBox(p, { w: 1280, h: 720 })).state;
  const alone = refitHeld(plain, plain.frames.length - 1).length;
  assert.ok(Math.abs(held(last) - alone) <= 0.25 * alone, `widened while filling it holds ${held(last)} things, filled at that size ${alone}`);
});

test('refit: the first fill is over the first time a still box is full, even while its last drops still fall: a box that then widens releases nothing more, and nothing grows until they have landed', () => {
  // A tall narrow box is full within its first second, counting the things
  // still falling into it, and widens while they fall, then stands still
  // and widens again; and a wide box whose rain is cut short by a narrowing
  // fills on once the walls stop, is full with its last drops in the air,
  // and widens while they fall.
  const twice = [{ t: 0, w: 405, h: 1080 }, { t: 0.1, w: 405, h: 1080 }, { t: 0.3, w: 1280, h: 1080 }, { t: 0.6, w: 1280, h: 1080 }, { t: 0.8, w: 1920, h: 1080 }, { t: 1, w: 1920, h: 1080 }];
  const cut = [{ t: 0, w: 1280, h: 720 }, { t: 0.3, w: 1280, h: 720 }, { t: 0.4, w: 600, h: 720 }, { t: 0.46, w: 600, h: 720 }, { t: 0.66, w: 1280, h: 720 }, { t: 1, w: 1280, h: 720 }];
  for (const [keys, params, label] of [[twice, { grain: 1.3 }, 'widened twice'], [cut, undefined, 'cut short, then widened']]) {
    const { solved, frames } = refitTravels(keys, params);
    const { things, frames: at } = solved.state;
    const widens = frames.findIndex(({ box }, f) => f > 0 && (box.w > frames[f - 1].box.w || box.h > frames[f - 1].box.h));
    const rained = things.filter((th) => !th.grows);
    const landed = Math.max(...rained.map((th) => th.landed));
    assert.ok(landed >= widens && landed < Infinity, `${label}: the rain has landed by frame ${landed}, before the box widens at ${widens}: the timeline misses the case`);
    const late = rained.filter((th) => th.born >= widens);
    assert.equal(late.length, 0, `${label}: ${late.length} things are released from frame ${late[0]?.born} on, after the box widens at ${widens}`);
    const grown = things.map((th, k) => ({ th, k })).filter(({ th }) => th.grows);
    const early = grown.filter(({ th }) => th.born <= landed);
    assert.ok(grown.length > 100 && early.length === 0, `${label}: ${early.length} of the ${grown.length} things that grow in come before the rain has landed at frame ${landed}, the first at frame ${early[0]?.th.born}`);
    // Each comes clear of every thing there.
    for (const { th, k } of grown) {
      const f = th.born;
      for (let j = 0; j < things.length; j++) {
        if (j === k || 3 * j >= at[f].length || Number.isNaN(at[f][3 * j])) continue;
        const gap = Math.hypot(at[f][3 * j] - at[f][3 * k], at[f][3 * j + 1] - at[f][3 * k + 1]) - th.r - things[j].r;
        assert.ok(gap > -2, `${label}: thing ${th.i} comes into thing ${things[j].i} by ${(-gap).toFixed(1)} at frame ${f}`);
      }
    }
  }
});

test('refit: a channel barely wider than its biggest things counts its falling train by area, so a tall narrow box widened to the largest, its first fill declared full with every drop still in the air, lands within one small release of the rim', () => {
  // A tall narrow box held still, then widened to the largest box, scales
  // its things for the largest: the column, 325 wide, is barely wider than
  // its biggest things, 261 wide. Each falling thing covers more columns
  // than its own width; counted whole over every one of them, as a wide
  // box counts it, the train declared the column full with 20 drops in the
  // air, which landed a fifth of the column under the rim, 292 units of
  // 1744. Counted by its area, the drops land within the room a release of
  // one of the smallest fourth needs, its height and 16, under the rim.
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 405, h: 1920 }, { t: 0.3, w: 405, h: 1920 }, { t: 0.6, w: 1920, h: 1920 }, { t: 1, w: 1920, h: 1920 }];
  const s = solve(atBox(p, keys), p.seed).state;
  const moves = Math.round(0.3 * (s.frames.length - 1)) + 1;
  const rained = s.things.map((th, k) => ({ th, k })).filter(({ th }) => !th.grows);
  const released = Math.max(...rained.map(({ th }) => th.born));
  const landed = Math.max(...rained.map(({ th }) => th.landed));
  const first = Math.min(...rained.map(({ th }) => th.landed));
  assert.ok(released < first && landed < moves, `the rain is released by frame ${released}, lands from ${first} to ${landed}, and the box moves at ${moves}: the timeline misses the case`);
  const before = s.frames[landed];
  const top = Math.min(...rained.map(({ th, k }) => before[3 * k + 1] - th.r));
  // The box is as tall as the frame, so its rim stands 100 under the top.
  const rim = 100;
  const small = 14 * refitScale({ w: 1920, h: 1920 });
  assert.ok(top - rim < 2 * small + 16, `the column's ${rained.length} drops land with their top ${(top - rim).toFixed(0)} under the rim of 1744, room for one more ${(2 * small + 16).toFixed(0)} high`);
  refitLoses(s, refitHeld(s, s.frames.length - 1), 'the tall narrow box widened to the largest');
});

test('refit: a narrow still box of things that grip hard counts its falling train whole, since they heap up its walls, so nothing lands over the rim', () => {
  // Counted by area at the strongest grip, each of these fills landed one
  // to three of its last drops over the rim.
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  for (const [w, h, grain] of [[480, 1920, 1.6], [520, 1920, 1.6], [320, 1200, 1.3], [240, 1920, 1.3]]) {
    const s = solve(atBox(p, { w, h }), p.seed, { grain, grip: 1.2 }).state;
    refitLoses(s, refitHeld(s, s.frames.length - 1), `${w} x ${h} at grain ${grain} and grip 1.2`);
  }
});

test('refit: the container fills once; a narrower box only rearranges the pile and loses what is squeezed out, a wider one relaxes it and takes more', () => {
  const { p, frames, held, growing, frame } = refitFrames();
  const [, wide, narrow, hold] = p.reframe.map((k) => frame(k.t));
  const last = frames.length - 1;
  const ids = (f) => new Set(held(f));
  // The opening fill: nothing vanishes before the box first moves.
  for (let f = 0; f <= wide; f++) for (const [id, q] of frames[f].at) assert.equal(q.scale, 1, `${id} vanishes at t ${frames[f].t}, before the box moves`);
  // Narrowing: what the portrait box holds was in the wide pile, nothing
  // fell in meanwhile, over half of the wide pile was squeezed out, and the
  // pile was never emptied on the way.
  const atWide = ids(wide);
  const atNarrow = ids(narrow);
  assert.ok(atWide.size > 2 * atNarrow.size, `the wide box holds ${atWide.size} and the portrait box ${atNarrow.size}`);
  let gone = 0;
  for (let f = wide + 1; f <= narrow; f++) {
    gone += [...frames[f].at].filter(([id, q]) => q.scale < 1 && frames[f - 1].at.get(id)?.scale === 1).length;
    assert.ok(ids(f).size >= 0.85 * atNarrow.size, `the container drops to ${ids(f).size} things at t ${frames[f].t}, emptied rather than rearranged`);
  }
  assert.ok(gone > 0.45 * atWide.size, `only ${gone} of the wide box's ${atWide.size} things were squeezed out`);
  const kept = [...atNarrow].filter((id) => atWide.has(id)).length;
  assert.ok(kept > 0.8 * atNarrow.size, `the portrait pile keeps only ${kept} of the wide pile's things`);
  // Widening: nothing leaves, and new things grow in until the end.
  const atHold = ids(hold);
  const atEnd = ids(last);
  for (let f = hold + 1; f <= last; f++) for (const [id, q] of frames[f].at) if (!growing(id, f)) assert.equal(q.scale, 1, `${id} vanishes at t ${frames[f].t} while the box widens`);
  const fresh = [...atEnd].filter((id) => !atHold.has(id)).length;
  assert.ok(fresh > 20 && atEnd.size > atHold.size, `${fresh} things arrived as the box widened, ${atHold.size} to ${atEnd.size}`);
  for (let f = last - 29; f <= last; f++) {
    const moved = [...frames[f].at].some(([id, q]) => { const o = frames[f - 1].at.get(id); return o && Math.abs(q.y - o.y) > 1; });
    assert.ok(moved, `nothing moves at t ${frames[f].t}: the film goes still before its end`);
  }
});

// The growth timelines. Its own film widens from portrait to square after
// the fill, at its own grain and at a coarser one; a portrait box that fills
// and then widens to the default box opens far more room; a square box that
// grows both wider and taller, fast, opens floor while the floor descends,
// so things are born on a floor that moves; a tall narrow box that widens to
// the largest box slumps its column into a heap that keeps flowing to the
// end of the film, so things grow on a pile that moves; and a box that
// widens, narrows and then holds still squeezes the heap its widening
// filled, and fills what the squeeze leaves open.
const REFIT_GROWTH = {
  own: [null, undefined, 'its own film'],
  coarse: [null, { grain: 1.3 }, 'its own film at grain 1.3'],
  widen: [[{ t: 0, w: 405, h: 720 }, { t: 0.3, w: 405, h: 720 }, { t: 0.5, w: 1280, h: 720 }, { t: 1, w: 1280, h: 720 }], undefined, 'portrait to wide'],
  taller: [[{ t: 0, w: 720, h: 720 }, { t: 0.35, w: 720, h: 720 }, { t: 0.47, w: 1920, h: 1080 }, { t: 1, w: 1920, h: 1080 }], undefined, 'square to wide and taller'],
  tall: [[{ t: 0, w: 405, h: 1920 }, { t: 0.3, w: 405, h: 1920 }, { t: 0.6, w: 1920, h: 1920 }, { t: 1, w: 1920, h: 1920 }], undefined, 'tall narrow to largest'],
  squeeze: [[{ t: 0, w: 405, h: 720 }, { t: 0.3, w: 405, h: 720 }, { t: 0.45, w: 1280, h: 720 }, { t: 0.55, w: 720, h: 720 }, { t: 1, w: 720, h: 720 }], undefined, 'widened, narrowed and held'],
};

// How many things refit holds at the end of a still box w by h, filled at
// that size from the start, and their area, solved once per box and params
// for every growth test that ends there.
const refitAlone = new Map();
function refitHeldAlone(w, h, params) {
  const key = JSON.stringify([w, h, params]);
  if (!refitAlone.has(key)) {
    const { atBox } = require('../core/piece.js');
    const p = validate(EXAMPLES.refit);
    const plain = solve(atBox(p, { w, h }), p.seed, params).state;
    const held = refitHeld(plain, plain.frames.length - 1);
    refitAlone.set(key, { count: held.length, area: held.reduce((sum, th) => sum + Math.PI * th.r ** 2, 0) });
  }
  return refitAlone.get(key);
}

/**
 * After the first fill nothing falls in again along growth timeline `name`:
 * a box that widens fills its new room with the next things, each appearing
 * where it rests, clear of the rest, and growing from nothing there.
 */
function refitGrowth(name) {
  const p = validate(EXAMPLES.refit);
  const [keys, params, label] = REFIT_GROWTH[name];
  {
    const { solved, frames, growing, radius } = refitTravels(keys, params);
    const { things, frames: at } = solved.state;
    // The first fill is over before the box first moves.
    const moves = frames.findIndex(({ box }, f) => f > 0 && (box.w !== frames[f - 1].box.w || box.h !== frames[f - 1].box.h));
    assert.ok(Math.max(...things.filter((th) => th.born < moves).map((th) => th.born)) < moves - 10, `${label}: the first fill is still raining when the box moves at frame ${moves}`);
    const late = things.map((th, k) => ({ th, k })).filter(({ th }) => th.born > moves);
    assert.ok(late.length > (keys ? 80 : 40), `${label}: ${late.length} things come after the first fill`);
    const drops = [];
    let onMovingFloor = 0;
    for (const { th, k } of late) {
      const { box } = frames[th.born];
      assert.ok(at[th.born][3 * k + 1] - th.r >= box.rim - 1, `${label}: thing ${th.i} comes at y ${at[th.born][3 * k + 1].toFixed(1)} at frame ${th.born}, not whole under the rim at ${box.rim}`);
      // Over the five frames it grows, how far it sinks below the things
      // under it as it comes, whichever of them sinks most, or below the
      // floor it comes on, which descends while the box grows taller: it
      // moves with the pile it rests on, as the pile slumps, and does not
      // roll off it. A thing against a wall is held by the holder it
      // records there whether that holder's centre is below its own or
      // above: `spot` puts a wall-held thing's centre above its holder's,
      // so the holder counts here only when the birth frame's sim step
      // lifts it, which none of these timelines does; the clause guards
      // the measure, and changes no drop on them.
      const x0 = at[th.born][3 * k];
      const y0 = at[th.born][3 * k + 1];
      const end = Math.min(th.born + 5, frames.length - 1);
      const floor0 = frames[th.born].box.floor;
      const onFloor = Math.abs(y0 + th.r - floor0) < 2;
      const onWall = x0 - th.r - box.left < 2 || box.right - x0 - th.r < 2;
      if (onFloor && floor0 !== frames[th.born - 1].box.floor) onMovingFloor++;
      let under = onFloor ? frames[end].box.floor - floor0 : -Infinity;
      for (let j = 0; j < things.length; j++) {
        if (j === k || 3 * j >= at[th.born].length || Number.isNaN(at[th.born][3 * j]) || Number.isNaN(at[end][3 * j]) || (at[th.born][3 * j + 1] <= y0 && !(onWall && th.on?.includes(j)))) continue;
        if (Math.hypot(at[th.born][3 * j] - at[th.born][3 * k], at[th.born][3 * j + 1] - y0) - th.r - things[j].r < 2) under = Math.max(under, at[end][3 * j + 1] - at[th.born][3 * j + 1]);
      }
      const drop = at[end][3 * k + 1] - y0 - (under === -Infinity ? 0 : under);
      // A slumping pile is chaotic, so a thing that appears on it may
      // settle too, but never as far as a fall.
      assert.ok(drop < 20, `${label}: thing ${th.i}, come at frame ${th.born}, sinks ${drop.toFixed(1)} below what it rests on while it grows`);
      drops.push(drop);
      // It comes clear of every other thing there, and, while it grows,
      // touches the floor, a wall or a thing on every frame.
      for (let f = th.born; f < Math.min(th.born + 6, frames.length); f++) {
        const x = at[f][3 * k];
        const y = at[f][3 * k + 1];
        const b = frames[f].box;
        let touch = Math.min(b.floor - y - th.r, x - th.r - b.left, b.right - x - th.r);
        for (let j = 0; j < things.length; j++) {
          if (j === k || 3 * j >= at[f].length || Number.isNaN(at[f][3 * j])) continue;
          const gap = Math.hypot(at[f][3 * j] - x, at[f][3 * j + 1] - y) - th.r - things[j].r;
          if (f === th.born) assert.ok(gap > -2, `${label}: thing ${th.i} comes into thing ${things[j].i} by ${(-gap).toFixed(1)} at frame ${f}`);
          touch = Math.min(touch, gap);
        }
        assert.ok(touch < 2, `${label}: thing ${th.i}, come at frame ${th.born}, stands ${touch.toFixed(1)} from everything at frame ${f}, in the air`);
      }
      // It grows from nothing to its size over five frames. It records
      // what holds it, things that were there before it, none for a floor
      // place, whose neighbour only stands beside it. One on the floor
      // grows up from its lowest point, so it stands on the floor at every
      // size. One held by things grows from its contact with the last-born
      // of them not shrinking away, whole or itself still growing, measured
      // here on its own as the drawn gap between the two drawn discs: in
      // every frame it grows, it stands as far from that holder as its
      // whole disc stands from it whole, within a unit. No timeline stops
      // that growth short, and a stop would fail here. It is never nearer
      // any holder than whole, never into anything drawn, and never
      // through the floor. So
      // it neither hangs over a holder drawn small, nor over the gap of a
      // cradle, nor sinks into what holds it.
      assert.ok(Array.isArray(th.on) && th.on.every((j) => j < k && things[j].born < th.born), `${label}: thing ${th.i} records ${th.on ? th.on.map((j) => things[j].i).join(', ') : 'nothing'} as what holds it`);
      assert.ok(onFloor || th.on.length, `${label}: thing ${th.i} comes at frame ${th.born} on nothing, off the floor`);
      const drawn = frames.slice(th.born, th.born + 6).map((q) => q.at.get('id' + th.i));
      drawn.forEach((q, n) => {
        const f = th.born + n;
        assert.ok(Math.abs(q.scale - Math.min(1, (n + 1) / 6)) < 1e-9, `${label}: thing ${th.i} is drawn at scale ${q.scale} ${n} frames after it comes`);
        const me = { x: q.x, y: q.y, r: th.r * q.scale };
        const plain = { x: at[f][3 * k], y: at[f][3 * k + 1] + th.r * (1 - q.scale) };
        if (!th.on.length) assert.ok(Math.abs(me.x - plain.x) < 1e-6 && Math.abs(me.y - plain.y) < 1e-6, `${label}: thing ${th.i}, on the floor, is drawn ${n} frames after it comes at ${me.x.toFixed(1)}, ${me.y.toFixed(1)}, not up from its lowest point at ${plain.x.toFixed(1)}, ${plain.y.toFixed(1)}`);
        const gapTo = (id, o) => Math.hypot(o.x - me.x, o.y - me.y) - me.r - radius.get(id) * o.scale;
        const holders = th.on.map((j) => {
          const id = 'id' + things[j].i;
          const o = frames[f].at.get(id);
          const whole = Math.hypot(at[f][3 * j] - at[f][3 * k], at[f][3 * j + 1] - at[f][3 * k + 1]) - th.r - things[j].r;
          return { i: things[j].i, gap: gapTo(id, o), over: gapTo(id, o) - whole, grows: growing(id, f), gone: things[j].gone <= f };
        });
        for (const h of holders) assert.ok(h.over > -1e-6, `${label}: thing ${th.i} is drawn ${n} frames after it comes ${(-h.over).toFixed(1)} nearer thing ${h.i} than it stands from it whole`);
        assert.ok(me.y + me.r <= frames[f].box.floor + 1e-6, `${label}: thing ${th.i} is drawn ${n} frames after it comes ${(me.y + me.r - frames[f].box.floor).toFixed(1)} through the floor`);
        let touch = frames[f].box.floor - me.y - me.r;
        for (const [id, o] of frames[f].at) {
          if (id === 'id' + th.i) continue;
          const gap = gapTo(id, o);
          assert.ok(gap > -1, `${label}: thing ${th.i} is drawn ${n} frames after it comes ${(-gap).toFixed(1)} into ${id}`);
          touch = Math.min(touch, gap);
        }
        if (q.scale >= 1 || !th.on.length) return;
        // It grows from its contact with the last-born of its holders not
        // shrinking away, whichever other holder it touches; with none left,
        // it grows alone and touches something drawn.
        const last = holders.filter((h) => !h.gone).at(-1);
        const rests = last ? Math.abs(last.over) < 1 : touch < 1;
        assert.ok(rests, `${label}: thing ${th.i} is drawn ${n} frames after it comes ${holders.map((h) => `${h.gap.toFixed(1)} from thing ${h.i}${h.grows ? ' (growing)' : ''}${h.gone ? ' (gone)' : ''}, ${h.over.toFixed(1)} farther than whole`).join(', ')}, ${touch.toFixed(1)} from everything drawn: not grown from its last-born holder`);
      });
    }
    // The box that grows taller has things born on the floor while it
    // descends: each starts with the floor's motion, so it stands on the
    // floor at every size, as the touch check above saw.
    if (name === 'taller') assert.ok(onMovingFloor >= 5, `${label}: only ${onMovingFloor} things are born on the floor while it descends: the timeline misses the case`);
    // Nine in ten stay within 2 units of what they rest on.
    const settled = drops.filter((d) => d < 2).length;
    assert.ok(settled >= 0.9 * drops.length, `${label}: only ${settled} of the ${drops.length} things that come after the first fill stay within 2 units of what they rest on`);
    // Its own film lands: the box widens into the square by 0.9 of the
    // film and holds it still over the last tenth, so the opened room fills
    // before the end. A film that widens until its last frame fails here.
    const last = frames.length - 1;
    if (!keys) {
      const end = frames[last].box;
      const from = Math.ceil(0.9 * last);
      const moved = frames.findIndex(({ box }, f) => f >= from && (box.w !== end.w || box.h !== end.h));
      assert.ok(moved < 0, `${label}: the box is ${frames[Math.max(moved, 0)].box.w}x${frames[Math.max(moved, 0)].box.h} at frame ${moved} of ${last}, not yet the ${end.w}x${end.h} it ends at: it does not hold still over the last tenth of the film`);
    }
    // The room fills, measured by the area of the whole things it holds,
    // since a count rewards a heap of small things: the widened box ends
    // holding at least nine tenths of the area one filled at its size holds,
    // on its own film (0.96 at grain 1, 1.09 at grain 1.3) as on the
    // timelines that stand still at the end (0.96 to 1.04); its own film
    // when it widened until its last frame ended with 0.86 at grain 1 and
    // 0.85 at grain 1.3. The tall column, which slumps into a heap that
    // keeps flowing, ended with 0.6 of it when a thing no place took was
    // passed over for good: its heap of small things stood half as high as
    // a fill at that size.
    const held = [...frames[last].at].filter(([, q]) => q.scale === 1 && q.y >= frames[last].box.rim);
    const area = held.reduce((sum, [id]) => sum + Math.PI * radius.get(id) ** 2, 0);
    const { w, h } = (keys || p.reframe).at(-1);
    const alone = refitHeldAlone(w, h, params);
    const bar = 0.9;
    assert.ok(area >= bar * alone.area, `${label}: it ends holding ${held.length} whole things over ${(area / alone.area).toFixed(2)} of the area of the ${alone.count} a box filled at that size holds, under ${bar}`);
  }
}

for (const name of Object.keys(REFIT_GROWTH)) {
  test(`refit: after the first fill nothing falls in again: a box that widens fills its new room with the next things, each appearing where it rests, clear of the rest, and growing from nothing there, ${REFIT_GROWTH[name][2]}`, () => refitGrowth(name));
}

test('refit: a thing shrinking off a thing still growing on a holder follows where that thing is drawn as it slides along its holder, so it never floats off it, and does not hold back the slide', () => {
  // No box timeline probed reaches this: the build passes over a place in
  // the path of a thing coming down on it. So the state is built by hand,
  // as the solve records it, and drawn as `draw` draws it: a holder on the
  // floor, a thing growing on it from frame 10, its whole disc touching
  // the holder at 40 degrees from upright, and a third thing resting on
  // the growing one, from above or from its side, that goes over the rim
  // at frame 11 shrinking from it, with a fourth on top of that one, going
  // with it and shrinking from it. The growing thing slides from where it
  // would grow alone, straight down from its whole place, to where its
  // drawn disc touches the holder, over the four frames it grows on after
  // that; each shrinking thing stays as far from the drawn disc it went
  // from as when it went, half a unit, on every one of them, the fourth
  // too, which shrinks from the growing thing only through the third.
  const r = { hold: 30, grow: 30, top: 20, cap: 12 };
  const tilt = (40 * Math.PI) / 180;
  const hold = { x: 600, y: 644 - r.hold };
  const grow = { x: hold.x + 60.5 * Math.sin(tilt), y: hold.y - 60.5 * Math.cos(tilt) };
  for (const side of [0, 60]) {
    const a = (side * Math.PI) / 180;
    const top = { x: grow.x + 50.5 * Math.sin(a), y: grow.y - 50.5 * Math.cos(a) };
    const cap = { x: top.x + 32.5 * Math.sin(a), y: top.y - 32.5 * Math.cos(a) };
    const frames = [];
    for (let f = 0; f < 20; f++) {
      const at = new Float64Array(12).fill(NaN);
      at.set([hold.x, hold.y, 0], 0);
      if (f >= 10) at.set([grow.x, grow.y, 0], 3);
      if (f <= 11) at.set([top.x, top.y, 0, cap.x, cap.y, 0], 6);
      frames.push(at);
    }
    const base = { kind: 0, spin: 0, landed: 0, slow: 0, near: true, born: 0, gone: Infinity };
    const s = {
      box: { w: 1280, h: 720 }, seed: 5, params: {}, frames,
      things: [
        { ...base, i: 0, r: r.hold, fill: 'id0' },
        { ...base, i: 1, r: r.grow, fill: 'id1', born: 10, landed: 10, grows: true, on: [0] },
        { ...base, i: 2, r: r.top, fill: 'id2', gone: 11, from: 1 },
        { ...base, i: 3, r: r.cap, fill: 'id3', gone: 11, from: 2 },
      ],
    };
    for (let f = 11; f < 15; f++) {
      const at = new Map();
      let last = null;
      let scale = 1;
      const g = new Proxy({}, {
        get: (o, k) => (k in o ? o[k] : k === 'translate' ? (x, y) => { last = { x, y }; } : k === 'scale' ? (q) => { scale = q; } : () => {}),
        set: (o, k, v) => {
          if (k === 'fillStyle' && String(v).startsWith('id') && last) { at.set(v, { ...last, scale }); last = null; scale = 1; }
          o[k] = v;
          return true;
        },
      });
      EXAMPLES.refit.draw(g, s, f / 30, { frame: f });
      const gap = (p, rp, q, rq) => Math.hypot(p.x - q.x, p.y - q.y) - rp * p.scale - rq * q.scale;
      const [h, m, t, c] = ['id0', 'id1', 'id2', 'id3'].map((id) => at.get(id));
      assert.ok(m.scale < 1 && t.scale < 1 && c.scale < 1, `at frame ${f} the middle thing is drawn at scale ${m.scale}, the top ones at ${t.scale} and ${c.scale}: the case is missed`);
      assert.ok(Math.abs(gap(m, r.grow, h, r.hold) - 0.5) < 1e-6, `the thing growing at frame ${f} is drawn ${gap(m, r.grow, h, r.hold).toFixed(2)} from its holder, not as far as whole: its slide was held back`);
      assert.ok(Math.abs(gap(t, r.top, m, r.grow) - 0.5) < 1e-6, `the thing shrinking off it from ${side} degrees at frame ${f} is drawn ${gap(t, r.top, m, r.grow).toFixed(2)} from its drawn disc, not as far as when it went: it floats off it`);
      assert.ok(Math.abs(gap(c, r.cap, t, r.top) - 0.5) < 1e-6, `the thing shrinking off that one from ${side} degrees at frame ${f} is drawn ${gap(c, r.cap, t, r.top).toFixed(2)} from its drawn disc, not as far as when it went: it does not go with it`);
    }
  }
});

test('refit: growth waits for a coming narrowing, as the rain does, so nothing born just before one is squeezed out while it grows and pops', () => {
  // A square box widens to the largest width after its fill, holds for a
  // frame and closes again in a fiftieth of the film, too fast for the
  // travel checks: a thing born in the last five frames of the widening
  // would be squeezed out while it grows, and the shrink that follows
  // starts from its full size, so it would pop. Growth stops five frames
  // before the walls move, and goes on once they stop.
  const { atBox, clockAt } = require('../core/piece.js');
  const { playheads } = require('../core/render.js');
  const p0 = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 720, h: 720 }, { t: 0.3, w: 720, h: 720 }, { t: 0.5, w: 1920, h: 720 }, { t: 0.504, w: 1920, h: 720 }, { t: 0.524, w: 720, h: 720 }, { t: 1, w: 720, h: 720 }];
  const p = atBox(p0, keys);
  const { things } = solve(p, p0.seed).state;
  const boxes = playheads(p).map((t) => clockAt(p, t).box);
  const narrows = boxes.findIndex((b, f) => f > 0 && b.w < boxes[f - 1].w);
  const grown = things.filter((th) => th.grows);
  assert.ok(grown.length > 100 && grown.some((th) => th.born >= narrows - 20 && th.born < narrows) && grown.some((th) => th.born > narrows), `${grown.length} things grow in, the box narrowing from frame ${narrows}: the timeline misses the case`);
  for (const th of grown) {
    assert.ok(th.born + 5 < narrows || th.born > narrows, `thing ${th.i} is born at frame ${th.born}, within five frames of the narrowing at ${narrows}`);
    assert.ok(th.gone >= th.born + 5, `thing ${th.i}, born at frame ${th.born}, is squeezed out at frame ${th.gone}, before it is whole`);
  }
});

test('refit: a squeezed thing climbs over its neighbours to the nearest place that holds it, and a widened pile relaxes towards the walls that moved, keeping its order', () => {
  const { p, frames, held, frame } = refitFrames();
  const [, wide, narrow, hold] = p.reframe.map((k) => frame(k.t));
  const last = frames.length - 1;
  // The things held at both frames, each with where it stood at each.
  const kept = (a, b) => held(b).filter((id) => frames[a].at.has(id)).map((id) => ({ id, from: frames[a].at.get(id), to: frames[b].at.get(id) }));
  // How many pairs changed left-to-right order between the two frames.
  const shuffled = (list) => {
    let out = 0;
    for (const [m, a] of list.entries()) for (const b of list.slice(m + 1)) if (Math.sign(a.from.x - b.from.x) * Math.sign(a.to.x - b.to.x) < 0) out++;
    return out / (list.length * (list.length - 1) / 2);
  };
  // Narrowing: what stays climbs, and climbs to the nearest place, so the
  // pile keeps most of its order.
  const squeezed = kept(wide, narrow);
  const rose = squeezed.filter((q) => q.to.y < q.from.y - 1).length;
  assert.ok(squeezed.length > 40 && rose > 0.7 * squeezed.length, `${rose} of the ${squeezed.length} things kept through the squeeze climbed`);
  assert.ok(shuffled(squeezed) < 0.3, `the squeeze shuffles ${(100 * shuffled(squeezed)).toFixed(0)}% of its pairs`);
  // Widening: nothing climbs, the pile spreads towards both walls, which
  // both move, and keeps its order. A thing a moving wall carries rises a
  // unit or two as the pile beside it spreads, never a quarter of the
  // smallest thing.
  const relaxed = kept(hold, last);
  const climbed = relaxed.filter((q) => q.to.y < q.from.y - 3).length;
  assert.ok(relaxed.length > 40 && climbed < 0.05 * relaxed.length, `${climbed} of the ${relaxed.length} things kept through the widening climbed`);
  const xs = relaxed.map((q) => q.from.x).sort((a, b) => a - b);
  const left = relaxed.filter((q) => q.from.x < xs[Math.floor(xs.length / 3)]);
  const right = relaxed.filter((q) => q.from.x > xs[Math.floor(2 * xs.length / 3)]);
  const moved = (list, dir) => list.filter((q) => (q.to.x - q.from.x) * dir > 1).length;
  assert.ok(moved(left, -1) > 0.6 * left.length && moved(right, 1) > 0.6 * right.length, `${moved(left, -1)} of ${left.length} things on the left relax left and ${moved(right, 1)} of ${right.length} on the right relax right`);
  assert.ok(shuffled(relaxed) < 0.2, `the widening shuffles ${(100 * shuffled(relaxed)).toFixed(0)}% of its pairs`);
});

test('refit: a box that narrows fast midway through the rain stops the rain in time to land, and squeezes out only things that had landed', () => {
  // The walls close from wide to portrait in a twentieth of the film, with
  // the container half full: the rain stops while its last drop can still
  // land, the pile they heave up to the rim is all landed things, and what
  // they squeeze out had landed.
  const keys = [{ t: 0, w: 1280, h: 720 }, { t: 0.3, w: 1280, h: 720 }, { t: 0.37, w: 405, h: 720 }, { t: 1, w: 405, h: 720 }];
  const { frames } = refitTravels(keys);
  const vanished = new Set();
  for (const { at } of frames) for (const [id, q] of at) if (q.scale < 1) vanished.add(id);
  assert.ok(vanished.size > 10, `${vanished.size} things vanish in the squeeze`);
});

test('refit: a box that narrows while the container is still filling fills once, as full as a box of that size', () => {
  const { atBox } = require('../core/piece.js');
  const p = validate(EXAMPLES.refit);
  const keys = [{ t: 0, w: 1280, h: 720 }, { t: 0.1, w: 1280, h: 720 }, { t: 0.3, w: 405, h: 720 }, { t: 1, w: 405, h: 720 }];
  const { frames } = refitTravels(keys);
  const last = frames.length - 1;
  const held = [...frames[last].at].filter(([, q]) => q.scale === 1 && q.y >= frames[last].box.rim).length;
  const plain = solve(atBox(p, { w: 405, h: 720 })).state;
  const alone = refitHeld(plain, plain.frames.length - 1).length;
  assert.ok(Math.abs(held - alone) <= 0.25 * alone, `narrowed while filling it holds ${held} things, filled at that size ${alone}`);
  // The rain waits for the walls to stop, since nothing released before
  // could land in time, then fills the narrow box within a second and a
  // half, and takes nothing more after.
  for (let f = Math.round(0.5 * last); f < last; f++) assert.equal(frames[f].at.size, frames[f + 1].at.size, `a thing comes or goes at t ${frames[f].t}, after the box has settled`);
});
});
