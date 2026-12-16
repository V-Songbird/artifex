// Interactive pieces: a session, its input log, and the film a session makes.
//
// The picture on tick n is draw(state_n, n / hz), where state_n is the solved
// state stepped n times, each step handed the inputs that landed in its tick.
// Nothing else enters: no wall clock, no unseeded generator, no device data.
// So the same seed, parameters and log give the same session on every run in
// the same engine, and the log is at once the save file, the replay recipe
// and the film script.
//
// Nothing here knows what a piece depicts or what game it plays.

'use strict';

const { validate, solve, clockAt, PieceError, SESSION, VERSION } = require('./piece.js');
const { rng } = require('./rand.js');
const { digest: bytesDigest } = require('./image.js');
const { sumInto, voice, pluck, formant, bowed, reed, impact, shaker, friction, bubble, wind, chip, ambience, room } = require('./sound.js');

// A session's bounds. A log is data a person or a file hands in, so it is
// capped; one hour at 60 ticks a second is the longest session that runs again.
const MAX_EVENTS = 50000;
const MAX_TICKS = 216000;
const MIN_TARGET_PX = 24;
const MAX_TARGETS = 256;
const MAX_LIVE_CUES = 24;
const POINTER = ['down', 'move', 'up'];
const TARGET_KEYS = ['name', 'label', 'x', 'y', 'w', 'h', 'cx', 'cy', 'r', 'points'];
const PANEL_KEYS = ['title', 'body', 'rows', 'actions'];
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const isProtoKey = (k) => PROTO_KEYS.has(k) || Object.hasOwn(Object.prototype, k);

const refuse = (cause) => new PieceError('play: ' + cause);

/** Why `row`, a log row, is malformed, or null: [tick, down | move | up, x, y], [tick, 'key', key, down] or [tick, 'action', target, action]. */
function rowShape(row) {
  const kind = row[1];
  if (POINTER.includes(kind)) {
    return row.length === 4 && Number.isFinite(row[2]) && Number.isFinite(row[3]) ? null : `a ${kind} row is [tick, '${kind}', x, y]`;
  }
  if (kind === 'key') {
    return row.length === 4 && typeof row[2] === 'string' && row[2].length >= 1 && row[2].length <= 32 && typeof row[3] === 'boolean'
      ? null : "a key row is [tick, 'key', key, down]";
  }
  if (kind === 'action') {
    return row.length === 4 && typeof row[2] === 'string' && row[2].trim().length >= 1 && row[2].length <= 64
      && typeof row[3] === 'string' && row[3].trim().length >= 1 && row[3].length <= 64
      ? null : "an action row is [tick, 'action', target, action]";
  }
  return null;
}

/** The input `e` as a log row at `tick`, after checking its shape and that `p` listens to it. */
function rowOf(e, i, tick, p) {
  if (!e || typeof e !== 'object') throw refuse(`input ${i} must be an object`);
  const pointer = POINTER.includes(e.kind);
  if (!pointer && e.kind !== 'key' && e.kind !== 'action') {
    throw refuse(`input ${i} has kind ${JSON.stringify(e.kind)}; an input is down, move or up with x and y, or key with key and down, or action with target and action`);
  }
  if (e.kind === 'action') {
    if (!p.play.panel) throw refuse(`input ${i} is a panel action and ${p.name} declares no play.panel`);
    if (!p.play.inputs.includes('pointer')) throw refuse(`input ${i} is a pointer input and ${p.name} listens only to ${p.play.inputs.join(' and ')}`);
    const row = [tick, 'action', e.target, e.action];
    if (rowShape(row)) throw refuse(`input ${i}, an action, needs non-empty target and action names of at most 64 characters`);
    return row;
  }
  const need = pointer ? 'pointer' : 'key';
  if (!p.play.inputs.includes(need)) throw refuse(`input ${i} is a ${need} input and ${p.name} listens only to ${p.play.inputs.join(' and ')}`);
  if (pointer && !(Number.isFinite(e.x) && Number.isFinite(e.y))) throw refuse(`input ${i}, a ${e.kind}, needs finite x and y in design units`);
  const row = pointer ? [tick, e.kind, e.x, e.y] : [tick, 'key', e.key, e.down];
  if (rowShape(row)) throw refuse(`input ${i}, a key, needs the key's name, 1 to 32 characters, and down true or false`);
  return row;
}

/** A row as the input step is handed: a fresh object, so step cannot change the log. */
const inputOf = (row) => {
  if (row[1] === 'key') return { kind: 'key', key: row[2], down: row[3] };
  if (row[1] === 'action') return { kind: 'action', target: row[2], action: row[3] };
  return { kind: row[1], x: row[2], y: row[3] };
};

/** Rows with each run of moves folded to its last move: within one tick only where the pointer ended counts. */
function folded(rows) {
  return rows.filter((row, i) => !(row[1] === 'move' && rows[i + 1] && rows[i + 1][1] === 'move'));
}

// DECLARED TARGETS. An interactive piece may declare play.targets(state, t)
// returning named regions in design units with labels: one source for pointer
// hit-testing, cursor state, keyboard/AT focus mirroring, <24px target-size
// reporting, and headless automatic sessions.

/** Inline ray-cast point-in-polygon so core/play.js stays lean with no extra imports. */
function pointInPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

