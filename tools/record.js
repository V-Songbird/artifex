'use strict';

// One compact JSON line on stdout for a command-line tool run with --json.
// A success is { ok: true, tool, ...fields }; a refusal is
// { ok: false, error: { code, message, path?, got?, expected?, file?, line?, column?, hint? } } with
// exit 1, while its prose stays on stderr.

/** A success record as one line. */
const success = (tool, fields) => JSON.stringify({ ok: true, tool, ...fields });

/** Edit distance from `a` to `b`. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The arguments before `--`, where options end: what follows names a file, even one called --json. */
const optionArgs = (args) => (args.includes('--') ? args.slice(0, args.indexOf('--')) : args);

let errorAtHook = null;

/** Register a stack-to-location resolver without coupling record.js to piece-input.js. */
function setErrorAt(fn) {
  errorAtHook = typeof fn === 'function' ? fn : null;
}

/**
 * A thrown error as a refusal record. A refusal's last line is its tool's
 * usage line, which names the flags an unknown option's hint is chosen from;
 * a PieceError's diagnostic gives its code, path, expected and got, a system
 * error its own code (ENOENT), and any other refusal is code refused. An
 * error thrown in an external piece's or helper's own code names that file and
 * its line and column: as the browser tools found it (`errorAt`), or from the
 * registered stack-location hook.
 */
function failure(error, { errorAt = errorAtHook } = {}) {
  const lines = String(error && error.message !== undefined ? error.message : error).split('\n');
  let usageAt = -1;
  for (let i = lines.length - 1; i > 0; i--) {
    if (/^usage: /.test(lines[i])) {
      if (lines.slice(i + 1).every((l) => /^\s+\S/.test(l))) usageAt = i;
      break;
    }
  }
  const usage = usageAt > 0 ? lines.splice(usageAt).join('\n') : null;
  const message = lines.join('\n');
  const unknown = /^[\w -]+: unknown option (\S+)$/.exec(message);
  const d = (error && error.diagnostic) || {};
  const out = { code: unknown ? 'unknown-option' : d.code || (error && typeof error.code === 'string' && error.code) || 'refused', message };
  for (const k of ['path', 'got', 'expected']) if (d[k] !== undefined) out[k] = d[k];
  const at = (error && error.errorAt) || (errorAt && error && errorAt(error.stack));
  if (at) Object.assign(out, { file: at.file, line: at.line, column: at.column });
  if (unknown) {
    const flags = [...new Set((usage || '').match(/--[a-z][\w-]*/g) || [])];
    out.got = unknown[1];
    const stem = unknown[1].startsWith('--') && unknown[1].includes('=') ? unknown[1].split('=')[0] : unknown[1];
    if (flags.length) out.hint = flags.reduce((a, b) => (distance(stem, b) < distance(stem, a) ? b : a));
  }
  return out;
}

/**
 * Run `main(args)` as the command line does: a thrown error prints its prose
 * on stderr and, under --json, its record on stdout; either sets exit 1.
 */
function cli(main, args = process.argv.slice(2), write = console.log) {
  const fail = (error) => {
    console.error(String(error && error.message !== undefined ? error.message : error));
    if (optionArgs(args).includes('--json')) write(JSON.stringify({ ok: false, error: failure(error) }));
    process.exitCode = 1;
  };
  try { return Promise.resolve(main(args)).catch(fail); } catch (error) { return fail(error); }
}

module.exports = { success, failure, cli, distance, optionArgs, setErrorAt };
