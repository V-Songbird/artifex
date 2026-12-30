'use strict';

// A lock file that lets one process at a time read, change and write a shared
// file. It holds its owner's process id, so one that a stopped process left
// behind is cleared. Clearing takes a lock of its own, beside it, and looks
// again under it, so no process removes the lock that another has just taken.

const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

// What Windows answers for a moment about a file that is being deleted.
const HELD = ['EPERM', 'EBUSY', 'EACCES'];
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const running = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };
const holder = (file) => { try { return Number(fs.readFileSync(file, 'utf8')); } catch { return 0; } };

/** Whether the process that took `file` has ended. One that has not written its id yet may still run. */
function abandoned(file) {
  const pid = holder(file);
  return pid > 0 && !running(pid);
}

/** Remove a lock file; one that Windows will not let go of is cleared once this process ends. */
function remove(file) {
  for (let tried = 1; ; tried++) {
    try { return fs.rmSync(file, { force: true }); } catch { if (tried === 6) return; pause(20 * tried); }
  }
}

/** Write `file` whole, with this process's id, refused with EEXIST when it is there. */
function claim(file) {
  const own = file + '.' + randomBytes(6).toString('hex');
  fs.writeFileSync(own, String(process.pid), { flag: 'wx' });
  try {
    return fs.linkSync(own, file);
  } catch (error) {
    if (error.code === 'EEXIST') throw error;
  } finally { remove(own); }
  // Some file systems have no links: there the id follows a moment after the file.
  fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
}

/** Take the lock `file`: what releases it, or null while another holds it or what it left is cleared. */
function tryLock(file) {
  try {
    claim(file);
    return () => remove(file);
  } catch (error) {
    if (error.code !== 'EEXIST' && !(process.platform === 'win32' && HELD.includes(error.code))) throw error;
  }
  const release = abandoned(file) && tryLock(file + '.clear');
  if (release) {
    try { if (abandoned(file)) remove(file); } finally { release(); }
  }
  return null;
}

const refusal = (file, tool, limitMs) => new Error(tool + ': waited ' + limitMs / 1000 + ' s for ' + file + ', which '
  + (holder(file) ? 'process ' + holder(file) + ' holds' : 'names no process') + '; nothing was changed. If no artifex command is running, delete that file and try again');

/** Run `work` alone among those that take the lock `file`, waiting for it up to `limitMs`; a refusal is said as `tool`'s. */
function aloneSync(file, tool, work, { limitMs = 10000 } = {}) {
  let release;
  for (const until = performance.now() + limitMs; !(release = tryLock(file)); pause(10)) {
    if (performance.now() >= until) throw refusal(file, tool, limitMs);
  }
  try { return work(); } finally { release(); }
}

/** aloneSync for `work` that takes its time, such as a browser's launch. */
async function alone(file, tool, work, { limitMs = 60000 } = {}) {
  let release;
  for (const until = performance.now() + limitMs; !(release = tryLock(file)); await delay(50)) {
    if (performance.now() >= until) throw refusal(file, tool, limitMs);
  }
  try { return await work(); } finally { release(); }
}

module.exports = { tryLock, alone, aloneSync };