/** Validate and copy the target list returned by `fn(state, t)`. */
function evalTargets(fn, state, t) {
  if (!Number.isFinite(t)) throw refuse(`targets: t must be a finite number, got ${t}`);
  const raw = fn(state, t);
  if (!Array.isArray(raw)) throw refuse('play.targets(state, t) must return an array of target regions');
  if (raw.length > MAX_TARGETS) throw refuse(`play.targets returned ${raw.length} targets, more than the ${MAX_TARGETS} allowed`);
  const seen = new Set(), out = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw refuse(`target ${i} must be an object with name, label and one shape`);
    }
    const extra = Object.keys(item).filter((k) => !TARGET_KEYS.includes(k));
    if (extra.length) throw refuse(`target ${i}: unknown key(s): ${extra.join(', ')}`);
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 64) {
      throw refuse(`target ${i}.name must be a non-empty string of at most 64 characters`);
    }
    if (seen.has(item.name)) throw refuse(`target ${i}: duplicate target name ${JSON.stringify(item.name)}`);
    seen.add(item.name);
    if (typeof item.label !== 'string' || !item.label.trim() || item.label.length > 120) {
      throw refuse(`target ${i} (${item.name}): label must be a non-empty string of at most 120 characters`);
    }
    const hasRect = item.x !== undefined || item.y !== undefined || item.w !== undefined || item.h !== undefined;
    const hasCircle = item.cx !== undefined || item.cy !== undefined || item.r !== undefined;
    const hasPoly = item.points !== undefined;
    const kinds = (hasRect ? 1 : 0) + (hasCircle ? 1 : 0) + (hasPoly ? 1 : 0);
    if (kinds !== 1) {
      throw refuse(`target ${i} (${item.name}) must declare exactly one shape: rect { x, y, w, h }, circle { cx, cy, r }, or polygon { points }`);
    }
    if (hasRect) {
      if (!(Number.isFinite(item.x) && Number.isFinite(item.y) && Number.isFinite(item.w) && Number.isFinite(item.h) && item.w > 0 && item.h > 0)) {
        throw refuse(`target ${i} (${item.name}): rect requires finite x, y and positive w, h`);
      }
      out.push({ name: item.name, label: item.label, x: item.x, y: item.y, w: item.w, h: item.h });
    } else if (hasCircle) {
      if (!(Number.isFinite(item.cx) && Number.isFinite(item.cy) && Number.isFinite(item.r) && item.r > 0)) {
        throw refuse(`target ${i} (${item.name}): circle requires finite cx, cy and positive r`);
      }
      out.push({ name: item.name, label: item.label, cx: item.cx, cy: item.cy, r: item.r });
    } else {
      if (!Array.isArray(item.points) || item.points.length < 3
        || !item.points.every((pt) => Array.isArray(pt) && pt.length === 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))) {
        throw refuse(`target ${i} (${item.name}): polygon requires points as at least 3 [x, y] finite pairs`);
      }
      out.push({ name: item.name, label: item.label, points: item.points.map(([px, py]) => [px, py]) });
    }
  }
  return out;
}

/** Validated target regions of `piece` at `(state, t)`, or `[]` when `play.targets` is omitted. */
function targetsAt(piece, state, t = 0) {
  const p = playable(piece);
  return p.play.targets ? evalTargets(p.play.targets, state, t) : [];
}

/** True when design-unit point `(x, y)` lies inside target `item`. */
function inTarget(item, x, y) {
  if (item.w !== undefined) return x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h;
  if (item.r !== undefined) return (x - item.cx) * (x - item.cx) + (y - item.cy) * (y - item.cy) <= item.r * item.r;
  return pointInPoly(x, y, item.points);
}

/** Topmost (painter's order: last match wins) target name hit by `(x, y)`, or `null`. */
function hitTarget(targets, x, y) {
  if (!Array.isArray(targets) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  for (let i = targets.length - 1; i >= 0; i--) {
    if (inTarget(targets[i], x, y)) return targets[i].name;
  }
  return null;
}

/** Axis-aligned bounding box `{ x, y, w, h }` of one validated target in design units. */
function targetBounds(item) {
  if (item.w !== undefined) return { x: item.x, y: item.y, w: item.w, h: item.h };
  if (item.r !== undefined) return { x: item.cx - item.r, y: item.cy - item.r, w: item.r * 2, h: item.r * 2 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [px, py] of item.points) {
    if (px < x0) x0 = px;
    if (py < y0) y0 = py;
    if (px > x1) x1 = px;
    if (py > y1) y1 = py;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Representative interior point `{ x, y }` of a target for activation and automatic play. */
function targetCenter(item) {
  if (!item || typeof item !== 'object') throw refuse('targetCenter: expected a target region');
  if (item.w !== undefined) return { x: item.x + item.w / 2, y: item.y + item.h / 2 };
  if (item.r !== undefined) return { x: item.cx, y: item.cy };
  const pts = item.points;
  let area2 = 0, cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const cross = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    area2 += cross;
    cx += (pts[j][0] + pts[i][0]) * cross;
    cy += (pts[j][1] + pts[i][1]) * cross;
  }
  if (Math.abs(area2) > 1e-9) {
    cx /= 3 * area2;
    cy /= 3 * area2;
    if (pointInPoly(cx, cy, pts)) return { x: cx, y: cy };
  }
  // Concave fallback: midpoint of the longest horizontal interior span across candidate scanlines.
  const ys = [...new Set(pts.map((p) => p[1]))].sort((a, b) => a - b);
  const probes = [];
  for (let i = 0; i + 1 < ys.length; i++) probes.push((ys[i] + ys[i + 1]) / 2);
  let best = null, bestSpan = -1;
  for (const sy of probes) {
    const xs = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const x1 = pts[j][0], y1 = pts[j][1], x2 = pts[i][0], y2 = pts[i][1];
      if ((y1 > sy) !== (y2 > sy)) xs.push(x1 + ((sy - y1) * (x2 - x1)) / (y2 - y1));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k], mx = (xs[k] + xs[k + 1]) / 2;
      if (span > bestSpan && pointInPoly(mx, sy, pts)) { bestSpan = span; best = { x: mx, y: sy }; }
    }
  }
  if (best) return best;
  const b = targetBounds(item);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

/**
 * An unoccluded interior hit point `{ x, y }` for target `name` among `targets`
 * (painter's order), preferring `targetCenter`, then sampling a 7x7 interior
 * grid inside its bounding box. Returns `null` when the target is absent or
 * completely covered by later targets.
 */
function hitPoint(targets, name) {
  if (!Array.isArray(targets) || typeof name !== 'string') return null;
  const item = targets.find((t) => t.name === name);
  if (!item) return null;
  const pt = targetCenter(item);
  if (hitTarget(targets, pt.x, pt.y) === item.name) return pt;
  const b = targetBounds(item);
  for (let iy = 1; iy <= 7; iy++) {
    for (let ix = 1; ix <= 7; ix++) {
      const x = b.x + (b.w * ix) / 8, y = b.y + (b.h * iy) / 8;
      if (hitTarget(targets, x, y) === item.name) return { x, y };
    }
  }
  return null;
}

/** Validate and copy the detail card returned by `play.panel(state, target)`. */
function evalPanel(fn, state, targetName) {
  if (typeof targetName !== 'string' || !targetName.trim() || targetName.length > 64) {
    throw refuse('panel: target must be a non-empty target name of at most 64 characters');
  }
  const raw = fn(state, targetName);
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw refuse('play.panel(state, target) must return { title, body?, rows?, actions? } or null');
  }
  const extra = Object.keys(raw).filter((k) => !PANEL_KEYS.includes(k));
  if (extra.length) throw refuse(`play.panel: unknown key(s): ${extra.join(', ')}`);
  if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 120) {
    throw refuse('play.panel: title must be a non-empty string of at most 120 characters');
  }
  const out = { title: raw.title };
  if (raw.body !== undefined && raw.body !== null) {
    if (typeof raw.body !== 'string' || raw.body.length > 600) {
      throw refuse('play.panel: body must be a string of at most 600 characters');
    }
    if (raw.body) out.body = raw.body;
  }
  if (raw.rows !== undefined && raw.rows !== null) {
    if (!Array.isArray(raw.rows) || raw.rows.length > 16) {
      throw refuse('play.panel: rows must be a list of at most 16 [label, value] pairs');
    }
    out.rows = raw.rows.map((pair, idx) => {
      if (!Array.isArray(pair) || pair.length !== 2) throw refuse(`play.panel: rows[${idx}] must be [label, value]`);
      const [lbl, val] = pair;
      if (typeof lbl !== 'string' || !lbl.trim() || lbl.length > 80) {
        throw refuse(`play.panel: rows[${idx}] label must be a non-empty string of at most 80 characters`);
      }
      const valText = typeof val === 'number' && Number.isFinite(val) ? String(val) : val;
      if (typeof valText !== 'string' || valText.length > 160) {
        throw refuse(`play.panel: rows[${idx}] value must be a finite number or string of at most 160 characters`);
      }
      return [lbl, valText];
    });
  } else {
    out.rows = [];
  }
  if (raw.actions !== undefined && raw.actions !== null) {
    if (!Array.isArray(raw.actions) || raw.actions.length > 8) {
      throw refuse('play.panel: actions must be a list of at most 8 { name, label } buttons');
    }
    const seen = new Set();
    out.actions = raw.actions.map((act, idx) => {
      if (!act || typeof act !== 'object' || Array.isArray(act)) {
        throw refuse(`play.panel: actions[${idx}] must be { name, label }`);
      }
      const actExtra = Object.keys(act).filter((k) => k !== 'name' && k !== 'id' && k !== 'label');
      if (actExtra.length) throw refuse(`play.panel: actions[${idx}] unknown key(s): ${actExtra.join(', ')}`);
      if (act.name !== undefined && act.id !== undefined && act.name !== act.id) {
        throw refuse(`play.panel: actions[${idx}] cannot give differing name and id`);
      }
      const actName = act.name !== undefined ? act.name : act.id;
      if (typeof actName !== 'string' || !actName.trim() || actName.length > 64) {
        throw refuse(`play.panel: actions[${idx}].name must be a non-empty string of at most 64 characters`);
      }
      if (seen.has(actName)) throw refuse(`play.panel: duplicate action name ${JSON.stringify(actName)}`);
      seen.add(actName);
      if (typeof act.label !== 'string' || !act.label.trim() || act.label.length > 80) {
        throw refuse(`play.panel: actions[${idx}].label must be a non-empty string of at most 80 characters`);
      }
      return { name: actName, label: act.label };
    });
  } else {
    out.actions = [];
  }
  return out;
}

