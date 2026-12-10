// A shadow cast side-on onto a receiving surface y = surface(x), bent over its relief.
'use strict';

const MAX_SAMPLES = 1e6;

function amount(name, value, fallback, min, open) {
  const v = value ?? fallback;
  if (!Number.isFinite(v) || v < min || (open && v === min)) {
    throw new RangeError(`castShadow: ${name} must be a finite number ${open ? 'above' : 'of at least'} ${min}`);
  }
  return v;
}

/**
 * Fills the shadow `outline` throws along `opt.light` onto `surface`, and returns
 * `{ from, to, distance }`: the x span where it lands and the mean travel, or nulls.
 */
function castShadow(g, surface, outline, opt = {}) {
  if (typeof surface !== 'function') throw new TypeError('castShadow: surface must be a function x => y');
  if (!Array.isArray(outline) || outline.length === 0) {
    throw new TypeError('castShadow: outline must be a non-empty list of [x, y] points');
  }
  const light = opt.light ?? [0, 1];
  if (!Array.isArray(light) || !Number.isFinite(light[0]) || !Number.isFinite(light[1])) {
    throw new TypeError('castShadow: light must be a finite [dx, dy]');
  }
  if (!(light[1] > 0)) throw new RangeError('castShadow: light must travel downward (light[1] > 0)');
  const depth = amount('depth', opt.depth, 8, 0, false);
  const reach = amount('reach', opt.reach, 200, 0, true);
  const step = amount('step', opt.step, 2, 0, true);
  const alpha = amount('alpha', opt.alpha, 0.35, 0, false);
  if (reach / step > MAX_SAMPLES) throw new RangeError('castShadow: reach / step must be at most 1000000');
  const at = (x) => {
    const y = surface(x);
    if (!Number.isFinite(y)) throw new TypeError('castShadow: surface(x) must return a finite y');
    return y;
  };
  const len = Math.hypot(light[0], light[1]), ux = light[0] / len, uy = light[1] / len;

  let from = Infinity, to = -Infinity, total = 0, landed = 0;
  for (const p of outline) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new TypeError('castShadow: expected a finite [x, y] point');
    }
    const below = (t) => p[1] + uy * t >= at(p[0] + ux * t);
    let hit = below(0) ? 0 : null;
    for (let lo = 0, hi = Math.min(step, reach); hit === null && lo < reach; lo = hi, hi = Math.min(reach, hi + step)) {
      if (!below(hi)) continue;
      for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (below(mid)) hi = mid; else lo = mid; }
      hit = hi;
    }
    if (hit === null) continue;
    const x = p[0] + ux * hit;
    from = Math.min(from, x); to = Math.max(to, x); total += hit; landed++;
  }
  if (!(to > from)) return { from: null, to: null, distance: null };
  const distance = total / landed, fade = 1 - distance / reach;
  if (fade <= 0) return { from, to, distance };
  const n = Math.ceil((to - from) / step);
  if (n > MAX_SAMPLES) throw new RangeError('castShadow: the shadow is over 1000000 steps wide');

  const half = (to - from) / 2, mid = from + half, spread = depth * (1 + distance / reach);
  const top = [], bottom = [];
  for (let i = 0; i <= n; i++) {
    const x = from + (to - from) * i / n, u = (x - mid) / half;
    const w = spread * Math.sqrt(Math.max(0, 1 - u * u)), y = at(x);
    top.push([x, y - w]); bottom.push([x, y + w]);
  }
  g.save();
  g.globalAlpha *= alpha * fade;
  g.fillStyle = opt.colour || 'rgb(0,0,0)';
  g.beginPath();
  top.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  for (let i = bottom.length - 1; i >= 0; i--) g.lineTo(bottom[i][0], bottom[i][1]);
  g.closePath();
  g.fill();
  g.restore();
  return { from, to, distance };
}

module.exports = { castShadow };
