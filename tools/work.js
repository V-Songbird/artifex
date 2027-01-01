'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { frameIndex, VERSION, madeBy } = require('../core/piece.js');
const { main, inspect, checkReceipt, carry } = require('./edition.js');
const { trials } = require('./trials.js');

function pinned(directory, id) {
  if (!id) throw new Error('work: supply the separately saved edition receipt SHA-256');
  const saved = inspect(directory, id);
  if (saved.recipe.session) throw new Error('work: open an edition without a recording');
  if (madeBy(saved.recipe) !== VERSION) {
    throw new Error('work: A·R·T ' + madeBy(saved.recipe) + ' saved this edition and this is ' + VERSION + '. Save it again with art edition --from, which says what changed, and open that one');
  }
  return saved;
}

function lineage(saved) {
  return [...saved.history, { ...saved.recipe, id: saved.id }];
}

function options(value, keys, name) {
  if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
      || Reflect.ownKeys(value).some(key => !keys.includes(key) || !Object.prototype.propertyIsEnumerable.call(value, key))) {
    throw new Error(name + ': expected an object with ' + keys.join(', '));
  }
}

// Apply only changes from before to after. A parameter called seed or frame
// has its own address, distinct from the seed or playhead of the piece.
function transfer(info, before, after, fields) {
  if (fields !== undefined && (!Array.isArray(fields) || !fields.length || new Set(fields).size !== fields.length
      || !Array.from(fields).every(key => typeof key === 'string'))) throw new Error('work: give distinct field names');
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
    const name = 'params.' + key;
    if (pending && !pending.has(name)) continue;
    // Undo cannot remove a control introduced by the replacement program.
    if (!Object.hasOwn(after.params, key)) {
      if (pending) throw new Error('work: no earlier setting for ' + name);
      continue;
    }
    const from = Object.hasOwn(before.params, key) ? before.params[key] : undefined;
    const to = after.params[key];
    const control = info.controls[key];
    if (from !== to && (!Object.hasOwn(info.controls, key) || to < control.min || to > control.max)) {
      throw new Error('work: conflict on ' + name + ', incompatible control');
    }
    change(name, info.params[key], from, to, edit.params, key);
  }
  // A declared control absent from both receipts has no change to transfer.
  if (pending?.size) {
    for (const key of Object.keys(info.controls ?? {})) pending.delete('params.' + key);
    if (pending.size) throw new Error('work: unknown fields ' + [...pending].join(', '));
  }
  return edit;
}

function work(input, pin) {
  const file = path.resolve(input);
  if (!fs.statSync(file).isDirectory() && pin === undefined) return open(file);
  const parent = pinned(file, pin);
  return open(path.join(file, parent.source), file, parent);
}

function open(source, directory, parent, override) {
  const forked = override !== undefined;
  if (forked) options(override, ['seed', 'frame', 'params'], 'work: fork edit');
  const trial = trials(source, (piece) => {
    const base = { t: 0, ...(forked ? carry(parent, piece) : parent?.recipe) };
    if (!forked) return base;
    if (Object.hasOwn(override, 'frame')) {
      delete base.t;
      base.frame = override.frame;
    }
    if (Object.hasOwn(override, 'seed')) {
      if (!Number.isInteger(override.seed)) throw new Error('work: invalid seed');
      base.seed = override.seed;
    }
    if (Object.hasOwn(override, 'params')) {
      const params = override.params;
      if (!params || ![Object.prototype, null].includes(Object.getPrototypeOf(params))
          || Reflect.ownKeys(params).length !== Object.keys(params).length) throw new Error('work: expected params object');
      base.params = { ...base.params, ...params };
    }
    return base;
  });
  const { info } = trial;
  if (parent && !forked && parent.sourceDigest !== info.sourceDigest) throw new Error('work: source differs from the pinned edition');
  if (forked) {
    if (parent.sourceDigest === info.sourceDigest) throw new Error('work: use the open edition for unchanged source');
    const time = info.time;
    const clock = time ? { duration: time.duration, hz: time.hz, loop: !!time.loop } : null;
    if (!isDeepStrictEqual(clock, parent.clock) && parent.recipe.t && !Object.hasOwn(override, 'frame')) {
      throw new Error('work: the timeline changed, so name the frame with fork(file, { frame })');
    }
  }

  function sample(edit) {
    if (parent) checkReceipt(directory, parent.id);
    return trial.sample(edit);
  }

  async function batch(edits, config = {}) {
    options(config, ['workers', 'observe'], 'work: batch');
    if (parent) checkReceipt(directory, parent.id);
    return trial.batch(edits, config);
  }

  function fork(file, overrideEdit = {}) {
    if (forked) throw new Error('work: save the pending fork before replacing its code again');
    pinned(directory, parent?.id);
    const replacement = path.resolve(file);
    const relative = path.relative(fs.realpathSync(directory), fs.realpathSync(replacement));
    if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..') {
      throw new Error('work: choose replacement source outside the edition');
    }
    return open(replacement, directory, parent, overrideEdit);
  }

  function merge(folder, id, fields) {
    if (forked) throw new Error('work: save the pending fork before merging settings');
    pinned(directory, parent?.id);
    const other = pinned(path.resolve(folder), id);
    const ours = new Set(lineage(parent).map((row) => row.id));
    const ancestor = lineage(other).findLast((row) => ours.has(row.id));
    if (!ancestor) throw new Error('work: no common edition');
    return transfer(info, ancestor, other.recipe, fields);
  }

  function undo(id, fields) {
    if (forked) throw new Error('work: save the pending fork before undoing settings');
    pinned(directory, parent?.id);
    const rows = lineage(parent);
    const index = rows.findIndex((row) => row.id === id);
    if (!(index > 0)) throw new Error('work: choose a receipt in this history with a preceding edition');
    return transfer(info, rows[index], rows[index - 1], fields);
  }

  async function save(dest, edit, checks, format = parent?.format) {
    const tests = Object.entries(checks ?? {});
    if (!tests.length || Array.isArray(checks) || tests.some(([key, fn]) => !key.trim() || typeof fn !== 'function')) {
      throw new Error('work: provide named checks that return true');
    }
    if (parent) pinned(directory, parent.id);
    let selected;
    const sampleValue = trial.sample(edit);
    try { selected = structuredClone(sampleValue); }
    catch (cause) { throw new Error('work: checks require structured-cloneable sample state', { cause }); }
    const args = [source, '--out', path.resolve(dest), '--seed', String(selected.seed)];
    if (parent) args.push('--from', directory, '--expect', parent.id);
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
    info: { ...structuredClone(info), id: forked ? undefined : parent?.id, format: parent?.format,
      pending: forked, ...(forked && { parentId: parent.id }) },
    sample, batch, fork, merge, undo, save,
  };
}

async function observe(source, jobs, project, config) {
  const media = require('./media.js');
  if (typeof source === 'string') {
    const file = path.resolve(source);
    if (!fs.statSync(file).isFile()) throw new Error('observe: use { folder, pin } for an edition');
    return media.observe(file, jobs, project, undefined, config);
  }
  options(source, ['folder', 'pin'], 'observe');
  if (typeof source.folder !== 'string' || !source.folder) throw new Error('observe: provide a folder path and pin');
  const folder = path.resolve(source.folder);
  const parent = pinned(folder, source.pin);
  return media.observe(path.join(folder, parent.source), jobs, project, parent, config);
}

const { png, wav } = require('./lib/native-write.js');
const { compare } = require('./lib/compare.js');
module.exports = { work, observe, view: require('./view.js').view, compare, png, wav, open: require('./run.js').open };