/** Validated detail card of `piece` for `targetName` at `state`, or `null`. */
function panelAt(piece, state, targetName) {
  const p = playable(piece);
  return p.play.panel ? evalPanel(p.play.panel, state, targetName) : null;
}

/**
 * Reduced-motion-aware 2.5D pointer camera/layer parallax offset `{ x, y, normX, normY, at(depth) }`.
 * Returns zero offset whenever `opt.reducedMotion` is true or `pointer` is null/undefined.
 */
function pointerParallax(pointer, size, opt = {}) {
  const sw = Array.isArray(size) ? size[0] : size && size.w;
  const sh = Array.isArray(size) ? size[1] : size && size.h;
  if (!(Number.isFinite(sw) && sw > 0 && Number.isFinite(sh) && sh > 0)) {
    throw refuse('pointerParallax: size must be { w, h } or [w, h] with positive finite dimensions');
  }
  size = { w: sw, h: sh };
  if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) {
    throw refuse('pointerParallax: opt must be an options object');
  }
  const maxOffset = opt.maxOffset !== undefined ? opt.maxOffset : opt.maxShift !== undefined ? opt.maxShift : 16;
  const { reducedMotion = false, deadzone = 0, curve = 1, clamp = true } = opt;
  let maxX, maxY;
  if (Array.isArray(maxOffset)) {
    if (maxOffset.length !== 2 || !maxOffset.every((v) => Number.isFinite(v) && v >= 0)) {
      throw refuse('pointerParallax: maxOffset must be a non-negative number or [maxX, maxY]');
    }
    [maxX, maxY] = maxOffset;
  } else if (Number.isFinite(maxOffset) && maxOffset >= 0) {
    maxX = maxOffset; maxY = maxOffset;
  } else {
    throw refuse('pointerParallax: maxOffset must be a non-negative number or [maxX, maxY]');
  }
  if (typeof reducedMotion !== 'boolean') throw refuse('pointerParallax: reducedMotion must be true or false');
  if (!(Number.isFinite(deadzone) && deadzone >= 0 && deadzone < 1)) {
    throw refuse('pointerParallax: deadzone must be in [0, 1)');
  }
  if (!(Number.isFinite(curve) && curve > 0)) {
    throw refuse('pointerParallax: curve must be a positive finite number');
  }
  if (typeof clamp !== 'boolean') throw refuse('pointerParallax: clamp must be true or false');

  const zero = { x: 0, y: 0, normX: 0, normY: 0, at: () => [0, 0] };
  if (reducedMotion || pointer === null || pointer === undefined) return zero;
  let px, py;
  if (Array.isArray(pointer)) {
    if (pointer.length < 2 || !Number.isFinite(pointer[0]) || !Number.isFinite(pointer[1])) {
      throw refuse('pointerParallax: pointer must be { x, y }, [x, y] or null');
    }
    [px, py] = pointer;
  } else if (typeof pointer === 'object' && Number.isFinite(pointer.x) && Number.isFinite(pointer.y)) {
    px = pointer.x; py = pointer.y;
  } else {
    throw refuse('pointerParallax: pointer must be { x, y }, [x, y] or null');
  }

  let nx = (px - size.w * 0.5) / (size.w * 0.5);
  let ny = (py - size.h * 0.5) / (size.h * 0.5);
  if (clamp) {
    nx = Math.min(1, Math.max(-1, nx));
    ny = Math.min(1, Math.max(-1, ny));
  }
  const shapeAxis = (v) => {
    const a = Math.abs(v);
    if (a <= deadzone) return 0;
    const u = (a - deadzone) / (1 - deadzone);
    const bounded = clamp ? Math.min(1, u) : u;
    return Math.sign(v) * (curve === 1 ? bounded : Math.pow(bounded, curve));
  };
  nx = shapeAxis(nx);
  ny = shapeAxis(ny);
  const x = nx * maxX, y = ny * maxY;
  return {
    x, y, normX: nx, normY: ny,
    at(depth = 1) {
      if (!Number.isFinite(depth)) throw refuse('pointerParallax.at: depth must be a finite number');
      return [x * depth, y * depth];
    },
  };
}

