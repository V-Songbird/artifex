'use strict';

// The art bin: one name that runs every command-line tool, a command index
// small enough to read in one call, and a package that carries the tools, the
// examples they name and the runtime skill.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');
const DEV_ONLY = ['run-tests.js', 'lint-unread.js', 'bench.js', 'bench-sim.js', 'render-examples.js', 'markdown-samples.js', 'ax.js', 'parity.js'];
const COMMANDS = ['still', 'film', 'page', 'seeds', 'inspect', 'flashes', 'replay', 'edition', 'view', 'sound', 'stitch', 'image', 'measure', 'styles', 'api', 'doctor', 'edge'];

/** `node <file> ...args` from the library root with closed stdin, resolving `{ status, stdout, stderr }`. */
const runAsync = (file, ...args) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, [file, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 }, (error, stdout, stderr) => {
    if (error && typeof error.code !== 'number') return reject(error);
    resolve({ status: error ? error.code : 0, stdout, stderr });
  });
  child.stdin.end();
});

let rootHelpPromise = null;
const rootHelp = () => (rootHelpPromise ??= runAsync(CLI, '--help'));

let indexedHelpPromise = null;
const indexedHelp = () => (indexedHelpPromise ??= Promise.all(
  COMMANDS.map(async (name) => [name, await runAsync(CLI, name, '--help')]),
).then((entries) => new Map(entries)));

/** The files `npm pack` would put in the package, as served paths. */
function packed() {
  // Outside npm, npm-cli.js sits beside node on Windows and under ../lib on POSIX.
  const bin = path.dirname(process.execPath);
  const npmPaths = [path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const npm = /npm-cli\.js$/.test(process.env.npm_execpath || '') ? process.env.npm_execpath : npmPaths.find((p) => fs.existsSync(p));
  assert.ok(npm, `npm-cli.js not found at ${npmPaths.join(' or ')}; set npm_execpath to its path`);
  const r = spawnSync(process.execPath, [npm, 'pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  // npm 10 prints an array of packages; npm 11 an object keyed by package name.
  const out = JSON.parse(r.stdout);
  const pack = Array.isArray(out) ? out[0] : out['artifex-engine'];
  assert.ok(pack && Array.isArray(pack.files), `npm pack --json printed no file list: ${r.stdout.slice(0, 200)}`);
  return pack.files.map((f) => f.path.replace(/\\/g, '/'));
}

test('package.json names art and artifex as one command and ships the tools, the examples and the runtime skill', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.bin, { art: 'tools/cli.js', artifex: 'tools/cli.js' });
  assert.equal(pkg.scripts.edition, 'node tools/edition.js');
  assert.equal(pkg.scripts.view, 'node tools/view.js');
  const source = fs.readFileSync(CLI, 'utf8');
  assert.ok(source.startsWith('#!/usr/bin/env node\n'), 'cli.js opens with a node shebang and LF line endings');
  assert.ok(!source.includes('\r'), 'cli.js has LF line endings');
});

test('npm pack lists tools/cli.js and skills/artifex/SKILL.md, and leaves out the development-only tools', () => {
  const files = packed();
  for (const want of ['tools/cli.js', 'tools/view.js', 'tools/backends/canvas.js', 'tools/backends/audio.js', 'tools/lib/native-page.js', 'tools/lib/native-read.js', 'skills/artifex/SKILL.md', 'skills/artifex/styles/kit.js', 'examples/index.js', 'tools/js-comments.js', 'tools/record.js', 'core/piece.js']) {
    assert.ok(files.includes(want), `npm pack leaves out ${want}`);
  }
  for (const name of DEV_ONLY) assert.ok(!files.includes('tools/' + name), `npm pack ships the development-only tools/${name}`);
  // Every module a shipped tool requires by a relative path is shipped too.
  const missing = [];
  for (const file of files.filter((f) => /^(?:tools|examples)\/.*\.js$/.test(f))) {
    // A require in code: not in a comment line, not built inside a template string.
    for (const [, rel] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/^(?!\s*(?:\*|\/\/)).*?\brequire\(\s*'(\.{1,2}\/[^'$]+)'\s*\)/gm)) {
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(file), rel));
      if (!/\.(?:c?js|json)$/.test(target)) target += '.js';
      if (!files.includes(target)) missing.push(`${file} requires ${rel}`);
    }
  }
  assert.deepEqual(missing, [], 'a shipped module requires one npm pack leaves out');
});

