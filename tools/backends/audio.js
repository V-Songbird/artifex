'use strict';

// A sound backend that renders a piece's soundtrack in Node through
// node-web-audio-api, when the caller has installed it. Artifex depends on it
// nowhere. The package is looked for from the caller's directory first, then
// from the library's own.
//
// render(piece, { seed, params, sampleRate, channels }) validates and solves
// the piece with its seed and renders its soundtrack with core's renderSound
// on the package's OfflineAudioContext. It resolves to null for a piece with no
// sound, else to { sampleRate, length, channels, data, nodes, ms }: data is one
// Float32Array per channel, copied out of the package's buffer; nodes counts
// each create* factory the piece called; ms is the render alone.
//
// NOTHING IS DROPPED SILENTLY. A factory of the Web Audio API the package lacks
// throws { code: 'unsupported', call } when the piece calls it. createBuffer is
// left out: renderSound probes it with typeof and falls back on its own.

const { validate, solve } = require('../../core/piece.js');
const { renderSound } = require('../../core/render.js');
const { callerDirectory } = require('../piece-input.js');
const path = require('node:path');
const { createRequire } = require('node:module');
const { versionOf } = require('./canvas.js');

const PACKAGES = ['node-web-audio-api'];
const FACTORIES = ['createAnalyser', 'createBiquadFilter', 'createBufferSource', 'createChannelMerger', 'createChannelSplitter', 'createConstantSource',
  'createConvolver', 'createDelay', 'createDynamicsCompressor', 'createGain', 'createIIRFilter', 'createOscillator', 'createPanner', 'createPeriodicWave',
  'createStereoPanner', 'createWaveShaper'];
const PROBED = ['createBuffer'];

const unsupported = (call) => Object.assign(new Error(`audio: the installed package cannot render ${call}`), { code: 'unsupported', call });

/** The first package of PACKAGES that resolves from `dirs`: { name, version, file } or null. Loads nothing. */
function find(dirs = [callerDirectory(), path.join(__dirname, '..', '..')]) {
  for (const name of PACKAGES) {
    for (const dir of dirs) {
      let file;
      try { file = createRequire(path.join(dir, 'noop.js')).resolve(name); } catch { continue; }
      return { name, version: versionOf(name, file), file };
    }
  }
  return null;
}

/** The refusal when no package is found. */
function missing(dir = callerDirectory()) {
  return Object.assign(new Error(`audio: no Node audio package is installed, looked for ${PACKAGES.join(', ')}; `
    + `run npm install node-web-audio-api in ${dir}, or render the sound in Edge; nothing was rendered`), { code: 'no-node-audio' });
}

let opened = null;

/** The found package as { name, version, file, OfflineAudioContext }, loaded once. */
function open(found = find()) {
  if (!found) throw missing();
  if (opened && opened.file === found.file) return opened;
  const { OfflineAudioContext } = require(found.file);
  if (typeof OfflineAudioContext !== 'function') throw unsupported('OfflineAudioContext');
  opened = { ...found, OfflineAudioContext };
  return opened;
}

/** The soundtrack of `piece`, as the header describes, through the package already opened or the one found now. */
async function render(piece, { seed, params = {}, sampleRate = 48000, channels = 2 } = {}) {
  const pkg = opened ?? open();
  const p = validate(piece);
  if (!p.sound) return null;
  const solved = solve(p, seed, params);
  if (solved.stages.error) throw new Error(`audio: build stage ${solved.stages.error.stage} threw: ${solved.stages.error.message}`);
  const nodes = {};
  // The package's own context, its factories counted on the instance: a Proxy
  // in its place would fail the package's own checks on connect and AudioParam.
  function Context(...args) {
    const ctx = new pkg.OfflineAudioContext(...args);
    for (const name of [...FACTORIES, ...PROBED]) {
      const own = ctx[name];
      if (typeof own !== 'function') {
        if (!PROBED.includes(name)) Object.defineProperty(ctx, name, { configurable: true, value: () => { throw unsupported(name); } });
        continue;
      }
      Object.defineProperty(ctx, name, { configurable: true, value: (...rest) => { nodes[name] = (nodes[name] || 0) + 1; return own.apply(ctx, rest); } });
    }
    return ctx;
  }
  const started = performance.now();
  const buffer = await renderSound(p, solved, { OfflineAudioContext: Context, sampleRate, channels });
  const ms = performance.now() - started;
  const data = Array.from({ length: buffer.numberOfChannels }, (_, c) => Float32Array.from(buffer.getChannelData(c)));
  return { sampleRate: buffer.sampleRate, length: buffer.length, channels: buffer.numberOfChannels, data, nodes, ms };
}

module.exports = { render, find, open, missing, PACKAGES, FACTORIES };