/**
 * Report every target whose bounding box width or height is under `minSize`
 * design-independent pixels (default 24). Informational only: never throws on
 * small targets.
 */
function smallTargets(targets, minSize = MIN_TARGET_PX) {
  if (!Number.isFinite(minSize) || minSize <= 0) throw refuse('smallTargets: minSize must be a positive finite number');
  if (!Array.isArray(targets)) return [];
  const out = [];
  for (const item of targets) {
    const b = targetBounds(item);
    if (b.w < minSize || b.h < minSize) {
      out.push({ name: item.name, label: item.label, w: +b.w.toFixed(2), h: +b.h.toFixed(2) });
    }
  }
  return out;
}

// SOUND CUES. step pushes rows onto state.cues.sounds, { tick, name, and one
// of the CUE_KINDS below with that function's spec },
// with optional `wet` from 0 to 1 sending it to the session's room and optional
// `pan` from -1 to 1 placing it across stereo. The page plays each row as it
// arrives; an export renders them all offline. The row is data: a session keeps
// a copy of each as it is pushed.
const CUE_KINDS = Object.freeze({ voice, pluck, formant, bowed, reed, impact, shaker, friction, bubble, wind, chip, ambience });
const CUE_KEYS = Object.freeze(['tick', 'name', 'wet', 'pan', ...Object.keys(CUE_KINDS)]);
const CUE_FADE = 0.08;
const CUE_FALL = Math.log(1000);
const CUE_MATERIAL_TD = Object.freeze({ rubber: 10 ** 0.46, wood: 10 ** 0.5, glass: 10 ** 2.1, steel: 10 ** 2.65 });

/**
 * Pure estimate `{ duration, level, hold }` (seconds, linear peak, seconds
 * held before decay) for one sound cue row across all `CUE_KINDS`, used by
 * live voice stealing to prune finished cues and drop the oldest quietest cue
 * first without altering `cueNode` or `renderCues`.
 */
function cueEstimate(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw refuse('cueEstimate: expected a sound cue object');
  const kind = Object.keys(CUE_KINDS).find((k) => Object.hasOwn(row, k) && row[k] !== undefined);
  if (!kind || !row[kind] || typeof row[kind] !== 'object' || Array.isArray(row[kind])) {
    throw refuse(`cueEstimate: cue must hold one of ${Object.keys(CUE_KINDS).join(', ')}`);
  }
  const spec = row[kind];
  const levelOf = (v, def = 1) => (Number.isFinite(v) && v >= 0 ? v : def);
  const pos = (v, def) => (Number.isFinite(v) && v > 0 ? v : def);
  const nonNeg = (v, def) => (Number.isFinite(v) && v >= 0 ? v : def);

  if (kind === 'voice') {
    const attack = pos(spec.attack, 0.005);
    const hold = nonNeg(spec.hold, 0);
    const decay = pos(spec.decay, 1);
    const damp = nonNeg(spec.damp, 0.5);
    const level = levelOf(spec.level, 1);
    const velocity = levelOf(spec.velocity, 1);
    const distance = nonNeg(spec.distance, 0);
    const loud = level * velocity * 10 ** (-0.75 * Math.min(1, distance));
    const partials = Array.isArray(spec.partials) && spec.partials.length ? spec.partials : [[1, 1]];
    let end = 0, bodyPeak = 0, held = 0;
    for (const p of partials) {
      if (!Array.isArray(p)) continue;
      const ratio = pos(p[0], 1), amt = levelOf(p[1], 0);
      if (loud * amt > 0) {
        end = Math.max(end, attack + hold + decay / ratio ** damp + CUE_FADE);
        bodyPeak += amt * velocity ** (Math.max(0, ratio - 1) / 2);
        held = Math.max(held, attack + hold);
      }
    }
    const strike = spec.strike && typeof spec.strike === 'object' ? spec.strike : {};
    const strikeLevel = levelOf(strike.level, 0);
    if (loud * velocity * strikeLevel > 0) end = Math.max(end, pos(strike.length, 0.03) + CUE_FADE);
    const tail = spec.tail && typeof spec.tail === 'object' ? spec.tail : {};
    const tailLevel = levelOf(tail.level, 0);
    if (loud * tailLevel > 0) {
      const rise = nonNeg(tail.rise, 0);
      end = Math.max(end, rise + pos(tail.length, 1.5) + CUE_FADE);
      if (rise > 0) held = Math.max(held, rise);
    }
    const duration = Math.max(CUE_FADE, end);
    return { duration, level: loud * Math.max(bodyPeak, strikeLevel * velocity, tailLevel), hold: Math.min(duration, held) };
  }
  if (kind === 'pluck') {
    return { duration: pos(spec.decay, 1) + CUE_FADE, level: levelOf(spec.level, 1), hold: 0 };
  }
  if (kind === 'formant' || kind === 'bowed' || kind === 'reed') {
    const defs = kind === 'formant' ? [0.05, 0.45, 0.25] : kind === 'bowed' ? [0.08, 0.5, 0.28] : [0.04, 0.5, 0.18];
    const attack = pos(spec.attack, defs[0]);
    const holdLen = nonNeg(spec.hold, defs[1]);
    const decay = pos(spec.decay, defs[2]);
    return { duration: attack + holdLen + decay + CUE_FADE, level: levelOf(spec.level, 1) * levelOf(spec.velocity, 1), hold: attack + holdLen };
  }
  if (kind === 'impact') {
    const velocity = levelOf(spec.velocity, 1);
    let maxDecay = 0.2;
    if (Array.isArray(spec.modes) && spec.modes.length) {
      maxDecay = 0;
      for (const m of spec.modes) if (Array.isArray(m) && Number.isFinite(m[1]) && m[1] > maxDecay) maxDecay = m[1];
      if (!(maxDecay > 0)) maxDecay = 0.2;
    } else if (Number.isFinite(spec.pitch) && spec.pitch > 0) {
      const mat = spec.material || 'wood';
      const td = pos(spec.td, Object.hasOwn(CUE_MATERIAL_TD, mat) ? CUE_MATERIAL_TD[mat] : CUE_MATERIAL_TD.wood);
      const minRatio = Array.isArray(spec.ratios) && spec.ratios.length
        ? Math.min(...spec.ratios.filter((r) => Number.isFinite(r) && r > 0))
        : 1;
      maxDecay = Math.min(30, Math.max(0.001, (CUE_FALL * td) / (spec.pitch * (Number.isFinite(minRatio) && minRatio > 0 ? minRatio : 1))));
    }
    if (nonNeg(spec.sub, 0) > 0) maxDecay = Math.max(maxDecay, 0.24);
    const push = spec.hardness === undefined
      ? pos(spec.contact, 0.002) * (2 - Math.min(1, velocity))
      : (spec.hardness > 0.7 ? 0.02 : 0.005);
    return { duration: push + maxDecay + CUE_FADE, level: levelOf(spec.level, 1) * velocity, hold: 0 };
  }
  if (kind === 'bubble') {
    const level = levelOf(spec.level, 1);
    if (spec.rate !== undefined) {
      const duration = pos(spec.length, CUE_FADE);
      return { duration, level, hold: duration };
    }
    const radius = pos(spec.radius, 2.5);
    const f0 = 3260 / radius;
    const d0 = Math.PI * f0 * (0.013 + 0.00045 * Math.sqrt(f0));
    return { duration: CUE_FALL / d0 + CUE_FADE, level, hold: 0 };
  }
  if (kind === 'ambience') {
    const bed = levelOf(spec.level, 0.05);
    const grain = spec.grains && typeof spec.grains === 'object' ? levelOf(spec.grains.level, 0) : 0;
    const duration = pos(spec.length, 2);
    return { duration, level: Math.max(bed, grain), hold: duration };
  }
  const duration = pos(spec.length, CUE_FADE);
  return { duration, level: levelOf(spec.level, 1), hold: duration };
}

