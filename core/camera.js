// Camera rig: one continuous view over flat planes at different depths.
//
// Each plane is drawn in its own flat coordinates and the rig gives the
// transform that places it on the frame: how far the focal length draws it, how
// much a sideways move shifts it, how a move in depth grows it and how a roll
// turns it. Moves chain, each from where the last one landed, and the rig says
// what part of a plane the frame shows, so the paint can reach every corner.
// Pure functions, no canvas.
//
// Picture x grows right and y down, as on a canvas. Depth grows away from the
// viewer: at rest the plane at depth 0 is drawn at its design size and the eye
// sits `focal` before it. A move in z takes the eye towards the planes. A
// positive roll turns the camera clockwise, so the picture turns the other way.
//
// Nothing here knows what a piece depicts.

'use strict';

const { flow } = require('./time.js');

const show = (v) => (Array.isArray(v) ? `[${v.join(', ')}]` : String(v));

// Array.from fills holes, which `every` would skip.
const numbers = (v, n) => Array.isArray(v) && v.length === n && Array.from(v).every(Number.isFinite);

const isBox = (v) => numbers(v, 4) && v[2] > 0 && v[3] > 0;

function finite(who, what, v) {
  if (!Number.isFinite(v)) throw new TypeError(`${who}: the ${what} must be a finite number, got ${show(v)}`);
}

/**
 * A camera over planes at any depth: `rig({ focal, frame, moves, start, panDepth })`.
 *
 * `focal` is the focal length in design units, `frame` the box [x, y, w, h] the
 * view fills. `moves` is [[time, [x, y, z, roll]], ...], each a CHANGE from
 * where the move before it landed, roll in radians; `start` (default all 0) is
 * the view before the first. A move's time and the moments asked for share one
 * unit, seconds or frames; `duration` is the sum of the times.
 *
 * Each channel is one `flow` track, so it keeps its speed through a joint where
 * it keeps moving the same way. It rests at both ends of the chain, where it
 * turns back and beside a move that leaves it still. No move takes its own
 * rate, which would stop or jump the view at the joints.
 *
 * With `panDepth` null, x and y are design units. At z 0 such a move shifts
 * plane 0 the same on screen at any focal length, and every other plane
 * differently. With a `panDepth`, each move's x and y are instead shares of the
 * frame's WIDTH, both of them, as the plane at that depth shows them, so the
 * distance travelled scales with the field of view. A move that changes only x
 * and y shows exactly its share in total at any focal length, whatever z moves
 * came before. Where a chain moves only x and y on one z, the speed matches at
 * every instant too. A move that also changes z uses the distance half way
 * through, so its travel on screen is approximate. `start` is never scaled.
 *
 * `viewAt(time)` is the absolute [x, y, z, roll], held outside the chain.
 * `planeAt(time, depth)` is the plane's six-number transform, for
 * `g.transform(...)`, or null once the eye has reached or passed the plane.
 * `frameBoundsAt(time, depth, box)` is what the frame shows of that plane.
 */
