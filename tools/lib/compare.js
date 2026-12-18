'use strict';

const { createHash } = require('node:crypto');
const { compareFrames } = require('./native-read.js');

function snapshot(sources) {
  if (!Array.isArray(sources) || sources.length < 1 || sources.length > 12) {
    throw new Error('compare: give an array of 1 to 12 trusted HTML strings');
  }
  let total = 0;
  return Array.from({ length: sources.length }, (_, i) => {
    const html = Object.hasOwn(sources, i) && sources[i];
    if (typeof html !== 'string' || !html.trim() || !html.isWellFormed()) {
      throw new Error(`compare: source ${i} must be a nonempty, well-formed string of trusted HTML`);
    }
    total += Buffer.byteLength(html);
    if (total > 64 * 1024 * 1024) throw new Error('compare: give at most 64 MiB of HTML in total');
    return Buffer.from(html);
  });
}

function settings(options, action) {
  const keys = ['width', 'height', 'raster', 'timeoutMs', 'canvas', 'pointer'];
  if (!options || ![Object.prototype, null].includes(Object.getPrototypeOf(options))
      || Reflect.ownKeys(options).some(k => !keys.includes(k) || !Object.prototype.propertyIsEnumerable.call(options, k))) {
    throw new Error('compare: options are ' + keys.join(', '));
  }
  if (action !== undefined && typeof action !== 'function') throw new Error('compare: action must be a function');
  const values = { __proto__: null, ...options };
  const { width = 1024, height = 768, raster = 'software', timeoutMs = 60000, canvas, pointer } = values;
  if (Object.hasOwn(values, 'pointer') && !['mouse', 'touch'].includes(pointer)) {
    throw new Error('compare: pointer must be mouse or touch');
  }
  if (!['gpu', 'software'].includes(raster)) throw new Error('compare: raster must be gpu or software');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) {
    throw new Error('compare: timeoutMs must be an integer from 100 to 300000');
  }
  if (canvas !== undefined && (typeof canvas !== 'string' || !canvas.trim())) {
    throw new Error('compare: canvas must be a nonempty CSS selector');
  }
  const config = { width, height, raster, timeoutMs, canvas };
  if (pointer !== undefined) config.pointer = pointer;
  return config;
}

function observations(rows) {
  const all = [rows.map((_, i) => i)];
  function split(groups, step) {
    return groups.flatMap(group => [...Map.groupBy(group, i => rows[i].frames[step].pixelSha256).values()]);
  }
  let groups = all;
  const steps = [];
  for (const step of rows[0].frames.keys()) {
    const next = split(groups, step);
    if (next.length > groups.length) steps.push(step);
    groups = next;
  }
  // A later step may separate every pair that an earlier one separated.
  for (let i = steps.length - 1; i >= 0; i--) {
    const remaining = steps.filter((_, j) => j !== i);
    if (remaining.reduce(split, all).length === groups.length) steps.splice(i, 1);
  }
  rows.steps = steps;
  rows.ties = groups.filter(group => group.length > 1).sort((a, b) => a[0] - b[0]);
}

async function compare(sources, options = {}, action) {
  const browser = require('./native-page.js');
  const bytes = snapshot(sources);
  const config = settings(options, action);
  browser.dimensions(config.width, config.height);
  const reports = await browser.pages(bytes, config, action);
  if (reports.length !== bytes.length) throw new Error('compare: expected one report per draft');
  const frames = compareFrames(reports.map(({ initial, captures }) => [initial, ...captures.map(c => c.bytes)]));
  const rows = bytes.map((source, i) => {
    const { controls, result } = reports[i];
    const sha256 = createHash('sha256').update(source).digest('hex');
    return Object.defineProperty({ sha256, controls, result, frames: frames[i] }, 'html', { value: source.toString() });
  });
  observations(rows);
  return rows;
}

module.exports = { compare };
