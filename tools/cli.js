#!/usr/bin/env node
'use strict';

// The artifex bin: `artifex <command> [args]` runs one command-line tool's own
// main in a child node process, with the caller's folder, environment and
// streams, and exits with its status. `node "<library root>/tools/<file>.js"`
// runs the same tool.

const { parseArgs } = require('node:util');
const path = require('path');
const { spawnSync } = require('child_process');
const { success, failure, distance, optionArgs } = require('./record.js');

const USAGE = 'usage: artifex <command> [args] | artifex <command> --help | artifex --help [--json]';

// name, tool file, arguments put before the caller's, summary
const COMMANDS = [
  ['still', 'still-cli.js', [], 'One frame of a piece as PNG or SVG.'],
  ['film', 'film-cli.js', [], 'The piece\'s MP4 film with its soundtrack.'],
  ['page', 'build-page.js', [], 'A self-contained HTML page that plays the piece.'],
  ['seeds', 'contact-sheet.js', [], 'Contact sheets, parameter sweeps, time strips and readouts.'],
  ['inspect', 'contact-sheet.js', ['--inspect'], 'One compact strip as PNG plus its JSON readout (seeds --inspect).'],
  ['flashes', 'flash-cli.js', [], 'Counts a film\'s photosensitive flashes without saving it.'],
  ['replay', 'replay.js', [], 'Redraws a saved file from the recipe it carries and compares.'],
  ['edition', 'edition.js', [], 'Save a version, change it and learn what stayed the same, or bring one back.'],
  ['view', 'view.js', [], 'Inspect trusted HTML, SVG, PNG or PCM WAV and compare two versions.'],
  ['sound', 'sound.js', [], 'New takes of a recording, as WAV files.'],
  ['stitch', 'stitch.js', [], 'Joins scene films into one film without encoding again.'],
  ['image', 'image.js', [], 'Turns an image into a module a piece declares in images.'],
  ['measure', 'measure-reference.js', [], 'A reference image\'s size, colours and region outlines as JSON.'],
  ['styles', 'styles.js', [], 'Lists, checks, trusts and packs style packs.'],
  ['api', 'api.js', [], 'What a core export takes, read from its source.'],
  ['doctor', 'doctor.js', [], 'What this machine can export, and why not.'],
  ['edge', 'warm-edge.js', [], 'Keeps one browser open, so a run of stills starts faster.'],
].map(([name, file, extra, summary]) => ({ name, file, extra, summary }));

/**
 * A command's usage as its tool's own --help prints it, without "usage: ". The
 * tool is loaded only here, for --help --json; inspect takes the --inspect form
 * of seeds' usage, named as the command that adds --inspect.
 */
function usageOf(command) {
  const usage = require(path.join(__dirname, command.file)).USAGE.replace(/^usage: /, '');
  if (!command.extra.length) return usage;
  // The forms are the alternatives outside any bracket: a form's options hold ' | ' too.
  const forms = [''];
  let depth = 0;
  for (let i = 0; i < usage.length; i++) {
    if ('[('.includes(usage[i])) depth++;
    else if ('])'.includes(usage[i])) depth--;
    if (depth === 0 && usage.startsWith(' | ', i)) { forms.push(''); i += 2; } else forms[forms.length - 1] += usage[i];
  }
  const form = forms.find((f) => command.extra.every((a) => f.includes(' ' + a)));
  return command.extra.reduce((f, a) => f.replace(' ' + a, ''), form).replace(/^artifex [a-z]+/, 'artifex ' + command.name);
}

const index = () => [USAGE, ...COMMANDS.map((c) => '  ' + c.name.padEnd(9) + c.summary), 'Each command prints its own options for --help.'].join('\n');

/** A refusal: its prose on stderr and, under --json, its record on stdout; exit 1. */
function refuse(args, message, fields = {}) {
  const error = new Error('artifex: ' + message + '\n' + USAGE);
  console.error(error.message);
  if (optionArgs(args).includes('--json')) console.log(JSON.stringify({ ok: false, error: { ...failure(error), ...fields } }));
  return 1;
}

// Parse the shared flags before any `--`. Command-specific flags and values stay in their original order.
function commonArgs(args) {
  const flags = optionArgs(args).filter((arg) => ['-h', '--help', '--json'].includes(arg));
  const { values } = parseArgs({ args: flags, options: {
    help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' },
  } });
  return { help: values.help === true, json: values.json === true };
}

function main(args = process.argv.slice(2)) {
  const [name, ...rest] = args;
  const { help, json } = commonArgs(args);
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) {
    if ((name === undefined || name.startsWith('-')) && help) {
      console.log(json ? success('artifex', { usage: USAGE, commands: COMMANDS.map((c) => ({ name: c.name, summary: c.summary, usage: usageOf(c) })) }) : index());
      return 0;
    }
    if (name === undefined) return refuse(args, 'name a command; artifex --help lists them');
    if (name.startsWith('-')) return refuse(args, `name the command first, got ${name}; artifex --help lists them`);
    const closest = COMMANDS.reduce((a, b) => (distance(name, b.name) < distance(name, a.name) ? b : a)).name;
    return refuse(args, `unknown command "${name}"; did you mean ${closest}? artifex --help lists the commands`, { code: 'unknown-command', got: name, hint: closest });
  }
  // Only aliases and tools with text-only help need the wrapper's usage.
  if (help && (command.extra.length || (json && ['seeds', 'measure', 'api'].includes(name)))) {
    const usage = 'usage: ' + usageOf(command);
    console.log(json ? success(name, { usage }) : usage);
    return 0;
  }
  const extra = command.extra.filter((a) => !optionArgs(rest).includes(a));
  const r = spawnSync(process.execPath, [path.join(__dirname, command.file), ...extra, ...rest], { stdio: 'inherit' });
  if (r.error) return refuse(args, `${name}: cannot start node: ${r.error.message}`);
  return r.status ?? 1;
}

if (require.main === module) process.exitCode = main();

module.exports = { main, commonArgs, COMMANDS };