/** Why `row`, pushed while tick `tick` played, is not a sound cue, or null. */
function cueShape(row, tick) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return `a cue is { tick, name, ${Object.keys(CUE_KINDS).join(' | ')} }`;
  const extra = Object.keys(row).filter((k) => !CUE_KEYS.includes(k));
  if (extra.length) return `unknown key(s): ${extra.join(', ')}; known: tick, name, wet, pan, and one of ${Object.keys(CUE_KINDS).join(', ')}`;
  if (!(Number.isInteger(row.tick) && row.tick >= tick && row.tick <= MAX_TICKS)) return `its tick must be a whole number from the tick it was pushed in, ${tick}, to ${MAX_TICKS}, got ${row.tick}`;
  if (!(typeof row.name === 'string' && row.name.length >= 1 && row.name.length <= 64)) return 'its name must be 1 to 64 characters, the address of its seeded noise';
  const kinds = Object.keys(CUE_KINDS).filter((k) => Object.hasOwn(row, k) && row[k] !== undefined);
  if (kinds.length !== 1) return `it must hold exactly one of ${Object.keys(CUE_KINDS).join(', ')}, got ${kinds.length ? kinds.join(' and ') : 'none'}`;
  const spec = row[kinds[0]];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return `its ${kinds[0]} must be the object ${kinds[0]}() takes`;
  if (row.wet !== undefined && !(Number.isFinite(row.wet) && row.wet >= 0 && row.wet <= 1)) return `its wet must be from 0 to 1, got ${row.wet}`;
  if (row.pan !== undefined && !(Number.isFinite(row.pan) && row.pan >= -1 && row.pan <= 1)) return `its pan must be from -1 to 1, got ${row.pan}`;
  return null;
}

/** The cue's sound started at `at` seconds on `ctx`: its kind's function, its noise from `R` under its name, panned when `row.pan` is non-zero. */
function cueNode(ctx, R, row, at) {
  const kind = Object.keys(CUE_KINDS).find((k) => Object.hasOwn(row, k) && row[k] !== undefined);
  if (row.pan !== undefined && !(Number.isFinite(row.pan) && row.pan >= -1 && row.pan <= 1)) {
    throw refuse(`cue ${row.name}: pan must be from -1 to 1, got ${row.pan}`);
  }
  const spec = kind === 'voice' && row.pan && row[kind].pan === undefined
    ? { ...row[kind], pan: row.pan }
    : row[kind];
  const src = CUE_KINDS[kind](ctx, R, row.name, at, spec);
  if (!row.pan || (kind === 'voice' && row[kind].pan === undefined)) return src;
  const panner = ctx.createStereoPanner();
  panner.pan.value = row.pan;
  src.connect(panner);
  return panner;
}

/**
 * Every cue in `rows` rendered into `ctx`, each at its tick / hz seconds, those
 * before `duration` only: their dry sum and the room's, a seeded room named
 * 'room' fed by each cue's `wet` share, both into the destination. Every input
 * takes at most two, so the same cues render the same bytes. `R` is the
 * session's seeded source.
 */
function renderCues(ctx, R, rows, hz, duration) {
  const dry = [], sends = [];
  for (const row of rows) {
    const at = row.tick / hz;
    if (at >= duration) continue;
    const v = cueNode(ctx, R, row, at);
    dry.push(v);
    if (row.wet) {
      const send = ctx.createGain();
      send.gain.value = row.wet;
      v.connect(send);
      sends.push(send);
    }
  }
  const parts = [];
  if (dry.length) { const sum = ctx.createGain(); sumInto(ctx, dry, sum); parts.push(sum); }
  if (sends.length) { const r = room(ctx, R, 'room'); sumInto(ctx, sends, r); parts.push(r); }
  sumInto(ctx, parts, ctx.destination);
}

/** The validated piece, refusing one without play by name. */
function playable(piece) {
  const p = validate(piece);
  if (!p.play) throw refuse(`${p.name} declares no play, so it has no session; add play: { step } to make it interactive`);
  return p;
}

/**
 * A new session of `piece` at `seed` with `params`: the solved state at tick
 * 0, which `advance(inputs)` steps one tick, recording `inputs` in the log.
 * Returns { piece, solved, state, tick, log, sounds, reducedMotion, advance,
 * describe, save }; `piece` is the validated piece, and drawing it from
 * `solved` at tick / hz, with `reducedMotion`, draws the session as it stands.
 * `sounds` holds a copy of every cue pushed onto state.cues.sounds so far, by
 * the build or a step, in order. `opt.reducedMotion` is the player's wish for
 * still idle motion, which the saved session keeps. A build that fails is
 * refused with the stage that threw.
 */
