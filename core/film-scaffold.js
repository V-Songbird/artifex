'use strict';

const { rng } = require('./rand.js');
const { span, ease, shots, keys } = require('./time.js');
const { layer } = require('./layer.js');
const {
  sumInto, voice, ambience, room, reverb, pluck, struck, subtractive,
  formant, bowed, reed, modes, impact, drum, shaker, friction, bubble,
  wind, texture, chip, foley, duck,
} = require('./sound.js');
const { recipe, play: playInstrument } = require('./instruments.js');

// How a refusal prints the value it was given, without throwing on any value.
const shown = (value) => {
  if (typeof value === 'function') return 'a function';
  if (typeof value === 'number') return String(value);
  // A NaN or Infinity nested in a list or object is printed as written, not as null.
  const mark = (_key, one) => (typeof one === 'number' && !Number.isFinite(one) ? `\0${one}` : one);
  try { return JSON.stringify(value, mark)?.replace(/"\\u0000(NaN|-?Infinity)"/g, '$1') ?? String(value); } catch { return typeof value === 'bigint' ? `${value}n` : 'an object that cannot be printed'; }
};

function shotDuration(SHOTS) {
  // Refused by its name before the first read below.
  if (!Array.isArray(SHOTS)) throw new Error(`the SHOTS table is not a list of rows, got ${shown(SHOTS)}: write it as a list, such as [['first', 4]]`);
  if (SHOTS.length === 0) throw new Error(`the SHOTS table has no rows: add at least one shot, such as ['first', 4]`);
  const shotIndex = new Map();
  // An indexed walk, so a hole in a sparse list is refused as a row that is not a pair.
  for (let i = 0; i < SHOTS.length; i++) {
    const row = SHOTS[i];
    if (!Array.isArray(row) || row.length !== 2) throw new Error(`shot ${i} is not a [name, seconds] pair, got ${shown(row)}: write each row as a pair, such as ['first', 4]`);
    if (typeof row[0] !== 'string' || row[0].trim() === '') throw new Error(`shot ${i} has a name that is not a non-blank string, got ${shown(row[0])}: name it with text, such as 'first'`);
    if (shotIndex.has(row[0])) throw new Error(`shot ${i} repeats the name ${shown(row[0])} of shot ${shotIndex.get(row[0])}: give each shot its own name`);
    shotIndex.set(row[0], i);
    if (!(Number.isFinite(row[1]) && row[1] > 0)) throw new Error(`shot ${i} has seconds that are not a positive finite number, got ${shown(row[1])}: give its length in seconds, such as 4`);
  }
  const total = SHOTS.reduce((sum, [, seconds]) => sum + seconds, 0);
  if (!Number.isFinite(total)) throw new Error('The total duration of SHOTS must be finite');
  return total;
}

