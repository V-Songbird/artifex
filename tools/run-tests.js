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
//   - A test reaches a file it requires in real code, through `./`, `../` or
//     `art/`, or a file it names by exact qualified repo/relative path,
//     `path.join`/`resolve` segments, root filename or same-directory sibling,
//     and so on through each file it reaches. `art/core/`,
//     `art/styles/` and `<library root>/` specs count as requires.
//     package.json is reached by name but reaches nothing further; a Markdown
//     file reaches only the files its fenced js samples require by those three
//     names, comments skipped. Test-fixture strings (prose/code inside string
//     literals, object-key virtual-file maps) and tests/negative.js MUTATIONS
//     patch targets are excluded from graph edges. A test that lists a
//     directory is not seen, except those named in READS, so run --all before
//     merging.
//   - A run holds a lock file in the system temp directory. A second run from
//     any worktree waits for it (bounded by --lock-timeout-ms when given), and
//     takes over a lock whose process is gone.
//   - Under the lock it runs at most `availableParallelism() - 2` files at
//     once (at least 1), ordered heaviest-first (LPT) from recorded per-file
//     timings (falling back to file size).
//
// --all runs every test file under the same lock and cap. --list prints the
// selection (in LPT order) and runs nothing. --timings prints per-file
// durations, --slowest [N] prints the N slowest files (10 by default), and
// --fail-fast aborts remaining files after the first failure.

const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const COMPILE_CACHE_DIR = process.env.NODE_COMPILE_CACHE || path.join(os.tmpdir(), 'art-node-compile-cache');
process.env.NODE_COMPILE_CACHE = COMPILE_CACHE_DIR;
if (typeof Module.enableCompileCache === 'function') {
  try { Module.enableCompileCache(COMPILE_CACHE_DIR); } catch { /* cache is best-effort */ }
}
const { execFileSync } = require('node:child_process');
const { run: runTests } = require('node:test');
const { spec } = require('node:test/reporters');
const { jsSamples } = require('./markdown-samples');
// A name in a comment or string is scanned once so fixture strings do not act as code.
const { scan, uncomment } = require('./js-comments');

const ROOT = path.join(__dirname, '..');
// Every checkout on the machine shares this name, those of earlier versions included.
const LOCK = path.join(os.tmpdir(), 'artifex-tests.lock');
const TIMINGS = path.join(ROOT, 'out', 'test-timings.json');
// Changed files that reach every test.
const EVERYTHING = new Set(['package.json', '.nvmrc']);
const USAGE = 'usage: node tools/run-tests.js [--all] [--list] [--base main] [--concurrency N] [--lock-timeout-ms N] [--timings] [--slowest [N]] [--fail-fast]';

function defaultConcurrency(parallelism = os.availableParallelism()) {
  return Math.max(1, parallelism - 2);
}

