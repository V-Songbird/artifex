'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = path.join(__dirname, '..', 'tools');
// Library modules with no command-line main: nothing to ask --help of.
const NO_MAIN = ['piece-input.js', 'js-comments.js', 'gallery-subject.js', 'markdown-samples.js', 'record.js', 'check-run.js', 'run.js'];

for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
  if (NO_MAIN.includes(name)) {
    test(`${name} has no command-line main`, () => {
      assert.ok(!/require\.main === module/.test(fs.readFileSync(path.join(dir, name), 'utf8')));
    });
    continue;
  }
  test(`${name} --help prints usage and exits 0`, () => {
    const r = spawnSync(process.execPath, [path.join(dir, name), '--help'], { input: '', encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(/^usage:/m.test(r.stdout), `no usage line on stdout: ${r.stdout}`);
    assert.ok(!/\n\s+at /.test(r.stdout + r.stderr), 'stack trace');
  });
}
