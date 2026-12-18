'use strict';

if (require.main === module && require('node:worker_threads').isMainThread) {
  console.log("usage: node tools/trials.js --help\nIn Node, use const { work } = require('artifex-engine')\nCompare trusted code with await work(file).batch([{ seed: 1 }, { seed: 2 }]). Read .info.controls for editable values.");
}

const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { loadExternal } = require('./piece-input.js');
const { solve, frameCount, frameDen, frameIndex } = require('../core/piece.js');
const { drawFrame } = require('../core/render.js');
const { VectorSurface } = require('../core/surface-vector.js');

function record(value, name) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(name + ' must be an object');
  }
}

function compare(before, after) {
  const { seed, params, frame, t, state, paths, scope } = after;
  const keys = new Set([...Object.keys(before.state), ...Object.keys(state)]);
  const stateChanged = [...keys].filter(key => Object.hasOwn(before.state, key) !== Object.hasOwn(state, key)
    || !isDeepStrictEqual(before.state[key], state[key]));
  let marks = null;
  if (paths) {
    const counts = new Map();
    for (const mark of before.paths) counts.set(mark, (counts.get(mark) || 0) + 1);
    let common = 0;
    for (const mark of paths) {
      if (!counts.get(mark)) continue;
      counts.set(mark, counts.get(mark) - 1);
      common++;
    }
    marks = { count: paths.length, orderedChanged: !isDeepStrictEqual(before.paths, paths),
      added: paths.length - common, removed: before.paths.length - common };
  }
  return { seed, params, frame, t, stateChanged, paths: marks, scope };
}

const failure = error => ({ ok: false, error: String(error?.message || error) });

// Recheck resolved files without executing them, including at worker startup.
const fingerprint = file => createHash('sha256').update(readFileSync(file)).digest('hex');
function checkSource(opened) {
  for (const { file, digest } of opened) {
    if (fingerprint(file) !== digest) throw new Error('trial source changed: ' + file + ' differs from the opened version');
  }
}