test('a picture saved under the first name is still recognised and drawn again the same', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'art-before-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The bytes 0.6.1 saved before the command was called art, with only the version brought up to this one, which replay asks for.
  const { VERSION } = require('../core/piece.js');
  const saved = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10" viewBox="0 0 20 10"><metadata id="artifex-manifest">'
    + JSON.stringify({ artifex: VERSION, piece: 'mark', seed: 3, size: { w: 20, h: 10 }, outputs: ['raster', 'vector'], params: {},
      sourceDigest: 'a471f847ec41fbe507010a51ccbd3282eb8809c8257d4715944893bc686db684', t: 0 }).replaceAll('"', '&quot;')
    + '</metadata><path d="M2 1L10 1L10 5L2 5Z" fill="#000000"/></svg>';
  const piece = path.join(dir, 'mark.cjs'), file = path.join(dir, 'mark.svg');
  fs.writeFileSync(piece, "module.exports = { name: 'mark', size: { w: 20, h: 10 }, outputs: ['raster', 'vector'], draw(g) { g.fillRect(2, 1, 8, 4); } };\n");
  fs.writeFileSync(file, saved);
  const r = await runAsync(CLI, 'replay', file, '--piece', piece, '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).match, true, r.stdout);
});

test('art --help prints one line per command in at most 1,500 bytes', async () => {
  const [r, short] = await Promise.all([rootHelp(), runAsync(CLI, '-h')]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Buffer.byteLength(r.stdout) <= 1500, `art --help is ${Buffer.byteLength(r.stdout)} bytes`);
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0], /^usage: art <command> /);
  const named = lines.slice(1).map((l) => /^ {2}([a-z]+) +\S/.exec(l)).filter(Boolean).map((m) => m[1]);
  assert.deepEqual(named, COMMANDS);
  assert.equal(short.stdout, r.stdout, '-h prints the same index');
});

test('edition shows a time-only change for frozen source and identifies the imported settings file', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-frame-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (...names) => path.join(dir, ...names);
  fs.writeFileSync(file('take.cjs'), `const p = { name: 'take', size: { w: 20, h: 10 }, outputs: ['raster', 'vector'],
    time: { duration: 1, hz: 5, loop: false }, params: { frame: { min: 1, max: 3, value: 2, meaning: 'border width' } } };
    Object.defineProperty(p, 'draw', { value(g, s, t) { g.fillRect(t * 8, 1, s.params.frame, 1); } });
    module.exports = Object.freeze(p);`);
  const edition = async (...args) => {
    const result = await runAsync(CLI, 'edition', ...args, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const original = await edition(file('take.cjs'), '--frame', '1', '--out', file('start'));
  const { piece } = require('../tools/piece-input.js').loadExternal(file('start', 'revision.cjs'));
  const { svg } = require('../core/render.js').renderVector(piece, { seed: original.recipe.seed, t: 0.75 });
  fs.writeFileSync(file('pick.svg'), svg);
  const next = await edition(file('take.cjs'), '--from', file('start'), '--settings', file('pick.svg'), '--out', file('next'));
  const hash = require('node:crypto').createHash('sha256').update(svg).digest('hex');
  assert.equal(next.settingsDigest, hash);
  assert.equal((await edition('--check', file('next'), '--expect', next.id)).settingsDigest, hash);
  assert.deepEqual(next.recipe.params, original.recipe.params);
  assert.equal(next.recipe.seed, original.recipe.seed);
  const page = fs.readFileSync(file('next', 'index.html'), 'utf8');
  assert.match(page, /<dt>Frame<\/dt><dd>1 of 5<\/dd>.*<dt>Frame<\/dt><dd>4 of 5<\/dd>/);
  assert.match(page, /<dt>Playhead<\/dt><dd>0.75<\/dd>/);
  assert.match(page, /<dt>Parameter frame<\/dt><dd>2<\/dd>/);
  assert.match(page, /Replay checked the new artwork/);
  assert.match(page, /Changed: frame 1 → 4\./);
  assert.ok(page.includes(next.artworkDigest));
  assert.ok(page.includes(original.id));
  assert.match(next.studioId, /^[0-9a-f]{32}$/);
  assert.ok(page.includes('LOCAL EDITION ' + next.studioId.slice(0, 8)));
  assert.ok(page.includes('--from . --studio ' + next.studioId + ' --set frame=2 --out'));

  const loose = await edition(file('start', 'revision.cjs'), '--settings', file('pick.svg'), '--set', 'frame=3', '--out', file('loose'));
  assert.equal(loose.recipe.t, 0.75);
  assert.equal(loose.recipe.seed, original.recipe.seed);
  assert.equal(loose.recipe.params.frame, 3);
  const wrong = await runAsync(CLI, 'edition', file('take.cjs'), '--settings', file('pick.svg'), '--out', file('wrong'));
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /same source/);
  const later = await edition(file('take.cjs'), '--from', file('next'), '--set', 'frame=3', '--out', file('later'));
  assert.equal(later.previousArtworkDigest, next.artworkDigest);
  const back = await edition(file('take.cjs'), '--from', file('later'), '--settings', file('later', 'previous.svg'), '--out', file('back'));
  assert.equal(back.artworkDigest, next.artworkDigest);
  const replay = await runAsync(CLI, 'replay', file('later', 'art.svg'), '--piece', file('later', 'revision.cjs'));
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(JSON.parse(fs.readFileSync(replay.stdout.match(/report: (.+)/)[1])).match, true);
  assert.equal((await edition('--check', file('later'), '--expect', later.id)).pinned, true);
});