function rig(opts) {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError(`rig: needs { focal, frame, moves, start, panDepth }, got ${show(opts)}`);
  }
  const { focal, frame, moves = [], start = [0, 0, 0, 0], panDepth = null } = opts;
  if (!Number.isFinite(focal) || focal <= 0) throw new RangeError(`rig: focal must be a finite number above 0, got ${show(focal)}`);
  if (!isBox(frame)) throw new RangeError(`rig: frame must be [x, y, w, h], finite with a positive size, got ${show(frame)}`);
  if (!numbers(start, 4)) throw new TypeError(`rig: start must be four finite numbers, [x, y, z, roll], got ${show(start)}`);
  if (panDepth !== null && !Number.isFinite(panDepth)) throw new TypeError(`rig: panDepth must be null or a finite depth, got ${show(panDepth)}`);
  if (!Array.isArray(moves)) throw new TypeError(`rig: moves must be a list of [time, [x, y, z, roll]], got ${show(moves)}`);
  const [left, top, w, h] = frame;
  const cx = left + w / 2;
  const cy = top + h / 2;

  let elapsed = 0;
  let landing = [...start];
  const knots = landing.map((v) => [[0, v]]);
  for (let i = 0; i < moves.length; i++) {
    const move = moves[i];
    if (!Array.isArray(move) || move.length !== 2) throw new TypeError(`rig: move ${i} must be [time, [x, y, z, roll]], got ${show(move)}`);
    const [time, by] = move;
    if (!Number.isFinite(time) || time <= 0) throw new RangeError(`rig: move ${i} must last a positive, finite time, got ${show(time)}`);
    if (!numbers(by, 4)) throw new TypeError(`rig: move ${i} must change by four finite numbers, [x, y, z, roll], got ${show(by)}`);
    const step = [...by];
    if (panDepth !== null) {
      const before = focal + panDepth - landing[2];
      const after = before - by[2];
      if (!(before > 0 && after > 0)) {
        throw new RangeError(`rig: move ${i} puts the eye ${Math.min(before, after)} before the panDepth plane; keep that plane in front of the eye`);
      }
      // w / focal is twice the tangent of half the field of view.
      const perShare = (w / focal) * ((before + after) / 2);
      step[0] *= perShare;
      step[1] *= perShare;
    }
    landing = landing.map((v, c) => v + step[c]);
    elapsed += time;
    if (![elapsed, ...landing].every(Number.isFinite)) throw new RangeError(`rig: move ${i} adds up past the largest number; use smaller moves and times`);
    landing.forEach((v, c) => knots[c].push([elapsed, v]));
  }
  const tracks = knots.map(flow);

  const view = (who, time) => {
    finite(who, 'time', time);
    return tracks.map((track) => track(time));
  };
  // The view and how large it draws a plane, or null from the eye back.
  const seen = (who, time, depth) => {
    const v = view(who, time);
    finite(who, 'depth', depth);
    const distance = focal + depth - v[2];
    return distance > 0 ? [...v, focal / distance] : null;
  };

  return Object.freeze({
    duration: elapsed,
    viewAt: (time) => Object.freeze(view('viewAt', time)),
    planeAt(time, depth = 0) {
      const at = seen('planeAt', time, depth);
      if (!at) return null;
      const [x, y, , roll, k] = at;
      const a = k * Math.cos(roll);
      const c = k * Math.sin(roll);
      return Object.freeze([a, -c, c, a, cx - a * (cx + x) - c * (cy + y), cy + c * (cx + x) - a * (cy + y)]);
    },
    /**
     * The part of a plane the frame shows, in the plane's own coordinates, or
     * null where `planeAt` is: frozen `{ corners, bounds, covered }`. `corners`
     * are the frame's, clockwise on the frame from its top left, `bounds` the
     * upright box [x, y, w, h] that holds them all. Under a roll that box is
     * larger than the frame. `covered` says whether `box` holds every corner,
     * and is null without one. A box equal to `bounds` covers: each side may
     * fall short by rounding, 1e-12 of the larger absolute coordinate
     * of `bounds` on that axis.
     *
     * It answers for one moment: ask on every drawn frame, since a roll in the
     * middle of a move can need more than either end. It knows only the rig, so
     * any transform outside it, such as a shake, needs its own margin.
     */
    frameBoundsAt(time, depth = 0, box = null) {
      const at = seen('frameBoundsAt', time, depth);
      if (box !== null && !isBox(box)) throw new RangeError(`frameBoundsAt: box must be null or [x, y, w, h], finite with a positive size, got ${show(box)}`);
      if (!at) return null;
      const [x, y, , roll, k] = at;
      const [cos, sin] = [Math.cos(roll) / k, Math.sin(roll) / k];
      const corners = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([u, v]) => Object.freeze([
        cx + x + (cos * u - sin * v) / 2,
        cy + y + (sin * u + cos * v) / 2,
      ]));
      const xs = corners.map((p) => p[0]);
      const ys = corners.map((p) => p[1]);
      const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      let covered = null;
      if (box) {
        // Rounding must not fail a box equal to `bounds`. The room for it comes
        // from the bounds on one axis, so a huge box hides no gap on either.
        const holds = (lo, size, from, to) => {
          const slack = 1e-12 * Math.max(Math.abs(from), Math.abs(to));
          return lo <= from + slack && lo + size >= to - slack;
        };
        covered = holds(box[0], box[2], x0, x1) && holds(box[1], box[3], y0, y1);
      }
      return Object.freeze({ corners: Object.freeze(corners), bounds: Object.freeze([x0, y0, x1 - x0, y1 - y0]), covered });
    },
  });
}

module.exports = { rig };