function trials(source, base = {}) {
  if (!path.isAbsolute(source)) throw new Error('trials requires an absolute piece path');
  record(base, 'base');
  const { entry, piece, modules, library, directory } = loadExternal(source);
  if (piece.play || base.session) throw new Error('trials does not evaluate interactive sessions');
  const frames = frameCount(piece);
  const vector = piece.outputs.includes('vector');
  const scope = { state: true, paths: vector, pixels: false, audio: false };
  const sourceDigest = piece[Symbol.for('artifex.sourceDigest')];

  const opened = modules.map(({ file }) => ({ file, digest: fingerprint(file) }));

  function settings(edit, defaults) {
    record(edit, 'edit');
    for (const key of Reflect.ownKeys(edit)) {
      if (!['params', 'frame', 'seed'].includes(key)) throw new Error('unknown edit: ' + String(key));
    }
    const { seed, frame, params: changes } = { ...defaults, params: {}, ...edit };
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('invalid seed');
    if (!Number.isInteger(frame) || frame < 1 || frame > frames) throw new Error('frame must be an integer in [1, ' + frames + ']');
    record(changes, 'params');
    const params = { ...defaults.params };
    for (const key of Reflect.ownKeys(changes)) {
      if (!Object.hasOwn(piece.params, key)) throw new Error('unknown param: ' + String(key));
      const { min, max } = piece.params[key], value = changes[key];
      if (!Number.isFinite(value) || value < min || value > max) throw new Error(key + ' must be a finite number in [' + min + ', ' + max + ']');
      params[key] = value || 0;
    }
    return { seed: seed || 0, params, frame, t: (frame - 1) / frameDen(piece) };
  }

  const { seed = piece.seed, params = {}, t = 1 } = base;
  if (!Number.isFinite(t) || t < 0 || t > 1) throw new Error('base.t must be in [0, 1]');
  const at = frameIndex(piece, t) + 1;
  const frame = Object.hasOwn(base, 'frame') ? base.frame : at;
  if (base.t !== undefined && frame !== at) throw new Error('base.frame conflicts with base.t');
  const initial = settings({ seed, params, frame }, {
    params: Object.fromEntries(Object.entries(piece.params).map(([key, spec]) => [key, spec.value || 0])),
  });
  const info = structuredClone({
    name: piece.name, sourceDigest, ...initial, frames, time: piece.time, size: piece.size,
    controls: piece.params, outputs: piece.outputs, scope, interventions: ['seed', 'params', 'frame'],
    build: piece.build.map(([name, , reads = null]) => ({ name, reads })),
    dependencies: { files: modules.map(m => path.relative(directory, m.file)), library },
  });

  function sample(edit = {}) {
    const input = settings(edit, initial);
    checkSource(opened);
    return evaluate(input);
  }

  function evaluate(input) {
    const solved = solve(piece, input.seed, input.params);
    const error = solved.stages.error;
    if (error) throw new Error(error.stage + ': ' + error.message);
    let svg = null, paths = null;
    if (vector) {
      const surface = new VectorSurface(piece.size);
      drawFrame(surface, piece, solved, input.t);
      surface.setManifest({ ...solved.manifest, t: input.t });
      svg = surface.toSVG();
      // Clip definitions describe masks and are not painted marks.
      paths = svg.slice(svg.lastIndexOf('</defs>') + 1).match(/<path [^>]*\/>/g) || [];
    }
    return { ...input, state: solved.state, svg, paths, scope: { ...scope } };
  }

  async function batch(edits, { workers = 1, observe } = {}) {
    if (!Array.isArray(edits)) throw new Error('edits must be an array');
    if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw new Error('workers must be an integer in [1, 8]');
    if (observe !== undefined && typeof observe !== 'function') throw new Error('observe must be a function');
    // Resolve every slot before observers run or structured cloning can drop keys.
    const results = new Array(edits.length);
    const groups = Array.from({ length: Math.min(workers, edits.length) }, () => []);
    for (let i = 0; i < results.length; i++) {
      try {
        if (!Object.hasOwn(edits, i)) throw new Error('edit must be an object');
        const input = settings(edits[i], initial);
        groups[i % groups.length].push({ i, input });
      } catch (error) { results[i] = failure(error); }
    }
    checkSource(opened);
    if (groups.length < 2) {
      let before;
      for (const { i, input } of groups[0] || []) {
        try {
          const current = evaluate(input);
          const value = observe ? await observe(current) : compare(before ??= evaluate(initial), current);
          results[i] = { ok: true, value };
        } catch (error) { results[i] = failure(error); }
      }
      return results;
    }

    const active = new Set();
    try {
      await Promise.all(groups.filter(group => group.length).map(async group => {
        const data = { trialWorker: __filename, source: entry, sourceDigest, opened, base: initial, group, raw: !!observe };
        const rows = await runWorker(data, active);
        for (const { i, result } of rows) results[i] = result;
      }));
    } finally {
      await Promise.all([...active].map(worker => worker.terminate()));
    }
    if (observe) {
      for (const row of results) {
        if (!row.ok) continue;
        try { row.value = await observe(row.value); }
        catch (error) { Object.assign(row, failure(error)); delete row.value; }
      }
    }
    return results;
  }
  return { info, sample, batch };
}

function runWorker(data, active) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: data });
    active.add(worker);
    const rows = [];
    worker.on('message', row => {
      if (Object.hasOwn(row, 'batchError')) reject(new Error(row.batchError));
      else rows.push(row);
    });
    worker.once('error', reject);
    worker.once('messageerror', reject);
    worker.once('exit', code => {
      active.delete(worker);
      if (code || rows.length !== data.group.length) reject(new Error('trial worker exited early: ' + code));
      else resolve(rows);
    });
  });
}

if (parentPort && workerData?.trialWorker === __filename) {
  const { source, sourceDigest, opened, base, group, raw } = workerData;
  checkSource(opened);
  const work = trials(source, base);
  const files = opened.map(({ file }) => path.relative(path.dirname(source), file));
  if (work.info.sourceDigest !== sourceDigest || !isDeepStrictEqual(work.info.dependencies.files, files)) {
    throw new Error('trial source changed');
  }
  work.batch(group.map(({ input: { seed, frame, params } }) => ({ seed, frame, params })), raw ? { observe: value => value } : {}).then(results => {
    for (const [index, result] of results.entries()) {
      const { i } = group[index];
      try { parentPort.postMessage({ i, result }); }
      catch (error) { parentPort.postMessage({ i, result: failure(error) }); }
    }
  }).catch(error => parentPort.postMessage({ batchError: failure(error).error }));
}

module.exports = { trials };