test('a still studio copies the drawn frame and exact controls into a fresh editable edition', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-studio-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'diseño mío.cjs'), first = path.join(dir, 'first');
  const piece = "globalThis.editionSourceRan = true; module.exports = {name:'take',size:{w:20,h:20},outputs:['raster','vector'],boxes:{w:[10,40],h:[10,40]},"
    + "time:{duration:1,hz:5,loop:false},params:{width:{min:12,max:120,value:60,meaning:'mark width'}},"
    + "draw(g,s,t){g.fillRect(t*8,1,s.params.width,1)}};";
  fs.writeFileSync(source, piece);
  const run = (cwd, ...args) => {
    const result = spawnSync(process.execPath, [CLI, 'edition', ...args, '--json'], { cwd, encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  function studio(folder, clipboard) {
    const { document, elements, window } = require('./fake-page.js').fakePage();
    const page = fs.readFileSync(path.join(folder, 'studio.html'), 'utf8');
    assert.match(page, /<button [^>]*id="copyEdition"[^>]*>Copy edition command/);
    require('node:vm').runInNewContext(page.match(/<script>([\s\S]*)<\/script>/)[1], {
      window, document, navigator: { clipboard }, crypto: require('node:crypto').webcrypto,
      performance, Blob, URL, setTimeout, clearTimeout, location: { search: '' }, history: { replaceState() {} }, cancelAnimationFrame() {}, addEventListener() {},
    });
    return { api: window.__artifex, button: elements.get('copyEdition'), command: elements.get('editionCommand'),
      status: elements.get('editionStatus'), width: elements.get('params').children[0].children[0] };
  }
  const original = run(dir, source, '--frame', '1', '--out', first);
  let copied;
  const { api, button, command, width } = studio(first, { async writeText(value) { copied = value; } });
  width.value = '96';
  width.oninput();
  api.setSeed(0);
  api.setT(0.79);
  await button.onclick();
  assert.match(copied, /^art edition "\.\/source\/diseño mío\.cjs" --from \. --studio [0-9a-f]{32} --seed 0 --frame 4 --set width=96 --out \.\.\/revision-[0-9a-f]+$/);
  const [, entry, args] = copied.match(/^art edition "([^"]+)" (.*)$/);
  const edition = require('../tools/edition.js');
  const other = run(dir, source, '--frame', '1', '--out', 'other', '--reference', 'different approval');
  assert.notEqual(original.studioId, other.studioId);
  const flags = args.split(' ');
  const blocked = path.join(dir, 'blocked');
  const guarded = [...flags.slice(0, -1), path.join(blocked, 'child')];
  t.after(() => { delete globalThis.editionSourceRan; });
  await assert.rejects(edition.main([entry, ...guarded.slice(2)], first), /--studio.*--from/);
  await assert.rejects(edition.main([entry, '--from', '.', '--studio', 'invalid', '--out', blocked], first), /--studio.*32/);
  const label = original.studioId.slice(0, 8);
  assert.ok(fs.readFileSync(path.join(first, 'studio.html'), 'utf8').includes('Edition <b>' + label + '</b>'));
  await assert.rejects(edition.main([entry, ...guarded], other.directory), new RegExp('edition ' + label + '.*index.html.*original edition folder'));
  await assert.rejects(edition.main([source, ...guarded], first), /source path/);
  await assert.rejects(edition.main([entry, ...guarded, '--expect', other.id], first), /separately saved/);
  assert.equal(globalThis.editionSourceRan, undefined);
  assert.equal(fs.existsSync(blocked), false);
  const moved = path.join(dir, 'moved');
  fs.renameSync(first, moved);
  const next = run(moved, entry, ...flags);
  assert.equal(next.history[0].id, original.id);
  await assert.rejects(edition.main([entry, ...flags], next.directory), /original edition folder/);
  assert.equal(next.previousArtworkDigest, original.artworkDigest);
  assert.equal(next.recipe.t, 0.75);
  assert.equal(next.recipe.seed, 0);
  assert.equal(next.recipe.params.width, 96);
  assert.equal(next.settingsDigest, undefined);
  const previous = copied;
  await button.onclick();
  assert.notEqual(copied, previous);
  width.value = '';
  width.oninput();
  assert.equal(command.value, '');
  assert.equal(button.disabled, true);
  width.value = '80';
  width.oninput();
  assert.equal(button.disabled, false);
  api.setBox(30, 30);
  assert.equal(button.disabled, true);
  const again = studio(next.directory, { async writeText() { throw Error('denied'); } });
  assert.equal(Number(again.width.value), 96);
  assert.equal(again.api.manifest().t, 0.75);
  let selected = false;
  again.command.select = () => { selected = true; };
  await again.button.onclick();
  assert.equal(selected, true);
  assert.equal(again.command.hidden, false);
  assert.match(again.command.value, /--frame 4 --set width=96/);
  assert.match(again.status.textContent, /manually/);
  again.api.render.drawFrame = () => { throw Error('draw failed'); };
  again.api.setT(1);
  assert.equal(again.command.value, '');
  assert.equal(again.button.disabled, true);
  for (const [loop, expected] of [[false, 1], [true, 0.8]]) {
    fs.writeFileSync(source, piece.replace('loop:false', 'loop:' + loop));
    assert.equal(run(dir, source, '--frame', '5', '--out', 'last-' + loop).recipe.t, expected);
  }
  for (const flags of [['0'], ['6'], ['1.5'], ['1e0'], ['1', '--frame', '2'], ['1', '--format', 'mp4'], ['1', '--session', 'missing']]) {
    await assert.rejects(edition.main([source, '--out', 'bad', '--frame', ...flags], dir), /--frame/);
  }
  fs.writeFileSync(source, piece.replace(/time:.*?,params:/, 'params:'));
  await assert.rejects(edition.main([source, '--out', 'bad', '--frame', '1'], dir), /--frame/);
  assert.equal(fs.existsSync(path.join(dir, 'bad')), false);
});

