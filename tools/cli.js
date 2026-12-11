#!/usr/bin/env node
'use strict';

// The artifex bin: `artifex <command> [args]` runs one command-line tool's own
// main in a child node process, with the caller's folder, environment and
// streams, and exits with its status. `node "<library root>/tools/<file>.js"`
// runs the same tool.

const path = require('path');
const { spawnSync } = require('child_process');
const { success, failure, distance } = require('./record.js');

const USAGE = 'usage: artifex <command> [args] | artifex <command> --help | artifex --help [--json]';

// name, tool file, arguments put after the caller's, summary, usage
const COMMANDS = [
  ['still', 'still-cli.js', [], 'One frame of a piece as PNG or SVG.', 'artifex still <piece | ./piece.cjs> [options]'],
  ['film', 'film-cli.js', [], 'The piece\'s MP4 film with its soundtrack.', 'artifex film <piece | ./piece.cjs> [options]'],
  ['page', 'build-page.js', [], 'A self-contained HTML page that plays the piece.', 'artifex page [--player] [--json] [./piece.cjs]'],
  ['seeds', 'contact-sheet.js', [], 'Contact sheets, parameter sweeps, time strips and readouts.', 'artifex seeds [piece] [count] [playhead] [options]'],
  ['inspect', 'contact-sheet.js', ['--inspect'], 'One compact strip as PNG plus its JSON readout (seeds --inspect).', 'artifex inspect <piece | ./piece.cjs> [options]'],
  ['flashes', 'flash-cli.js', [], 'Counts a film\'s photosensitive flashes without saving it.', 'artifex flashes <piece | ./piece.cjs> [options]'],
  ['replay', 'replay.js', [], 'Redraws a saved file from the recipe it carries and compares.', 'artifex replay <file> [options]'],
  ['stitch', 'stitch.js', [], 'Joins scene films into one film without encoding again.', 'artifex stitch <a.mp4> <b.mp4> [more.mp4 ...] -o <out.mp4> [options]'],
  ['image', 'image.js', [], 'Turns an image into a module a piece declares in images.', 'artifex image <image> --source <text> --rights <text> [options]'],
  ['measure', 'measure-reference.js', [], 'A reference image\'s size, colours and region outlines as JSON.', 'artifex measure <reference> [options]'],
  ['styles', 'styles.js', [], 'Lists, checks, trusts and packs style packs.', 'artifex styles [list | check <name> | trust <name> | pack <marks.js> ...]'],
  ['api', 'api.js', [], 'What a core export takes, read from its source.', 'artifex api <module> [export]'],
  ['doctor', 'doctor.js', [], 'What this machine can export, and why not.', 'artifex doctor [options]'],
].map(([name, file, extra, summary, usage]) => ({ name, file, extra, summary, usage }));

const index = () => [USAGE, ...COMMANDS.map((c) => '  ' + c.name.padEnd(9) + c.summary), 'Each command prints its own options for --help.'].join('\n');

/** A refusal: its prose on stderr and, under --json, its record on stdout; exit 1. */
function refuse(args, message, fields = {}) {
  const error = new Error('artifex: ' + message + '\n' + USAGE);
  console.error(error.message);
  if (args.includes('--json')) console.log(JSON.stringify({ ok: false, error: { ...failure(error), ...fields } }));
  return 1;
}

function main(args = process.argv.slice(2)) {
  const [name, ...rest] = args;
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) {
    if ((name === undefined || name.startsWith('-')) && (args.includes('--help') || args.includes('-h'))) {
      console.log(args.includes('--json') ? success('artifex', { usage: USAGE, commands: COMMANDS.map(({ name, summary, usage }) => ({ name, summary, usage })) }) : index());
      return 0;
    }
    if (name === undefined) return refuse(args, 'name a command; artifex --help lists them');
    if (name.startsWith('-')) return refuse(args, `name the command first, got ${name}; artifex --help lists them`);
    const closest = COMMANDS.reduce((a, b) => (distance(name, b.name) < distance(name, a.name) ? b : a)).name;
    return refuse(args, `unknown command "${name}"; did you mean ${closest}? artifex --help lists the commands`, { code: 'unknown-command', got: name, hint: closest });
  }
  const r = spawnSync(process.execPath, [path.join(__dirname, command.file), ...rest, ...command.extra], { stdio: 'inherit' });
  if (r.error) return refuse(args, `${name}: cannot start node: ${r.error.message}`);
  return r.status ?? 1;
}

if (require.main === module) process.exitCode = main();

module.exports = { main, COMMANDS };
