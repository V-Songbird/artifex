# Artifex

[![A cream swift climbing over a vermilion underwing on an obsidian ground, drawn by code](assets/icon.png)](assets/icon.cjs)

**Art from code: one seeded piece draws a page, a PNG, an SVG and a film with sound, and each file carries the recipe that redraws it.**

The picture above is the plugin's icon, drawn by [`assets/icon.cjs`](assets/icon.cjs): every mark in it was drawn by code. The same seed draws the same picture again, a declared parameter changes one thing in a piece, and `npm run replay` compares the file with a redraw. For your own pieces, keep the source and its helpers too.

Artifex is a JavaScript library and agent skill for making art from code. A piece can produce a page, PNG, an MP4 film with its own soundtrack (WebM where a browser cannot encode that film), or supported SVG.

Use it for seeded compositions, animation with sound, and vector artwork. It does not generate images from text or judge artistic quality.

## Quick start

Requires Node.js 22 or later (pinned in [`.nvmrc`](.nvmrc)); no dependency install, build step, account, or network service is required. Check machine capabilities, render a Node-only SVG, and build the self-contained gallery page in three commands:

```shell
node tools/doctor.js --human                                # or: artifex doctor --human
node tools/still-cli.js automaton --out out/automaton.svg   # Node-only SVG
npm run page                                                # Node-only HTML gallery (out/index.html)
```

`artifex doctor --human` reports your Node version, detected browser, and which outputs (`svg`, `page`, `png`, `mp4`) are ready. The second command writes `out/automaton.svg` using Node alone, and `npm run page` bundles the registered examples into `out/index.html` — open that file in a browser to explore examples and export artwork.

### Compare HTML drafts

Run trusted HTML strings directly in a local browser with `artifex-engine` installed. Scripts execute. These buttons look alike and respond identically to a mouse. Only the second responds to touch.

```js
const { compare } = require('artifex-engine');
const drafts = [
  `<button onpointerdown="if (event.pointerType === 'mouse') this.textContent='Done'">Show</button>`,
  `<button onpointerdown="this.textContent='Done'">Show</button>`,
];

async function press({ input, snap }) {
  await input('button');
  await snap();
}

async function check() {
  for (const pointer of ['mouse', 'touch']) {
    const rows = await compare(drafts, { pointer }, press);
    console.log(pointer, rows.steps); // mouse [] and touch [1]
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
```

