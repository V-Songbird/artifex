# A·R·T

[![A cream swift climbing over a vermilion underwing on an obsidian ground, drawn by code](assets/icon.png)](assets/icon.cjs)

**Ask your coding agent for a picture, an animation or a film with sound. Get a finished, checked file. Then change one thing and keep the rest.**

Your agent can already draw with code. Left to itself, it sets up a workshop from nothing for every request: a way to draw, a way to make the file, a way to look at its own frames, a way to compare two versions. You get the file, the program that made it often stays behind in a temporary folder, and next week's change starts over. A·R·T is that workshop, ready before you ask and kept afterwards: a plugin for Claude Code, Codex and Antigravity, and a JavaScript library with no dependencies.

## Ask for it

> Draw a heron standing in the reeds, as a line drawing for my pen plotter, 21 cm wide.

> Make a twelve-second film of how a heat pump works, with labels and a soft tick at each step.

> I need a loop for the screen behind my talk: paper boats on dark water, nothing that flashes.

> Turn this table into a poster, and give me a page where people can play with the numbers.

Then correct it, one thing at a time:

> Raise the branch, and leave the rest alone.

![The same watercolour of a yellow quince on blue cloth twice: in the second its branch is raised, and the fruit, the cloth and the paper are unchanged](assets/one-change.jpg)

The reply that came with the second picture: `96.1% of the pixels stayed the same to within 4 levels of 255, and every larger change is inside x 242 to 588, y 97 to 330.`

## What changes

| | On its own, your agent | With A·R·T |
| --- | --- | --- |
| **You ask** | first builds a way to draw, to look and to export | has them: looks at its own frames, measures them and hands you a PNG, SVG, MP4 or HTML file |
| **You correct it** | keeps the rest still if it planned for that, and has to compare the two by itself | changes what you named and says what stayed: `82 of its 83 marks stayed exactly the same` |
| **You come back** | has the old file, and often nothing that can make it again | brings back any version it saved, picture and program, byte for byte, and continues from it |
| **You doubt the file** | can only tell you it is right | redraws it from its program and the recipe inside the file, with the version of A·R·T that made it, and compares the two |

Taste stays yours. A·R·T assumes no subject, brings no house style and never scores a picture. [What A·R·T is](docs/knowledge/art.md) says why it exists, what it refuses to do and how each promise is judged.

## Install

You need Node.js 22 or later. SVG files and pages need nothing else. PNG and MP4 files are drawn in the browser already on your machine: Microsoft Edge, which every release is tested with, or Chrome or Chromium, where saving films has not been tested. There is no account, no service and no package to install. The commands below download A·R·T with Git, so they need it installed.

Claude Code:

```shell
claude plugin marketplace add V-Songbird/artifex --sparse .claude-plugin core skills tools examples assets docs
claude plugin install art@art
```

Codex CLI:

```shell
codex plugin marketplace add V-Songbird/artifex --sparse .agents --sparse core --sparse skills --sparse tools --sparse examples --sparse assets --sparse docs
codex plugin add art@art
```

Antigravity CLI:

```shell
agy plugin install https://github.com/V-Songbird/artifex
```

If you installed it before 0.8.0, when it was called `artifex`, remove that plugin and its marketplace first. Pieces, saved files and style packs from then still open.

Then ask for a picture. The [A·R·T skill](skills/art/SKILL.md) loads when the request calls for it, or you can name it: “Use the A·R·T skill to draw a tide chart for tomorrow as a poster.” What you receive is the finished file and the small program that draws it, called a *piece*. Ask your agent to save versions and each one is a folder beside your work, holding the picture, its program, a page to look at it and every version before it, so the last folder is the only one to keep. Installing runs nothing by itself; a piece is code, so open and run only pieces you trust.

## What you can receive

In this table `<piece>` is your own `.cjs` file, and `art` is short for `node "/path/to/art/tools/cli.js"` with the plugin or a checkout, or `npx --no-install art` in a project that installed the package.

