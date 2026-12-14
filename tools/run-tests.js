#!/usr/bin/env node
'use strict';

// Run the test files a change can reach, one run at a time on this machine.
//
// Several worktrees of this repository share one machine. Each `node --test`
// starts as many test processes as the machine has threads less one, so two
// suites at once ask for twice the machine. This runner keeps them apart:
//
//   - It selects only the tests/*.test.js files that reach a changed file. The
//     changed files are those that differ between the working tree and the
//     merge base with --base (main by default), plus untracked files.
//   - A test reaches a file it requires, through `./`, `../` or `artifex/`,
//     or a file it names by qualified repo/relative path, `path.join`/`resolve`
//     segments, root filename or same-directory sibling, and so on through each
//     file it reaches. `artifex/core/`, `artifex/styles/` and `<library root>/`
//     specs count as requires. package.json is reached by name but reaches
//     nothing further; a Markdown file reaches only the files its fenced js
//     samples require by those three names, comments skipped. A test that lists
//     a directory is not seen, except those named in READS, so run --all before
//     merging.
//   - A run holds a lock file in the system temp directory. A second run from
//     any worktree waits for it (bounded by --lock-timeout-ms when given), and
//     takes over a lock whose process is gone.
//   - It passes --test-concurrency, half the machine's threads by default.
//
// --all runs every test file under the same lock and cap. --list prints the
// selection and runs nothing.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { jsSamples } = require('./markdown-samples');
// A name in a comment is prose, not a dependency.
const { uncomment } = require('./js-comments');

const ROOT = path.join(__dirname, '..');
const LOCK = path.join(os.tmpdir(), 'artifex-tests.lock');
// Changed files that reach every test.
const EVERYTHING = new Set(['package.json', '.nvmrc']);
const USAGE = 'usage: node tools/run-tests.js [--all] [--list] [--base main] [--concurrency N] [--lock-timeout-ms N]';

function parseArgs(args) {
  const out = { all: false, list: false, base: 'main', concurrency: Math.max(1, Math.floor(os.availableParallelism() / 2)), lockTimeoutMs: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--all') out.all = true;
    else if (a === '--list') out.list = true;
    else if (a === '--base') {
      out.base = args[++i];
      if (!out.base) throw new Error('--base needs a branch or commit');
    } else if (a === '--concurrency') {
      out.concurrency = Number(args[++i]);
      if (!Number.isInteger(out.concurrency) || out.concurrency < 1) throw new Error(`--concurrency needs a whole number of 1 or more, got "${args[i]}"`);
    } else if (a === '--lock-timeout-ms') {
      const raw = args[++i];
      out.lockTimeoutMs = Number(raw);
      if (raw === undefined || !/^\d+$/.test(raw) || out.lockTimeoutMs > 2147483647) {
        throw new Error(`--lock-timeout-ms needs a whole number of milliseconds from 0 to 2147483647, got "${raw}"`);
      }
    } else throw new Error(a.startsWith('-') ? `unknown option ${a}` : `unexpected argument "${a}"`);
  }
  return out;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }).split('\n').map((s) => s.trim()).filter(Boolean);
}

// A require spec: relative, or one of the skill's names for the library
// (`artifex/core/<file>`, `artifex/styles/<file>`, `<library root>/<path>`).
const REQUIRE = /\brequire\s*\(\s*['"]((?:\.\.?|artifex|<library root>)\/[^'"]+)['"]/g;

/** The repository path a require spec in `from` names, as the skill samples resolve it. */
function specPath(spec, from) {
  if (spec.startsWith('<library root>/')) return spec.slice('<library root>/'.length);
  if (spec.startsWith('artifex/styles/')) return 'skills/' + spec;
  if (spec.startsWith('artifex/')) return spec.slice('artifex/'.length);
  return path.posix.join(path.posix.dirname(from), spec);
}

const QUALIFIED_PATH = /(?<![\w./\\-])(?:<library root>\/|(?:\.\.?\/)+|[\w.-]+\/)(?:[\w.-]+\/)*[\w.-]+\.(?:c?js|json|md)\b/g;
const PATH_JOIN_CALL = /\bpath\.(?:posix\.|win32\.)?(?:join|resolve)\s*\(([^)]+)\)/g;
const BARE_FILE = /(?<![\w./\\-])[\w.-]+\.(?:c?js|json|md)\b/g;

