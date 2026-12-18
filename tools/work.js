'use strict';

if (require.main === module) {
  console.log("usage: node tools/work.js --help\nIn Node, open trusted code with const { work } = require('artifex-engine')\nRead work(file).info or resume a trusted edition with work(directory, receiptSHA256).");
}

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { frameIndex, VERSION } = require('../core/piece.js');
const { main, inspect } = require('./edition.js');
const { trials } = require('./trials.js');

function pinned(directory, id) {
  if (!id) throw new Error('work: supply the separately saved edition receipt SHA-256');
  const saved = inspect(directory, id);
  if (saved.recipe.artifex !== VERSION || saved.recipe.session) throw new Error('work: use an edition from this version without a recording');
  return saved;
}

function lineage(saved) {
  return [...saved.history, { ...saved.recipe, id: saved.id }];
}

// Apply only changes from before to after. A parameter called seed or frame
// has its own address, distinct from the seed or playhead of the piece.
function transfer(info, before, after, fields) {
  const edit = { params: {} };
  const pending = fields === undefined ? null : new Set(fields);
  function change(name, current, from, to, dest, key) {
    if (pending && !pending.delete(name)) return;
    if (from === to || current === to) return;
    if (from === undefined || to === undefined || current !== from) throw new Error('work: conflict on ' + name);
    dest[key] = to;
  }
  change('seed', info.seed, before.seed, after.seed, edit, 'seed');
  const frame = (row) => frameIndex(info, row.t ?? 0) + 1;
  change('frame', info.frame, frame(before), frame(after), edit, 'frame');
  for (const key of Object.keys({ ...before.params, ...after.params })) {
    change('params.' + key, info.params[key], before.params[key], after.params[key], edit.params, key);
  }
  if (pending?.size) throw new Error('work: unknown fields ' + [...pending].join(', '));
  return edit;
}

function work(input, pin) {
  const file = path.resolve(input);
  if (!fs.statSync(file).isDirectory() && pin === undefined) return open(file);
  const parent = pinned(file, pin);
  return open(path.join(file, parent.source), file, parent);
}

function open(source, directory, parent, forked = false) {
  const trial = trials(source, { t: 0, ...parent?.recipe });
  const { info } = trial;
  if (parent && !forked && parent.sourceDigest !== info.sourceDigest) throw new Error('work: source differs from the pinned edition');
  if (forked) {
    if (parent.sourceDigest === info.sourceDigest) throw new Error('work: use the open edition for unchanged source');
    const time = info.time;
    const clock = time ? { duration: time.duration, hz: time.hz, loop: !!time.loop } : null;
    if (!isDeepStrictEqual(clock, parent.clock)) throw new Error('work: incompatible timeline');
    for (const key of Object.keys(parent.recipe.params)) {
      if (parent.recipe.params[key] !== info.params[key]) throw new Error('work: incompatible control ' + key);
    }
  }

  function sample(edit) {
    if (parent) pinned(directory, parent.id);
    return trial.sample(edit);
  }

  async function batch(edits, options) {
    if (parent) pinned(directory, parent.id);
    return trial.batch(edits, options);
  }

  function fork(file) {
    pinned(directory, parent?.id);
    const replacement = path.resolve(file);
    const relative = path.relative(fs.realpathSync(directory), fs.realpathSync(replacement));
    if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..') {
      throw new Error('work: choose replacement source outside the edition');
    }
    return open(replacement, directory, parent, true);
  }

  function merge(folder, id) {
    const other = pinned(path.resolve(folder), id);
    if (!parent || info.sourceDigest !== other.sourceDigest) throw new Error('work: merge requires editions of the same program');
    const ours = new Set(lineage(parent).map((row) => row.id));
    const base = lineage(other).findLast((row) => ours.has(row.id));
    if (!base) throw new Error('work: no common edition');
    return transfer(info, base, other.recipe);
  }

  function undo(id, fields) {
    const rows = parent && lineage(parent);
    const index = rows?.findIndex((row) => row.id === id);
    if (!(index > 0)) throw new Error('work: choose a receipt in this history with a preceding edition');
    return transfer(info, rows[index], rows[index - 1], fields);
  }

  async function save(dest, edit, checks, format = parent?.format) {
    const tests = Object.entries(checks ?? {});
    if (!tests.length || Array.isArray(checks) || tests.some(([key, fn]) => !key.trim() || typeof fn !== 'function')) {
      throw new Error('work: provide named checks that return true');
    }
    const selected = sample(edit);
    const args = [source, '--out', path.resolve(dest), '--seed', String(selected.seed)];
    if (parent) args.push('--from', directory, '--expect', parent.id);
    if (forked) args.push('--fork');
    if (format !== undefined) {
      if (!['svg', 'png', 'mp4'].includes(format)) throw new Error('work: choose svg, png or mp4');
      args.push('--format', format);
    }
    if (format === 'mp4' && selected.frame !== 1) throw new Error('work: a film covers all frames, omit the frame selection');
    if (info.time && format !== 'mp4') args.push('--frame', String(selected.frame));
    for (const [key, value] of Object.entries(selected.params)) args.push('--set', key + '=' + value);

    const result = await main(args, process.cwd(), () => {}, async (stage) => {
      const { recipe } = stage;
      if (stage.sourceDigest !== info.sourceDigest || recipe.seed !== selected.seed
          || !isDeepStrictEqual({ ...selected.params }, recipe.params)
          || (stage.format !== 'mp4' && (recipe.t ?? 0) !== selected.t)) {
        throw new Error('work: staged source or settings differ from the selection');
      }
      for (const [name, check] of tests) {
        if (await check(structuredClone(selected), structuredClone(stage)) !== true) throw new Error('work: check failed for ' + name);
      }
    });
    return { ...result, checks: tests.map(([name]) => name) };
  }

  return {
    info: { ...structuredClone(info), id: parent?.id, format: parent?.format },
    sample, batch, fork, merge, undo, save,
  };
}

async function observe(source, jobs, project) {
  const media = require('./media.js');
  if (typeof source === 'string') {
    const file = path.resolve(source);
    if (!fs.statSync(file).isFile()) throw new Error('observe: use { folder, pin } for an edition');
    return media.observe(file, jobs, project);
  }
  const folder = path.resolve(source.folder);
  const parent = pinned(folder, source.pin);
  return media.observe(path.join(folder, parent.source), jobs, project, parent);
}

module.exports = { work, observe };
