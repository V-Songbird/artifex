// FILM SCAFFOLD -- frame-quantised shot, camera, element and sound cue tables.
//
// Copy beside a piece, rename, and populate the tables needed by the piece.
// Empty slots draw and sound nothing. `state.cues` exposes `shots`, `elements`,
// `sounds`, `ducks`, `contacts`, `camera`, `views`, `beats`, `blocking`, optional
// `focus` and `diagnostics`, and `peak` for `contact-sheet.js` strips (`--shots`,
// `--cuts`, `--contacts`, `--plan`, `--sound`, `--two-values`; an optional
// `// two values: <darkL> <lightL>` comment sets default `--two-values`, see
// skills/artifex/reference/films.md#colour-across-the-film).

'use strict';

const { filmScaffold, shotDuration } = require('artifex/core/film-scaffold.js');
// Import time helpers when authored tracks or paint callbacks need them:
// const { span, ease, keys } = require('artifex/core/time.js');

const W = 1280;
const H = 720;
const HZ = 24;

// THE SHOTS, in seconds, in playing order: [name, seconds]. They fill the film.
const SHOTS = [['first', 4]];
const DUR = shotDuration(SHOTS);

// THE TEMPO, to try a blocked shot faster or slower: { shot name: factor }.
// 0.75 plays the shot in three quarters of its time, 1.3 in 1.3 times it.
// Keep writing every table in the seconds above, as if TEMPO were empty:
// "write the cues" retimes them once, before they round to frames. The factor
// scales the shot's length and the cue tables' times inside it, from the
// shot's start: each element's enter, exit and keys, each beat, camera key,
// contact and sound, a sound's lead, trail and gain keys, and an ambience's length. Every
// later time moves by the change in the shot's length, and a time on a shot's
// start lands on its cut. What runs in seconds keeps its speed: the
// life.since and the clock a paint is given, a voice's shape, and an
// ambience's grain rate keys and fades (each fade halves to fit a length
// shortened under twice it). So time a move meant to scale with the shot from
// life.u or the row's keys, not from life.since. FOCUS names shots, so it
// needs no retiming. Empty, every cue stays where its table puts it. A name
// that is not a shot, or a factor that is not a positive finite number, is
// refused.
//   { first: 0.75 },
const TEMPO = {};

// THE HORIZON, in design units: the y of the eye's level, for a level view.
// null leaves it out; anything else that is not a finite number is refused at
// build, whatever the rows give. A row that stands on the ground gives `foot`,
// the design y its feet touch, and may give `tall`, its height over the eye's
// (default 1, its top on the horizon): the build keeps `height`,
// (foot - HORIZON) * tall, on the row for its paint, and refuses feet on or
// above the horizon, which float. See Camera and framing in the skill's films
// reference.
//   300,
const HORIZON = null;

