'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');

const dir = path.join(__dirname, '..', 'tools');
// Library modules with no command-line main: nothing to ask --help of.
const NO_MAIN = ['piece-input.js', 'js-comments.js', 'gallery-subject.js', 'markdown-samples.js', 'record.js', 'check-run.js', 'run.js', 'work.js', 'trials.js', 'media.js'];
const JSON_HELP = ['cli.js', 'doctor.js', 'parity.js', 'flash-cli.js', 'still-cli.js', 'replay.js', 'image.js', 'warm-edge.js', 'check-browser.js', 'gallery.js', 'build-page.js', 'film-cli.js', 'styles.js', 'stitch.js', 'edition.js', 'view.js'];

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

test('JSON-enabled CLI tools print compact usage records for --help --json and -h --json', async () => {
  const run = (name, args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(dir, name), ...args], { encoding: 'utf8', timeout: 30000 }, (err, stdout, stderr) => {
      resolve({ status: err ? err.code : 0, stdout, stderr });
    });
  });
  const results = await Promise.all(JSON_HELP.flatMap((name) => [
    run(name, ['--help', '--json']).then((r) => [name, '--help', r]),
    run(name, ['-h', '--json']).then((r) => [name, '-h', r]),
  ]));
  for (const [name, flag, r] of results) {
    assert.equal(r.status, 0, `${name} ${flag}: ${r.stderr}`);
    const rec = JSON.parse(r.stdout.trim());
    assert.equal(rec.ok, true, `${name} ${flag}`);
    assert.equal(typeof rec.tool, 'string', `${name} ${flag}`);
    assert.match(rec.usage, /^usage: /, `${name} ${flag}`);
  }
});

test('render-examples.js guards its CLI entry behind require.main === module', () => {
  assert.match(fs.readFileSync(path.join(dir, 'render-examples.js'), 'utf8'), /require\.main === module/);
  const before = process.exitCode;
  require('../tools/render-examples.js');
  assert.equal(process.exitCode, before);
});
