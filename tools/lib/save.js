'use strict';

// Saves a finished file whole: written beside its target under a name of its
// own, then swapped in, so a process stopped part-way leaves the file that was
// there as it was, and a target another program holds loses nothing.

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

// A virus scanner or a preview lets go of a file within this many tries, about 0.8 s.
const TRIES = 6;
const HELD = ['EPERM', 'EBUSY', 'EACCES'];
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The file a link names in the end, there or not. The system resolves each folder on the
// way, since a '..' past a linked folder leaves the folder it leads to. Nothing is written.
function linked(file) {
  for (let hops = 0; hops < 40; hops++) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return file;
    const to = fs.readlinkSync(file), next = path.isAbsolute(to) ? to : path.dirname(file) + path.sep + to;
    file = path.join(fs.realpathSync.native(path.dirname(next)), path.basename(next));
  }
  throw Object.assign(new Error('ELOOP: too many links from ' + file), { code: 'ELOOP' });
}

/** A name beside `target` that no other save takes, with the target's own extension, so that a file left there opens like any other. */
function beside(target, kind = 'part') {
  const { dir, name, ext } = path.parse(target);
  return path.join(dir, name + '.' + kind + '-' + randomBytes(4).toString('hex') + ext);
}

/** Write `data` whole beside `target` and return its name there; a write that fails leaves nothing. */
function writeBeside(target, data) {
  const part = beside(target);
  try { fs.writeFileSync(part, data, { flush: true, flag: 'wx' }); } catch (e) {
    if (e.code !== 'EEXIST') fs.rmSync(part, { force: true });
    throw e;
  }
  return part;
}

/** Rename `from` to `to`, trying again while another program holds either. */
function swap(from, to) {
  for (let tried = 1; ; tried++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (!HELD.includes(e.code) || tried >= TRIES) throw e;
      wait(50 * tried);
    }
  }
}

/** Give the finished file at `part` the name `target`. When it cannot take it, it stays, and the error, said as `tool`'s, names both. */
function replace(part, target, tool) {
  try { swap(part, target); } catch (e) {
    throw new Error(tool + ': could not replace ' + target + ' (' + e.code + '), which is as it was. The new file is whole at ' + part + '; close what holds the old one, then rename it', { cause: e });
  }
}

/**
 * Write `data` to `file` whole. When the target cannot be replaced, the new
 * file stays beside it and the error, said as `tool`'s, names both. A link
 * keeps pointing where it did, and the file it names is the one replaced;
 * `follow` false replaces the link itself, for a file whose name the caller never gave.
 */
function saveWhole(file, data, tool, { follow = true } = {}) {
  const target = follow ? linked(file) : file;
  replace(writeBeside(target, data), target, tool);
}

module.exports = { saveWhole, beside, writeBeside, swap, replace, HELD };