// THE CUE TABLE: one row for each thing that lasts on screen, a figure, a prop
// or a place, never a pose or an action: how a thing looks at a beat is its
// state, which its paint reads from the beats. A row needs a unique name, a
// non-blank string or a Symbol, which sounds and contacts cite as their cause; two rows share
// one only when no frame shows both: one exits on or before the frame the other
// enters, as a thing that changes layer does, or no shot shows both. Every thing a beat changes is a
// row, above all the ones the story turns on. Each row says when the thing
// enters and when it EXITS, in seconds from the film's start. A row without an
// exit is refused: a thing leaves when its job ends, and so is an exit or an
// enter that is given and is not a finite number of seconds (null counts as
// left out). `exit: DUR` keeps one to the last frame on purpose. `shots` lists the shots it is seen in, by name;
// left out, it is seen in every shot between its entry and exit. The build
// refuses a `shots` that is not a list, an empty list, and a shot that does
// not play between the row's entry and exit, and a hole in the list. Its paint,
// sounds, contacts and beats see it only there. Add any fields your paint
// reads, such as where it goes or how it moves. `depth` (default 1) is how far
// the camera's travel moves it: 0 stays put like a sky at infinity, 1 moves
// with the subject's plane, above 1 passes nearer. It also sets how much a
// CAMERA dolly scales it, by dolly to the power of its depth: depth 3 under
// dolly 1.15 scales by about 1.52. A thing standing on the
// ground gives `foot` and `tall` against THE HORIZON. `keys` holds a moving
// thing's parts, one track each by name, every track a list of [frame, value]
// or [frame, value, rate] for core/time.js's keys, which paint reads. Parts
// that all key on the same frames move as one stiff piece, and two tracks with
// the same frames, values and rates of their moves move as twins (the rate of
// the last key, of a key cut on its frame or of a key that starts a hold
// shapes no move), so the build warns of each:
// offset the frames of some parts, and vary one of the twins. A light is a row
// too: its level, or where it points, is a keys track its paint and the lit
// layers read; a sound meets a switch through a `cause` naming the row, and
// only a switch that changes the scene's state is also a beat. Two keys on one
// frame switch it on that frame, and the build warns, once per frame, of a
// switch with neither a beat on its row nor a sound its row causes on that
// frame, where the row is seen on that frame and the one before; where that
// frame is the first the row is seen on, frame 0 included, it warns that the
// switch is never seen. A row that takes over from another of its name seen
// on the frame before, within a shot, continues it: a track is a switch there
// when the new row's value on that frame, after any cut of its own there,
// differs beyond float rounding from the value the earlier row carries onto it
// before any cut of the earlier row there. Keys round to whole frames after THE TEMPO, as
// beats and sounds do, and these warnings read the rounded keys; two keys on
// different frames that round to one frame are refused, and so are two on one
// frame before the film, where the first never plays. A thing that returns from scene to
// scene and ages, breaks or grows can list its `states` in order, each with the
// signs its paint draws (grown, worn, cracked, loose or missing parts) and the
// shots that show it; a shot between two states may blend them. Draw how long a
// state has lasted as a trace, such as a pale patch where something hung. The
// build refuses a `states` that is not a list, a state that is not an object
// (a hole in the list counts as one), one whose `shots` is left out, is not a
// list or is empty, one that names a shot the
// film does not have, one that
// plays outside the row's entry and exit, or one that the row's own `shots`
// list leaves out; check on a shot strip that each row shows its state.
//   { name: 'a', enter: 0.5, exit: 3.2 },
//   { name: 'fence', enter: 0, exit: DUR, states: [{ shots: ['first'], signs: ['whole'] }, { shots: ['later'], signs: ['slat missing', 'leans', 'pale gap where the slat was'] }] },
//   { name: 'c', enter: 0, exit: DUR, keys: { upper: [[0, 0], [10, 1]], lower: [[3, 0], [14, 0.6]] } },
//   { name: 'b', enter: 0, exit: DUR, shots: ['first'] },
//   { name: 'hills', enter: 0, exit: DUR, depth: 0.3 },
//   { name: 'post', enter: 0, exit: DUR, foot: 610, tall: 0.95 },
//   { name: 'light', enter: 0, exit: DUR, keys: { level: [[0, 0.2], [60, 0.2], [60, 1], [90, 0.9]] } },
const ELEMENTS = [];

// THE BEATS, in seconds, in playing order:
// { at, intensity, element, changes, knows, asks, answers, rise, forward }.
// `intensity` in [0, 1] sets `s.cues.peak` (see
// skills/artifex/reference/films.md#plan-intensity-with-the-story). `element`
// names an on-screen ELEMENTS row and `changes` is a non-empty description.
// Post-cut settle (< 6 frames at 24 fps), `asks`/`answers`/`LEFT_OPEN` matching,
// monotonic `rise`, > W / 3 `FOCUS` eye jumps, and missing or off-screen sound
// causes are opt-in diagnostics controlled by `LINT` (`false` records
// `s.cues.diagnostics` quietly, `'warn'` also calls `console.warn`, `'error'`
// or `true` throws).
const BEATS = [];
const LEFT_OPEN = null;
const LINT = false;

