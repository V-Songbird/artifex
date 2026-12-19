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
| `view(file, options, action)` | `artifex-engine` (`tools/view.js`) | Measure or compare trusted local HTML, SVG, PNG, or PCM WAV files (or PNG/WAV `Buffer`s). |
| `compare(sources, options, action)` | `artifex-engine` (`tools/lib/compare.js`) | Compare 1–12 trusted HTML drafts in a local browser and report distinguishing `steps` and `ties`. |
| `open(options)` | `artifex-engine` / `artifex-engine/run` (`tools/run.js`) | Launch one headless Edge browser across sequential `still`, `film`, `frames`, `inspect`, `seeds`, `replay`, and `solve` calls. |

For synchronous media encoding without browser startup, `png` and `wav` (`tools/lib/native-write.js`) are also exported on `artifex-engine`. Lower-level in-memory parameter/frame evaluation without editions lives in [`trials`](../../tools/trials.js) (`#trying-settings-in-memory`).

For existing files, use [view(file, options, action)](#view-an-existing-file). It takes trusted local HTML, SVG, PNG and mono or stereo PCM16 or PCM24 WAV directly. For example, `await require('artifex-engine').view('loop.wav', { ranges: [[0, 0.1]] })` measures the first tenth of a second of a recording at least that long.

WAV input and reference files may use classic PCM or a 40-byte `WAVE_FORMAT_EXTENSIBLE` format chunk with a 22-byte extension and the PCM subtype. All 16 or 24 bits per sample must be valid. Extensible files require a front center mask (`0x4`) for mono or front left and right (`0x3`) for stereo. You can compare the two header formats directly when frame count, channels, sample rate and bit depth match.

Image bounds are inclusive absolute pixel coordinates `[left, top, right, bottom]` or null. Each entry of `inks` gives `{ colour, pixels }` for one of up to eight most frequent opaque RGB colours. Image `difference` gives `{ pixels, max, bounds }` across RGBA, including hidden RGB. WAV ranges include the start and exclude the end. Each range's `difference` gives `{ samples, max, first }` across channels, with the first changed zero-based `[frame, channel]` or null.

The browser reads the initial viewport after load, fonts and repaint. Animation may keep running. The initial `controls` list gives up to 100 candidate elements with labels and viewport rectangles. Call `await controls()` in the Node callback for a fresh list after interaction. Each `cssContrast` gives the ratio for opaque CSS text on a solid background when available, otherwise `null`. This describes computed colors. It cannot account for every overlay or measure the final rendered pixels. HTML scripts and functions passed to `run` execute in the document.

Before opening the browser, `view` checks the reference PNG and regions against known dimensions. SVG intrinsic dimensions become available in the browser. Omit `out` and use `await snap()` for captures without output files. Each capture has a `sha256` and only named captures have a `path`. The initial file record is `report.out` when requested. Named and unnamed browser frames stay in memory with the report. Each call to `report.png()` or `report.captures[i].png()` copies the checked bytes into a new Buffer. JSON excludes these methods and bytes.

If staging, linking or cleanup fails after measurement and input checks, `error.frames` holds the opening image followed by every `snap()` in order, including unnamed frames. The array and its records are frozen. Each record has only `sha256` and `png()`, which returns a fresh Buffer of the original PNG. JSON omits `error.frames`. Incomplete measurements and changed inputs leave it unavailable.

Paths resolve from the calling directory. Before saving any PNG, the browser workflow checks the original and reference hashes again and checks all destination names. It stages all named images before exposing each complete file with an exclusive hard link. Use a local volume with hard-link support. If a later name is claimed concurrently, earlier complete files may remain.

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

## View an existing file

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
- For trusted HTML only, `view` and `compare` accept `pointer: 'mouse'` (default) or `pointer: 'touch'`. Replay the same action with one emulated contact at the same viewport size. This does not test a physical phone.
- The optional browser callback receives `{ run, input, key, controls, snap }`. Await each call. Click a CSS selector or viewport point with `input(target)`, drag with `input([x, y], [x2, y2])`, or press a key with `key('Enter')`. Use `run(fn, ...args)` with a self-contained browser function and plain JSON arguments. Its return value travels back to Node. Read current controls with `await controls()`. Queue a frame with `await snap()` or save it too with `await snap('new.png')`. The report includes initial `controls`, the callback's `result`, optional `out` record and measured `captures` in order. The same regions and reference apply to every image.
- For HTML and SVG, `report.png()` and `report.captures[0].png()` return fresh PNG buffers for the initial image and the first queued frame. JSON omits the buffers. The example checks the encoded bytes. For exact pixel differences, compare against a saved PNG with `against`.
- Each control's `cssContrast` compares its computed text and solid background colors. A value of `null` means the ratio is unavailable. Overlays and other effects can change the visible result.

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

- `work(file)` executes trusted local code. Keep the source and helpers trusted and stable throughout use. Paths resolve from the current working directory.
- `work(directory, id)` checks the receipt and inventory before executing saved code. A matching hash establishes identity only. Use trusted editions from the same Artifex version. Interactive pieces and recordings are unsupported. Each sample or batch rechecks the receipt and the active source files. Opening, forking, merging, undoing and saving recheck the full pinned edition, including its artwork.
- `w.info` gives the name, source digest, controls, current params, seed, one-based frame, frame count, size and, for editions, receipt id and format.
- `w.sample(edit)` returns the solved state, effective seed, params, frame and normalized time `t`. For vector pieces inspect `svg` and ordered `paths`. An edit can set `seed`, `frame` and partial `params`. Omit it for the current settings. Each request starts from the open work. Loose pieces start at frame 1.
- `await w.batch(edits, { workers, observe })` returns one `{ ok: true, value }` or `{ ok: false, error }` per edit, in input order. Omit options for a comparison with the open work, including changed state keys and path counts. Choose 1 to 8 workers. Parallel trials reload the trusted source. Use `observe(sample)` to return just what you need.

## Combine and undo

For both `merge` and `undo`, selecting a control declared by the open program but absent from both receipts being compared leaves its current value unchanged. Unknown field names still fail.

From a pinned edition, `w.merge(otherDirectory, otherId)` checks another edition and returns a settings edit, even across program changes. Changes since the last common receipt carry over where your values still match that ancestor. Equal choices agree. Different changes to the same field raise a conflict. A changed control missing from the target, outside its range, or added since the common receipt with differing values also raises a conflict. Use `w.merge(otherDirectory, otherId, ['params.width', 'seed'])` to transfer only selected fields. The saved parent remains the open edition.

`w.undo(id)` reverses the settings change made by that receipt in the open history, including the current receipt. It needs a preceding edition. To reverse only selected fields, pass names such as `w.undo(id, ['params.width', 'seed'])`. Use `frame` for the playhead. A conflicting later value stops the operation. Undo leaves added controls in place. Selecting one explicitly at its introduction fails because there was no earlier value. A code-only change can yield an empty settings edit. Both methods return ordinary edits for `sample` or `save`. Neither modifies source or history.

For a program change, use `const revised = w.fork('./replacement.cjs')` from a pinned edition. Review the replacement first and keep it outside the edition. Keep the timeline and existing control names. For a narrower range, supply a valid value when opening the fork, for example `w.fork('./replacement.cjs', { params: { width: 80 } })`. The optional edit also accepts `seed` and `frame`. New controls start at their defaults unless overridden. The fork has `info.pending` set to true, `info.parentId` for the pinned edition and no receipt of its own. Save and reopen it before forking again, merging or undoing settings. Check the result again, since the same numbers may draw differently.

## Save and check

`await w.save(newDirectory, edit, checks, format)` saves a new edition. Pass `{}` for unchanged settings. A new piece defaults to SVG when available and PNG otherwise. Choose `'svg'`, `'png'` or `'mp4'` as supported. A revision keeps the edition format. Films cover the entire timeline. Leave the frame at 1. PNG and MP4 need a [supported browser](../knowledge/command-line-tools.md).

Supply one or more named functions in `checks`. Each receives `(sample, stage)` before publication and must return or resolve to exactly `true`. A throw, rejection or any other return stops the save. Checks receive separate copies, so use state that supports structured cloning. The temporary `stage.directory` contains `art.svg`, `art.png` or `art.mp4`. Inspect those bytes for checks on the delivered file. The sample describes one solved frame. It cannot establish final pixels, audio or every frame of a film.

The result includes `directory`, `id`, `recipe`, replay `scope` and the names of passed `checks`. Replay measures reproducibility. The checks cover only the properties you tested. Keep the functions separately to run them again. Reopen the new folder with its id to continue from there.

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
node tools/cli.js edition ./out/first/source/first.cjs --from out/first --set width=160 --out out/wider
node tools/cli.js edition --check out/first
node tools/cli.js edition --restore out/wider --expect SHA256 --out out/recovered.svg
```

See [editable editions](../knowledge/command-line-tools.md#editable-editions) for loose stills (`--settings`), forks (`--fork`), history limits, and studio recovery.

## Trying settings in memory

`trials(source, base = {})` in [`tools/trials.js`](../../tools/trials.js) is the lower-level in-memory evaluator that `work` wraps, without editions or receipts. Use an absolute path to a trusted [piece](piece-api.md). Opening it executes JavaScript with your Node process's permissions. Keep the source and its dependencies fixed during a batch. Interactive pieces and session recordings are unsupported.

```js
const { trials } = require('./tools/trials.js');

async function compareFrames(absolutePath) {
  const work = trials(absolutePath);
  const first = work.sample({ frame: 1 });
  const changes = await work.batch([{ frame: 1 }, { frame: work.info.frames }]);
  return { name: work.info.name, firstTime: first.t, changes };
}
```

### Read the available settings

`trials(source, base = {})` reads optional `seed`, `params` and normalized `t` from a recipe. You can also set a one-based `base.frame`. If you supply both `frame` and `t`, they must select the same frame. It does not verify recipe identity. Defaults come from the piece, with `t = 1` for the completed frame. On a loop this wraps to the start.

Read `info` without running build stages or drawing. It gives the name, source digest (`sourceDigest`), size, time, outputs, current seed and numeric params, control specifications (`controls`), current frame and playhead (`frame`, `t`), frame count (`frames`), dependencies (relative files and library modules), interventions and observation scope. In `build`, each stage has a name and declared `reads`. A null list means undeclared, so any parameter may matter. An empty list declares no direct parameter reads.

### Sample a frame

`sample(edit = {})` returns the resolved seed, params, frame, t and solved state. Each edit starts from the same base and accepts just these keys:

- `seed` is an integer from 0 through 4294967295.
- `params` supplies any subset of declared controls as finite numbers within their inclusive bounds.
- `frame` is an integer from 1 through `info.frames`. A still has only frame 1. A loop omits the repeated endpoint.

Seed and parameter values of `-0` become `0` before solving, as in a saved JSON recipe.

For vector output, `svg` contains the drawing with its recipe and `paths` holds the painted SVG path tags in order, including repetitions. Clip definitions are excluded. For raster-only pieces both fields are null. See `scope` for coverage. Pixels and audio remain unobserved. Equal path lists can still differ in clipping, and a change to state alone cannot prove a visible difference.

### Compare edits

`await batch(edits, { workers, observe })` accepts an optional options object. Results follow input order. Each item is `{ ok: true, value }` or `{ ok: false, error }` with a message for a failed edit, build, drawing or observation.

Use `{}` to sample the base. An array hole or `undefined` produces a failed item. The batch reads all settings before calling any observer. If a worker exits unexpectedly, the batch stops the other workers and rejects.

By default each value reports settings, scope, changed top-level enumerable state keys (`stateChanged`) and a path comparison against the base. For vectors, `paths.count` is the new count and `orderedChanged` detects any difference in the sequence. The `added` and `removed` counts ignore order and count each copy separately. Without vector output, `paths` is null.

By default, edits run on the calling thread (`workers: 1`). For CPU-heavy batches choose up to eight workers. The batch distributes edits that pass validation in round-robin order, skipping invalid slots. It starts at most one worker per valid edit. If fewer than two edits pass validation, the batch stays on the calling thread.

Supply `observe(sample)` to return your own value instead. It runs in order on the caller and may return a promise. When workers run, the observer receives structured clones of full samples, so use small batches and plain data, or keep one worker for functions and custom prototypes.

Each standalone sample and batch checks the bytes of the external files opened with the piece. A changed file fails the call before workers start. Reopen the piece after editing. These checks cannot prevent concurrent changes or detect every change in how module names resolve.