| File | Made by | Needs | How a redraw is judged (`art replay`) |
| --- | --- | --- | --- |
| **PNG** | `art still <piece>` | Edge or Chrome | At most 4 levels of 255 apart, on at most 0.2% of the pixels |
| **SVG** | `art still <piece> --out file.svg` | Node | Byte for byte |
| **MP4** with sound | `art film <piece>` | Edge or Chrome | Up to 24 frames at 240 px wide, at 30 dB or better, and the sound block by block |
| **HTML page** | `art page <piece> [--player]` | Node | The files saved from the page carry their own recipe; a `--player` page only plays |
| **WAV** | `art sound <recording.wav>` | Node | Holds no recipe: the same recording, options and seed make the same [takes](docs/knowledge/command-line-tools.md#new-takes-of-a-recording) again |

`--plot 21cm` turns an SVG drawn only with solid strokes into a pen plotter's page of that width, one layer per pen. A 3D object can also leave as a [GLB model](docs/apis/solids.md). An interactive piece leaves as a page, and a recorded session as a film. [Output formats](docs/knowledge/output-formats.md) holds the details and limits of each.

## Quick start

To look around without an agent, run these from a checkout:

```shell
node tools/doctor.js --human                                # what this machine can make
node tools/still-cli.js automaton --out out/automaton.svg   # one registered example, as an SVG
npm run page                                                # every example with its controls, in out/index.html
```

## Write a piece

A piece is one CommonJS file. Save this as `first.cjs` in a folder of your own:

```javascript
module.exports = {
  name: 'first',
  size: { w: 400, h: 300 },
  outputs: ['raster', 'vector'],
  params: { width: { min: 40, max: 300, value: 100, meaning: 'rectangle width' } },
  draw(g, state) {
    g.fillStyle = '#f5efe1';
    g.fillRect(0, 0, 400, 300);
    g.fillStyle = '#295c7b';
    g.fillRect(50, 60, state.params.width, 180);
  },
};
```

Draw it and keep that version. Replace `/path/to/art` with the folder of the plugin or the checkout:

```shell
node "/path/to/art/tools/cli.js" still ./first.cjs --out ./first.svg
node "/path/to/art/tools/cli.js" edition ./first.cjs --out ./v1
```

Now make the rectangle red (`#b3402e`) in the file, and save the next version from the first:

```shell
node "/path/to/art/tools/cli.js" edition ./first.cjs --from ./v1 --out ./v2
```

```text
Changed: the program.
Compared with v1: 1 of its 2 marks stayed exactly the same, 1 removed, 1 added.
```

Bring the first version back from the folder of the second, and ask whether a file is what its recipe draws:

```shell
node "/path/to/art/tools/cli.js" edition --restore ./v2 --version 1 --out ./blue
node "/path/to/art/tools/cli.js" replay ./v2/art.svg --piece ./v2/revision.cjs
```

`blue` is the first version's whole folder again, so the next change can start from it with `--from ./blue`. Name a new `.svg` file instead to copy only the picture ([editable editions](docs/knowledge/command-line-tools.md#editable-editions)). `node "/path/to/art/tools/cli.js" --help` lists every command in one line each: contact sheets across seeds and settings, films, flash counts, replays and joins.

A fixed source, seed, set of controls and machine give the same frame at the same playhead. Your drawing code has to keep that true, and other browsers may differ. The [piece API](docs/apis/piece-api.md) is the full contract, and [external pieces](docs/knowledge/command-line-tools.md#external-pieces) says what a piece may require.

## Use the engine from npm or a CDN

`@oscinium/art` on npm holds the engine, the command-line tools, the registered examples and the skill. In a Node.js 22 project, `npm install @oscinium/art` gives you:

- `npx --no-install art --help`, every command above. `--no-install` keeps npx from fetching somebody else's package named `art`. `artifex`, the command's first name, runs the same file.
- `require('@oscinium/art')`, the workbench: open a piece, sample it, save versions and compare files. See [work on a piece in Node](docs/apis/work.md).
- `require('@oscinium/art/core/<file>.js')`, the drawing, geometry, colour, time and sound modules.
- `require('@oscinium/art/styles/paint.js')` and `require('@oscinium/art/styles/render.js')`, a [sheet to paint on](skills/art/styles/paint.md) with dry brush, washes and hatching, and [3D scenes](skills/art/styles/render.md) with soft shadows, bounced light and glass.

A browser page can load the modules with no install step, from an ES module CDN that takes them from a release on GitHub:

```html
<canvas id="art" width="400" height="300"></canvas>
<script type="module">
  import { validate, solve } from 'https://esm.sh/gh/V-Songbird/artifex@v0.8.0/core/piece.js';
  import { drawFrame } from 'https://esm.sh/gh/V-Songbird/artifex@v0.8.0/core/render.js';

  const piece = validate({
    name: 'first',
    size: { w: 400, h: 300 },
    draw(g) {
      g.fillStyle = '#f5efe1';
      g.fillRect(0, 0, 400, 300);
      g.fillStyle = '#295c7b';
      g.fillRect(50, 60, 300, 180);
    },
  });
  drawFrame(document.getElementById('art').getContext('2d'), piece, solve(piece, 1), 0);
</script>
```

## When something is refused

Every refusal names what was wrong and what to do next. Three that are by design:

- **An SVG error names an operation.** SVG holds paths, not pixels or browser text. Use a path operation or `core/stroke-font.js`, or save a PNG.
- **`--style <name>` is refused.** A style is a guide and mark functions for your own piece, installed as a [style pack](docs/apis/style-packs.md), not a finished picture.
- **A page offers WebM.** The browser showing it cannot encode MP4. `art film` saves the MP4 with the Edge or Chrome it finds on your machine, and `art doctor --human` says whether that one can.

## Support

- Know what belongs in the project and what does not: [What A·R·T is](docs/knowledge/art.md).
- Learn the contract: [piece API](docs/apis/piece-api.md).
- Change the project: [contributing](docs/CONTRIBUTING.md) and [development](docs/knowledge/development.md).
- Report a bug or ask a question: [GitHub issues](https://github.com/V-Songbird/artifex/issues).
- Report a vulnerability in private: [security policy](docs/SECURITY.md).

## License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE) (FSL-1.1-ALv2). You may use, change and share A·R·T for any purpose except offering it to others in a commercial product or service that competes with it. The pictures and films you make with it are yours to use, and to sell. Two years after each version is published, that version is also available under the Apache License 2.0.

Some files in `core/` carry their own licence in a `<name>.LICENSE` file beside them.