function session(piece, seed, params, opt = {}) {
  const p = playable(piece);
  const solved = solve(p, seed, params);
  const e = solved.stages.error;
  if (e) throw Object.assign(refuse(`build stage "${e.stage}" (${e.at + 1} of ${e.of}) threw: ${e.message}`), { buildError: true });
  const R = rng(solved.seed);
  const s = {
    piece: p, solved, state: solved.state, tick: 0, log: [], sounds: [], reducedMotion: !!opt.reducedMotion,
    advance(inputs = []) {
      if (!Array.isArray(inputs)) throw refuse('advance takes a list of inputs, [] for a tick with none');
      const tick = s.tick + 1;
      if (tick > MAX_TICKS) throw refuse(`a session runs at most ${MAX_TICKS} ticks`);
      const rows = folded(inputs.map((input, i) => rowOf(input, i, tick, p)));
      if (s.log.length + rows.length > MAX_EVENTS) throw refuse(`a session's log holds at most ${MAX_EVENTS} inputs`);
      let stepInputs;
      if (p.play.targets) {
        const live = rows.some((r) => POINTER.includes(r[1])) ? evalTargets(p.play.targets, solved.state, tick / p.play.hz) : null;
        stepInputs = rows.map((row) => (POINTER.includes(row[1])
          ? { kind: row[1], x: row[2], y: row[3], target: hitTarget(live, row[2], row[3]) }
          : inputOf(row)));
      } else {
        stepInputs = rows.map(inputOf);
      }
      p.play.step(solved.state, stepInputs, tick, R);
      heard(tick);
      // Logged once the tick is played, so a step that throws leaves the log saveable at the last good tick.
      s.log.push(...rows);
      s.tick = tick;
      return s;
    },
    targets: (t = s.tick / p.play.hz) => (p.play.targets ? evalTargets(p.play.targets, solved.state, t) : []),
    panel: (target) => (p.play.panel ? evalPanel(p.play.panel, solved.state, target) : null),
    describe: () => (p.play.describe ? String(p.play.describe(solved.state)) : null),
    // The saved session: the solve's manifest fields, then the tick rate, the ticks played and the log.
    save: () => ({ ...solved.manifest, hz: p.play.hz, ticks: s.tick, log: s.log.map((row) => row.slice()), ...(s.reducedMotion && { reducedMotion: true }) }),
  };
  // The cues pushed since the last look, checked and copied; the list only grows.
  function heard(tick) {
    const cues = solved.state && solved.state.cues;
    const rows = cues && cues.sounds;
    if (rows === undefined || rows === null) return;
    if (!Array.isArray(rows)) throw refuse('state.cues.sounds must be a list of sound cues');
    if (rows.length < s.sounds.length) throw refuse(`state.cues.sounds only grows, and tick ${tick} left ${rows.length} of its ${s.sounds.length} cues`);
    for (let i = s.sounds.length; i < rows.length; i++) {
      const bad = cueShape(rows[i], tick);
      if (bad) throw refuse(`sound cue ${i}, pushed at tick ${tick}: ${bad}`);
      s.sounds.push(JSON.parse(JSON.stringify(rows[i])));
    }
  }
  heard(0);
  return s;
}

/** Throws naming the first way `file` is not a session of `p` (validated, with play); never runs any of it. */
function checkSession(p, file) {
  const no = (cause) => new PieceError('session: ' + cause);
  if (!file || typeof file !== 'object' || Array.isArray(file)) throw no('a session is a JSON object, as the page\'s save session writes it');
  if (file.piece !== p.name) throw no(`the session is of piece ${JSON.stringify(file.piece)}, not ${p.name}`);
  if (file.artifex !== VERSION) throw no(`the session was made by artifex ${JSON.stringify(file.artifex)} and this is ${VERSION}; run it with that version`);
  if (file.hz !== p.play.hz) throw no(`the session ticks ${JSON.stringify(file.hz)} times a second and ${p.name} ticks ${p.play.hz}`);
  if (!file.size || file.size.w !== p.size.w || file.size.h !== p.size.h) {
    throw no(`the session was played at ${JSON.stringify(file.size)} and ${p.name} draws at ${JSON.stringify({ w: p.size.w, h: p.size.h })}`);
  }
  if (!(Number.isInteger(file.seed) && file.seed >= 0 && file.seed <= 0xffffffff)) throw no('seed must be an integer in [0, 2^32-1]');
  if (!file.params || typeof file.params !== 'object' || Array.isArray(file.params)) throw no('params must be an object of declared parameters');
  for (const [k, v] of Object.entries(file.params)) {
    if (isProtoKey(k) || !Object.hasOwn(p.params, k)) throw no(`unknown param: ${k}. Declared: ${Object.keys(p.params).join(', ') || '(none)'}`);
    const d = p.params[k];
    if (!(Number.isFinite(v) && v >= d.min && v <= d.max)) throw no(`params.${k} must be a finite number in [${d.min}, ${d.max}], got ${v}`);
  }
  if (!(Number.isInteger(file.ticks) && file.ticks >= 0 && file.ticks <= MAX_TICKS)) throw no(`ticks must be a whole number from 0 to ${MAX_TICKS}`);
  if (file.reducedMotion !== undefined && file.reducedMotion !== true) throw no('reducedMotion is true when the session was played with reduced motion, and absent otherwise');
  const log = file.log;
  if (!Array.isArray(log)) throw no('log must be a list of [tick, kind, ...values] rows');
  if (log.length > MAX_EVENTS) throw no(`log holds ${log.length} rows, more than the ${MAX_EVENTS} a session may`);
  for (let i = 0; i < log.length; i++) {
    const row = log[i];
    if (!Array.isArray(row) || !Number.isInteger(row[0])) throw no(`log row ${i} must be [tick, kind, ...values] with a whole tick`);
    if (row[0] < 1) throw no(`log row ${i} is at tick ${row[0]}; ticks start at 1`);
    if (row[0] > file.ticks) throw no(`log row ${i} is at tick ${row[0]}, after the session's ${file.ticks} ticks`);
    if (i && row[0] < log[i - 1][0]) throw no(`log row ${i} is at tick ${row[0]}, before row ${i - 1}'s tick ${log[i - 1][0]}; rows are in tick order`);
    if (!POINTER.includes(row[1]) && row[1] !== 'key' && row[1] !== 'action') throw no(`log row ${i} has kind ${JSON.stringify(row[1])}; a row is down, move, up, key or action`);
    const bad = rowShape(row);
    if (bad) throw no(`log row ${i}: ${bad}`);
    if (row[1] === 'action' && !p.play.panel) throw no(`log row ${i} is a panel action and ${p.name} declares no play.panel`);
    const need = row[1] === 'key' ? 'key' : 'pointer';
    if (!p.play.inputs.includes(need)) throw no(`log row ${i} is a ${need} input and ${p.name} listens only to ${p.play.inputs.join(' and ')}`);
  }
}