function filmScaffold({
  W = 1280, H = 720, HZ = 24, SHOTS, DUR: suppliedDuration, TEMPO = {}, HORIZON = null,
  ELEMENTS = [], BEATS = [], LEFT_OPEN = null, LINT = false, FOCUS = [], BLOCKING = [], CAMERA = [],
  SOUNDS = [], CUSTOM_SOUNDS = {}, CONTACTS = [], ROOM = { size: 1.6 }, SEND = 0.25,
  DUCK = { depth: 6, threshold: 0.05, attack: 0.03, release: 0.35 }, ROOMS = {}, PAINT = {}, GROUND,
} = {}) {
  const DUR = shotDuration(SHOTS);
  if (suppliedDuration !== undefined && (!Number.isFinite(suppliedDuration) || suppliedDuration <= 0 ||
    Math.abs(suppliedDuration - DUR) > Number.EPSILON * DUR * SHOTS.length)) {
    throw new Error('DUR must match the total duration of SHOTS');
  }
  if (GROUND !== undefined && (typeof GROUND !== 'function' || GROUND.length > 2)) throw new Error('GROUND must be a function of surface and state');
  const ground = GROUND ?? ((g) => {
    g.fillStyle = '#808080';
    g.fillRect(0, 0, W, H);
  });
  for (const [name, table] of Object.entries({ TEMPO, CUSTOM_SOUNDS, ROOMS, PAINT })) {
    if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error(name + ' must be an object');
  }
  if (!Number.isFinite(SEND) || SEND < 0 || SEND > 1) throw new Error('SEND must be between 0 and 1');
  // THE VIEW on frame `f`: between the camera keys either side of it, rest to rest.
  // Zoom and dolly move by ratio. Where the subject's plane, depth 1, changes scale,
  // x and y move by the share made so far of the change in 1 / scale, so the design point that
  // sits at one screen place on both keys holds still there and each key's point
  // moves in a straight line on screen. With no change of scale they move evenly,
  // as they do through a dolly-zoom whose zoom * dolly holds only up to rounding.
  const viewAt = (keys, f) => {
    const next = keys.findIndex((k) => k.frame > f);
    const a = keys[next < 0 ? keys.length - 1 : Math.max(0, next - 1)] || { x: W / 2, y: H / 2, zoom: 1, dolly: 1, frame: 0 };
    const b = next < 0 ? a : keys[next];
    const u = ease.inOut(span(a.frame, b.frame, f));
    const L = Math.log(b.zoom / a.zoom) + Math.log(b.dolly / a.dolly);
    const p = Math.abs(L) < 1e-9 ? u : Math.expm1(-u * L) / Math.expm1(-L);
    return { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p, dolly: a.dolly * (b.dolly / a.dolly) ** u, zoom: a.zoom * (b.zoom / a.zoom) ** u };
  };
  // Where `view` shows the design point [x, y] of a thing at `depth`, as draw paints it.
  const onScreen = (view, [x, y], depth = 1) => {
    const k = view.zoom * view.dolly ** depth;
    return [W / 2 + k * (x - W / 2 - (view.x - W / 2) * depth), H / 2 + k * (y - H / 2 - (view.y - H / 2) * depth)];
  };
  // A shot name as a refusal prints it: a string as written, any other value through shown().
  const called = (name) => typeof name === 'string' ? name : shown(name);
  // A sound's or contact's cause as a message prints it: an off-screen row may have none.
  const causeOf = (cause) => (cause == null ? 'no cause' : called(cause));
  // Refuses the `key` of the row `what` when `value` is given and is not a finite
  // number of seconds. One rule for every timed value: null or undefined is a
  // missing value, which keeps its table's own handling.
  const secondsOf = (what, key, value, fix) => {
    if (value != null && !Number.isFinite(value)) throw new Error(`${what} has ${/^[aeiou]/.test(key) ? 'an' : 'a'} ${key} that is not a finite number of seconds, got ${shown(value)}: ${fix}`);
  };
  // Refuses the row `what` of a timed table that has no `at`, or whose `at` is not
  // a finite number of seconds, before THE TEMPO retimes it.
  const atOf = (what, row) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${what} is not an object, got ${shown(row)}: give each row an object such as { at: 1.5 }`);
    secondsOf(what, 'at', row.at, 'give the second it comes at, such as 1.5');
    if (row.at == null) throw new Error(`${what} has no at: give the second it comes at, such as 1.5`);
  };
  // Refuses `list`, named by `what`, when it is given and is not a list of `items`.
  const listOf = (list, what, items, fix) => {
    if (list !== undefined && !Array.isArray(list)) throw new Error(`${what} is not a list of ${items}, got ${shown(list)}: ${fix}`);
  };
  for (const [name, factor] of Object.entries(TEMPO)) {
    if (!SHOTS.some(([shot]) => shot === name)) throw new Error(`the TEMPO names a shot the film does not have, got ${shown(name)}: name one of ${SHOTS.map(([shot]) => shot).join(', ')}`);
    if (!(Number.isFinite(factor) && factor > 0)) throw new Error(`the TEMPO for ${name} is not a positive finite number, got ${typeof factor === 'number' ? factor : shown(factor)}: give a factor such as 0.75 or 1.3`);
  }
  // Each shot's start in the tables (`from`) and on the retimed film (`to`), with
  // its factor, then the film's end, past which time keeps its speed. `to` is the
  // same running sum of scaled lengths that shots() rounds to its cuts, so a time
  // on a shot's start, or the film's end, rounds to the frame of its cut.
  const SPANS = [];
  {
    let from = 0;
    let to = 0;
    for (const [name, seconds] of SHOTS) {
      const factor = Object.hasOwn(TEMPO, name) ? TEMPO[name] : 1;
      SPANS.push({ from, to, factor });
      from += seconds;
      to += seconds * factor;
    }
    SPANS.push({ from, to, factor: 1 });
  }
  // Second `t` of the tables on the retimed film: from the start of the span it
  // falls in, scaled by its factor. Where nothing is retimed it stays `t` exactly.
  const retime = (t) => {
    if (t == null) return NaN;
    const s = SPANS.findLast((x) => x.from <= t);
    return !s || (s.to === s.from && s.factor === 1) ? t : s.to + (t - s.from) * s.factor;
  };
  // The seconds THE TEMPO adds by second `t`, and a span of `length` seconds from `t`.
  const gained = (t) => retime(t) - t;
  const stretch = (t, length) => length + gained(t + length) - gained(t);

  return {
    size: { w: W, h: H },
    outputs: ['raster'],
    time: { duration: retime(DUR), hz: HZ },

    state: () => ({ cues: null }),

    build: [
      ['write the cues', (s) => {
        // Every time lands on a whole frame here, once, after THE TEMPO retimes
        // it; draw and sound read only this.
        if (HORIZON != null && !Number.isFinite(HORIZON)) throw new Error(`HORIZON is not a finite design y, got ${shown(HORIZON)}: give the horizon's design y as a number, such as 300, or null to leave it out`);
        if (LINT !== false && LINT !== 'warn' && LINT !== 'error' && LINT !== true) {
          throw new Error(`LINT must be false, 'warn', 'error' or true, got ${shown(LINT)}`);
        }
        const diagnostics = [];
        const advise = (msg) => {
          if (LINT === true || LINT === 'error') throw new Error(msg);
          diagnostics.push(msg);
          if (LINT === 'warn') console.warn(`warning: ${msg}`);
        };
        const film = shots(SHOTS.map(([name, seconds], i) => [name, seconds * SPANS[i].factor]), { hz: HZ, frames: Math.round(retime(DUR) * HZ) });
        const last = film[film.length - 1].end;
        const frame = (seconds) => Math.round(seconds * HZ);
        // Advice for two keys that land on one frame; a camera counts no cut on frame 0.
        const apart = `move them a frame or more apart${Object.keys(TEMPO).length ? ' on the retimed film' : ''}`;
        const noCutAtZero = `no cut is counted on frame 0, so only one of them shows; ${apart}`;
        // A table that is not a list is refused by its name before its rows are walked.
        for (const [name, table, row] of [['ELEMENTS', ELEMENTS, "{ name: 'door', enter: 0, exit: DUR }"], ['SOUNDS', SOUNDS, '{ at: 1.5, cause: \'door\', voice: { pitch: 220 } }'],
          ['CONTACTS', CONTACTS, "{ at: 1.5, cause: 'door', x: 100, y: 100 }"], ['BEATS', BEATS, "{ at: 1.5, intensity: 0.5, element: 'door', changes: 'open' }"], ['CAMERA', CAMERA, '{ at: 0, x: 640, y: 360, zoom: 1 }'],
          ['FOCUS', FOCUS, "{ shot: 'first', in: [640, 360], out: [640, 360] }"],
          ['BLOCKING', BLOCKING, "{ shot: 'first', marks: { a: [420, 520], b: [860, 500] }, line: ['a', 'b'] }"]]) {
          if (!Array.isArray(table)) throw new Error(`the ${name} table is not a list of rows, got ${shown(table)}: write it as a list, such as [${row}]`);
        }
        // Array.from visits a hole in the list, which map skips.
        const elements = Array.from(ELEMENTS, (e, i) => {
          if (e === null || typeof e !== 'object' || Array.isArray(e)) throw new Error(`element ${i} is not an object, got ${shown(e)}: give each row an object such as { name: 'door', enter: 0, exit: DUR }`);
          // A row with no name would match a cause-less sound in alive().
          if (!(typeof e.name === 'symbol' || (typeof e.name === 'string' && e.name.trim() !== ''))) throw new Error(`element ${i} has no name, got ${shown(e.name)}: give it the name that sounds and contacts cite as their cause, such as 'door'`);
          const who = called(e.name);
          if (e.exit == null) throw new Error(`element ${who} has no exit`);
          secondsOf(`element ${who}`, 'exit', e.exit, 'give the second it goes off, such as 3.2');
          secondsOf(`element ${who}`, 'enter', e.enter, 'give the second it comes on, such as 0');
          const at = { ...e, enter: frame(retime(e.enter)), exit: frame(retime(e.exit)) };
          if (!(at.enter >= 0 && at.exit > at.enter && at.exit <= last)) {
            throw new Error(`element ${who} must enter at 0 or later and exit after it enters, by ${DUR} s`);
          }
          if (e.depth !== undefined && !Number.isFinite(e.depth)) throw new Error(`element ${who} has a depth that is not a finite number`);
          // A standing thing is placed by its foot contact: in a level view its height
          // is its feet's distance below the horizon, times its height over the eye's.
          if (e.foot !== undefined || e.tall !== undefined) {
            if (HORIZON == null) throw new Error(`element ${who} stands at a foot, but HORIZON is not set: give the horizon's design y, such as 300`);
            if (!Number.isFinite(e.foot)) throw new Error(`element ${who} has a foot that is not a finite design y, got ${shown(e.foot)}: give the y its feet touch, such as 600`);
            if (e.tall !== undefined && !(Number.isFinite(e.tall) && e.tall > 0)) throw new Error(`element ${who} has a tall that is not a positive finite number, got ${shown(e.tall)}: give its height over the eye's, such as 1`);
            if (!(e.foot > HORIZON)) throw new Error(`element ${who} stands with its feet at ${e.foot}, on or above the horizon at ${HORIZON}, so it floats: in a level view a standing thing's feet sit below the horizon`);
            at.height = (e.foot - HORIZON) * (e.tall ?? 1);
          }
          // Its parts' tracks, of two keys or more: a track of one key never moves.
          const moving = Object.entries(e.keys ?? {}).filter(([track, list]) => {
            try { keys(list); } catch (error) { throw new Error(`element ${who}'s keys track ${track}: ${error.message}`); }
            return list.length > 1;
          });
          // Its keys on the retimed film, rounded to whole frames as beats and sounds
          // are, so a switch shows on its beat's frame. Two keys written on different
          // frames that round to one frame are refused: rounding would cut the move.
          // So are two on one frame before the film, written so or rounded: the
          // first never plays. A cut written on frame 0 is a cut on a row's first
          // shown frame, warned of below.
          if (e.keys) {
            at.keys = Object.fromEntries(Object.entries(e.keys).map(([track, list]) => [track, list.map(([f, ...rest], i) => {
              const to = frame(retime(f / HZ));
              if (i > 0 && (f !== list[i - 1][0] || to < 0) && to === frame(retime(list[i - 1][0] / HZ))) {
                throw new Error(`element ${who}'s keys track ${track} has keys ${i - 1} and ${i} on frames ${list[i - 1][0]} and ${f}, which land on one frame, ${to}: ` + (to >= 0
                  ? `that cuts the track; ${apart}, or give both one frame to cut on purpose`
                  : `that frame comes before the film starts, so the first of them never plays; ${apart}`));
              }
              return [to, ...rest];
            })]));
          }
          // The stiff and twins warnings read the rounded keys, which are what plays.
          const tracks = moving.map(([track]) => [track, at.keys[track]]);
          const when = (list) => list.map(([f]) => f).join(', ');
          // Twins share every key's frame and value, and the rate of every key that
          // starts a move, so easing alone tells two tracks apart. The rate of the last
          // key, of a key cut on its frame and of a key that starts a hold (the next key
          // has its value) shapes nothing, so it is not compared.
          const same = (one, two) => one.length === two.length
            && one.every(([f, v, r = ease.linear], k) => f === two[k][0] && v === two[k][1]
              && (k === one.length - 1 || one[k + 1][0] === f || one[k + 1][1] === v || r === (two[k][2] ?? ease.linear)));
          if (tracks.length > 1 && tracks.every(([, list]) => when(list) === when(tracks[0][1]))) {
            advise(`every keys track of ${who} keys on frames ${when(tracks[0][1])}, so its parts move as one stiff piece: offset some of them`);
          }
          tracks.forEach(([a, one], i) => tracks.slice(i + 1).forEach(([b, two]) => {
            const msg = `the keys tracks ${a} and ${b} of ${who} carry the same keys, so they move as twins: vary one in its frames, values or the rates of its moves`;
            if (LINT === 'warn') {
              if (same(one, two)) console.warn(`warning: ${msg}`);
              if (same(one, two)) diagnostics.push(msg);
            } else if (same(one, two)) advise(msg);
          }));
          listOf(e.shots, `element ${who}'s shots`, 'shot names', "put its shot names in a list, such as ['first'], or leave the list out to show it in every shot");
          if (e.shots && !e.shots.length) throw new Error(`element ${who} lists no shots, so it is never drawn: name its shots, or leave the list out to show it in every shot`);
          // An indexed walk, so a hole in a sparse list is refused by its place.
          for (let i = 0; i < (e.shots?.length ?? 0); i++) {
            const name = e.shots[i];
            if (!(i in e.shots)) throw new Error(`element ${who}'s shots list has a hole at ${i}, which names no shot: name a shot there, or take the hole out`);
            if (!film.some((shot) => shot.name === name && shot.start < at.exit && at.enter < shot.end)) {
              throw new Error(`element ${who} lists a shot that does not play between its entry and exit: ${called(name)}`);
            }
          }
          listOf(e.states, `element ${who}'s states`, 'states', "put its states in a list, such as [{ shots: ['first'] }], or leave the list out");
          // An indexed walk, so a hole in a sparse list is refused as a state that is not an object.
          for (let i = 0; i < (e.states?.length ?? 0); i++) {
            const state = e.states[i];
            if (typeof state !== 'object' || state === null || Array.isArray(state)) throw new Error(`element ${who}'s state ${i} is not an object, got ${shown(state)}: write each state as an object, such as { shots: ['first'], signs: ['whole'] }`);
            listOf(state.shots, `element ${who}'s state ${i} shots`, 'shot names', "put the state's shot names in a list, such as ['first']");
            if (state.shots === undefined) throw new Error(`element ${who}'s state ${i} has no shots, so it is never shown: name the shots that show it`);
            if (!state.shots.length) throw new Error(`element ${who}'s state ${i} lists no shots, so it is never shown: name the shots that show it`);
            // An indexed walk, so a hole in the list is refused by its place.
            for (let j = 0; j < state.shots.length; j++) {
              if (!(j in state.shots)) throw new Error(`element ${who}'s state ${i} shots list has a hole at ${j}, which names no shot: name a shot there, or take the hole out`);
              const shot = state.shots[j];
              const name = called(shot);
              const plays = film.filter((one) => one.name === shot);
              if (!plays.length) throw new Error(`element ${who}'s state ${i} names a shot the film does not have: ${name}`);
              if (!plays.some((one) => one.start < at.exit && at.enter < one.end)) {
                throw new Error(`element ${who}'s state ${i} names a shot that does not play between its entry and exit: ${name}`);
              }
              if (e.shots && !e.shots.includes(shot)) throw new Error(`element ${who}'s state ${i} names a shot that the row's shots list leaves out: ${name}`);
            }
          }
          return at;
        });
        // Whether element row `e` is seen on any frame from `from` to `to`: between
        // its entry and exit, and in one of its shots when it lists them.
        const shows = (e, from, to) => film.some((shot) => (!e.shots || e.shots.includes(shot.name))
          && Math.max(e.enter, shot.start, from) < Math.min(e.exit, shot.end, to + 1));
        // Two rows of one name are ambiguous only on a frame that shows both
        // (depth and contacts would take the first, paint would run twice), so a
        // row may exit on the frame a second of its name enters at another place
        // in the table, its new layer, and intercut places may share a name when
        // no shot shows both.
        elements.forEach((e, i) => {
          const first = elements.findIndex((other, j) => j < i && other.name === e.name
            && film.some((shot) => [e, other].every((x) => !x.shots || x.shots.includes(shot.name))
              && Math.max(e.enter, other.enter, shot.start) < Math.min(e.exit, other.exit, shot.end)));
          if (first >= 0) throw new Error(`element ${i} repeats the name ${shown(e.name)} of element ${first}: a frame shows both; give each row its own name, exit one on or before the frame the other enters, or list shots that never meet`);
        });
        for (const place of Object.keys(ROOMS)) {
          if (!elements.some((e) => e.name === place)) throw new Error(`the room for ${place} has no element of that name`);
        }
        // The place whose room a sound starting on frame `f` of `cause` plays in, or null for ROOM.
        const home = (cause, f) => (cause != null && Object.hasOwn(ROOMS, cause) ? cause : elements
          .filter((e) => Object.hasOwn(ROOMS, e.name) && shows(e, f, f))
          .reduce((a, e) => (a && a.enter > e.enter ? a : e), null)?.name ?? null);
        // Whether `name` is on screen on any frame from `from` to `to`.
        const alive = (name, from, to) => elements.some((e) => e.name === name && shows(e, from, to))
          || film.some((shot) => shot.name === name && shot.start <= to && from < shot.end);
        const SOUND_SPECS = [
          ['pluck', '{ pitch: 196 }'],
          ['struck', '{ pitch: 220 }'],
          ['subtractive', '{ pitch: 220 }'],
          ['voice', '{ pitch: 220 }'],
          ['ambience', '{ length: 3 }'],
          ['formant', "{ pitch: 220, formants: 'a' }"],
          ['bowed', '{ pitch: 220 }'],
          ['reed', '{ pitch: 220 }'],
          ['impact', '{ pitch: 180 }'],
          ['drum', "{ kind: 'kick' }"],
          ['shaker', '{ length: 0.5, rate: 80 }'],
          ['friction', '{ length: 0.4, speed: 0.5 }'],
          ['bubble', '{ radius: 2.5 }'],
          ['wind', '{ length: 1, speed: 0.6 }'],
          ['texture', "{ kind: 'rain', length: 2 }"],
          ['chip', '{ length: 0.2, pitch: 440 }'],
          ['instrument', "{ kind: 'marimba', pitch: 220 }"],
          ['foley', '[{ impact: { pitch: 180 } }]'],
          ['custom', "{ name: 'node' }"],
        ];
        const SOUND_NAMES = SOUND_SPECS.map(([k]) => k);
        const article = (k) => (k === 'foley' ? 'foley' : `${/^[aeiou]/.test(k) ? 'an' : 'a'} ${k}`);
        const validPoints = (list, ok) => {
          if (!Array.isArray(list) || !list.length) return false;
          for (let k = 0; k < list.length; k++) {
            if (!(k in list)) return false;
            const p = list[k];
            if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || p[0] < 0
              || (k > 0 && p[0] < list[k - 1][0]) || !Number.isFinite(p[1]) || !ok(p[1])) return false;
          }
          return true;
        };
        const seen = new Map();
        const sounds = Array.from(SOUNDS, (c, i) => {
          atOf(`sound ${i}`, c);
          for (const [kind, sample] of SOUND_SPECS) {
            if (c[kind] == null) continue;
            if (kind === 'foley') {
              if (!Array.isArray(c.foley) || !c.foley.length) throw new Error(`sound ${i} has a foley that is not a non-empty list of cues, got ${shown(c.foley)}: give cues such as ${sample}`);
              for (let j = 0; j < c.foley.length; j++) {
                const sub = j in c.foley ? c.foley[j] : undefined;
                const subWhat = `sound ${i}'s foley cue ${j}`;
                if (sub === null || typeof sub !== 'object' || Array.isArray(sub)) throw new Error(`${subWhat} is not an object, got ${shown(sub)}`);
                secondsOf(subWhat, 'dt', sub.dt, 'give a non-negative offset in seconds, such as 0.1');
                if (sub.dt != null && sub.dt < 0) throw new Error(`${subWhat} has a negative dt, got ${shown(sub.dt)}`);
                const subKinds = ['impact', 'friction', 'drum', 'texture', 'bubble'].filter((sk) => sub[sk] !== undefined);
                if (subKinds.length !== 1) throw new Error(`${subWhat} must hold impact or friction (or drum, texture or bubble)`);
                const sk = subKinds[0];
                if (sub[sk] === null || typeof sub[sk] !== 'object' || Array.isArray(sub[sk])) throw new Error(`${subWhat} has ${article(sk)} that is not an object, got ${shown(sub[sk])}`);
                if (sub.name !== undefined && (typeof sub.name !== 'string' || !sub.name.trim())) {
                  throw new Error(`${subWhat} has a name that is not a non-blank string, got ${shown(sub.name)}: name it with text, or leave name out`);
                }
                if (sub.distance !== undefined && !((Number.isFinite(sub.distance) && sub.distance >= 0) || validPoints(sub.distance, (v) => v >= 0))) {
                  throw new Error(`${subWhat} has a distance that is not 0 or more or [[seconds, distance], ...], got ${shown(sub.distance)}: give a distance of 0 or more, or [seconds, distance] points such as [[0, 0.5], [1, 3]]`);
                }
                if (sub.mass !== undefined && !(Number.isFinite(sub.mass) && sub.mass > 0)) {
                  throw new Error(`${subWhat} has a mass that is not a positive finite number, got ${shown(sub.mass)}: give an emitter mass above 0, such as 0.2 or 4`);
                }
                if (sub.pan !== undefined && !((Number.isFinite(sub.pan) && sub.pan >= -1 && sub.pan <= 1) || validPoints(sub.pan, (v) => v >= -1 && v <= 1))) {
                  throw new Error(`${subWhat} has a pan that is not in -1..1 or [[seconds, pan], ...], got ${shown(sub.pan)}`);
                }
                if (sub.wet !== undefined && !(Number.isFinite(sub.wet) && sub.wet >= 0 && sub.wet <= 1)) {
                  throw new Error(`${subWhat} has a wet that is not from 0 to 1, got ${shown(sub.wet)}: give a wet send from 0 to 1, such as 0.25`);
                }
              }
            } else if (typeof c[kind] !== 'object' || Array.isArray(c[kind])) {
              throw new Error(`sound ${i} has ${article(kind)} that is not an object, got ${shown(c[kind])}: give its keys, such as ${sample}`);
            }
          }
          if (c.instrument != null) {
            try { recipe(c.instrument.kind, c.instrument); } catch (error) { throw new Error(`sound ${i}'s instrument: ${error.message}`); }
          }
          if (c.custom != null) {
            if (typeof c.custom.name !== 'string' || !c.custom.name.trim() || !Object.hasOwn(CUSTOM_SOUNDS, c.custom.name) || typeof CUSTOM_SOUNDS[c.custom.name] !== 'function') {
              throw new Error(`sound ${i}'s custom names no function in CUSTOM_SOUNDS, got ${shown(c.custom.name)}`);
            }
          }
          if (c.pan != null) {
            const validPan = (Number.isFinite(c.pan) && c.pan >= -1 && c.pan <= 1) || validPoints(c.pan, (v) => v >= -1 && v <= 1);
            if (!validPan) throw new Error(`sound ${i} has a pan that is not in -1..1 or [[seconds, pan], ...], got ${shown(c.pan)}`);
          }
          if (c.wet !== undefined && !(Number.isFinite(c.wet) && c.wet >= 0 && c.wet <= 1)) {
            throw new Error(`sound ${i} has a wet that is not from 0 to 1, got ${shown(c.wet)}: give a wet send from 0 to 1, such as 0.25`);
          }
          if (c.offscreen != null && (typeof c.offscreen !== 'object' || Array.isArray(c.offscreen))) throw new Error(`sound ${i} has an offscreen that is not an object, got ${shown(c.offscreen)}: give its keys, such as { side: 'left', distance: 0.5 }`);
          for (const side of ['lead', 'trail']) secondsOf(`sound ${i}`, side, c[side], `give the seconds it ${side}s by, such as 0.5`);
          secondsOf(`sound ${i}`, 'ambience length', c.ambience?.length, 'give the seconds it lasts, such as 3');
          secondsOf(`sound ${i}`, 'ambience fade', c.ambience?.fade, 'give the seconds it fades by, such as 0.5');
          // Its gain keys as [frame, gain], each retimed and rounded to a whole frame as `at` is.
          let gain;
          if (c.gain != null) {
            if (!Array.isArray(c.gain) || !c.gain.length) throw new Error(`sound ${i} has a gain that is not a list of [seconds, gain] keys, got ${shown(c.gain)}: give keys such as [[1, 0.5], [2, 1]], or leave it out`);
            gain = [];
            // An indexed walk, so a hole in the list is refused as a key that is not a pair.
            for (let k = 0; k < c.gain.length; k++) {
              const pair = c.gain[k];
              if (!(Array.isArray(pair) && pair.length === 2 && pair.every((x) => Number.isFinite(x) && x >= 0))) {
                throw new Error(`sound ${i} has gain key ${k} that is not a [seconds, gain] pair with seconds and a gain of 0 or more, got ${shown(pair)}: write it such as [1.5, 0.8]`);
              }
              const to = frame(retime(pair[0]));
              if (k > 0 && pair[0] < c.gain[k - 1][0]) throw new Error(`sound ${i} has gain keys ${k - 1} and ${k} at ${c.gain[k - 1][0]} s and ${pair[0]} s, which are out of order: list the keys in time order, a frame or more apart`);
              if (k > 0 && to <= gain[k - 1][0]) throw new Error(`sound ${i} has gain keys ${k - 1} and ${k} at ${c.gain[k - 1][0]} s and ${pair[0]} s, which land on one frame: ${apart}`);
              gain.push([to, pair[1]]);
            }
          }
          const given = SOUND_NAMES.filter((k) => c[k] != null);
          if (!given.length) throw new Error(`the sound at ${called(c.at)} s (${causeOf(c.cause)}) has no sound spec: give one of ${SOUND_NAMES.join(', ')}`);
          if (given.length > 1) throw new Error(`the sound at ${called(c.at)} s (${causeOf(c.cause)}) has both ${article(given[0])} and ${article(given[1])}: keep one, or split them into two rows`);
          if (c.role != null && c.role !== 'music' && c.role !== 'sting') throw new Error(`the sound at ${called(c.at)} s takes a role of 'music' or 'sting', or none, got ${called(c.role)}`);
          const f = frame(retime(c.at));
          // THE TEMPO stretches the spans of film time a row covers, as it does
          // the shots under them: its lead, its trail and an ambience's length. A
          // voice's own shape and an ambience's grains' keys keep their seconds, and
          // so do its fades, unless a shortened length is under twice them: then
          // each fade takes half the length, so the ambience still renders.
          const { offscreen } = c;
          const lead = stretch(c.at, c.lead ?? 0);
          const trail = stretch(c.at - (c.trail ?? 0), c.trail ?? 0);
          if (Number.isFinite(c.ambience?.length)) {
            const length = stretch(c.at, c.ambience.length);
            const fade = c.ambience.fade ?? 1;
            c = { ...c, ambience: { ...c.ambience, length, ...(c.ambience.fade === null && { fade: undefined }), ...(length < c.ambience.length && length < 2 * fade && { fade: length / 2 }) } };
          }
          if (!(lead >= 0 && trail >= 0 && Number.isFinite(lead + trail))) throw new Error(`the sound at ${c.at} s must lead or trail by seconds, 0 or more`);
          let voice = c.voice, instrument = c.instrument, pan = c.pan;
          if (offscreen != null) {
            const { side, distance } = offscreen;
            if (c.lead != null || c.trail != null || !['left', 'right'].includes(side) || !(typeof distance === 'number' && distance >= 0 && distance <= 1)) {
              throw new Error(`the sound at ${c.at} s must have an off-screen side of 'left' or 'right' and a distance from 0 to 1, and no lead or trail`);
            }
            if (alive(c.cause, f, f)) throw new Error(`the sound at ${c.at} s declares its cause off screen, but ${causeOf(c.cause)} is on screen then`);
            // 0.8, not 1: a phone folding to mono loses 1.8 dB of it rather than 3,
            // and it still leans 16 dB to its side, with some of the room on the other.
            if (c.voice != null) voice = { ...c.voice, pan: side === 'left' ? -0.8 : 0.8, distance };
            else {
              pan = side === 'left' ? -0.8 : 0.8;
              if (c.instrument != null) instrument = { ...c.instrument, pan, ...(c.instrument.kind === 'pluck' && { panned: true }) };
            }
          } else if (!alive(c.cause, f - (trail > 0 ? frame(trail) + 1 : 0), f + frame(lead))) {
            // A trail counts from the frame its cause has gone, one after its last on screen.
            advise(c.cause == null
              ? `the sound at ${c.at} s has no cause key: add cause: 'name' of the element on screen that makes it, or offscreen: { side, distance } for one never shown`
              : `the sound at ${c.at} s has no cause on screen: ${causeOf(c.cause)}`);
          }
          if (c.ambience && c.ambience.length * HZ > last - f + 1e-6) throw new Error(`the ambience at ${c.at} s lasts past the film's end at ${last / HZ} s`);
          // Named by cause and frame, so adding a sound never moves another's noise.
          const key = `${causeOf(c.cause)} ${f}`;
          seen.set(key, (seen.get(key) || 0) + 1);
          return {
            ...c, voice, ...(instrument !== undefined && { instrument }), ...(pan !== undefined && { pan }),
            frame: f, name: `${key} ${seen.get(key)}`, room: home(c.cause, f), ...(c.gain !== undefined && { gain }),
          };
        });
        let prevFrame = -1;
        const camera = Array.from(CAMERA, (k, i) => {
          atOf(`camera key ${i}`, k);
          const at = { x: W / 2, y: H / 2, zoom: 1, dolly: 1, ...k, frame: frame(retime(k.at)) };
          if (!(at.frame >= 0 && at.frame <= last && (i === 0 || k.at >= CAMERA[i - 1].at))
            || ![at.x, at.y, at.zoom].every(Number.isFinite) || !(at.zoom > 0)) {
            throw new Error(`camera key ${i} must come at or after the one before it, by ${DUR} s, with a finite place and a zoom above 0`);
          }
          if (!(Number.isFinite(at.dolly) && at.dolly > 0)) throw new Error(`camera key ${i} has a dolly that is not a positive finite number, got ${shown(at.dolly)}: give the scale of the subject's plane, such as 1.2`);
          // Only two keys at one second cut the framing: two seconds that round to one frame are refused, and so are two keys on frame 0, which counts no cut.
          if (i > 0 && (k.at !== CAMERA[i - 1].at || at.frame === 0) && at.frame === prevFrame) {
            // Frame 0 counts no cut, so one second would not cut there either.
            throw new Error(`camera keys ${i - 1} and ${i} land on one frame, got ${CAMERA[i - 1].at} s and ${k.at} s on frame ${at.frame}: ` + (at.frame > 0
              ? `that cuts the framing; ${apart}, or give both one second to cut on purpose`
              : noCutAtZero));
          }
          if (k.jump !== undefined) {
            const cuts = i > 0 && at.frame === prevFrame;
            if (!cuts) throw new Error(`camera key ${i} at ${k.at} s allows a jump but cuts no framing: give jump: true only to a key on the same frame as the key before it`);
            if (k.jump !== true) throw new Error(`camera key ${i} at ${k.at} s cuts the framing, so jump must be true or left out, got ${String(k.jump)}: give jump: true to let the eye jump there`);
          }
          prevFrame = at.frame;
          return at;
        });
        const contacts = Array.from(CONTACTS, (c, i) => {
          atOf(`contact ${i}`, c);
          const f = frame(retime(c.at));
          if (!(f >= 0 && f < last && Number.isFinite(c.x) && Number.isFinite(c.y))) throw new Error(`the contact at ${c.at} s needs a second within the film and a design point x, y`);
          if (!alive(c.cause, f, f)) throw new Error(c.cause == null
            ? `the contact at ${c.at} s has no cause key: add cause: 'name' of the element on screen that touches`
            : `the contact at ${c.at} s has no cause on screen: ${causeOf(c.cause)}`);
          // Where the frame shows the design point: through the view on frame f, as draw paints its cause.
          const depth = elements.find((e) => e.name === c.cause && shows(e, f, f))?.depth ?? 1;
          const [x, y] = onScreen(viewAt(camera, f), [c.x, c.y], depth);
          return { ...c, x, y, design: [c.x, c.y], frame: f };
        });
        // The beats: each on its frame, in order, changing the state of an element
        // seen in the shot playing then; every question
        // asked is answered later, except the one left open on purpose.
        const open = new Set();
        let rise = -Infinity;
        // The frames after a cut in which the eye is still finding the new shot.
        const settle = Math.ceil((6 * HZ) / 24);
        // Every cut after the film's first frame: between SHOTS, and of the
        // framing, where two or more CAMERA keys share a frame: one cut per frame,
        // named at its last key, which a jump on any of its keys exempts.
        const cuts = [...film.slice(1).map((x) => ({ frame: x.start, name: `cut to ${x.name}`, shot: x.name })),
          ...camera.flatMap((k, j) => j > 0 && k.frame === camera[j - 1].frame && camera[j + 1]?.frame !== k.frame
            ? [{ frame: k.frame, name: `camera cut at ${k.at} s`, key: j, jump: camera.some((o) => o.frame === k.frame && o.jump) }] : [])];
        const beats = Array.from(BEATS, (b, i) => {
          atOf(`beat ${i}`, b);
          const at = { ...b, frame: frame(retime(b.at)) };
          if (!(at.frame >= 0 && at.frame <= last && (i === 0 || b.at >= BEATS[i - 1].at))) {
            throw new Error(`beat ${i} must come at or after the one before it, by ${DUR} s`);
          }
          if (!(b.intensity >= 0 && b.intensity <= 1)) throw new Error(`beat ${i} at ${b.at} s needs an intensity from 0 to 1`);
          if (typeof b.changes !== 'string' || !b.changes.trim()) throw new Error(`beat ${i} at ${b.at} s changes no state: name what it changes`);
          if (!elements.some((e) => e.name === b.element)) throw new Error(`beat ${i} at ${b.at} s names no element of the cue table whose state it changes: ${called(b.element)}`);
          // A beat on the film's last instant changes what its last frame shows.
          const seen = Math.min(at.frame, last - 1);
          if (!elements.some((e) => e.name === b.element && shows(e, seen, seen))) {
            const shot = film.find((x) => x.start <= seen && seen < x.end).name;
            throw new Error(`beat ${i} at ${b.at} s changes ${called(b.element)} off screen: it is not seen in ${shot}, the shot playing then`);
          }
          // The latest cut before the beat, so moving it past that one clears them all.
          const cut = cuts.filter((c) => c.frame <= at.frame && at.frame < c.frame + settle).reduce((a, c) => (a && a.frame >= c.frame ? a : c), null);
          if (cut) advise(`beat ${i} at ${b.at} s falls ${at.frame - cut.frame} frames after the ${cut.name}, before the eye has found the shot: move it ${settle} frames or more after the cut`);
          if (b.knows !== undefined && !['less', 'same', 'more'].includes(b.knows)) throw new Error(`beat ${i} at ${b.at} s: the viewer knows 'less', 'same' or 'more'`);
          for (const q of [].concat(b.answers ?? [])) {
            if (q === LEFT_OPEN) advise(`beat ${i} at ${b.at} s answers the question left open: ${called(q)}`);
            if (!open.delete(q)) advise(`beat ${i} at ${b.at} s answers a question no earlier beat asks: ${called(q)}`);
          }
          for (const q of [].concat(b.asks ?? [])) open.add(q);
          if (b.rise !== undefined) {
            if (!Number.isFinite(b.rise)) throw new Error(`beat ${i} at ${b.at} s has a rise that is not a finite number, got ${shown(b.rise)}`);
            if (!(b.rise > rise)) advise(`beat ${i} at ${b.at} s does not raise what rises: ${called(b.rise)} after ${rise}`);
            rise = b.rise;
          }
          return at;
        });
        if (LEFT_OPEN !== null && !open.has(LEFT_OPEN)) advise(`no beat asks the question left open: ${called(LEFT_OPEN)}`);
        open.delete(LEFT_OPEN);
        if (open.size) advise(`no beat answers: ${[...open].map(called).join('; ')}`);
        // Music under the caused sounds: each row's loudest layer `s` seconds after
        // it starts, `level(s)`, as the peak of a sine of the same stereo power, its
        // peak and its frames, from its spec with core/sound.js's defaults, before
        // `vary`. A voice's partials fall after its attack and hold, its strike and
        // tail from its start, or its tail from the peak of its `tail.rise`, as
        // core's do; each is read at its full level through the attack it rises
        // over, which a music row is judged on, while a tail with `tail.rise`
        // swells linearly from 0 and peaks at the end of the rise, as core's
        // does. An ambience is read through its fades.
        const fall = (s, length) => (s < length ? 1000 ** (-Math.max(0, s) / length) : 0);
        const heard = (c) => {
          if (c.ambience) {
            const { length, colour = 800, band = 2, drift = 0.5, level = 0.05, fade = 1, grains } = c.ambience;
            // The bed carries its own noise at RMS `level` on each side, which
            // wanders up to 10 ** (0.3 * drift) louder: the power of a centred sine
            // of peak 2 * level at that top. Voices and grains pan at equal power.
            let peak = level * 2 * 10 ** (0.3 * drift);
            if (grains) {
              // The loudest grain: every pitch the band reaches, 1/96 octave apart
              // from the top down, as its 1 ms rise, its fall and its sine from 0,
              // whose negative crests are as loud, let it peak. A noise grain holds
              // a sine's power at its level from its first sample at any pitch, so
              // its rise and fall alone let it peak.
              const { length: ring = 0.02, chirp = 0, level: top = 0, noise = false } = grains;
              const n = Math.ceil(ring * 48000);
              const span = 2 * drift + band;
              if (noise) for (let i = 0, env = top; i < n && env > peak; i++, env *= 1000 ** (-1 / n)) peak = Math.max(peak, env * Math.min(1, i / 48));
              else for (let o = Math.ceil(96 * span); o >= 0; o--) {
                let hz = Math.min(colour * 2 ** (Math.min(o / 96, span) - drift - band / 2), (0.45 * 48000) / 2 ** Math.max(0, chirp));
                for (let i = 0, phase = 0, env = top; i < n && env > peak; i++, env *= 1000 ** (-1 / n), hz *= 2 ** (chirp / n)) {
                  peak = Math.max(peak, env * Math.min(1, i / 48) * Math.abs(Math.sin(phase)));
                  phase += (2 * Math.PI * hz) / 48000;
                }
              }
            }
            // Bed and grains rise and fall over `fade` at each end, on a raised cosine.
            const edge = (s) => Math.min(s, length - s) / fade;
            return { peak, end: c.frame + length * HZ, level: (s) => (s < length ? peak * (edge(s) >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * edge(s))) : 0) };
          }
          // A pluck peaks at its level as it starts and falls to -60 dB over its decay.
          if (c.pluck) {
            const { level = 1, decay = 1 } = c.pluck;
            return { peak: level, end: c.frame + decay * HZ, level: (s) => level * fall(s, decay), held: 0, swell: 0 };
          }
          if (c.instrument) {
            const kind = c.instrument.kind;
            const spec = recipe(kind, c.instrument);
            const key = kind === 'choir' ? 'formant'
              : ['piano', 'epiano', 'bass'].includes(kind) ? 'struck'
                : ['brass', 'synthBass', 'pad', 'lead'].includes(kind) ? 'subtractive'
                  : ['kick', 'snare', 'hat'].includes(kind) ? 'drum'
                    : ['pluck', 'bowed', 'reed'].includes(kind) ? kind : 'voice';
            return heard({ ...c, instrument: undefined, [key]: spec });
          }
          if (c.struck) {
            const peak = (c.struck.level ?? 1) * (c.struck.velocity ?? 0.8);
            const decay = c.struck.length !== undefined ? c.struck.length + (c.struck.release ?? 0.14) : (c.struck.decay ?? 2.2);
            const held = c.struck.length ?? (c.struck.attack ?? 0.0018);
            return { peak, end: c.frame + decay * HZ, level: (s) => peak * (s <= held ? 1 : fall(s - held, Math.max(0.05, decay - held))), held, swell: 0 };
          }
          if (c.subtractive) {
            const peak = (c.subtractive.level ?? 1) * (c.subtractive.velocity ?? 0.8);
            const attack = c.subtractive.attack ?? 0.01, decay = c.subtractive.decay ?? 0.25, sustain = c.subtractive.sustain ?? 0.65;
            const hold = c.subtractive.hold ?? 0.35, release = c.subtractive.release ?? 0.22;
            const held = c.subtractive.length ?? (attack + (sustain > 0 ? decay + hold : 0));
            return { peak, end: c.frame + (held + release) * HZ, level: (s) => peak * (s <= held ? 1 : fall(s - held, release)), held, swell: 0 };
          }
          if (c.drum) {
            const peak = (c.drum.level ?? 1) * (c.drum.velocity ?? 0.85);
            const decay = c.drum.decay ?? (c.drum.kind === 'kick' ? 0.38 : c.drum.kind === 'snare' ? 0.22 : 0.065 + 0.38 * (c.drum.open ?? 0));
            return { peak, end: c.frame + decay * HZ, level: (s) => peak * fall(s, decay), held: 0.03, swell: 0 };
          }
          if (c.texture) {
            const length = c.texture.length ?? 1;
            const maxInt = Array.isArray(c.texture.intensity) ? Math.max(0, ...c.texture.intensity.map((p) => p[1])) : (c.texture.intensity ?? 0.5);
            const peak = (c.texture.level ?? 1) * maxInt;
            const fade = c.texture.fade ?? Math.min(0.25, length * 0.2);
            return { peak, end: c.frame + length * HZ, level: (s) => (s >= 0 && s < length ? peak * (fade > 0 && s < fade ? 0.5 - 0.5 * Math.cos((Math.PI * s) / fade) : 1) : 0), held: length, swell: fade };
          }
          if (c.custom) {
            const peak = c.custom.peak ?? (c.custom.level ?? 0.5), length = c.custom.length ?? 0.5;
            const held = c.custom.hold ?? Math.min(0.1, length), swell = c.custom.swell ?? 0;
            return { peak, end: c.frame + length * HZ, level: (s) => (s >= 0 && s < length ? peak : 0), held, swell };
          }
          const sustainedDefs = c.formant ? [c.formant, 0.05, 0.45, 0.25] : c.bowed ? [c.bowed, 0.08, 0.5, 0.28] : c.reed ? [c.reed, 0.04, 0.5, 0.18] : null;
          if (sustainedDefs) {
            const [spec, da, dh, dd] = sustainedDefs;
            const peak = (spec.level ?? 1) * (spec.velocity ?? 1), held = (spec.attack ?? da) + (spec.hold ?? dh), decay = spec.decay ?? dd;
            return { peak, end: c.frame + (held + decay) * HZ, level: (s) => peak * fall(s - held, decay), held, swell: 0 };
          }
          const impactDecay = (spec) => {
            const list = spec.modes ?? (spec.pitch ? modes(spec.pitch, { ...spec, hardness: spec.hardness ?? 0.6 }) : [[300, 0.25, 1]]);
            return Math.max(...list.map((m) => m[1]), spec.sub > 0 ? 0.24 : 0);
          };
          if (c.impact) {
            const peak = (c.impact.level ?? 1) * (c.impact.velocity ?? 1), decay = impactDecay(c.impact);
            return { peak, end: c.frame + decay * HZ, level: (s) => peak * fall(s, decay), held: Math.max(0.02, c.impact.contact ?? 0.002), swell: 0 };
          }
          if (c.shaker || c.friction) {
            const spec = c.shaker || c.friction, peak = spec.level ?? 1, length = spec.length ?? 0.2;
            return { peak, end: c.frame + length * HZ, level: (s) => (s >= 0 && s < length ? peak : 0), held: length, swell: 0 };
          }
          if (c.bubble) {
            const peak = c.bubble.level ?? 1;
            if (c.bubble.rate !== undefined) {
              const length = c.bubble.length ?? 0.5;
              return { peak, end: c.frame + length * HZ, level: (s) => (s >= 0 && s < length ? peak : 0), held: length, swell: 0 };
            }
            const f0 = 3260 / (c.bubble.radius ?? 2.5);
            const decay = Math.log(1000) / (Math.PI * f0 * (0.013 + 0.00045 * Math.sqrt(f0)));
            return { peak, end: c.frame + decay * HZ, level: (s) => peak * fall(s, decay), held: 0, swell: 0 };
          }
          if (c.wind) {
            const length = c.wind.length ?? 0.5, peak = c.wind.level ?? 1;
            const fade = c.wind.fade ?? (Array.isArray(c.wind.speed) ? Math.min(0.02, length * 0.2) : Math.min(0.2, length * 0.25));
            return { peak, end: c.frame + length * HZ, level: (s) => (s >= 0 && s < length ? peak * (fade > 0 && s < fade ? 0.5 - 0.5 * Math.cos((Math.PI * s) / fade) : 1) : 0), held: length, swell: fade };
          }
          if (c.chip) {
            const length = c.chip.length ?? 0.2, peak = c.chip.level ?? 1, attack = c.chip.attack ?? 0.002, decay = c.chip.decay ?? length;
            return { peak, end: c.frame + length * HZ, level: (s) => (s >= 0 && s < length ? peak * Math.max(0, 1 - Math.max(0, s - attack) / Math.max(1e-6, decay)) : 0), held: attack, swell: 0 };
          }
          if (c.foley) {
            const sub = c.foley.map((q) => {
              const dt = q.dt ?? 0;
              const sk = ['impact', 'friction', 'drum', 'texture', 'bubble'].find((k) => q[k] != null);
              const h = heard({ ...c, foley: undefined, frame: c.frame + dt * HZ, [sk]: q[sk] });
              const dMin = Array.isArray(q.distance) ? q.distance.reduce((m, p) => Math.min(m, p[1]), Infinity) : (q.distance ?? 0);
              const mGain = q.mass != null ? Math.min(4, q.mass ** 0.38) : 1;
              const scale = mGain / (1 + Math.max(0, dMin));
              return { dt, h: scale === 1 ? h : { ...h, peak: h.peak * scale, level: (s) => h.level(s) * scale } };
            });
            return {
              peak: Math.max(...sub.map(({ h }) => h.peak)),
              end: Math.max(...sub.map(({ h }) => h.end)),
              level: (s) => Math.max(0, ...sub.map(({ dt, h }) => (s >= dt ? h.level(s - dt) : 0))),
              held: Math.max(...sub.map(({ dt, h }) => dt + h.held)),
              swell: 0,
            };
          }
          const { partials = [[1, 1]], attack = 0.005, hold = 0, decay = 1, damp = 0.5, strike = {}, tail = {}, level = 1, velocity = 1, distance = 0 } = c.voice;
          const body = Array.isArray(partials) ? partials : [];
          const swell = tail.level ? tail.rise ?? 0 : 0;
          const at = (s) => level * velocity * 10 ** (-0.75 * distance) * Math.max((strike.level ?? 0) * velocity * fall(s, strike.length ?? 0.03),
            (tail.level ?? 0) * (s < swell ? Math.max(0, s) / swell : fall(s - swell, tail.length ?? 1.5)),
            ...body.map(([ratio, amount]) => amount * velocity ** (Math.max(0, ratio - 1) / 2) * fall(s - attack - hold, decay / ratio ** damp)));
          const length = Math.max(...body.map(([ratio]) => attack + hold + decay / ratio ** damp), tail.level ? swell + (tail.length ?? 1.5) : 0);
          return { peak: Math.max(at(0), at(swell)), end: c.frame + length * HZ, level: at, held: Math.max(attack + hold, swell), swell };
        };
        // A row as it plays: its level `s` seconds after it starts times its gain keys then.
        const played = (c) => {
          const base = heard(c);
          const h = !c.voice && c.offscreen?.distance > 0
            ? (() => {
              const k = 10 ** (-0.75 * c.offscreen.distance);
              return { ...base, peak: base.peak * k, level: (s) => base.level(s) * k };
            })()
            : base;
          return c.gain ? { ...h, level: (s) => h.level(s) * keys(c.gain)(c.frame + s * HZ) } : h;
        };
        // A sting is music too: it adds to the beat and leaves the hit on top.
        for (const m of sounds.filter((c) => c.role === 'music' || c.role === 'sting')) {
          const music = played(m);
          // Music that starts on a beat marked forward may cover the caused sounds
          // that start on that beat, and none after it.
          const forward = beats.some((b) => b.forward && b.frame === m.frame);
          // A sound under the music is judged against it on each frame of its
          // attack and hold, as both are then, so music fallen below it no longer
          // counts and an ambience rising over a held voice does; a silent one,
          // or a frame its gain keys silence, never.
          const over = sounds.find((c) => {
            const event = !c.ambience && !c.role && !(forward && Math.abs(c.frame - m.frame) < settle) && played(c);
            if (!(event?.peak > 0 && m.frame < event.end)) return false;
            // Music not started yet is silent on that frame. A swell that starts
            // under music already playing rises out of it, so through its rise it
            // is read at its peak (a rise frame its gain keys silence stays silent);
            // music entering during the rise meets it as it is.
            const under = m.frame <= c.frame;
            for (let f = Math.max(c.frame, m.frame); f <= c.frame + event.held * HZ; f++) {
              const s = (f - c.frame) / HZ;
              const level = under && s < event.swell && event.level(s) > 0 ? Math.max(event.level(s), event.level(event.swell)) : event.level(s);
              if (level > 0 && level <= music.level(Math.max(0, f - m.frame) / HZ)) return true;
            }
            return false;
          });
          if (over) advise(`the ${m.role} at ${m.at} s (${causeOf(m.cause)}) is not quieter than the sound at ${over.at} s (${causeOf(over.cause)}) it plays with: lower the ${m.role}, or bring it forward only on a beat marked forward and drop it back after`);
        }
        // THE DUCK's events: each caused voice or pluck that sounds, at its loudest
        // on a frame of its attack and hold after its gain keys, on top through
        // them, but for one that starts with music on a beat marked forward,
        // which the music may cover.
        const led = sounds.filter((m) => m.role && beats.some((b) => b.forward && b.frame === m.frame));
        const ducks = !DUCK ? [] : sounds.filter((c) => !c.ambience && !c.role && !led.some((m) => Math.abs(c.frame - m.frame) < settle)).map((c) => {
          const p = played(c);
          let level = 0;
          for (let f = 0; f <= Math.max(p.held, p.swell) * HZ; f++) level = Math.max(level, p.level(f / HZ));
          return { at: c.frame / HZ, length: Math.max(0.1, p.held), level };
        }).filter((d) => d.level > 0);
        // A cut in a row's keys (two keys on one frame after the first) is a switch
        // the viewer should see and hear: warn of one with neither a beat on the row
        // nor a sound the row causes on its frame, once per frame, where the row is
        // seen on that frame and the one before, so the value it leaves was seen.
        // A cut on the first frame the row is seen on, frame 0 included, is never
        // seen as a switch: warn of that instead. A row returning in a later shot
        // with a changed value is a shot change, so a cut there is not warned of.
        // Within a shot, a row taking over from another of its name seen on the
        // frame before (a layer change) continues it, so each name's track is one
        // track, each row read only on the frames it shows: the takeover is a cut
        // too when the new row's value there differs, beyond float rounding, from
        // the value the earlier row would carry onto that frame (before any cut of
        // its own there, which is never seen), by more than that row's own change
        // over its last frame. The new row's own cut on that frame is judged only
        // so, as its value before the cut is never seen either; an earlier row that
        // keys no such track showed no value, so that takeover is quiet. Keys on
        // one frame with one value cut nothing.
        // On a shot's first frame the name
        // seen in an earlier shot is a thing returning: a shot change, not warned of.
        const named = (name, from, to) => elements.some((x) => x.name === name && shows(x, from, to));
        const carried = (list, f) => list.find(([k]) => k === f)?.[1] ?? keys(list)(f);
        const differ = (a, b) => Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
        for (const e of elements) {
          for (const [track, list] of Object.entries(e.keys ?? {})) {
            const before = elements.find((x) => x !== e && x.name === e.name && shows(x, e.enter - 1, e.enter - 1));
            const takeover = before && !film.some((shot) => shot.start === e.enter);
            // What the earlier row hands over: its track's value on that frame. A row
            // that keys no such track showed no value, so nothing is seen to switch.
            const handed = takeover && before.keys?.[track];
            // A hand-over within one frame of the earlier row's own motion is the
            // motion going on, as a ramp split at the takeover and retimed is.
            const gap = handed ? Math.abs(carried(handed, e.enter) - keys(list)(e.enter)) : 0;
            const jumps = handed && differ(carried(handed, e.enter), keys(list)(e.enter)) && gap > Math.abs(carried(handed, e.enter) - keys(handed)(e.enter - 1)) * (1 + 1e-9);
            // Two or more keys on one frame cut only when the value arriving differs from the value leaving.
            const cutsOn = [...new Set(list.filter(([f], i) => i > 0 && f === list[i - 1][0]).map(([f]) => f))]
              .filter((f) => { const at = list.filter(([k]) => k === f); return differ(at[0][1], at[at.length - 1][1]); });
            for (const f of new Set([...(jumps ? [e.enter] : []), ...cutsOn.filter((f) => !(takeover && f === e.enter))])) {
              if (!shows(e, f, f)) continue;
              const start = film.some((shot) => shot.start === f);
              if (!shows(e, 0, f - 1) && !named(e.name, start ? 0 : f - 1, f - 1)) {
                advise(`the keys track ${track} of ${called(e.name)} cuts on frame ${f}, the first frame it is seen on, so the switch is never seen: move the cut to a frame after one it is seen on, or drop the key the cut leaves`);
                continue;
              }
              if (!shows(e, f - 1, f - 1) && (start || !named(e.name, f - 1, f - 1))) continue;
              if (beats.some((b) => b.element === e.name && b.frame === f) || sounds.some((c) => c.cause === e.name && c.frame === f)) continue;
              advise(`the keys track ${track} of ${called(e.name)} cuts on frame ${f} with neither a beat on ${called(e.name)} nor a sound it causes on that frame: put the switch's beat or sound on frame ${f}, or move the cut`);
            }
          }
        }
        beats.forEach((b, i) => {
          const stings = sounds.filter((c) => c.role === 'sting' && Math.abs(c.frame - b.frame) < settle);
          if (stings.length > 1) advise(`beat ${i} at ${b.at} s carries ${stings.length} stings, at ${stings.map((c) => `${c.at} s`).join(', ')}: keep one`);
        });
        const peak = beats.reduce((a, b) => (a && a.intensity >= b.intensity ? a : b), null);
        // Where the eye is across each cut.
        const point = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
        Array.from(FOCUS).forEach((r, i) => {
          if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('FOCUS row ' + i + ' must be an object');
          if (!film.some((shot) => shot.name === r.shot)) throw new Error(`the focus for ${called(r.shot)} names no shot`);
          if (FOCUS.findIndex((o) => o.shot === r.shot) < i) throw new Error(`the focus has two rows for ${called(r.shot)}: keep one`);
          if (r.carry !== undefined && r.carry !== 'in' && r.carry !== 'out') throw new Error(`the focus for ${called(r.shot)} carries ${called(r.carry)}: carry 'in' or 'out'`);
          // A jolt is about the cut into its shot, which carry 'in' leaves unchecked; carry 'out' is about the cut out of it.
          if (r.carry === 'in' && r.jolt) throw new Error(`the focus for ${called(r.shot)} is a jolt and carries in: both are about the cut into ${called(r.shot)}, and a carry leaves it unchecked, so keep one of them`);
          if (r.carry === 'in' && film[0].name === r.shot) throw new Error(`the focus for ${called(r.shot)} carries in, but ${called(r.shot)} is the first shot and has no cut into it: drop the carry`);
          if (r.carry === 'out' && film[film.length - 1].name === r.shot) throw new Error(`the focus for ${called(r.shot)} carries out, but ${called(r.shot)} is the last shot and has no cut out of it: drop the carry`);
          if (r.carry && !point(r[r.carry === 'in' ? 'out' : 'in'])) throw new Error(`the focus for ${called(r.shot)} carries ${r.carry} and needs its ${r.carry === 'in' ? 'out' : 'in'}, [x, y]`);
          if (r.carry && r[r.carry] !== undefined) throw new Error(`the focus for ${called(r.shot)} carries ${r.carry}, which drops its ${r.carry}, and gives one: take the ${r.carry} out of the row, or drop the carry`);
          if ((!point(r.in) && r.carry !== 'in') || (!point(r.out) && r.carry !== 'out')) throw new Error(`the focus for ${called(r.shot)} needs an in and an out, each [x, y]`);
        });
        for (let i = 1; i < film.length; i++) {
          // A row that carries the motion across this cut leaves it unchecked.
          const from = FOCUS.find((r) => r.shot === film[i - 1].name && r.carry !== 'out');
          const to = FOCUS.find((r) => r.shot === film[i].name && r.carry !== 'in');
          // Measured on screen: the out point through the view on the last frame
          // before the cut, the in point through the view on the first after it.
          const out = from && onScreen(viewAt(camera, film[i].start - 1), from.out);
          const land = to && onScreen(viewAt(camera, film[i].start), to.in);
          if (from && to && !to.jolt && Math.hypot(land[0] - out[0], land[1] - out[1]) > W / 3) {
            advise(`the eye jumps more than a third of the frame from ${from.shot} to ${to.shot}: move the focus, mark ${to.shot} as a jolt for a heavy beat, or give its row carry: 'in' where motion carries the eye across`);
          }
          // The latest cut, between SHOTS or of the framing, before the jolt's own.
          const cut = to?.jolt && cuts.filter((c) => c.frame < film[i].start && film[i].start < c.frame + settle).reduce((a, c) => (a && a.frame >= c.frame ? a : c), null);
          if (cut) {
            advise(`the jolt to ${to.shot} comes ${film[i].start - cut.frame} frames after the ${cut.name}, before the eye has found that shot: ${cut.shot ? `hold ${cut.shot} ${settle} frames or more` : `start ${to.shot} ${settle} frames or more after it`}`);
          }
          // A cut inside the jolt's own settle frames, between SHOTS or of the framing, moves the eye while the jolt still lands.
          const late = to?.jolt && cuts.find((c) => film[i].start < c.frame && c.frame < film[i].start + settle);
          if (late) {
            advise(`the ${late.name} comes ${late.frame - film[i].start} frames after the jolt to ${to.shot}, before the eye has found that shot: ${late.shot ? `hold ${to.shot} ${settle} frames or more` : `move the camera cut ${settle} frames or more after the jolt`}`);
          }
        }
        // A camera cut inside a shot jumps the eye too: the shot's point between
        // its in and out at the cut's place in the shot, through the view on the
        // frames either side of it. One on a shot's first frame is that shot's cut;
        // one marked jump: true may jump.
        for (const c of cuts.filter((c) => !c.shot && !c.jump && !film.some((x) => x.start === c.frame))) {
          const shot = film.find((x) => x.start < c.frame && c.frame < x.end);
          // A cut on the film's last instant shows no frame after it.
          const r = shot && FOCUS.find((r) => r.shot === shot.name);
          if (!r) continue;
          const [a, b] = [point(r.in) ? r.in : r.out, point(r.out) ? r.out : r.in];
          // The in point on the shot's first frame, the out point on its last.
          const u = (c.frame - shot.start) / (shot.end - 1 - shot.start);
          const p = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
          const before = onScreen(viewAt(camera, c.frame - 1), p);
          const after = onScreen(viewAt(camera, c.frame), p);
          if (Math.hypot(after[0] - before[0], after[1] - before[1]) * 3 > W) {
            advise(`the eye jumps more than a third of the frame at the ${c.name} in ${shot.name}: move the camera keys or the focus, or give camera key ${c.key} jump: true`);
          }
        }
        // The view on every frame, as draw shows it: the design point at the
        // frame's centre, the zoom and the dolly, with cut: true on each frame the framing
        // cuts on (two CAMERA keys on one frame; a cut between SHOTS that leaves the
        // camera path alone is no cut of the framing, and cues.shots holds it) and key: true on each camera key's frame, where --plan splits
        // one move from the next, for the plan that contact-sheet.js <piece> --plan draws.
        const cutAt = new Set(cuts.filter((c) => !c.shot).map((c) => c.frame)), keyAt = new Set(camera.map((k) => k.frame));
        const views = Array.from({ length: last }, (_, f) => ({ ...viewAt(camera, f), ...(cutAt.has(f) && { cut: true }), ...(keyAt.has(f) && { key: true }) }));
        // Each shot's subject marks and line of attention, which --plan draws and checks for a view on the wrong side.
        const plain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
        const blocking = Array.from(BLOCKING, (r, i) => {
          if (!plain(r)) throw new Error(`blocking row ${i} is not an object, got ${shown(r)}: give each row an object such as { shot: 'first', marks: { a: [420, 520], b: [860, 500] }, line: ['a', 'b'] }`);
          if (!film.some((x) => x.name === r.shot)) throw new Error(`the blocking row ${i} names no shot of the film, got ${shown(r.shot)}: name one of ${film.map((x) => x.name).join(', ')}`);
          if (BLOCKING.findIndex((o) => o?.shot === r.shot) < i) throw new Error(`the blocking has two rows for ${called(r.shot)}: keep one`);
          if (!plain(r.marks)) throw new Error(`the blocking for ${called(r.shot)} has marks that are not named design points, got ${shown(r.marks)}: give each subject's point by name, such as { a: [420, 520] }`);
          for (const [name, p] of Object.entries(r.marks)) if (!point(p)) throw new Error(`the blocking for ${called(r.shot)} has a mark ${name} that is not a design point [x, y], got ${shown(p)}`);
          if (!(Array.isArray(r.line) && r.line.length === 2 && r.line[0] !== r.line[1] && r.line.every((m) => typeof m === 'string' && Object.hasOwn(r.marks, m)))) {
            throw new Error(`the blocking for ${called(r.shot)} has a line that is not two different names of its marks, got ${shown(r.line)}: name its two ends, such as ['a', 'b']`);
          }
          if (r.cross !== undefined && r.cross !== true) throw new Error(`the blocking for ${called(r.shot)} takes cross: true or no cross, got ${shown(r.cross)}`);
          return { shot: r.shot, marks: { ...r.marks }, line: [...r.line], ...(r.cross && { cross: true }) };
        });
        // The FOCUS rows as --cuts reads them, in design units; no key without a row.
        const focus = FOCUS.map((r) => ({ shot: r.shot, ...(point(r.in) && { in: [...r.in] }), ...(point(r.out) && { out: [...r.out] }), ...(r.jolt && { jolt: true }), ...(r.carry && { carry: r.carry }) }));
        s.cues = { shots: film, elements, sounds, ducks, contacts, camera, views, beats, blocking, ...(focus.length && { focus }), ...(diagnostics.length && { diagnostics }), peak: peak ? peak.frame : null };
      }],
    ],

    draw(g, s, _t, clock) {
      // THE GROUND: the part of every frame that never changes, drawn once.
      layer(g, s, 'ground', [0, 0, W, H], ground);
      const f = clock.frame;
      const view = viewAt(s.cues.camera, f);
      const shot = s.cues.shots.find((x) => x.start <= f && f < x.end)?.name;
      for (const e of s.cues.elements) {
        if (f < e.enter || f >= e.exit || !Object.hasOwn(PAINT, e.name)) continue;
        if (typeof PAINT[e.name] !== 'function') throw new Error('PAINT needs a function for ' + called(e.name));
        if (e.shots && !e.shots.includes(shot)) continue;
        const depth = e.depth === undefined ? 1 : e.depth;
        g.save();
        g.translate(W / 2, H / 2);
        const k = view.zoom * view.dolly ** depth;
        g.scale(k, k);
        g.translate(-(W / 2 + (view.x - W / 2) * depth), -(H / 2 + (view.y - H / 2) * depth));
        PAINT[e.name](g, s, e, { u: span(e.enter, e.exit - 1, f), since: (f - e.enter) / HZ }, clock);
        g.restore();
      }
    },

    sound(ctx, s, timeline) {
      const R = rng(s.seed);
      const dry = ctx.createGain();
      const buildSpace = (name, opts) => {
        if (opts && (opts.reverb || opts.kind === 'reverb')) {
          const { kind: _k, reverb: sub, ...rest } = opts;
          return reverb(ctx, R, name, sub && typeof sub === 'object' ? sub : rest);
        }
        return room(ctx, R, name, opts);
      };
      const DIRECT_SYNTHS = { struck, subtractive, formant, bowed, reed, impact, drum, shaker, friction, bubble, wind, texture, chip };
      const applyGain = (src, keysList) => {
        if (!keysList) return src;
        const g = ctx.createGain();
        g.gain.value = keysList[0][1];
        keysList.forEach(([k, val], j) => g.gain[j ? 'linearRampToValueAtTime' : 'setValueAtTime'](val, k / timeline.hz));
        src.connect(g);
        return g;
      };
      const applyScale = (src, scale) => {
        if (scale === 1) return src;
        const g = ctx.createGain();
        g.gain.value = scale;
        src.connect(g);
        return g;
      };
      const applyPan = (src, pan, at) => {
        const p = ctx.createStereoPanner();
        if (Array.isArray(pan)) {
          p.pan.value = pan[0][1];
          p.pan.setValueAtTime(pan[0][1], at);
          for (const [dt, v] of pan) p.pan.linearRampToValueAtTime(v, at + dt);
        } else p.pan.value = pan;
        src.connect(p);
        return p;
      };
      // ROOM under null, then each place's room or reverb.
      const halls = new Map([[null, buildSpace('room', ROOM)],
        ...Object.entries(ROOMS).map(([place, opts]) => [place, buildSpace(`room ${place}`, opts)])]);
      const out = ctx.createGain();
      if (!timeline.loop) {
        out.gain.setValueAtTime(1, Math.max(0, timeline.duration - 0.08));
        out.gain.linearRampToValueAtTime(0, timeline.duration);
      }
      sumInto(ctx, [dry, ...halls.values()], out);
      out.connect(ctx.destination);
      const voices = [], music = [];
      const sends = new Map([...halls.keys()].map((place) => [place, []]));
      const musicSends = new Map([...halls.keys()].map((place) => [place, []]));
      for (const c of s.cues.sounds) {
        const at = c.frame / timeline.hz;
        if (c.foley) {
          const wetBus = ctx.createGain();
          const mapped = c.foley.map((sub, k) => ({
            ...sub,
            name: sub.name || `${c.name} foley ${k}`,
            at: at + (sub.dt ?? 0),
            ...(c.offscreen && { pan: c.pan }),
            wet: sub.wet ?? c.wet ?? (sub.distance != null ? undefined : SEND),
          }));
          if (c.offscreen && c.wet === undefined) {
            const farWet = SEND + (1 - SEND) * c.offscreen.distance;
            mapped.forEach((item, k) => {
              if (c.foley[k].wet == null && c.foley[k].distance == null) item.wet = farWet;
            });
          }
          const renderedFoley = foley(ctx, R, mapped, { room: wetBus, roomConnected: true, duration: timeline.duration });
          const distScale = c.offscreen?.distance > 0 ? 10 ** (-0.75 * c.offscreen.distance) : 1;
          (c.role ? music : voices).push(applyGain(applyScale(renderedFoley.node, distScale), c.gain));
          (c.role ? musicSends : sends).get(c.room).push(applyGain(applyScale(wetBus, distScale), c.gain));
          continue;
        }
        if (c.custom && !Object.hasOwn(CUSTOM_SOUNDS, c.custom.name)) throw new Error('Missing CUSTOM_SOUNDS entry for ' + called(c.custom.name));
        const synthEntry = Object.entries(DIRECT_SYNTHS).find(([k]) => c[k]);
        const raw = c.ambience ? ambience(ctx, R, c.name, at, c.ambience) : c.pluck ? pluck(ctx, R, c.name, at, c.pluck)
          : c.voice ? voice(ctx, R, c.name, at, c.voice)
            : c.instrument ? playInstrument(ctx, R, c.name, at, c.instrument.kind, c.instrument)
              : c.custom ? CUSTOM_SOUNDS[c.custom.name](ctx, R, c.name, at, c.custom)
                : synthEntry[1](ctx, R, c.name, at, c[synthEntry[0]]);
        const hasOwnPan = Boolean(c.voice || (c.instrument && (c.instrument.kind !== 'pluck' || c.instrument.panned === true)));
        const pannedNode = c.pan != null && !hasOwnPan ? applyPan(raw, c.pan, at) : raw;
        const v = !c.voice && c.offscreen?.distance > 0 ? applyScale(pannedNode, 10 ** (-0.75 * c.offscreen.distance)) : pannedNode;
        const level = applyGain(v, c.gain);
        const send = ctx.createGain();
        const far = c.ambience ? 0 : SEND + (1 - SEND) * (c.voice?.distance || 0);
        const offFar = !c.voice && c.offscreen ? SEND + (1 - SEND) * c.offscreen.distance : far;
        send.gain.value = c.wet === undefined ? offFar : c.wet;
        const panned = c.voice ? (c.voice.pan ?? 0)
          : (c.pan != null && !hasOwnPan ? c.pan : (c.instrument && (c.instrument.kind !== 'pluck' || c.instrument.panned === true) && c.instrument.pan ? c.instrument.pan : null));
        if (c.voice || panned !== null) {
          Object.assign(send, { channelCount: 1, channelCountMode: 'explicit' });
          const base = send.gain.value;
          const undo = (pan) => base / Math.sin(((pan + 2) * Math.PI) / 4);
          const pan = panned ?? 0;
          if (Array.isArray(pan)) {
            send.gain.value = undo(pan[0][1]);
            send.gain.setValueAtTime(undo(pan[0][1]), at);
            for (const [t, p] of pan) send.gain.linearRampToValueAtTime(undo(p), at + t);
          } else send.gain.value = undo(pan);
        } else if (c.ambience?.grains?.noise) {
          Object.assign(send, { channelCount: 1, channelCountMode: 'explicit' }).gain.value /= Math.sqrt((1 + 2 / Math.PI) / 2);
        }
        level.connect(send);
        (c.role ? music : voices).push(level);
        (c.role ? musicSends : sends).get(c.room).push(send);
      }
      // THE DUCK: the music's dry sum and each room's music sends pass a gain of
      // their own that dips under the caused sounds.
      const under = (nodes) => {
        if (!nodes.length || !s.cues.ducks.length) return nodes;
        const dip = duck(ctx, s.cues.ducks, { ...DUCK, length: timeline.duration });
        sumInto(ctx, nodes, dip);
        return [dip];
      };
      sumInto(ctx, [...voices, ...under(music)], dry);
      for (const [place, hall] of halls) sumInto(ctx, [...sends.get(place), ...under(musicSends.get(place))], hall);
    },
  };
}

module.exports = { filmScaffold, shotDuration };
