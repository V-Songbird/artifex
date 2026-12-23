---
type: api_spec
summary: "Open a trusted piece or pinned edition in Node, compare settings and HTML drafts, encode native PNG/WAV, inspect files, measure renders, and drive one Edge session."
related_files:
  - tools/work.js
  - tools/trials.js
  - tools/view.js
  - tools/media.js
  - tools/run.js
  - tools/lib/compare.js
  - tools/lib/native-write.js
  - tests/work.test.js
  - tests/trials.test.js
  - tests/view.test.js
  - tests/compare.test.js
  - tests/native-write.test.js
  - tests/media-observe.test.js
  - tests/run-session.test.js
---

# Work on a piece in Node

Use `require('artifex-engine')` in a Node project (`work`, `observe`, `view`, `compare`, `open`, `png`, `wav`), or require the files under `tools/` in a checkout. Every function executes only trusted local source and media.

| Tool | Export / module | Use it for |
| --- | --- | --- |
| `work(input, pin)` | `artifex-engine` (`tools/work.js`) | Open a trusted piece or pinned edition in Node (`info`, `sample`, `batch`, `fork`, `merge`, `undo`, `save`). |
| `observe(source, jobs, project, config)` | `artifex-engine` (`tools/work.js` / `tools/media.js`) | Measure drawn pixels, offline audio, or interactive ticks across seeds and params in one Edge session. |
| `open(options)` | `artifex-engine` / `artifex-engine/run` (`tools/run.js`) | Launch one headless Edge browser across sequential `still`, `film`, `frames`, `inspect`, `seeds`, `replay`, and `solve` calls. |
| `view(file, options, action)` | `artifex-engine` (`tools/view.js`) | Measure or compare trusted local HTML, SVG, PNG, or PCM WAV files (or PNG/WAV `Buffer`s). |
| `compare(sources, options, action)` | `artifex-engine` (`tools/lib/compare.js`) | Compare 1–12 trusted HTML drafts in a local browser and report distinguishing `steps` and `ties`. |

For synchronous media encoding without browser startup, `png` and `wav` (`tools/lib/native-write.js`) are also exported on `artifex-engine`.

These functions open, compare and save pieces and files. To draw a frame yourself, use the modules under `core/`: `require('artifex-engine/core/render.js')` in a project that installed the package, `require('<library root>/core/render.js')` in a checkout, and `require('artifex/core/<file>.js')` only inside a piece, where the tools resolve it. `renderVector` returns the SVG of a piece that declares `'vector'`. A raster-only piece has no `svg` or `paths` in Node, because its pixels need a browser: measure them with `observe`, or save a file with `open`, `artifex still` or `artifex film`.

Frames are counted two ways. `work`, `observe` and `artifex edition --frame` count from 1. A playhead `t` runs from 0 to 1, and `clock.frame` and a film scaffold's keys count from 0. Frame `f` of a timeline of `n` frames is playhead `(f - 1) / (n - 1)`, or `(f - 1) / n` when it loops, because a loop leaves out the repeated last frame. `artifex still --at` and `artifex seeds --at` take seconds.

## Edit a piece in Node