/** The log's rows grouped by tick: rows[k] lists the inputs of tick k. */
function byTick(log) {
  const at = new Map();
  for (const row of log) {
    if (!at.has(row[0])) at.set(row[0], []);
    at.get(row[0]).push(inputOf(row));
  }
  return at;
}

/**
 * Run the saved session `file` of `piece` again, tick by tick from its seed
 * and parameters, calling `onTick(session)` at tick 0 and after every tick.
 * Returns the session at its last tick. The file is checked by shape first,
 * and only its numbers and names are read. `opt.params`, when given, overrides
 * `file.params` (merged over `file.params`, validated against `piece.params`),
 * so a live session can run again with new parameters and the same seed,
 * reducedMotion and log. `opt.maxMs`, when given (positive finite number), is
 * checked between replayed ticks after `solve` finishes (using `opt.now` or
 * `performance.now`), throwing `PieceError` with `code: 'RERUN_TIMEOUT'` if
 * exceeded before reaching `file.ticks` (never interrupting a single long
 * solve or step, and keeping a replay that already reached `file.ticks`).
 */
function rerun(piece, file, onTick = null, opt = {}) {
  const p = playable(piece);
  checkSession(p, file);
  if (opt !== undefined && opt !== null && (typeof opt !== 'object' || Array.isArray(opt))) {
    throw refuse('rerun: options must be an object, such as { params, maxMs }');
  }
  const opts = opt || {};
  const extra = Object.keys(opts).filter((k) => k !== 'params' && k !== 'maxMs' && k !== 'now');
  if (extra.length) throw refuse(`rerun: unknown option(s): ${extra.join(', ')}; known: params, maxMs, now`);
  if (opts.params !== undefined && (!opts.params || typeof opts.params !== 'object' || Array.isArray(opts.params))) {
    throw refuse('rerun: params must be an object of declared parameters');
  }
  if (opts.maxMs !== undefined && !(typeof opts.maxMs === 'number' && Number.isFinite(opts.maxMs) && opts.maxMs > 0)) {
    throw refuse(`rerun: maxMs must be a positive finite number, got ${opts.maxMs}`);
  }
  if (opts.now !== undefined && typeof opts.now !== 'function') {
    throw refuse('rerun: now must be a function');
  }
  const params = opts.params !== undefined ? { ...file.params, ...opts.params } : file.params;
  const s = session(p, file.seed, params, { reducedMotion: !!file.reducedMotion });
  const rows = byTick(file.log);
  const clock = opts.now || (() => performance.now());
  const maxMs = opts.maxMs;
  const t0 = maxMs !== undefined ? clock() : 0;
  if (onTick) onTick(s);
  while (s.tick < file.ticks) {
    s.advance(rows.get(s.tick + 1) || []);
    if (onTick) onTick(s);
    if (s.tick < file.ticks && maxMs !== undefined && clock() - t0 > maxMs) {
      throw Object.assign(refuse(`rerun exceeded ${maxMs} ms at tick ${s.tick} of ${file.ticks}`), { code: 'RERUN_TIMEOUT' });
    }
  }
  return s;
}

/** The digest of a session's log, as its films and stills record it: over its JSON text's UTF-16 code units, low byte first, so no encoder is needed. */
function digest(log) {
  const text = JSON.stringify(log), units = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    units[2 * i] = c & 255;
    units[2 * i + 1] = c >> 8;
  }
  return bytesDigest(units);
}

/**
 * The film of the saved session `file` of `piece`: a validated piece with a
 * timeline of `(file.ticks + 1) / hz` seconds at `opt.fps` frames per second
 * (default `piece.play.hz`, one frame per tick), at the session's seed and
 * parameters, carrying any declared `finish`. Each frame draws at
 * `clock.seconds` with the session stepped to `floor(clock.seconds * hz)` and
 * sub-tick time passed through (`opt.subTick`, default `true`), so custom frame
 * rates and shutter exposures sample smoothly inside and across ticks; passing
 * `subTick: false` holds each frame at `tick / hz` for replaying pre-sub-tick
 * shuttered session exports. Every film, still and replay tool takes it as any
 * piece with a timeline, and its manifest records the session as
 * `{ hz, ticks, digest, file?, fps?, subTick?, reducedMotion? }` (`fps` only
 * when it differs from `hz`; `subTick: true` when the piece declares
 * `finish.shutter`). Each solve of the film steps a session of its own,
 * forward to the tick asked for, and runs again from tick 0 for an earlier
 * one. A session whose steps pushed sound cues makes a film with a soundtrack:
 * every cue, rendered by renderCues, so the export levels it as any film's.
 */