function parseArgs(args, { parallelism = os.availableParallelism() } = {}) {
  const out = {
    all: false,
    list: false,
    base: 'main',
    concurrency: defaultConcurrency(parallelism),
    lockTimeoutMs: null,
    timings: false,
    slowest: null,
    failFast: false,
  };
  let sawBase = false, sawConcurrency = false, sawLockTimeout = false, sawSlowest = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--all') out.all = true;
    else if (a === '--list') out.list = true;
    else if (a === '--timings') out.timings = true;
    else if (a === '--fail-fast') out.failFast = true;
    else if (a === '--base') {
      if (sawBase) throw new Error('give --base only once');
      sawBase = true;
      out.base = args[++i];
      if (!out.base || out.base.startsWith('-')) throw new Error('--base needs a branch or commit');
    } else if (a === '--concurrency') {
      if (sawConcurrency) throw new Error('give --concurrency only once');
      sawConcurrency = true;
      const raw = args[++i];
      out.concurrency = Number(raw);
      if (raw === undefined || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(out.concurrency)) {
        throw new Error(`--concurrency needs a whole number of 1 or more, got "${raw}"`);
      }
    } else if (a === '--lock-timeout-ms') {
      if (sawLockTimeout) throw new Error('give --lock-timeout-ms only once');
      sawLockTimeout = true;
      const raw = args[++i];
      out.lockTimeoutMs = Number(raw);
      if (raw === undefined || !/^\d+$/.test(raw) || out.lockTimeoutMs > 2147483647) {
        throw new Error(`--lock-timeout-ms needs a whole number of milliseconds from 0 to 2147483647, got "${raw}"`);
      }
    } else if (a === '--slowest') {
      if (sawSlowest) throw new Error('give --slowest only once');
      sawSlowest = true;
      const next = args[i + 1];
      if (next === undefined || /^--/.test(next) || next === '-h') {
        out.slowest = 10;
      } else {
        const raw = args[++i];
        const n = Number(raw);
        if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n)) {
          throw new Error(`--slowest needs a whole number of 1 or more, got "${raw}"`);
        }
        out.slowest = n;
      }
    } else throw new Error(a.startsWith('-') ? `unknown option ${a}` : `unexpected argument "${a}"`);
  }
  return out;
}

function git(args, root = ROOT) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).split('\n').map((s) => s.trim()).filter(Boolean);
}

/** The repository's files: what Git tracks or would add, or every file on disk in a copy without Git, such as the mutation suite's. */
function repoFiles(root = ROOT) {
  if (!fs.existsSync(path.join(root, '.git'))) {
    return fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replace(/\\/g, '/'));
  }
  return [...new Set([...git(['ls-files'], root), ...git(['ls-files', '--others', '--exclude-standard'], root)])];
}

/** The repository path a require spec in `from` names, as the skill samples resolve it. */
function specPath(spec, from) {
  if (spec === '@oscinium/art') return 'tools/work.js';
  if (spec === '@oscinium/art/run' || spec === '@oscinium/art/run.js') return 'tools/run.js';
  if (spec.startsWith('<library root>/')) return spec.slice('<library root>/'.length);
  if (spec.startsWith('@oscinium/art/skills/art/styles/')) return spec.slice('@oscinium/art/'.length);
  if (spec.startsWith('@oscinium/art/styles/')) return 'skills/art/' + spec.slice('@oscinium/art/'.length);
  if (spec.startsWith('@oscinium/art/')) return spec.slice('@oscinium/art/'.length);
  if (spec.startsWith('art/styles/')) return 'skills/' + spec;
  if (spec.startsWith('art/')) return spec.slice('art/'.length);
  return path.posix.join(path.posix.dirname(from), spec);
}

