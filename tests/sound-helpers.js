'use strict';

const assert = require('node:assert');
const { voice, pluck } = require('../core/sound.js');
const { rng } = require('../core/rand.js');
const { fakeAudio } = require('./fake-media.js');

const RATE = 48000;
const arrivals = (record) => {
  const arrive = new Map();
  for (const node of record.nodes) for (const t of node.to) arrive.set(t, (arrive.get(t) || 0) + 1);
  return arrive;
};

const near = (actual, expected, what) => {
  assert.equal(actual.length, expected.length, what);
  actual.forEach((row, i) => row.forEach((v, j) => assert.ok(
    typeof v === 'string' ? v === expected[i][j] : Math.abs(v - expected[i][j]) < 1e-9, `${what}: got ${JSON.stringify(actual)}`)));
};

const graph = (record) => record.nodes.map((n) => [n.kind, n.at, n.end,
  Object.entries(n).filter(([, p]) => p && p.kind === 'param').map(([k, p]) => [k, p.value, p.events]),
  n.to.map((t) => (t.kind === 'param' ? `param of ${record.nodes.indexOf(t.owner)}` : record.nodes.indexOf(t)))]);
const built = (spec, name = 'a', at = 0.5) => {
  const { Context, record } = fakeAudio();
  const out = voice(new Context(2, RATE * 4, RATE), rng(1), name, at, spec);
  return { record, out };
};

const hear = (record, out, seconds) => {
  const n = Math.round(seconds * RATE);
  const from = new Map();
  for (const m of record.nodes) for (const t of m.to) from.set(t, [...(from.get(t) || []), m]);
  const heard = new Map();
  const value = (p, t) => {
    let v = p.value, t0 = 0;
    for (const [kind, x, when] of p.events) {
      if (when > t) {
        if (kind === 'linearRampToValueAtTime') return v + ((x - v) * (t - t0)) / (when - t0);
        if (kind === 'exponentialRampToValueAtTime') return v * (x / v) ** ((t - t0) / (when - t0));
        return v;
      }
      [v, t0] = [x, when];
    }
    return v;
  };
  const sum = (target) => {
    const parts = (from.get(target) || []).map(play);
    return Float64Array.from({ length: n }, (_, i) => parts.reduce((s, x) => s + x[i], 0));
  };
  const param = (p) => { const extra = sum(p); return (i) => value(p, i / RATE) + extra[i]; };
  const play = (node) => {
    if (heard.has(node)) return heard.get(node);
    const y = new Float64Array(n);
    if (node.kind === 'oscillator') {
      const [f, d] = [param(node.frequency), param(node.detune)];
      let phase = 0;
      for (let i = Math.ceil(node.at * RATE); i < n && (node.end === null || i < node.end * RATE); i++) {
        y[i] = Math.sin(phase);
        phase += (2 * Math.PI * f(i) * 2 ** (d(i) / 1200)) / RATE;
      }
    } else if (node.kind === 'bufferSource') {
      const data = node.buffer.getChannelData(0);
      for (let i = Math.ceil(node.at * RATE), j = 0; i < n && j < data.length; i++, j++) y[i] = data[j];
    } else if (node.kind === 'gain') {
      const [x, g] = [sum(node), param(node.gain)];
      for (let i = 0; i < n; i++) y[i] = x[i] * g(i);
    } else if (node.kind === 'biquadFilter') {
      const [x, f, q] = [sum(node), param(node.frequency), param(node.Q)];
      let [x1, x2, y1, y2] = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * f(i)) / RATE, c = Math.cos(w);
        const alpha = Math.sin(w) / (2 * (node.type === 'bandpass' ? q(i) : 10 ** (q(i) / 20)));
        const b = { lowpass: [(1 - c) / 2, 1 - c, (1 - c) / 2], highpass: [(1 + c) / 2, -(1 + c), (1 + c) / 2], bandpass: [alpha, 0, -alpha] }[node.type];
        y[i] = (b[0] * x[i] + b[1] * x1 + b[2] * x2 + 2 * c * y1 - (1 - alpha) * y2) / (1 + alpha);
        [x2, x1, y2, y1] = [x1, x[i], y1, y[i]];
      }
    } else if (node.kind === 'stereoPanner') y.set(sum(node));
    else throw new Error(`hear cannot play a ${node.kind}`);
    heard.set(node, y);
    return y;
  };
  return play(out);
};
const tone = (y, hz, from, to) => {
  let [re, im, weight] = [0, 0, 0];
  for (let i = Math.round(from * RATE), a = i, b = Math.round(to * RATE); i < b; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - a)) / (b - a));
    re += w * y[i] * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += w * y[i] * Math.sin((2 * Math.PI * hz * i) / RATE);
    weight += w;
  }
  return (2 * Math.hypot(re, im)) / weight;
};
const dB = (x) => 20 * Math.log10(x);

const plucked = (spec, seed = 1, name = 'p', at = 0) => {
  const { Context } = fakeAudio();
  return pluck(new Context(1, RATE, RATE), rng(seed), name, at, spec);
};
// The fundamental by autocorrelation over `len` samples from `from`, between
// 0.8 and 1.25 of `guess`, refined by a parabola through the best lag and its neighbours.
const fundamental = (x, from, len, guess) => {
  const r = (lag) => { let s = 0; for (let i = from; i < from + len; i++) s += x[i] * x[i + lag]; return s; };
  let best = 0, top = -Infinity;
  for (let lag = Math.floor((RATE / guess) * 0.8); lag <= Math.ceil((RATE / guess) * 1.25); lag++) {
    const v = r(lag);
    if (v > top) [best, top] = [lag, v];
  }
  const [a, c] = [r(best - 1), r(best + 1)];
  return RATE / (best + (0.5 * (a - c)) / (a - 2 * top + c));
};
const rmsAt = (x, seconds) => {
  const from = Math.floor(seconds * RATE);
  let s = 0;
  for (let i = from; i < from + 0.05 * RATE; i++) s += x[i] * x[i];
  return Math.sqrt(s / (0.05 * RATE));
};

module.exports = { RATE, arrivals, near, graph, built, hear, tone, dB, plucked, fundamental, rmsAt };