With `artifex-engine` installed locally, save [the first piece](../../README.md#write-a-piece) as `first.cjs`. Run this in a CommonJS file beside it.

```js
const { work } = require('artifex-engine');

async function draw() {
  const w = work('./first.cjs');
  const choices = [100, 160, 200].map(width => ({ params: { width } }));
  console.log(await w.batch(choices, { observe: s => s.paths.length }));
  const saved = await w.save('./wide', choices[1], {
    twoShapes: s => s.paths.length === 2,
    width: s => s.state.params.width === 160,
  });
  console.log(saved.id, saved.scope, saved.checks);
}

draw().catch(error => { console.error(error); process.exitCode = 1; });
```

Keep the receipt SHA-256 (`saved.id`) separately. Open `wide/index.html` to review the result.

## Open and measure

- `work(file)` opens a trusted local piece in memory without an edition or receipt. Paths resolve from the current working directory. Keep the source and its helpers trusted and stable throughout use. Interactive pieces and session recordings are unsupported.
- `work(directory, id)` checks the receipt and inventory before executing saved code. A matching hash establishes identity only. Use trusted editions from this Artifex version; one from another version is saved again with `artifex edition --from`, which names both. Interactive pieces and recordings are unsupported. Each sample or batch rechecks the receipt and the active source files. Opening, forking, merging, undoing and saving recheck the full pinned edition, including its artwork.
- `w.info` reads metadata without running build stages or drawing: `name`, `sourceDigest`, `size`, `time`, `outputs`, current `seed` and `params`, `controls`, one-based `frame`, normalized `t`, `frames`, `dependencies` (`files` and library modules), `interventions`, `scope`, `build` stages (each with `name` and `reads`, where `null` means undeclared and `[]` means no direct parameter reads), and, for editions or pending forks, `id`, `format`, `pending` and `parentId`.
- `w.sample(edit = {})` returns `{ seed, params, frame, t, state, svg, paths, scope }`, starting from the open work (loose pieces open at frame 1, `t = 0`). An edit accepts only `seed` (integer `0` through `4294967295`), `params` (any subset of declared controls as finite numbers within inclusive bounds) and `frame` (integer `1` through `info.frames`; stills have only frame 1, loops omit the repeated endpoint). Seed and parameter values of `-0` become `0` before solving, as in a saved JSON recipe. For vector output, `svg` contains the drawing with its recipe and `paths` holds the painted `<path .../>` tags in order (including repetitions, excluding `<defs>` clip definitions); both are `null` for raster-only pieces. Pixels and audio remain unobserved; equal path lists can still differ in clipping, and a change to `state` alone cannot prove a visible difference.
- `await w.batch(edits, { workers = 1, observe } = {})` returns one `{ ok: true, value }` or `{ ok: false, error }` per edit in input order. Use `{}` to sample the open work; an array hole or `undefined` produces a failed item. All slots are validated and open source file bytes are rechecked before any observer or worker runs (a changed file fails the call; reopen after editing, though checks cannot prevent concurrent changes or every module resolution shift). Without `observe`, each value reports `{ seed, params, frame, t, stateChanged, paths, scope }` against the open work: changed top-level enumerable state keys (`stateChanged`) and, for vector output (`null` otherwise), `paths` with `count`, `orderedChanged`, and order-independent `added`/`removed` counts (counting duplicates separately). Pass `workers` from `1` to `8` to distribute valid edits round-robin (skipping invalid slots, starting at most one worker per valid edit, and staying on the calling thread for fewer than two valid edits; an unexpected worker exit stops the rest and rejects the batch). `observe(sample)` runs in order on the caller and may return a promise; with multiple workers it receives structured clones of full samples, so keep batches small and data plain or use `workers: 1` for functions and custom prototypes.

## Combine and undo

For both `merge` and `undo`, selecting a control declared by the open program but absent from both receipts being compared leaves its current value unchanged. Unknown field names still fail.

From a pinned edition, `w.merge(otherDirectory, otherId)` checks another edition and returns a settings edit, even across program changes. Changes since the last common receipt carry over where your values still match that ancestor. Equal choices agree. Different changes to the same field raise a conflict. A changed control missing from the target, outside its range, or added since the common receipt with differing values also raises a conflict. Use `w.merge(otherDirectory, otherId, ['params.width', 'seed'])` to transfer only selected fields. The saved parent remains the open edition.

`w.undo(id)` reverses the settings change made by that receipt in the open history, including the current receipt. It needs a preceding edition. To reverse only selected fields, pass names such as `w.undo(id, ['params.width', 'seed'])`. Use `frame` for the playhead. A conflicting later value stops the operation. Undo leaves added controls in place. Selecting one explicitly at its introduction fails because there was no earlier value. A code-only change can yield an empty settings edit. Both methods return ordinary edits for `sample` or `save`. Neither modifies source or history.

For a program change, use `const revised = w.fork('./replacement.cjs')` from a pinned edition. Review the replacement first and keep it outside the edition. The seed and the settings someone chose carry over; a setting still at its default follows the replacement, as [saving from the command line](../knowledge/command-line-tools.md#editable-editions) does. For a narrower range, supply a valid value when opening the fork, for example `w.fork('./replacement.cjs', { params: { width: 80 } })`. The optional edit also accepts `seed` and `frame`, and a replacement whose timeline changed needs `frame` when the saved still is past its first. The fork has `info.pending` set to true, `info.parentId` for the pinned edition and no receipt of its own. Save and reopen it before forking again, merging or undoing settings. Check the result again, since the same numbers may draw differently.

## Save and check

`await w.save(newDirectory, edit, checks, format)` saves a new edition. Pass `{}` for unchanged settings. A new piece defaults to SVG when available and PNG otherwise. Choose `'svg'`, `'png'` or `'mp4'` as supported. A revision keeps the edition format. Films cover the entire timeline. Leave the frame at 1. PNG and MP4 need a [supported browser](../knowledge/command-line-tools.md).

Supply one or more named functions in `checks`. Each receives `(sample, stage)` before publication and must return or resolve to exactly `true`. A throw, rejection or any other return stops the save. Checks receive separate copies, so use state that supports structured cloning. The temporary `stage.directory` contains `art.svg`, `art.png` or `art.mp4`. Inspect those bytes for checks on the delivered file. `stage.checks` holds [what the export measured](../knowledge/command-line-tools.md#editable-editions). The sample describes one solved frame. It cannot establish final pixels, audio or every frame of a film.

The result includes `directory`, `id`, `recipe`, replay `scope`, the names of passed `checks` and, for a revision, `change`: the `edits` made and what stayed the same in the marks, pixels or frames. Replay measures reproducibility. The checks cover only the properties you tested. Keep the functions separately to run them again. Reopen the new folder with its id to continue from there.

## Measure a drawing, soundtrack or interaction

`await observe(source, jobs, project, { timeoutMs })` takes a trusted local file path or `{ folder, pin }` for a trusted edition. Use its separately kept receipt SHA-256 as `pin`. The edition must be from this version and have no recording. Its saved seed and controls supply the defaults. Each job can override `seed` and individual `params`.

For a one-second piece at 24 frames per second with sound, compare the red channel of the first pixel and the peak of the left channel during each selected frame.

```js
const { observe } = require('artifex-engine');

async function compare() {
  const jobs = [7, 8].map(seed => ({ seed, frames: [1, 12, 24], audio: true }));
  return observe('./film.cjs', jobs, ({ rgba, audio, seconds }) => {
    const start = Math.round(seconds * audio.sampleRate);
    const samples = audio.getChannelData(0).subarray(start, start + audio.sampleRate / 24);
    const peak = samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);
    return { red: rgba[0], peak };
  });
}

compare().then(console.log);
```

Omit the fourth argument for a 60,000 ms browser timeout or specify an integer from 1 through 2147483647 ms. Each frame or tick uses a fresh canvas. Use a trusted synchronous arrow or function expression. Method shorthand, bound functions and native functions are unsupported. It runs in the browser without access to variables from your Node script. Treat its arguments as read-only. Return small acyclic plain JSON values with finite numbers. Extract the values you need from typed arrays. An error in any sample rejects the batch.

- Supply a nonempty array of jobs. Use strictly increasing whole `frames` from 1 through the frame count, or `[1]` for a still. Each callback receives `frame`, normalized playhead `t`, playback `seconds`, solved `state`, pixel dimensions `width` and `height`, and row-major `rgba` bytes. With `audio: true`, the piece must have sound. The callback receives the whole offline `AudioBuffer` as `audio`, otherwise `null`.
- For an interactive file, supply `ticks` instead, in increasing order from 0. For example, `{ ticks: [0, 2], inputs: [[{ kind: 'down', x: 10, y: 12 }]] }` samples the initial state, presses at tick 1 and samples again after an empty tick. Give one input array per tick starting at 1, omitting any trailing empty arrays. The callback receives `tick` in place of `frame` and `t`, plus current `targets`, `description` and accumulated sound `cues`. Live cues describe events only. Audio rendering is unavailable for play.

Results follow job order. Each gives `scope` (`canvas` or `play`), effective seed and params, width, height, `hz`, total `frames` or last advanced `ticks`, and audio metadata or `null`. Each entry in `samples` gives the requested frame and playhead or tick, playback seconds and the projected `value`. This covers the sampled Canvas drawings and requested offline soundtrack in one local headless Edge session. Check the delivered file separately for encoding, export effects and playback.

With Microsoft Edge installed, run this separate Node script beside `first.cjs` to print RGB values at `(180, 100)` across two rectangle widths:

```js
const { observe } = require('artifex-engine');
const jobs = [100, 160].map(width => ({ params: { width }, frames: [1] }));
observe('./first.cjs', jobs, ({ rgba, width }) => {
  const i = 4 * (100 * width + 180);
  return Array.from(rgba.slice(i, i + 3));
}).then(rows => console.log(rows.map(row => row.samples[0].value)));
```

## One browser for a script

`open(options)` is exported on `artifex-engine` (`tools/work.js`) and `artifex-engine/run` (`tools/run.js`). It launches headless Edge once and runs sequential `still`, `film`, `frames`, `inspect`, `seeds`, `replay`, and `solve` calls against that browser session, resolving each to its `--json` tool record. See [one browser for a script](../knowledge/command-line-tools.md#one-browser-for-a-script) for options, refusals, and `close()`.

## Keep an editable delivery

Save [your first piece](../../README.md#write-a-piece) as `first.cjs`. With the `artifex` command installed, run `artifex edition ./first.cjs --out first --seed 7`. Open `first/index.html` and choose **Open studio**, adjust controls, and run **Copy edition command** inside `first` (keeping `--studio` and `--from .`). From a checkout:

```shell
node tools/cli.js edition ./first.cjs --out out/first --seed 7
node tools/cli.js edition ./first.cjs --from out/first --set width=160 --out out/wider
node tools/cli.js edition --check out/first
node tools/cli.js edition --restore out/wider --version 1 --out out/first-again
```

See [editable editions](../knowledge/command-line-tools.md#editable-editions) for loose stills (`--settings`), what each new version is compared by, history limits, and studio recovery.

## View an existing file

Already have a drawing, a web page or a recording? Run `node tools/view.js assets/icon.png` from a checkout. With `artifex-engine` installed locally, try these commands in the folder holding your files.

```shell
npx --no-install artifex view drawing.svg --out first.png
npx --no-install artifex view revision.svg --against first.png --out second.png
npx --no-install artifex view loop.wav --against take.wav --json
```

PNG and mono or stereo PCM16 or PCM24 WAV need only Node. For example, `await require('artifex-engine').view('loop.wav', { ranges: [[0, 0.1]] })` measures the first tenth of a second of a recording at least that long. Use trusted, self-contained HTML or SVG with Edge. HTML runs its scripts. SVG loads as an image at intrinsic size. Choose new output names outside saved editions on a local volume that permits hard links.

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

`await view(file, options = {}, action)` measures the initial image or audio. Pass a path or an encoded PNG or WAV Buffer for either the input or `options.against`. Each Buffer is copied on input; its record contains only `sha256`, while files also have an absolute `path`. Compare images against a same-size PNG, and audio against a WAV with matching bit depth, rate, channels and length.

For PNG and WAV inputs, `report.bytes()` returns a fresh Buffer of the exact bytes measured, even if you edit the original. JSON omits the bytes. HTML and SVG inputs require file paths.

- **Images:** Visible `bounds` are inclusive absolute pixel coordinates `[left, top, right, bottom]` or `null`, `nontransparent` and `opaque` give pixel counts, `inks` lists up to eight most frequent opaque RGB `{ colour, pixels }` entries, and optional `difference` gives `{ pixels, max, bounds }` across RGBA, including hidden RGB. Pass `regions: [[x, y, width, height]]` for local measurements. Use plain sRGB PNG, static and noninterlaced, up to 8 bits per channel. `report.rgba()` and `report.captures[i].rgba()` return full RGBA images as `Uint8Array`.
- **Audio:** WAV input and reference files may use classic PCM or a 40-byte `WAVE_FORMAT_EXTENSIBLE` format chunk with a 22-byte extension and the PCM subtype (all 16 or 24 bits valid; extensible requires front center mask `0x4` for mono or `0x3` for stereo, and compares directly with classic PCM when frame count, channels, sample rate and bit depth match). Reports give `bits`, `frames`, `sampleRate`, `seconds`, channel count and `ranges` (`ranges: [[start, end]]` in seconds, start inclusive, end exclusive), each with per-channel `peak`, `rms`, absolute `loopStep` in PCM units, and optional `difference` (`{ samples, max, first }` with zero-based `[frame, channel]` or `null`). `report.samples()` returns all frames as one `Float64Array` per channel (signed samples divided by `2 ** (report.bits - 1)`); `report.pcm()` returns exact signed `Int16Array` (PCM16) or `Int32Array` (PCM24) channels. Regions and ranges limit measurements only. JSON omits these arrays.
- **Browser options and controls:** HTML and SVG accept `out` for the initial PNG, `raster` (`gpu` or `software`) and `timeoutMs`. HTML defaults to 1024 by 768 pixels; set `width` and `height` together to change it. For trusted HTML only, `view` and `compare` accept `pointer: 'mouse'` (default) or `pointer: 'touch'` to replay an action with one emulated contact at the same viewport size (not a physical phone). The browser reads the initial viewport after load, fonts and repaint (animation may keep running). The initial `controls` list gives up to 100 candidate elements with labels and viewport rectangles, each with `cssContrast` for opaque CSS text on a solid background (`null` when unavailable; overlays and effects can change the visible result).
- **Browser callbacks and captures:** The optional callback receives `{ run, input, key, controls, snap }`. Await each call. It runs once: `view` and `compare` refuse a browser that loses its graphics process meanwhile, where without a callback they draw again in a new one. Click a CSS selector or viewport point with `input(target)`, drag with `input([x, y], [x2, y2])`, or press a key with `key('Enter')`. Use `run(fn, ...args)` with a self-contained browser function and plain JSON arguments; its return value travels back to Node. Call `await controls()` for a fresh list after interaction. Queue a frame with `await snap()` (no output file) or save it with `await snap('new.png')`. The report includes initial `controls`, callback `result`, optional `out` (`report.out`), and measured `captures` in order (each with `sha256`, and `path` only when named). Same regions and reference apply to every image.
- **Buffers and staging errors:** Before opening the browser, `view` checks the reference PNG and regions against known dimensions (SVG dimensions become available in the browser). Named and unnamed captures stay in memory with the report; `report.png()` and `report.captures[i].png()` return fresh checked PNG Buffers (omitted from JSON). Paths resolve from the calling directory; before saving, the browser workflow rechecks hashes and destination names and stages named images before linking each complete file with an exclusive hard link. If publication or cleanup fails after measurement and input checks, `error.published` lists files already saved and `error.frames` holds a frozen array of `{ sha256, png() }` records starting with the opening image followed by every `snap()` in order (omitted from JSON and unavailable on incomplete measurements or changed inputs). If a later name is claimed concurrently, earlier complete files may remain.

## Compare HTML drafts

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

Read `rows[i].html` to edit a draft and `rows[i].frames[step].png()` to inspect it.

Give `await compare(sources, options = {}, action)` an ordered array of 1 to 12 nonblank trusted HTML strings with no gaps or unpaired surrogates. The limit is 64 MiB of UTF-8 in total. Every string is document content, even a string like `draft.html`. Buffers are refused. Scripts execute and may make network requests. Use only code you trust.

For trusted HTML, `view` and `compare` accept `pointer: 'mouse'` (the default) or `pointer: 'touch'`. Touch emulation sets `navigator.maxTouchPoints` to 1 before scripts run and keeps the chosen viewport. Each `await input(target, ...points)` starts one contact at the target, moves it once per additional point, releases it and waits for repaint. The browser and page determine whether a click or drag follows. Replay the same action in both modes to check for differences. This does not cover physical devices or multi-touch.

The browser opens up to two drafts concurrently, each with its own tab, history and storage. The viewport defaults to `width: 1024` and `height: 768` in positive integer pixels. Set `raster` to `software` (default) or `gpu`. The browser session shares one `timeoutMs` budget across all drafts, an integer from 100 to 300000 (default 60000). Browser cleanup and image comparison can add time. Keep callback state local to each invocation. A timeout cannot undo your callback's side effects.

For the drawing alone, pass a CSS selector such as `canvas: '#art'` that matches exactly one canvas. This reads its PNG at intrinsic resolution, even when hidden. Omit the selector to inspect the visible viewport, including layout and overlays. Browser compositing can change individual screenshot pixels even when the canvas is identical. When reopening a draft, match the capture method, viewport, raster settings and input sequence.

The optional `action({ run, input, key, controls, snap }, index)` receives the [browser controls](#view-an-existing-file) and the zero-based draft index. Await each call. Step 0 is the initial image. Each `await snap()` adds a step in memory and takes no path. Use the same number of steps across drafts and matching dimensions at corresponding steps. Limits are 64 images per draft including step 0, 24 million pixels per image and 256 MiB of PNG data in total.

The returned array follows input order. Each row has the original `html` (omitted from JSON), its UTF-8 `sha256`, initial `controls`, callback `result` and ordered `frames`. Each frame gives `width`, `height`, PNG `sha256`, `pixelSha256` of the RGBA bytes, and `difference` against draft 0 at the same step. It reports changed pixel count, the largest absolute channel change and inclusive bounds. Call `png()` or `rgba()` for fresh copies.

- `rows.steps` lists step indices that together distinguish every pair with different captured pixels. Removing any listed step would lose a distinction. Another set could be shorter.
- `rows.ties` groups indices of two or more drafts with identical pixels at every captured step. Later interactions can still reveal differences. Controls and callback results do not affect ties.

JSON serialization of an array omits these extra properties. Save `{ rows, steps: rows.steps, ties: rows.ties }` to include them. The choice of draft stays with you.

## Make a PNG or WAV in Node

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

## Edit pixels and samples

The examples above create a picture and a recording, then edit fresh copies of their pixels and samples.

Pass an encoded PNG or WAV Buffer to `view` as the input, as `against`, or both. You can also compare HTML or SVG captures against a PNG Buffer. Each Buffer is copied on input. Its record contains only `sha256`. For a PNG or WAV file or Buffer, each `report.bytes()` returns an independent copy of the measured encoding. JSON omits the bytes.

For example, check a draft before saving it in a CommonJS file with `artifex-engine` installed locally.

```js
const { view, png } = require('artifex-engine');
const { writeFileSync } = require('node:fs');

async function save() {
  const draft = await view(png(1, 1, { rgb: Uint8Array.of(20, 40, 60) }));
  if (draft.opaque !== 1) throw new Error('Expected one opaque pixel');
  writeFileSync('draft.png', draft.bytes(), { flag: 'wx' });
}
save().catch(error => { console.error(error); process.exitCode = 1; });
```

`png(width, height, { rgb })` or `png(width, height, { rgba })` takes positive integer dimensions up to 50 million pixels. Supply exactly three or four bytes per pixel in a Buffer, Uint8Array or Uint8ClampedArray, left to right from the top row. Alpha is straight. Encoding keeps all eight bits per channel, including RGB where alpha is zero.

For exact comparisons, call `report.pcm()` on a WAV report from `view`. It returns the original signed integers in one `Int16Array` per channel for PCM16 or one `Int32Array` per channel for PCM24. For editing and encoding, `report.samples()` returns normalized `Float64Array` channels. Each call copies all frames in file channel order, regardless of the measured ranges. JSON omits both methods.

`wav(sampleRate, channels, { bits, peak } = {})` takes a positive integer rate in Hz and an array of one or two nonempty, equal-length channels (left first for stereo). Each channel is a numeric array, Float32Array or Float64Array. The byte rate and RIFF chunk size must fit unsigned 32-bit fields.

- Use 16 bits (default) or 24. Without `peak`, every sample must be finite and in [-1, 1]. The encoder multiplies by `2 ** (bits - 1)`, rounds with `Math.round` and maps the positive endpoint to the largest signed value.
- Set `peak` from 0 to 1 to scale all channels together. Finite samples outside [-1, 1] are then allowed. The largest magnitude maps to `peak` times the largest positive PCM value before rounding. Silence stays silent.

Both functions return a new Buffer synchronously. Unchanged pixels and same-depth PCM samples round-trip exactly when you omit `peak`. Keep the original files for metadata, recipes and byte-for-byte recovery. Choose new paths outside editions. The exclusive writes in the examples are independent and a failed write can leave a partial file.
