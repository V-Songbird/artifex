'use strict';

// Saves a finished file whole: written beside its target under a name of its
// own, then swapped in, so a process stopped part-way leaves the file that was
// there as it was, and a target another program holds loses nothing.

const fs = require('node:fs');
const path = require('node:path');

// A virus scanner or a preview lets go of a file within this many tries, about 0.8 s.
const TRIES = 6;
const HELD = ['EPERM', 'EBUSY', 'EACCES'];
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Write `data` to `file` whole. When the target cannot be replaced, the new
 * file stays beside it and the error, said as `tool`'s, names both.
 */
function saveWhole(file, data, tool) {
  // A link keeps pointing where it did: the file it names is the one replaced.
  let target = file;
  try { target = fs.realpathSync(file); } catch { /* a new file */ }
  const { dir, name, ext } = path.parse(target);
  // Its own extension, so that a file left here opens like any other.
  const part = path.join(dir, name + '.part-' + process.pid + ext);
  try { fs.writeFileSync(part, data, { flush: true }); } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  for (let tried = 1; ; tried++) {
    try { return fs.renameSync(part, target); } catch (e) {
      if (HELD.includes(e.code) && tried < TRIES) { wait(50 * tried); continue; }
      throw new Error(tool + ': could not replace ' + target + ' (' + e.code + '), which is as it was. The new file is whole at ' + part + '; close what holds the old one, then rename it', { cause: e });
    }
  }
}

module.exports = { saveWhole };