// WHERE THE EYE IS on each shot's first and last frame, in design units:
// { shot, in: [x, y], out: [x, y] }, by the shot's name. Across a cut the eye
// lands near where it left: the build carries each point through THE CAMERA
// TRACK on that frame, at depth 1, and a shot whose `in` lands on screen more
// than a third of the frame's width from where the last shot's `out` left
// it is refused unless it is marked `jolt: true`, kept for a heavy beat. A
// CAMERA cut inside a shot is held to the same third, for the point between
// that shot's in and out at the cut, unless a key after its first is marked
// `jump: true` (see THE CAMERA TRACK). A jolt in the first quarter of a second
// after the cut before it, between SHOTS or a CAMERA cut, is refused too: the
// eye is still finding that shot. So is a cut, between SHOTS or a CAMERA cut,
// in the jolt's own first quarter of a second: a jolt shot holds that long.
// The rows go to s.cues.focus, for contact-sheet.js <piece> --cuts; a film
// with no row keeps no focus key. A cut with a shot that has no row is not checked. `carry: 'in'` or
// `carry: 'out'` leaves only the cut into or out of that shot unchecked, for a
// motion carried across it, and drops the point that cut would use. A carry
// needs a cut to carry (not 'in' on the first shot or 'out' on the last) and
// leaves out the point it drops. A jolt is about the cut into its shot, so a
// jolt row may carry 'out' and not 'in'. A shot has one row.
//   { shot: 'first', in: [420, 300], out: [700, 340] },
const FOCUS = [];

// THE LINE OF ATTENTION and where the subjects stand, per shot, in design
// units: { shot, marks: { name: [x, y], ... }, line: [name, name], cross }.
// `marks` gives each subject's design point at depth 1, by any name. `line`
// names the two marks the line of attention runs between: two subjects that
// face each other, or where the action starts and where it goes. From shot to
// shot, the two ends of one line (the same two names) keep their left-to-right
// order on screen. A shot that shows them the other way round views the line
// from the wrong side, unless its row names the crossing the beat sheet plans
// with `cross: true`. A shot whose ends are under a twentieth of the frame's
// width apart on screen is head-on, and the next shot may take either side.
// THE CAMERA TRACK pans and scales the plane at depth 1 and never mirrors it,
// so the order on screen is the marks' order in design units: place the marks
// where each shot shows its subjects. A shot with no row is not checked. A row
// that names no shot, a second row for one shot, a mark that is not [x, y], a
// line that is not two different names of its marks, and a cross other than
// true are refused. contact-sheet.js <piece> --plan draws the marks and lines
// and names a shot on the wrong side; the build does not check the side.
// Where the subject travels towards a goal, give the goal a mark too and note
// on each row whether it shows: in view, far, hidden or behind the subject. At
// the crisis it is not in plain view; nothing checks it. See
// skills/artifex/reference/films.md#plan-the-film and
// skills/artifex/reference/films.md#continuity.
//   { shot: 'first', marks: { a: [420, 520], b: [860, 500] }, line: ['a', 'b'] },
const BLOCKING = [];

// THE CAMERA TRACK: the design point at the frame's centre and the zoom, each
// key at a second from the film's start: { at, x, y, zoom, dolly }. The view moves
// from rest to rest between keys, zoom and dolly by ratio. A key that pans and
// changes scale moves its x, y in a straight line on screen from where the key
// before shows it to the centre (see viewAt), so a target in frame there stays
// in frame through a deep zoom. It holds before the first and after the
// last; two keys at one second cut the framing, and two keys at seconds that
// round to one frame, after THE TEMPO, are refused, as are two keys on frame 0,
// where no cut is counted. Keys at one second make one cut, from the view
// before it to the last key's. `jump: true` on any key of a cut after its
// first lets the eye jump more than a third of the frame there (see WHERE THE EYE IS); it
// is refused on a key that is not on the frame of the key before it, and
// refused as anything but true on one that is. Empty, the view stays on the
// design box. Start each move on a cause on screen and land it on a planned
// frame. Travel moves each element by its depth, which is a track; for a pan,
// which moves every layer alike, leave every depth at 1. `zoom` is the lens: it
// scales every layer alike. `dolly` (default 1) is a push-in or pull-back: it
// scales the subject's plane, depth 1, by that much, and each element by dolly
// to the power of its depth, so a near element grows more than a far one and a
// sky at depth 0 not at all. Keep zoom at one value through a dolly. A dolly
// that is not a positive finite number is refused. Each key states the whole
// view: a field it leaves out takes its default, never the previous key's value
// (x the frame's centre W / 2, y H / 2, zoom 1, dolly 1), so repeat every held
// value on each later key or the camera eases back to the default. A pull-back
// below 1 shrinks every layer above depth 0 and shows THE GROUND at the
// frame's edges: paint those layers wider than the frame. THE GROUND stays fixed: paint what the view should
// cross as an element. A key's `y` is already a y parallax, a crane: it moves
// each element by its depth, as `x` does. A pitch (tilt) is not a key field;
// one you add is optional: interpolate it in viewAt with x and y, add it as
// one y shift every depth takes alike in both onScreen and draw's per-element
// transform, so contacts and WHERE THE EYE IS stay where draw paints (--plan
// still shows the untilted track). Every element, a painted horizon included,
// takes the shift through that transform; foot values and THE HORIZON stay in
// level-view design units, which the build checks. A camera angle swept as a look
// can instead be a `params` entry read in draw.
// Draw the track over the place before you show the
// film: node "<library root>/tools/contact-sheet.js" "./my-piece.cjs" --plan
// See Camera and framing in the skill's films reference.
//   { at: 1, x: 640, y: 360, zoom: 1 }, { at: 2.5, x: 820, y: 330, zoom: 1.6 },
//   { at: 0.5, x: 640, y: 360, dolly: 1 }, { at: 3.5, x: 640, y: 360, dolly: 1.15 },
const CAMERA = [];