test('doctor honors human help through the bin and consumes its edge path before looking for flags', async () => {
  const result = await runAsync(CLI, 'doctor', '--help', '--json', '--human');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^usage: art doctor /);
  const opts = require('../tools/doctor.js').parseArgs(['--edge', '-h']);
  assert.equal(opts.edge, '-h');
  assert.equal(opts.help, false);
});

test('art --help --json prints the index as one record: name, summary and usage per command', async () => {
  const [r, textRes, helps] = await Promise.all([runAsync(CLI, '--help', '--json'), rootHelp(), indexedHelp()]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 1, 'one line');
  const record = JSON.parse(lines[0]);
  assert.equal(record.ok, true);
  assert.equal(record.tool, 'artifex');
  assert.match(record.usage, /^usage: art <command> /);
  assert.deepEqual(record.commands.map((c) => c.name), COMMANDS);
  const text = textRes.stdout;
  for (const c of record.commands) {
    assert.deepEqual(Object.keys(c), ['name', 'summary', 'usage'], c.name);
    assert.ok(c.summary && text.includes(c.summary), `${c.name}: the text index carries the same summary`);
    // Each usage is the line the tool's own --help prints, without "usage: ".
    const ownRes = helps.get(c.name);
    assert.equal(ownRes.status, 0, `${c.name}: ${ownRes.stderr}`);
    const own = ownRes.stdout.split('\n').find((l) => l.startsWith('usage: ')).slice('usage: '.length);
    if (c.name === 'inspect') {
      // inspect is seeds --inspect: the --inspect form of seeds' usage, named as art inspect.
      assert.match(c.usage, /^art inspect <piece> \[--frames N \| --at s,s,\.\.\. \| .*\[--timeout-ms N\] \[--edge PATH\] \[--browser-arg ARG\]$/);
    }
    assert.equal(c.usage, own, c.name);
  }
});

test('every indexed command answers --help with exit 0 and a usage line naming art <command>', async () => {
  const helps = await indexedHelp();
  for (const name of COMMANDS) {
    const r = helps.get(name);
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const usage = r.stdout.split('\n').find((l) => l.startsWith('usage: '));
    assert.ok(usage, `${name} --help prints no usage line: ${r.stdout}`);
    assert.ok(usage.startsWith(`usage: art ${name} `), `${name}: ${usage.slice(0, 120)}`);
  }
});

test('no message an indexed tool prints names npm run, which an installed package cannot run', () => {
  const { uncomment } = require('../tools/js-comments.js');
  const { COMMANDS: index } = require('../tools/cli.js');
  const found = [];
  for (const file of new Set(index.map((c) => c.file))) {
    uncomment(fs.readFileSync(path.join(ROOT, 'tools', file), 'utf8')).split('\n').forEach((line, i) => {
      if (/npm run/.test(line)) found.push(`tools/${file}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(found, []);
});

test('every shipped tool\'s usage line names art <command> or the node form, never npm run', async () => {
  const tools = fs.readdirSync(path.join(ROOT, 'tools')).filter((f) => f.endsWith('.js') && !DEV_ONLY.includes(f) && f !== 'cli.js'
    && /require\.main === module/.test(fs.readFileSync(path.join(ROOT, 'tools', f), 'utf8')));
  assert.ok(tools.length >= 14, tools.join(', '));
  const [results, pack] = await Promise.all([
    Promise.all(tools.map(async (file) => [file, await runAsync(path.join(ROOT, 'tools', file), '--help')])),
    runAsync(path.join(ROOT, 'tools', 'styles.js'), 'pack', '--help'),
  ]);
  for (const [file, r] of results) {
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
    assert.ok(!/npm run/.test(r.stdout), `${file}: ${r.stdout.slice(0, 160)}`);
    assert.match(r.stdout, /^usage: (?:art [a-z]+|node tools\/[\w.-]+\.js)\b/m, file);
  }
  assert.match(pack.stdout, /^usage: art styles pack <marks\.js> /, 'styles pack');
});

test('a bundled vector piece can reuse a native path from module scope in SVG', () => {
  const { validate, solve } = require('../core/piece.js');
  const { bundle } = require('../tools/build-page.js');
  class NativePath {
    rect(...args) { this.box = args; }
  }
  const source = bundle({ source: 'const cached = new Path2D(); cached.rect(1, 2, 3, 4);' });
  const cached = require('node:vm').runInNewContext(source + '\ncached', { Path2D: NativePath });
  assert.ok(cached instanceof NativePath);
  assert.deepEqual(cached.box, [1, 2, 3, 4]);
  const p = validate({ name: 'thing', size: { w: 100, h: 50 }, outputs: ['raster', 'vector'], draw(g) { g.fill(cached); } });
  assert.match(require('../core/export.js').svg(p, solve(p), 0), /<path /);
});

test('art runs the tool\'s own main: same output and exit status as the node form', async () => {
  const pairs = [['stitch', 'stitch.js', ['a.mp4']], ['api', 'api.js', ['no-such-module']], ['styles', 'styles.js', ['list', '--json']]];
  const ran = await Promise.all(pairs.map(async ([name, file, args]) => [
    name,
    await runAsync(path.join(ROOT, 'tools', file), ...args),
    await runAsync(CLI, name, ...args),
  ]));
  for (const [name, direct, bin] of ran) {
    assert.equal(bin.status, direct.status, name);
    assert.equal(bin.stdout, direct.stdout, name);
    assert.equal(bin.stderr, direct.stderr, name);
  }
});

test('art refuses an unknown command with the closest name, and no command at all', async (t) => {
  const [unknown, unknownHelp, unknownJson, noCmd, optFirst] = await Promise.all([
    runAsync(CLI, 'stil', 'bloom'),
    runAsync(CLI, 'stil', '--help'),
    runAsync(CLI, 'flash', '--json'),
    runAsync(CLI),
    runAsync(CLI, '--json', 'still'),
  ]);
  await t.test('unknown command', () => {
    assert.equal(unknown.status, 1);
    assert.equal(unknown.stdout, '');
    assert.match(unknown.stderr, /^art: unknown command "stil"; did you mean still\? art --help lists the commands\nusage: art <command> [^\n]+\n$/);
  });
  await t.test('unknown command asked for --help', () => {
    assert.equal(unknownHelp.status, 1);
    assert.equal(unknownHelp.stdout, '');
    assert.match(unknownHelp.stderr, /^art: unknown command "stil"; did you mean still\?/);
  });
  await t.test('unknown command under --json', () => {
    assert.equal(unknownJson.status, 1);
    const record = JSON.parse(unknownJson.stdout);
    assert.equal(record.ok, false);
    assert.equal(record.error.code, 'unknown-command');
    assert.equal(record.error.got, 'flash');
    assert.equal(record.error.hint, 'flashes');
  });
  await t.test('no command', () => {
    assert.equal(noCmd.status, 1);
    assert.match(noCmd.stderr, /^art: name a command; art --help lists them\nusage: art <command> [^\n]+\n$/);
  });
  await t.test('an option before the command', () => {
    assert.equal(optFirst.status, 1);
    assert.match(optFirst.stderr, /^art: name the command first, got --json; art --help lists them\nusage: /);
  });
});

test('art view and edition honor end-of-options guards for shared flags and point view help to docs/apis/work.md', async () => {
  const { commonArgs } = require('../tools/cli.js');
  assert.deepEqual(commonArgs(['view', '--help', '--json', '--', 'x']), { help: true, json: true });
  assert.deepEqual(commonArgs(['view', '--', '--help', '--json']), { help: false, json: false });
  const [viewHelp, viewAfterDash, viewShortAfterDash, editionAfterDash, editionShortAfterDash, viewJsonAfterDash] = await Promise.all([
    runAsync(CLI, 'view', '--help'),
    runAsync(CLI, 'view', '--', '--help'),
    runAsync(CLI, 'view', '--', '-h'),
    runAsync(CLI, 'edition', '--', '--help'),
    runAsync(CLI, 'edition', '--', '-h'),
    runAsync(CLI, 'view', '--', '--json'),
  ]);
  assert.equal(viewHelp.status, 0, viewHelp.stderr);
  assert.match(viewHelp.stdout, /docs\/apis\/work\.md/);
  assert.doesNotMatch(viewHelp.stdout, /package README/);
  for (const [label, r] of [
    ['view -- --help', viewAfterDash],
    ['view -- -h', viewShortAfterDash],
    ['edition -- --help', editionAfterDash],
    ['edition -- -h', editionShortAfterDash],
    ['view -- --json', viewJsonAfterDash],
  ]) {
    assert.equal(r.status, 1, label);
    assert.equal(r.stdout, '', label + ' prints neither help nor a record to stdout');
  }
});