const EXT = '(?:c?js|json|jsonl|md|txt|LICENSE|yaml|png|svg)';
const EXACT_QUALIFIED = new RegExp(`^(?:<library root>\\/|(?:\\.\\.?\\/)+|[\\w.-]+\\/)(?:[\\w.-]+\\/)*[\\w.-]+\\.${EXT}$`);
const EXACT_BARE = new RegExp(`^[\\w.-]+\\.${EXT}$`);
const JOINED_EXT = new RegExp(`\\.${EXT}$`);
const REQUIRE_CALL = /(?<![\w$.])require\s*\(\s*(['"])/g;
const PATH_JOIN_OPEN = /\bpath\.(?:posix\.|win32\.)?(?:join|resolve)\s*\(/g;

/** Argument spans `[start, end]` of every `path.join(...)` / `path.resolve(...)` call, keeping nested calls intact. */
function pathJoinSpans(codeOnly) {
  const spans = [];
  for (const m of codeOnly.matchAll(PATH_JOIN_OPEN)) {
    const start = m.index + m[0].length;
    let depth = 1, i = start;
    for (; i < codeOnly.length && depth > 0; i++) {
      if (codeOnly[i] === '(') depth++;
      else if (codeOnly[i] === ')') depth--;
    }
    if (depth === 0) spans.push([start, i - 1]);
  }
  return spans;
}

/** Strip `const MUTATIONS = [ ... ]` from negative.js so patch target specs do not become graph edges. */
function stripMutations(src) {
  const m = /\bconst\s+MUTATIONS\s*=\s*\[/.exec(src);
  if (!m) return src;
  const open = m.index + m[0].length - 1;
  const ranges = scan(src);
  let ri = 0;
  while (ri < ranges.length && ranges[ri][2] <= open) ri++;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    while (ri < ranges.length && ranges[ri][2] <= i) ri++;
    if (ri < ranges.length && i >= ranges[ri][1]) { i = ranges[ri][2] - 1; continue; }
    if (src[i] === '[') depth++;
    else if (src[i] === ']' && !--depth) return src.slice(0, open + 1) + src.slice(i);
  }
  return src;
}

/** Blank non-code ranges (strings, templates, regexes) while keeping quotes and line breaks. */
function blankRanges(text, ranges) {
  const chars = text.split('');
  for (const [, a, b] of ranges) {
    for (let k = a; k < b; k++) if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
  }
  return chars.join('');
}

/** Previous non-whitespace character before index `at` in `src`, or `''`. */
function prevCodeChar(src, at) {
  for (let i = at - 1; i >= 0; i--) if (!/\s/.test(src[i])) return src[i];
  return '';
}

/** Next non-whitespace character after index `at` in `src`, or `''`. */
function nextCodeChar(src, at) {
  for (let i = at + 1; i < src.length; i++) if (!/\s/.test(src[i])) return src[i];
  return '';
}

/** Each file's direct dependencies: real requires and exact path literals, excluding fixture strings and negative.js patch targets. */
function edges(files, read) {
  const known = new Set(files);
  const out = new Map();
  const addSpec = (f, spec, deps, relative) => {
    if (!relative && spec.startsWith('.')) return;
    const base = specPath(spec, f);
    const hit = [base, base + '.js', base + '/index.js'].find((p) => known.has(p));
    if (hit) deps.add(hit);
  };
  const followCodeRequires = (f, text, deps, relative) => {
    const ranges = scan(text);
    const codeOnly = blankRanges(text, ranges);
    const stringEnd = new Map();
    for (const [kind, a, b] of ranges) if (kind === 'string') stringEnd.set(a, b);
    const specRe = relative ? /^(?:\.\.?|(?:@oscinium\/)?art|<library root>)\// : /^(?:art|<library root>)\//;
    for (const m of codeOnly.matchAll(REQUIRE_CALL)) {
      const a = m.index + m[0].length;
      const b = stringEnd.get(a);
      if (b === undefined) continue;
      const spec = text.slice(a, b);
      if ((relative && spec === '@oscinium/art') || specRe.test(spec)) addSpec(f, spec, deps, relative);
    }
    return { ranges, codeOnly };
  };
  const addPathLiteral = (f, dir, raw, deps) => {
    if (EXACT_QUALIFIED.test(raw)) {
      if (raw.startsWith('./') || raw.startsWith('../') || raw.startsWith('art/') || raw.startsWith('<library root>/')) {
        const cand = path.posix.normalize(specPath(raw, f));
        if (known.has(cand)) deps.add(cand);
        else if (raw.startsWith('./')) {
          const fromRoot = path.posix.normalize(raw.slice(2));
          if (known.has(fromRoot)) deps.add(fromRoot);
        }
      } else {
        const fromRoot = path.posix.normalize(raw);
        if (known.has(fromRoot)) deps.add(fromRoot);
        else {
          const fromDir = path.posix.normalize(path.posix.join(dir, raw));
          if (known.has(fromDir)) deps.add(fromDir);
        }
      }
    } else if (EXACT_BARE.test(raw)) {
      if (known.has(raw)) deps.add(raw);
      const sib = dir === '.' ? raw : `${dir}/${raw}`;
      if (known.has(sib)) deps.add(sib);
    }
  };
  for (const f of files) {
    const deps = new Set();
    // package.json names every tool, so following it would reach them all.
    if (/\.c?js$/.test(f) && !EVERYTHING.has(f)) {
      let src = read(f);
      if (f === 'tests/negative.js' || f.endsWith('/negative.js')) src = stripMutations(src);
      const text = uncomment(src);
      const { ranges, codeOnly } = followCodeRequires(f, text, deps, true);
      const dir = path.posix.dirname(f);
      const stringRanges = ranges.filter(([kind]) => kind === 'string');
      let sr = 0;
      for (const [start, end] of pathJoinSpans(codeOnly)) {
        while (sr < stringRanges.length && stringRanges[sr][2] < start) sr++;
        const lits = [];
        for (let k = sr; k < stringRanges.length && stringRanges[k][1] <= end; k++) {
          const [, a, b] = stringRanges[k];
          if (a >= start && b <= end) lits.push(text.slice(a, b));
        }
        for (let i = 0; i < lits.length; i++) {
          const joined = lits.slice(i).join('/');
          if (!JOINED_EXT.test(joined)) continue;
          const fromRoot = path.posix.normalize(joined);
          if (known.has(fromRoot)) { deps.add(fromRoot); break; }
          const fromDir = path.posix.normalize(path.posix.join(dir, joined));
          if (known.has(fromDir)) { deps.add(fromDir); break; }
        }
      }
      for (const [, a, b] of stringRanges) {
        // Skip object-literal property keys (`'core/planck.js': ...`), used for virtual-file fixtures and dispatch maps.
        if (nextCodeChar(codeOnly, b) === ':') {
          const before = prevCodeChar(codeOnly, a - 1);
          if (before === '{' || before === ',') continue;
        }
        addPathLiteral(f, dir, text.slice(a, b), deps);
      }
    } else if (f.endsWith('.json') && !EVERYTHING.has(f)) {
      const text = read(f);
      const dir = path.posix.dirname(f);
      for (const [, raw] of text.matchAll(/"([^"]+)"/g)) addPathLiteral(f, dir, raw, deps);
    } else if (f.endsWith('.md')) {
      // A Markdown file reaches only the library files its fenced js samples require by the skill's names.
      for (const { source } of jsSamples(read(f))) followCodeRequires(f, uncomment(source), deps, false);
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
  'tests/api-cli.test.js': { match: [/^core\/[^/]+\.js$/, /^docs\/apis\/[^/]+\.md$/, /^skills\/art\/styles\/(?:kit|paint|render)\.js$/] },
  'tests/cli-help.test.js': { match: [/^tools\/[^/]+\.js$/], follow: [/^tools\/[^/]+\.js$/] },
  'tests/examples.test.js': {
    match: [/^core\/[^/]+\.js$/, /^examples\/[^/]+\.c?js$/, /^tools\/fixtures\/[^/]+\.cjs$/],
    follow: [/^examples\/[^/]+\.c?js$/, /^tools\/fixtures\/[^/]+\.cjs$/],
  },
  'tests/film-fixtures.test.js': { match: [/^tests\/fixtures\/[^/]+\.cjs$/], follow: [/^tests\/fixtures\/[^/]+\.cjs$/] },
  'tests/mutation-patches.test.js': { match: [/^tests\/(?:[^/]+\.test\.js|negative\.js)$/, /^core\//, /^tools\//, /^skills\/art\//] },
  'tests/parity.test.js': {
    match: [/^tests\/fixtures\/parity\/(?:backends\/)?[^/]+\.cjs$/, /^examples\/[^/]+\.c?js$/, /^core\/[^/]+\.js$/],
    follow: [/^tests\/fixtures\/parity\/(?:backends\/)?[^/]+\.cjs$/, /^examples\/[^/]+\.c?js$/],
  },
  'tests/plugin-manifests.test.js': {
    match: [/^plugin\.json$/, /^\.claude-plugin\/[^/]+\.json$/, /^\.agents\/plugins\/[^/]+\.json$/, /^skills\/[^/]+\/SKILL\.md$/, /^skills\/[^/]+\/agents\/openai\.yaml$/, /^LICENSE$/, /^assets\/icon\.png$/],
  },
  'tests/released.test.js': { match: [/^core\/[^/]+\.js$/] },
  'tests/runtime-error-locations.test.js': {
    match: [/^tests\/fixtures\/runtime-errors\/[^/]+$/],
    follow: [/^tests\/fixtures\/runtime-errors\/[^/]+$/],
  },
  'tests/skill-commands.test.js': { match: [/^skills\/art\/(?:SKILL|reference\/[^/]+)\.md$/, /^tools\/[^/]+\.js$/] },
  'tests/skill-exports.test.js': { match: [/^core\/[^/]+\.js$/] },
  'tests/skill-limits.test.js': { match: [/^skills\//] },
  'tests/skill-links.test.js': { match: [/\.md$/, /^skills\//, /^docs\/(?:apis|knowledge)\//, /^README\.md$/, /^AGENTS\.md$/, /^CLAUDE\.md$/, /^\.github\//] },
  'tests/skill-samples.test.js': {
    match: [/^skills\/art\/(?:SKILL|reference\/[^/]+)\.md$/, /^core\//],
    follow: [/^skills\/art\/(?:SKILL|reference\/[^/]+)\.md$/],
  },
  'tests/styles.test.js': { match: [/^skills\/art\/styles\//], follow: [/^skills\/art\/styles\/[^/]+\.js$/] },
  'tests/vendored.test.js': { match: [/^core\/[^/]+\.(?:js|LICENSE)$/] },
};

/** The tests whose dependencies, followed to the end, include a changed file. */
function affected(tests, deps, changed) {
  const hit = new Set(changed);
  return tests.filter((t) => {
    const rule = READS[t];
    const match = Array.isArray(rule) ? rule : (rule && rule.match) || [];
    const follow = Array.isArray(rule) ? rule : (rule && rule.follow) || [];
    if (match.some((re) => changed.some((f) => re.test(f)))) return true;
    const seen = new Set([t]);
    const stack = [t];
    // The files a directory scan executes or resolves transitively are dependencies too, so what they require is reached.
    if (follow.length) {
      for (const f of deps.keys()) {
        if ((f.endsWith('.md') || /\.c?js$/.test(f)) && follow.some((re) => re.test(f))) {
          seen.add(f);
          stack.push(f);
        }
      }
    }
    while (stack.length) {
      const f = stack.pop();
      if (hit.has(f)) return true;
      for (const d of deps.get(f) || []) if (!seen.has(d)) { seen.add(d); stack.push(d); }
    }
    return false;
  });
}

/** Read recorded per-file test durations (ms); missing or malformed files return an empty map. */
function readTimings(file = TIMINGS) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const map = raw && typeof raw === 'object' && raw.files && typeof raw.files === 'object' ? raw.files : raw;
    if (!map || typeof map !== 'object') return {};
    const out = {};
    for (const [k, v] of Object.entries(map)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Merge newly measured per-file durations into the timing cache atomically. */
function writeTimings(file = TIMINGS, prev = {}, measured = {}) {
  const merged = { ...prev };
  let updated = 0;
  for (const [k, v] of Object.entries(measured)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      merged[k] = Math.round(v * 10) / 10;
      updated++;
    }
  }
  if (!updated) return merged;
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, files: merged }, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return merged;
}

/** Order test files heaviest-first (LPT) using recorded durations, falling back to file size. */
function orderTests(tests, timings = {}, sizes = {}) {
  const ratios = [];
  for (const t of tests) {
    const ms = timings[t];
    const bytes = sizes[t];
    if (Number.isFinite(ms) && ms > 0 && Number.isFinite(bytes) && bytes > 0) ratios.push(ms / bytes);
  }
  ratios.sort((a, b) => a - b);
  const msPerByte = ratios.length ? ratios[ratios.length >> 1] : 1;
  const weight = (t) => {
    const ms = timings[t];
    if (Number.isFinite(ms) && ms > 0) return ms;
    const bytes = sizes[t];
    return Number.isFinite(bytes) && bytes > 0 ? bytes * msPerByte : 0;
  };
  return [...tests].sort((a, b) => {
    const diff = weight(b) - weight(a);
    if (diff !== 0) return diff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** Format measured per-file durations sorted slowest-first for --timings / --slowest. */
function formatTimings(measured, { limit = null, wallMs = null } = {}) {
  const entries = Object.entries(measured)
    .filter(([, ms]) => Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (!entries.length) return '';
  const shown = limit !== null ? entries.slice(0, limit) : entries;
  const sumMs = entries.reduce((acc, [, ms]) => acc + ms, 0);
  const label = limit !== null && limit < entries.length
    ? `slowest ${shown.length} of ${entries.length} file(s)`
    : `timings for ${entries.length} file(s)`;
  const totals = wallMs !== null
    ? ` (wall ${(wallMs / 1000).toFixed(2)} s, sum ${(sumMs / 1000).toFixed(2)} s)`
    : ` (sum ${(sumMs / 1000).toFixed(2)} s)`;
  const lines = [`run-tests: ${label}${totals}:`];
  for (const [file, ms] of shown) {
    lines.push(`  ${ms.toFixed(1).padStart(8)} ms  ${file}`);
  }
  return lines.join('\n');
}

// Only competing stale-lock removers need serialization. The OS releases this
// endpoint even if a remover dies. A contender must recheck the holder under
// the guard: another remover may already have let a new owner in.
async function reclaim(lock, observed, wallNow) {
  let file;
  try { file = fs.realpathSync.native(lock); } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
  const id = require('node:crypto').createHash('sha256').update(process.platform === 'win32' ? file.toLowerCase() : file).digest('hex').slice(0, 24);
  const guard = require('node:net').createServer((socket) => socket.destroy());
  // As in earlier versions, which share LOCK: another name would let two removers in at once.
  const name = 'artifex-tests-reclaim-' + id;
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + name
    : process.platform === 'linux' ? '\0' + name
      : { host: '127.0.0.1', port: 49152 + (parseInt(id.slice(0, 4), 16) % 16384), exclusive: true };
  try {
    await new Promise((resolve, reject) => guard.once('error', reject).listen(endpoint, resolve));
  } catch (error) {
    if (error.code === 'EADDRINUSE') return false;
    throw error;
  }
  try {
    if (fs.readFileSync(lock, 'utf8') === observed && (observed || wallNow() - fs.statSync(lock).mtimeMs > 5000)) {
      fs.unlinkSync(lock);
    }
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  } finally {
    guard.close();
  }
}

/** Wait until no other test run on this machine holds the lock (bounded by timeoutMs when set), then hold it. */
async function acquire({
  lock = LOCK,
  timeoutMs = null,
  pollMs = 2000,
  now = () => performance.now(),
  wallNow = Date.now,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  isAlive = alive,
  onExit = true,
} = {}) {
  let told = false, busySince;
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
    let text;
    try {
      text = fs.readFileSync(lock, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const [pid, where] = text.split('\n');
    // A lock with no pid yet is being written; clear it only if abandoned past 5 s (catching ENOENT if released meanwhile).
    let ageMs = 0;
    if (!pid) {
      try { ageMs = wallNow() - fs.statSync(lock).mtimeMs; } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
    }
    if (pid ? !isAlive(Number(pid)) : ageMs > 5000) {
      if (await reclaim(lock, text, wallNow)) continue;
      busySince ??= now();
      if (now() - busySince >= 10000) throw new Error('stale test lock recovery busy for 10 seconds: ' + lock);
    } else busySince = undefined;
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

/** Run `files` via node:test under `concurrency`, recording per-file wall durations and aborting on first failure when `failFast` is set. */
async function runFiles(files, {
  concurrency = defaultConcurrency(),
  failFast = false,
  root = ROOT,
  output = process.stdout,
  signal,
} = {}) {
  const absFiles = files.map((f) => path.resolve(root, f));
  const absToRel = new Map(files.map((f, i) => [absFiles[i], f]));
  const ac = new AbortController();
  const forwardAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
  }
  const measured = {};
  let failed = false;
  let aborted = false;
  let summary = null;
  const t0 = performance.now();
  try {
    const stream = runTests({ files: absFiles, concurrency, signal: ac.signal, execArgv: [] });
    const tap = async function* (source) {
      for await (const ev of source) {
        if (ev.type === 'test:complete' && ev.data.nesting === 0 && ev.data.name === ev.data.file) {
          const rel = absToRel.get(ev.data.file) || path.relative(root, ev.data.file).replace(/\\/g, '/');
          const errType = ev.data.details?.error?.failureType;
          const cancelled = errType === 'testAborted' || errType === 'cancelledByParent';
          const ms = ev.data.details?.duration_ms;
          if (!cancelled && Number.isFinite(ms) && ms >= 0) measured[rel] = ms;
        }
        if (ev.type === 'test:fail') {
          failed = true;
          if (failFast && !ac.signal.aborted) {
            aborted = true;
            ac.abort();
          }
        }
        if (ev.type === 'test:summary' && !ev.data.file) summary = ev.data;
        yield ev;
      }
    };
    for await (const chunk of stream.compose(tap).compose(spec)) {
      if (output) output.write(chunk);
    }
  } finally {
    if (signal) signal.removeEventListener('abort', forwardAbort);
  }
  const wallMs = performance.now() - t0;
  const ok = !failed && (summary ? summary.success : false);
  return { ok, measured, wallMs, aborted, summary };
}

function fileSizes(files, root = ROOT) {
  const out = {};
  for (const f of files) {
    try { out[f] = fs.statSync(path.join(root, f)).size; } catch { out[f] = 0; }
  }
  return out;
}

async function main({ all, list, base, concurrency, lockTimeoutMs, timings, slowest, failFast }) {
  const files = repoFiles();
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
  const prevTimings = readTimings(TIMINGS);
  const ordered = orderTests(selected, prevTimings, fileSizes(selected));
  if (list) { for (const t of ordered) console.log(t); return; }
  if (!ordered.length) return;
  await acquire({ timeoutMs: lockTimeoutMs });
  const ac = new AbortController();
  const stop = (code) => { ac.abort(); process.exit(code); };
  process.on('SIGINT', () => stop(130));
  process.on('SIGTERM', () => stop(143));
  console.error(`run-tests: running ${ordered.length} test file(s), at most ${concurrency} at once (LPT order${failFast ? ', fail-fast' : ''})`);
  const res = await runFiles(ordered, { concurrency, failFast, signal: ac.signal });
  try { writeTimings(TIMINGS, prevTimings, res.measured); } catch { /* cache is best-effort */ }
  if (res.aborted) {
    console.error(`run-tests: --fail-fast stopped after first failure (${Object.keys(res.measured).length} of ${ordered.length} file(s) completed)`);
  }
  if (timings || slowest !== null) {
    const report = formatTimings(res.measured, { limit: slowest, wallMs: res.wallMs });
    if (report) console.error(report);
  }
  process.exitCode = res.ok ? 0 : 1;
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
    if (opts) main(opts).catch((error) => { console.error('run-tests: ' + error.message); process.exitCode = 1; });
  }
}

module.exports = {
  parseArgs, defaultConcurrency, repoFiles, edges, affected, acquire,
  readTimings, writeTimings, orderTests, formatTimings, runFiles,
};