// THE SOUNDS: each row gives `at` (seconds), optional `cause` (on-screen element
// or shot name; missing or off-screen cause is recorded under `LINT`) or
// `offscreen: { side, distance }` (supported on every sound engine key), optional `lead`,
// `trail`, `wet`, `pan` (-1..1 or [[dt, pan], ...]), `gain` ([[seconds, gain], ...]),
// `role` ('music' or 'sting'), and exactly one sound engine key from core/sound.js,
// core/instruments.js or CUSTOM_SOUNDS: `voice`, `ambience`, `pluck`, `struck`,
// `subtractive`, `formant`, `bowed`, `reed`, `impact`, `drum`, `shaker`,
// `friction`, `bubble`, `wind`, `texture`, `chip`, `foley` (list of
// `{ dt?, name?, pan?, wet?, distance?, mass?, impact | friction | drum | texture | bubble }` cues),
// `instrument` (`{ kind, pitch?, length?, velocity?, level?, pan?, ... }` for
// core/instruments.js), or `custom` (`{ name, peak?, length?, hold?, ... }`
// invoking `CUSTOM_SOUNDS[name](ctx, R, rowName, at, spec)`).
const SOUNDS = [];
const CUSTOM_SOUNDS = {};

// THE CONTACTS: every planned touch, at the second the two outlines first meet,
// by the element that touches and at its design point [x, y] on that frame.
//   { at: 1.25, cause: 'a', x: 512, y: 600 },
const CONTACTS = [];

// THE ROOM (or FDN reverb when `kind: 'reverb'` or `reverb: { ... }` is given)
// and default wet send `SEND`. `ROOMS` maps place element names to room/reverb specs.
const ROOM = { size: 1.6 };
const SEND = 0.25;

// THE DUCK: core/sound.js ducking options dipping `music` and `sting` rows under
// caused non-ambience sounds (`null` disables ducking).
const DUCK = { depth: 6, threshold: 0.05, attack: 0.03, release: 0.35 };

const ROOMS = {};

// THE GROUND stays fixed behind the camera. Replace this with a function
// (g, state) that paints the full frame once, independent of time.
const GROUND = (g) => { g.fillStyle = '#808080'; g.fillRect(0, 0, W, H); };

// WHAT PAINTS EACH ELEMENT, by name: paint(g, state, element, life, clock).
// `life.u` runs from 0 on its first frame to 1 on its last, `life.since` is
// seconds since it entered; time its moves from them with core/time.js. A second
// row of one name restarts both from 0, so time a move across rows from clock.frame.
// THE TEMPO does not retime the clock: a move timed from clock.frame keeps its
// speed when a factor changes, so time one meant to scale from the row's keys.
// Keys sit on film frames, not the row's own, and THE TEMPO retimes them: for a
// move across rows that scales, give both rows the same track and read it with
// keys(element.keys.<track>)(clock.frame).
const PAINT = {};

module.exports = {
  name: 'film-scaffold',
  seed: 1,
  params: {},
  finish: null,
  ...filmScaffold({
    W, H, HZ, SHOTS, DUR, TEMPO, HORIZON, ELEMENTS, BEATS, LEFT_OPEN, LINT, FOCUS, BLOCKING, CAMERA,
    SOUNDS, CUSTOM_SOUNDS, CONTACTS, ROOM, SEND, DUCK, ROOMS, PAINT, GROUND,
  }),
};