Read `rows[i].html` to edit a draft and `rows[i].frames[step].png()` to inspect it. [Comparison options and ties](docs/apis/work.md#compare-html-drafts) cover canvas captures and what the observed steps establish.

### Make a PNG or WAV in Node

With `artifex-engine` installed locally, save this as `make.cjs` and run `node make.cjs`. Both functions return new Buffers. The writes below fail if the names already exist.

```js
const { png, wav } = require('artifex-engine');
const { writeFileSync } = require('node:fs');

const rgb = Uint8Array.of(255, 0, 0, 0, 0, 255);
const tone = Float64Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 440 * i / 48000));
writeFileSync('pair.png', png(2, 1, { rgb }), { flag: 'wx' });
writeFileSync('tone.wav', wav(48000, [tone], { bits: 24 }), { flag: 'wx' });
```

Save the next example as `edit.cjs` beside those files and run `node edit.cjs`. Each call to `rgba()` or `samples()` gives you a fresh copy. For exact audio comparisons, `pcm()` returns signed integers in one `Int16Array` per channel for 16 bits or one `Int32Array` per channel for 24 bits.

```js
const { view, png, wav } = require('artifex-engine');
const { writeFileSync } = require('node:fs');

async function edit() {
  const image = await view('pair.png');
  const rgba = image.rgba();
  rgba[1] = 255;
  const draft = await view(png(image.width, image.height, { rgba }), { against: image.bytes() });
  if (draft.difference.pixels !== 1 || draft.rgba()[1] !== 255) throw new Error('Unexpected pixel edit');
  writeFileSync('edited.png', draft.bytes(), { flag: 'wx' });

  const audio = await view('tone.wav');
  const channels = audio.samples();
  for (const channel of channels) channel.reverse();
  writeFileSync('reversed.wav', wav(audio.sampleRate, channels, { bits: audio.bits }), { flag: 'wx' });
}
edit().catch(error => { console.error(error); process.exitCode = 1; });
```

Supply exactly one of `rgb` or `rgba` with three or four bytes per pixel in row order. WAV takes one or two equal-length channels of finite samples in `[-1, 1]`. The default is 16 bits. For explicit normalization, `{ bits: 24, peak: 0.9 }` scales both channels together, accepting finite samples outside that range. Keep originals for their metadata and recipes. These buffers contain standalone media.

### View an existing file

Already have a drawing, a web page or a recording? Run `node tools/view.js assets/icon.png` from a checkout. With `artifex-engine` installed locally, try these commands in the folder holding your files.

```shell
npx --no-install artifex view drawing.svg --out first.png
npx --no-install artifex view revision.svg --against first.png --out second.png
npx --no-install artifex view loop.wav --against take.wav --json
```

PNG and mono or stereo PCM16 or PCM24 WAV need only Node. Use trusted, self-contained HTML or SVG with Edge. HTML runs its scripts. SVG loads as an image at intrinsic size. Choose new output names outside saved editions on a volume that permits hard links. If saving browser frames fails during publication or cleanup, `error.published` lists the files already saved by that call. In Node, `error.frames[0].png()` gives you a fresh copy of the opening PNG and `error.frames[1].png()` gives you the first snapshot, if taken.

To inspect a click without writing image files, save this as `look.cjs` beside a trusted `demo.html` with a button. Run `node look.cjs`.

```js
const { view } = require('artifex-engine');

async function look() {
  const report = await view('demo.html', {}, async ({ input, controls, snap }) => {
    await input('button');
    await snap();
    return controls();
  });
  const [after] = report.captures;
  console.log({ before: report.controls, after: report.result, samePNG: report.png().equals(after.png()) });
}
look().catch(error => { console.error(error); process.exitCode = 1; });
```

`await view(file, options = {}, action)` measures the initial image or audio. Pass a path or an encoded PNG or WAV Buffer for either the input or `options.against`. Compare images against a same-size PNG, audio against a WAV with matching bit depth, rate, channels and length. The `source` and optional `against` records include `sha256`. Only files have an absolute `path`.

For PNG and WAV inputs, `report.bytes()` returns a fresh Buffer of the exact bytes measured, even if you edit the original. JSON omits the bytes. HTML and SVG inputs require file paths.

- Images report visible `bounds`, `nontransparent` and `opaque` counts, top opaque `inks` and optional `difference` with changed pixel count, largest channel delta and bounds. Pass `regions: [[x, y, width, height]]` for local measurements. Use plain sRGB PNG, static and noninterlaced, up to 8 bits per channel.
- Audio reports `bits`, `frames`, `sampleRate`, `seconds`, channel count and `ranges`. Pass `ranges: [[start, end]]` in seconds for part of the recording. Each range includes per-channel `peak`, `rms` and absolute `loopStep` in PCM units, plus optional `difference`.
- In Node, `report.rgba()` and `report.captures[i].rgba()` return full RGBA images as `Uint8Array`. For audio, `report.samples()` returns all frames as one `Float64Array` per channel, with signed samples divided by `2 ** (report.bits - 1)`. Regions and ranges limit measurements only. JSON omits these arrays.
- HTML and SVG accept `out` for the initial PNG, `raster` (`gpu` or `software`) and `timeoutMs`. HTML defaults to 1024 by 768 pixels. Set `width` and `height` together to change it.
- For trusted HTML only, `view` and `compare` accept `pointer: 'mouse'` (default) or `pointer: 'touch'`. Replay [the same action](#compare-html-drafts) with one emulated contact at the same viewport size. This does not test a physical phone.
- The optional browser callback receives `{ run, input, key, controls, snap }`. Await each call. Click a CSS selector or viewport point with `input(target)`, drag with `input([x, y], [x2, y2])`, or press a key with `key('Enter')`. Use `run(fn, ...args)` with a self-contained browser function and plain JSON arguments. Its return value travels back to Node. Read current controls with `await controls()`. Queue a frame with `await snap()` or save it too with `await snap('new.png')`. The report includes initial `controls`, the callback's `result`, optional `out` record and measured `captures` in order. The same regions and reference apply to every image.
- For HTML and SVG, `report.png()` and `report.captures[0].png()` return fresh PNG buffers for the initial image and the first queued frame. JSON omits the buffers. The example checks the encoded bytes. For exact pixel differences, compare against a saved PNG with `against`.
- Each control's `cssContrast` compares its computed text and solid background colors. A value of `null` means the ratio is unavailable. Overlays and other effects can change the visible result.

### Edit a piece in Node

Run `npm install artifex-engine` in your project. Save [your first piece](#write-a-piece) as `first.cjs` and the following as `edit.cjs`. Run `node edit.cjs` from that folder. Use only trusted code and helpers. This example works offline with Node alone.

```js
const { work } = require('artifex-engine');

async function edit() {
  const w = work('./first.cjs');
  const choices = [100, 160, 200].map(width => ({ params: { width } }));
  console.log(w.info.controls, w.sample(choices[1]).svg);
  console.log(await w.batch(choices, { observe: s => s.paths.length }));

  const saved = await w.save('./wide', choices[1], {
    width: s => s.state.params.width === 160,
    twoShapes: s => s.paths.length === 2,
  });
  console.log(saved.id, saved.scope, saved.checks);
  const resumed = work('./wide', saved.id);
  console.log(resumed.info.params);
}

edit().catch(error => { console.error(error); process.exitCode = 1; });
```

Open `wide/index.html` and keep the receipt SHA-256 (`saved.id`) separately. `work(folder, id)` checks the receipt and files before running the saved code. Use editions from the same version. Interactive pieces and recordings are unsupported.

- `w.sample(edit)` returns the solved state and, for vector pieces, SVG and ordered paths. Set any of `seed`, `frame` (starts at 1) and partial `params`. Each edit starts from `w.info`. Use `{}` for unchanged settings.
- `await w.batch(edits, { workers, observe })` returns ordered `{ ok: true, value }` or `{ ok: false, error }` entries. Omit options for state and path comparisons, or use 1 to 8 workers and `observe(sample)` to select measurements.
- `await w.save(newFolder, edit, checks, format)` requires one or more named checks. Each receives `(sample, stage)` and must return or resolve to exactly `true` before publication. Use state that supports structured cloning. Inspect `stage.directory` for the actual artwork. A single sample cannot verify final pixels, sound or a whole film. `saved.scope` describes replay and `saved.checks` lists passed checks. Format defaults to SVG when supported, otherwise PNG. Choose `'svg'`, `'png'` or `'mp4'` as available. Revisions keep their format.

From a resumed edition, `resumed.fork('./replacement.cjs', { params: { width: 80 } })` opens trusted replacement code outside the folder with the same timeline and existing controls. The optional edit can fit a narrower range. Until saved, the fork has `info.pending` and `info.parentId` but no receipt of its own. To combine settings across branches, `resumed.merge(otherFolder, otherId)` returns an edit based on the last common receipt. To reverse a change in this history, use `resumed.undo(id)` or select fields with `resumed.undo(id, ['params.width', 'seed'])`. Both operations keep the open code, accept a field list and refuse conflicting changes. Preview the returned edit with `resumed.sample(edit)` before saving it to a new folder.

### Compare pixels before exporting

With Microsoft Edge installed, run this separate Node script beside `first.cjs`. It prints the RGB values at (180, 100) for two rectangle widths.

```js
const { observe } = require('artifex-engine');
const jobs = [100, 160].map(width => ({ params: { width }, frames: [1] }));
observe('./first.cjs', jobs, ({ rgba, width }) => {
  const i = 4 * (100 * width + 180);
  return Array.from(rgba.slice(i, i + 3));
}).then(rows => console.log(rows.map(row => row.samples[0].value)));
```

Use a trusted file or `{ folder, pin }` with the saved receipt. The callback runs in Edge without Node variables. Use a synchronous arrow or function expression returning small, acyclic JSON values with finite numbers. An optional fourth argument sets the browser timeout, for example `{ timeoutMs: 90000 }`. Choose increasing frames starting at 1. Add `audio: true` for a piece with sound to receive the offline `audio` buffer alongside playback `seconds`. For interactive files, use `{ ticks: [0, 1], inputs: [[{ kind: 'down', x: 10, y: 12 }]] }` to sample before and after a press. These measurements cover the requested Canvas samples and optional soundtrack. Check the exported file separately.

### Keep an editable delivery

Save [your first piece](#write-a-piece) as `first.cjs`. With the `artifex` command installed, run `artifex edition ./first.cjs --out first --seed 7`. Open `first/index.html` and choose **Open studio**. Type `160` in the width field beside the slider. Choose **Copy edition command** and run it in a terminal opened **inside `first`**. If clipboard access is blocked, copy the selected text manually. Open the new folder’s `index.html` to compare the drawings. Each command creates a separate folder next to `first`.

Keep `--studio` in the command. It checks the edition before running the piece, even if another folder has the same filename. If the folder is wrong, match the number in the message to the top of `index.html`. You can move the whole folder. For **Restore previous studio**, use the earlier edition’s folder.

The command saves the seed, exact controls and displayed frame of a still at its original box size. For a timed still, `--frame 1` means the first frame. Films and recordings use separate export controls.

From a checkout, these commands make the same two drawings and check the original.

```shell
node tools/cli.js edition ./first.cjs --out out/first --seed 7
node tools/cli.js edition ./out/first/source/first.cjs --from out/first --set width=160 --out out/wider
node tools/cli.js edition --check out/first
```

Open `out/wider/index.html` to compare the two drawings. **Restore previous studio** reopens the original settings. Keep the whole folder private because it includes executable source. Share just `art.svg` for the finished drawing. Save the **artwork SHA-256** for the drawing and the **receipt SHA-256** for the folder with your approval record. To get the original drawing back without running any piece code, replace `SHA256` below with either value saved for `out/first`.

```sh
node tools/cli.js edition --restore out/wider --expect SHA256 --out out/recovered.svg
```

**Edit a loose still.** Keep the SVG or PNG and the trusted code that exported it, including its helpers. For a still from an edition with a `width` control, run the following from the folder holding those files. This starts a new history and keeps the original seed and frame.

```shell
artifex edition ./revision.cjs --settings ./art.svg --set width=160 --out ../wider
```

For PNG, use `--settings ./art.png`. To check a complete folder after moving it, run `artifex edition --check first --expect SHA256` with its saved receipt hash.

### Format, browser, and replay matrix

| Format | Command | Runtime required | Limits & exclusions | Replay verification (`artifex replay`) |
| --- | --- | --- | --- | --- |
| **HTML page** | `artifex page` / `npm run page` | Node 22+ only | Self-contained bundle; external pieces bundle only reached modules (`reach()`). | N/A (exported files carry replay manifests) |
| **SVG** | `artifex still <piece> --out out.svg` | Node 22+ only | Piece must include `'vector'` in `outputs` (e.g. `['raster', 'vector']`). `VectorSurface` refuses raster calls (`drawImage`, `putImageData`, `getImageData`, `createImageData`, `createPattern`, `createConicGradient`), raster text (`fillText`, `strokeText`, `measureText` — use `core/stroke-font.js`), and non-default pixel state (`globalCompositeOperation !== 'source-over'`, `filter !== 'none'`, nonzero `shadowBlur`/`shadowOffsetX`/`shadowOffsetY`). | Byte-for-byte SVG redraw in Node |
| **PNG** | `artifex still <piece>` · `artifex seeds ... --png` | Node 22+ & Edge (or Chrome/Chromium) | Full Canvas2D raster surface at any positive finite `--scale`. | Edge redraw with bounded GPU noise, up to 4 levels on 0.2% of pixels |
| **MP4 + audio** | `artifex film <piece>` | Node 22+ & Edge/Chrome with WebCodecs H.264 (+ AAC or Opus for `sound`) | Animated pieces (`time`); WebM video-only real-time fallback in browser UI when H.264 MP4 is unavailable. | Up to **24 evenly spaced frames** (first and last included), decoded and compared at **240 px wide** (30 dB PSNR floor), plus block-by-block soundtrack check for MP4 |

See [output formats](docs/knowledge/output-formats.md) for encoder colour routes, plotter SVG optimization (`plotSVG`), and full replay tolerances.

## Use the agent skill

The plugin bundles the library with [the Artifex skill](skills/artifex/SKILL.md). It guides an agent through authoring a piece, rendering it, and reviewing multiple seeds.

Install it from this repository. Each host clones it, so the installed copy holds the repository's files and nothing else. The `--sparse` folders below are the ones the plugin uses, so Claude Code and Codex leave out the tests.

With Claude Code installed:

```shell
claude plugin marketplace add V-Songbird/artifex --sparse .claude-plugin core skills tools examples assets docs
claude plugin install artifex@artifex
```

With Codex CLI installed:

```shell
codex plugin marketplace add V-Songbird/artifex --sparse .agents --sparse core --sparse skills --sparse tools --sparse examples --sparse assets --sparse docs
codex plugin add artifex@artifex
```

With the Antigravity CLI installed:

```shell
agy plugin install https://github.com/V-Songbird/artifex
```

Antigravity has no sparse option, so its copy holds every file in the repository.

To try a change of your own, give the first command of each host the path of your checkout instead of `V-Songbird/artifex`, without the `--sparse` folders: both hosts refuse `--sparse` for a local path. A local-path install can copy files Git does not track, so use it for development only.

Ask your host: “Use the Artifex skill to make a seeded SVG poster and render nine variations.”
The expected result is piece source and rendered artwork for review; the skill is guidance, not a standalone renderer.

The repository contains manifests for these hosts. Installation and skill discovery depend on the installed client; manifest consistency alone does not establish host compatibility.

## Use the engine from npm or a CDN

The engine (`core/` and `skills/artifex/styles/kit.js`) is published on npm as `artifex-engine`. Browser pages and chat artifacts can load its modules from an ES module CDN with no install step:

```html
<canvas id="art" width="400" height="300"></canvas>
<script type="module">
  import { validate, solve } from 'https://esm.sh/artifex-engine@0.5.0/core/piece.js';
  import { drawFrame } from 'https://esm.sh/artifex-engine@0.5.0/core/render.js';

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

Opening the HTML file draws a blue rectangle on a cream 400-by-300 canvas.

To install the engine in a Node.js 22 or later project:

```shell
npm install artifex-engine
```

Import modules as `artifex-engine/core/<file>.js` or `artifex-engine/styles/kit.js`. The package built from this repository also carries the command-line tools, the registered examples and the agent skill behind one command. In a project that installed it, `npx --no-install artifex --help` lists every command in one line each, and `npx --no-install artifex still automaton --out automaton.svg` saves an example's frame in the current folder; `--no-install` keeps npx from fetching another package named `artifex`.

With a local install, try `const w = require('artifex-engine').work('./first.cjs')` on [your first piece](#write-a-piece). Inspect `w.sample({ params: { width: 160 } }).paths`, then [compare settings and save a checked edition](docs/apis/work.md). Use only trusted code.

## Render and compare

From the checkout root, render all registered vector examples:

```shell
npm run examples
```

This writes SVG files under `out/` and reports raster-only examples as skipped. Compare one example across nine seeds:

```shell
npm run seeds -- drift 9 0.5
```

Open `out/drift-seeds.html` to inspect seeds 1 through 9 at playhead 0.5. Names come from [the example registry](examples/index.js).

The library has no required configuration file or environment variables. Piece definitions set dimensions, seed, parameters, outputs, and timeline.

## Write a piece

The [piece API](docs/apis/piece-api.md) provides a copyable example that writes one horizontal stroke to `out/first.svg`.
Use `validate` and `solve` to build state, `drawFrame` for a canvas surface, or `renderVector` for SVG.

Save a CommonJS piece as `first.cjs` in your own project:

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

From that project, replace `/path/to/artifex` with the absolute library or installed-plugin directory, keeping quotes around paths:

```shell
npm --prefix "/path/to/artifex" run page -- "./first.cjs"
npm --prefix "/path/to/artifex" run seeds -- "./first.cjs" 9 0.5
```

Open `first-page.html` or `first-seeds.html` beside your source file. Neither command changes the example registry or writes into the installed plugin.
Relative piece paths use the directory where you invoked npm. Direct `node` invocations use their current directory.

External bundles support direct, unshadowed literal `require(...)` calls. Helpers must use browser-compatible CommonJS `.js`/`.cjs` or JSON.
Imports inside template interpolation and any template literal containing literal `</script` text are unsupported. Use ordinary quoted strings or JSON for that data.
Loading a piece executes trusted local code; Node builtins and dynamic imports are unsupported in the browser bundle.
See [external-piece behavior](docs/knowledge/command-line-tools.md#external-pieces) for naming, dependencies and parameter sweeps.

For fixed source, data, parameters, rendering configuration, and execution environment, repeated seed/playhead pairs should reproduce the same frame.
Arbitrary drawing code must uphold that requirement; cross-browser pixel equality is not guaranteed.

## Output limits

SVG requires a piece that declares vector support and uses supported drawing operations. Raster-only pieces are valid.
MP4 export requires an animated piece and a browser with WebCodecs H.264 encoding. WebCodecs is the browser's built-in video and audio encoder; H.264 is the usual MP4 video format.
A piece that declares sound also needs AAC or Opus encoding, two common audio formats. It gets AAC wherever the browser encodes it. It keeps every frame however slowly the piece draws. The page offers WebM export only where the browser cannot encode that MP4. WebM records in real time, so it needs frames cheaper than their frame budget, and carries no sound. See [format behavior and export checks](docs/knowledge/output-formats.md).

## Troubleshooting

If the seed tool reports `no example called`, use a name from [the registry](examples/index.js) or an explicit path such as `./first.cjs`.
If a tool refuses `--style <name>`, that is expected. A style, installed as a [style pack](docs/apis/style-packs.md), is a guide and mark functions for your own piece, not a picture. For a known style, the refusal names both files; for an unknown name, it lists the styles available.
An external module error identifies the missing file, invalid piece field or unsupported dependency; use CommonJS code that can run in a browser.
An SVG error naming an unsupported operation means the drawing needs a supported vector operation or raster output.

## Development

From the repository root:

```shell
npm run check
```

This runs lint and the Node test suite (`npm run lint` for unread declarations and contract keys; `npm run test:changed` for change-scoped tests). Pass `--json` to supported CLI tools for one compact machine-readable record per run. See [contributing](docs/CONTRIBUTING.md) for change guidance, [command-line tools](docs/knowledge/command-line-tools.md) for CLI flags and JSON schemas, and [development](docs/knowledge/development.md) for all commands.

## Support

- Learn what Artifex produces: [Artifex](docs/knowledge/artifex.md).
- Learn the contract: [piece API](docs/apis/piece-api.md).
- Change the project: [contributing](docs/CONTRIBUTING.md).
- Report a reproducible bug or ask a usage question: use [GitHub issues](https://github.com/V-Songbird/artifex/issues).
- Report a vulnerability privately through the [security policy](docs/SECURITY.md).

## License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE) (FSL-1.1-ALv2). You may use, change and share Artifex for any purpose except offering it to others in a commercial product or service that competes with it. The pictures and films you make with it are yours to use, and to sell. Two years after each version is published, that version is also available under the Apache License 2.0.

Some files in `core/` carry their own licence in a `<name>.LICENSE` file beside them.