function film(piece, file, name = null, opt = {}) {
  const p = playable(piece);
  checkSession(p, file);
  if (opt !== undefined && opt !== null && (typeof opt !== 'object' || Array.isArray(opt))) {
    throw refuse('film: options must be an object, such as { fps }');
  }
  const opts = opt || {};
  const extra = Object.keys(opts).filter((k) => k !== 'fps' && k !== 'subTick');
  if (extra.length) throw refuse(`film: unknown option(s): ${extra.join(', ')}; known: fps, subTick`);
  const { hz } = p.play, rows = byTick(file.log), reducedMotion = !!file.reducedMotion;
  const fps = opts.fps === undefined ? hz : opts.fps;
  if (!(typeof fps === 'number' && Number.isFinite(fps) && fps > 0)) {
    throw refuse(`film: fps must be a positive finite number, got ${opts.fps}`);
  }
  if (opts.subTick !== undefined && typeof opts.subTick !== 'boolean') {
    throw refuse(`film: subTick must be a boolean, got ${opts.subTick}`);
  }
  const subTick = opts.subTick !== false;
  const info = {
    hz, ticks: file.ticks, digest: digest(file.log),
    ...(name && { file: name }),
    ...(fps !== hz && { fps }),
    ...(subTick && p.finish && p.finish.shutter && { subTick: true }),
    ...(reducedMotion && { reducedMotion }),
  };
  const params = {};
  for (const [k, d] of Object.entries(p.params)) params[k] = { ...d, value: Object.hasOwn(file.params, k) ? file.params[k] : d.value };
  const cursors = new WeakMap();
  // The cues are the session's: played once to its end, here, to find them.
  const cues = rerun(p, file).sounds;
  return validate({
    [Symbol.for('artifex.sourceDigest')]: p[Symbol.for('artifex.sourceDigest')],
    name: p.name, size: { w: p.size.w, h: p.size.h }, seed: file.seed, params, outputs: p.outputs.slice(),
    ...(p.images && { images: p.images }),
    ...(p.finish && { finish: p.finish }),
    time: { duration: (file.ticks + 1) / hz, hz: fps },
    state: () => ({ [SESSION]: { ...info } }),
    ...(cues.length && { sound: (ctx, state, timeline) => renderCues(ctx, rng(state.seed), cues, hz, timeline.duration) }),
    draw(surface, state, t, clock) {
      const seconds = Math.max(0, clock.seconds);
      const targetTick = subTick || fps !== hz
        ? Math.min(file.ticks, Math.floor(seconds * hz + 1e-9))
        : Math.min(file.ticks, clock.frame);
      let s = cursors.get(state);
      if (!s || s.tick > targetTick) cursors.set(state, s = session(p, state.seed, state.params, { reducedMotion }));
      while (s.tick < targetTick) s.advance(rows.get(s.tick + 1) || []);
      const drawSeconds = subTick ? seconds : targetTick / hz;
      const inner = clockAt(p, drawSeconds, { reducedMotion });
      if (inner.tick > file.ticks) inner.tick = inner.frame = file.ticks;
      p.draw(surface, s.state, drawSeconds, inner);
    },
  });
}

/**
 * Synthesize a deterministic session for an interactive piece that declares
 * `play.targets(state, t)` by pressing each discovered target in turn (up to
 * `maxPresses`), re-evaluating live coordinates before each press so moving
 * targets keep their hit area, and collecting any targets smaller than
 * `minTargetPx` (default 24 design units).
 */
function autoSession(piece, opt = {}) {
  const p = playable(piece);
  if (!p.play.targets) {
    throw refuse(`${p.name} declares no play.targets, so no automatic session can be played; declare play.targets(state, t) or pass --session <file>`);
  }
  if (!p.play.inputs.includes('pointer')) {
    throw refuse(`${p.name} listens only to ${p.play.inputs.join(' and ')}, so autoSession cannot press its targets with pointer inputs`);
  }
  const hz = p.play.hz;
  const leadTicks = opt.leadTicks === undefined ? Math.round(0.25 * hz) : opt.leadTicks;
  const holdTicks = opt.holdTicks === undefined ? Math.max(1, Math.round(0.05 * hz)) : opt.holdTicks;
  const settleTicks = opt.settleTicks === undefined ? Math.round(0.6 * hz) : opt.settleTicks;
  const maxPresses = opt.maxPresses === undefined ? 32 : opt.maxPresses;
  const minTargetPx = opt.minTargetPx === undefined ? MIN_TARGET_PX : opt.minTargetPx;
  if (!Number.isInteger(leadTicks) || leadTicks < 0) throw refuse('autoSession: leadTicks must be a whole number 0 or more');
  if (!Number.isInteger(holdTicks) || holdTicks < 1) throw refuse('autoSession: holdTicks must be a whole number 1 or more');
  if (!Number.isInteger(settleTicks) || settleTicks < 0) throw refuse('autoSession: settleTicks must be a whole number 0 or more');
  if (!Number.isInteger(maxPresses) || maxPresses < 1) throw refuse('autoSession: maxPresses must be a whole number 1 or more');
  if (!Number.isFinite(minTargetPx) || minTargetPx <= 0) throw refuse('autoSession: minTargetPx must be a positive finite number');

  const s = session(p, opt.seed, opt.params, { reducedMotion: !!opt.reducedMotion });
  const pressed = new Set(), presses = [], seenTargets = new Map(), smallByName = new Map();
  const inspect = (list) => {
    for (const item of list) seenTargets.set(item.name, item.label);
    for (const item of smallTargets(list, minTargetPx)) {
      const prev = smallByName.get(item.name);
      if (!prev || Math.min(item.w, item.h) < Math.min(prev.w, prev.h)) smallByName.set(item.name, item);
    }
  };
  inspect(s.targets(0));
  for (let i = 0; i < leadTicks; i++) s.advance([]);
  while (presses.length < maxPresses) {
    const downTick = s.tick + 1;
    const live = s.targets(downTick / hz);
    inspect(live);
    let chosen = null, pt = null;
    for (const item of live) {
      if (pressed.has(item.name)) continue;
      const found = hitPoint(live, item.name);
      if (found) { chosen = item; pt = found; break; }
    }
    if (!chosen) break;
    s.advance([{ kind: 'down', x: pt.x, y: pt.y }]);
    pressed.add(chosen.name);
    presses.push({ name: chosen.name, label: chosen.label, tick: downTick, x: +pt.x.toFixed(2), y: +pt.y.toFixed(2) });
    for (let i = 1; i < holdTicks; i++) s.advance([]);
    const upTick = s.tick + 1;
    const afterLive = s.targets(upTick / hz);
    inspect(afterLive);
    const upPt = hitPoint(afterLive, chosen.name) || pt;
    s.advance([{ kind: 'up', x: upPt.x, y: upPt.y }]);
    for (let i = 0; i < settleTicks; i++) s.advance([]);
  }
  const finalLive = s.targets(s.tick / hz);
  inspect(finalLive);
  const unreachable = [];
  for (const [name, label] of seenTargets) {
    if (!pressed.has(name) && finalLive.some((item) => item.name === name) && !hitPoint(finalLive, name)) {
      unreachable.push({ name, label, reason: 'occluded' });
    }
  }
  return { session: s.save(), presses, unreachable, smallTargets: [...smallByName.values()], ticks: s.tick };
}

module.exports = {
  session, rerun, checkSession, digest, film, cueNode, cueEstimate, renderCues,
  targetsAt, targetBounds, hitTarget, targetCenter, hitPoint, smallTargets, panelAt, pointerParallax, autoSession,
  CUE_KINDS, MAX_EVENTS, MAX_TICKS, MIN_TARGET_PX, MAX_TARGETS, MAX_LIVE_CUES,
};
