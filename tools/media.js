'use strict';

if (require.main === module) {
  console.log("usage: node tools/media.js --help\nIn Node, use const { observe } = require('artifex-engine')\nFor trusted code, await observe(file, [{ frames: [1] }], ({ width, height }) => [width, height]). Requires a local browser.");
}

const { loadExternal } = require('./piece-input.js');
const { bundle, html } = require('./build-page.js');
const edge = require('./lib/edge-cdp.js');

// Shared by the Node request and the browser response. Refuse data that JSON
// would coerce, omit or replace via toJSON.
function encode(data) {
  function check(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return;
    if (typeof value === 'object') {
      const array = Array.isArray(value);
      const keys = Object.keys(value);
      const plain = array ? keys.length === value.length && keys.every((k, i) => k === String(i))
        : [Object.prototype, null].includes(Object.getPrototypeOf(value));
      if (plain && Reflect.ownKeys(value).length === keys.length + Number(array)) {
        for (const key of keys) check(Object.getOwnPropertyDescriptor(value, key).value);
        return;
      }
    }
    throw new Error('observe: use plain JSON with finite numbers');
  }
  check(data);
  return JSON.stringify(data);
}

// Runs in the page. Snapshot each projection before another tick can mutate it.
async function measure(jobs, defaults, project, json) {
  const { piece, render, examples, play } = window.__artifex;
  const p = piece.validate(Object.values(examples)[0]);
  const { w: width, h: height } = p.size;
  const hz = p.play?.hz ?? p.time?.hz ?? 0;
  const frames = piece.frameCount(p);
  const results = [];
  for (const job of jobs) {
    const allowed = p.play ? ['ticks', 'inputs'] : ['frames', 'audio'];
    if (!job || typeof job !== 'object' || Object.keys(job).some(k => !['seed', 'params', ...allowed].includes(k))) {
      throw new Error('observe: expected seed, params, ' + allowed.join(', '));
    }
    const { seed = defaults.seed, params = {}, inputs = [], audio = false } = job;
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('observe: invalid seed');
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('observe: expected params object');
    const points = p.play ? job.ticks : job.frames;
    const min = p.play ? 0 : 1, max = p.play ? play.MAX_TICKS : frames;
    if (!Array.isArray(points) || !points.length || points.some((x, i) =>
      !Number.isInteger(x) || x < min || x > max || (i && x <= points[i - 1]))) {
      throw new Error('observe: give increasing ' + allowed[0] + ' from ' + min + ' to ' + max);
    }
    if (!Array.isArray(inputs) || inputs.length > points.at(-1)) throw new Error('observe: give input lists through the last tick');
    if (typeof audio !== 'boolean' || (audio && !p.sound)) throw new Error('observe: audio requires a soundtrack and a boolean');

    const settings = { ...defaults.params, ...params };
    const live = p.play && play.session(p, seed, settings);
    const solved = live ? live.solved : piece.solve(p, seed, settings);
    const error = solved.stages.error;
    if (error) throw new Error('observe: ' + error.stage + ': ' + error.message);
    const sound = audio ? await render.renderSound(p, solved) : null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const samples = [];
    for (const point of points) {
      if (live) while (live.tick < point) live.advance(inputs[live.tick]);
      const t = live ? point / hz : (point - 1) / piece.frameDen(p);
      const at = live ? { tick: point, seconds: t } : { frame: point, t, seconds: hz ? (point - 1) / hz : 0 };
      g.clearRect(0, 0, width, height);
      g.beginPath();
      render.drawFrame(g, p, solved, t);
      const rgba = g.getImageData(0, 0, width, height).data;
      if (g.isContextLost?.() || rgba.length !== width * height * 4) throw new Error('observe: canvas unavailable');
      const session = live && { targets: live.targets(), description: live.describe(), cues: live.sounds };
      const value = project({ ...at, width, height, rgba, audio: sound, state: solved.state, ...session });
      samples.push({ ...at, value: JSON.parse(json(value)) });
    }
    const coverage = live ? { scope: 'play', ticks: live.tick } : { scope: 'canvas', frames };
    results.push({ ...coverage, seed, params: solved.state.params, width, height, hz, samples,
      audio: sound && { sampleRate: sound.sampleRate, length: sound.length, numberOfChannels: sound.numberOfChannels } });
  }
  return json(results);
}

async function observe(file, jobs, project, parent) {
  if (!Array.isArray(jobs) || !jobs.length || typeof project !== 'function') throw new Error('observe: give jobs and a projection function');
  const external = loadExternal(file);
  if (parent && parent.sourceDigest !== external.piece[Symbol.for('artifex.sourceDigest')]) {
    throw new Error('observe: source differs from the pinned edition');
  }
  const { seed, params = {} } = parent?.recipe ?? { seed: external.piece.seed };
  const request = JSON.stringify(encode(jobs));
  const expression = `(${measure})(JSON.parse(${request}), ${encode({ seed, params })}, (${Function.prototype.toString.call(project)}), ${encode})`;
  return edge.withEdge(html(bundle(external), { count: 1 }), { timeoutMs: 60000 }, async (client, context) => {
    await edge.waitFor(client, context, '!!window.__artifex');
    const result = await edge.evaluate(client, expression);
    edge.pageErrors(client, context);
    return JSON.parse(result);
  });
}

module.exports = { observe };