/** Each file's direct dependencies: the files it requires and the files it names by qualified or local path. */
function edges(files, read) {
  const known = new Set(files);
  const out = new Map();
  const follow = (f, text, deps, relative) => {
    for (const [, spec] of text.matchAll(REQUIRE)) {
      if (!relative && spec.startsWith('.')) continue;
      const base = specPath(spec, f);
      const hit = [base, base + '.js', base + '/index.js'].find((p) => known.has(p));
      if (hit) deps.add(hit);
    }
  };
  for (const f of files) {
    const deps = new Set();
    // package.json names every tool, so following it would reach them all.
    if (/\.(c?js|json)$/.test(f) && !EVERYTHING.has(f)) {
      const text = uncomment(read(f));
      follow(f, text, deps, true);
      const dir = path.posix.dirname(f);
      for (const [raw] of text.matchAll(QUALIFIED_PATH)) {
        if (raw.startsWith('./') || raw.startsWith('../') || raw.startsWith('artifex/') || raw.startsWith('<library root>/')) {
          const cand = path.posix.normalize(specPath(raw, f));
          if (known.has(cand)) deps.add(cand);
        } else {
          const fromRoot = path.posix.normalize(raw);
          if (known.has(fromRoot)) deps.add(fromRoot);
          else {
            const fromDir = path.posix.normalize(path.posix.join(dir, raw));
            if (known.has(fromDir)) deps.add(fromDir);
          }
        }
      }
      for (const [, inner] of text.matchAll(PATH_JOIN_CALL)) {
        const lits = [...inner.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
        for (let i = 0; i < lits.length; i++) {
          const joined = lits.slice(i).join('/');
          if (!/\.(?:c?js|json|md)$/.test(joined)) continue;
          const fromRoot = path.posix.normalize(joined);
          if (known.has(fromRoot)) { deps.add(fromRoot); break; }
          const fromDir = path.posix.normalize(path.posix.join(dir, joined));
          if (known.has(fromDir)) { deps.add(fromDir); break; }
        }
      }
      for (const [name] of text.matchAll(BARE_FILE)) {
        if (known.has(name)) deps.add(name);
        const sib = dir === '.' ? name : `${dir}/${name}`;
        if (known.has(sib)) deps.add(sib);
      }
    } else if (f.endsWith('.md')) {
      // A Markdown file reaches only the library files its fenced js samples require by the skill's names.
      for (const { source } of jsSamples(read(f))) follow(f, uncomment(source), deps, false);
    }
    deps.delete(f);
    out.set(f, deps);
  }
  return out;
}

// Tests that list a directory, so no edge reaches what they read: each is selected
// by a changed file matching one pattern, and also reaches what the matching files
// require. The skill-samples test reads the skill's docs; the library files, styles
// and tools a sample requires are edges from those docs, so only the docs and core/
// (a sample may reach a core module through a path the docs do not spell) are listed.
const READS = {
  'tests/skill-samples.test.js': [/^skills\/artifex\/(?:SKILL|reference\/[^/]+)\.md$/, /^core\//],
};

/** The tests whose dependencies, followed to the end, include a changed file. */
function affected(tests, deps, changed) {
  const hit = new Set(changed);
  return tests.filter((t) => {
    const reads = READS[t] || [];
    if (reads.some((re) => changed.some((f) => re.test(f)))) return true;
    const seen = new Set([t]);
    const stack = [t];
    // The Markdown files it reads are dependencies too, so what their samples require is reached.
    if (reads.length) for (const f of deps.keys()) if (f.endsWith('.md') && reads.some((re) => re.test(f))) { seen.add(f); stack.push(f); }
    while (stack.length) {
      const f = stack.pop();
      if (hit.has(f)) return true;
      for (const d of deps.get(f) || []) if (!seen.has(d)) { seen.add(d); stack.push(d); }
    }
    return false;
  });
}

/** Wait until no other test run on this machine holds the lock (bounded by timeoutMs when set), then hold it. */
async function acquire({
  lock = LOCK,
  timeoutMs = null,
  pollMs = 2000,
  now = () => performance.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  isAlive = alive,
  onExit = true,
} = {}) {
  let told = false;
  const start = now();
  for (;;) {
    try {
      fs.writeFileSync(lock, `${process.pid}\n${ROOT}\n`, { flag: 'wx' });
      const drop = () => release(lock);
      if (onExit) process.on('exit', drop);
      return drop;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const [pid, where] = (fs.existsSync(lock) ? fs.readFileSync(lock, 'utf8') : '').split('\n');
    // A lock with no pid yet is being written; clear it only if abandoned past 5 s (catching ENOENT if released meanwhile).
    let ageMs = 0;
    if (!pid) {
      try { ageMs = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
    }
    if (pid ? !isAlive(Number(pid)) : ageMs > 5000) {
      fs.rmSync(lock, { force: true });
      continue;
    }
    if (timeoutMs !== null) {
      const remaining = timeoutMs - (now() - start);
      if (remaining <= 0) {
        throw new Error(`timed out after ${timeoutMs} ms waiting for the test lock held by ${where || 'another worktree'} (pid ${pid || '?'})`);
      }
      if (!told) { console.error(`run-tests: waiting for the test run in ${where || 'another worktree'} (pid ${pid || '?'}) to finish`); told = true; }
      await wait(Math.min(pollMs, remaining));
      continue;
    }
    if (!told) { console.error(`run-tests: waiting for the test run in ${where || 'another worktree'} (pid ${pid || '?'}) to finish`); told = true; }
    await wait(pollMs);
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

function release(lock = LOCK) {
  try { if (fs.readFileSync(lock, 'utf8').split('\n')[0] === String(process.pid)) fs.rmSync(lock, { force: true }); } catch { /* already gone */ }
}

async function main({ all, list, base, concurrency, lockTimeoutMs }) {
  const files = [...new Set([...git(['ls-files']), ...git(['ls-files', '--others', '--exclude-standard'])])];
  const tests = files.filter((f) => /^tests\/[^/]+\.test\.js$/.test(f)).sort();
  let selected = tests;
  if (!all) {
    const fork = git(['merge-base', base, 'HEAD'])[0];
    const changed = [...new Set([...git(['diff', '--name-only', fork]), ...git(['ls-files', '--others', '--exclude-standard'])])];
    const wide = changed.filter((f) => EVERYTHING.has(f));
    if (wide.length) console.error(`run-tests: ${wide.join(', ')} changed, so every test runs`);
    else {
      const deps = edges(files, (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return ''; } });
      selected = affected(tests, deps, changed);
      const unreached = changed.filter((f) => /\.c?js$/.test(f) && affected(tests, deps, [f]).length === 0);
      if (unreached.length) console.error(`run-tests: no test reaches ${unreached.join(', ')}`);
    }
    console.error(`run-tests: ${changed.length} changed file(s) against ${base}; ${selected.length} of ${tests.length} test files reach them`);
  }
  if (list) { for (const t of selected) console.log(t); return; }
  if (!selected.length) return;
  await acquire({ timeoutMs: lockTimeoutMs });
  console.error(`run-tests: running ${selected.length} test file(s), at most ${concurrency} at once`);
  const run = spawnSync(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...selected], { cwd: ROOT, stdio: 'inherit' });
  process.exitCode = run.status ?? 1;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) console.log(USAGE);
  else {
    let opts;
    try { opts = parseArgs(args); } catch (e) {
      console.error('run-tests: ' + e.message + '\n' + USAGE);
      process.exitCode = 1;
    }
    // Ctrl+C or SIGTERM ends the run through process.exit, so the lock is released.
    process.on('SIGINT', () => process.exit(130));
    process.on('SIGTERM', () => process.exit(143));
    if (opts) main(opts).catch((error) => { console.error('run-tests: ' + error.message); process.exitCode = 1; });
  }
}

module.exports = { parseArgs, edges, affected, acquire };
