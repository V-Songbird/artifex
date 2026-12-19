---
type: api_spec
summary: "Open a trusted piece or pinned edition in Node, compare settings, combine edits and check a new edition before saving it."
related_files:
  - tools/work.js
  - tools/lib/compare.js
  - tests/compare.test.js
  - tools/lib/native-write.js
  - tests/native-write.test.js
  - tests/work.test.js
---

# Work on a piece in Node

For existing files, use [view(file, options, action)](../../README.md#view-an-existing-file). It takes trusted local HTML, SVG, PNG and mono or stereo PCM16 or PCM24 WAV directly. For example, `await require('artifex-engine').view('loop.wav', { ranges: [[0, 0.1]] })` measures the first tenth of a second of a recording at least that long.

WAV input and reference files may use classic PCM or a 40-byte `WAVE_FORMAT_EXTENSIBLE` format chunk with a 22-byte extension and the PCM subtype. All 16 or 24 bits per sample must be valid. Extensible files require a front center mask (`0x4`) for mono or front left and right (`0x3`) for stereo. You can compare the two header formats directly when frame count, channels, sample rate and bit depth match.

Image bounds are inclusive absolute pixel coordinates `[left, top, right, bottom]` or null. Each entry of `inks` gives `{ colour, pixels }` for one of up to eight most frequent opaque RGB colours. Image `difference` gives `{ pixels, max, bounds }` across RGBA, including hidden RGB. WAV ranges include the start and exclude the end. Each range's `difference` gives `{ samples, max, first }` across channels, with the first changed zero-based `[frame, channel]` or null.

The browser reads the initial viewport after load, fonts and repaint. Animation may keep running. The initial `controls` list gives up to 100 candidate elements with labels and viewport rectangles. Call `await controls()` in the Node callback for a fresh list after interaction. Each `cssContrast` gives the ratio for opaque CSS text on a solid background when available, otherwise `null`. This describes computed colors. It cannot account for every overlay or measure the final rendered pixels. HTML scripts and functions passed to `run` execute in the document.

Before opening the browser, `view` checks the reference PNG and regions against known dimensions. SVG intrinsic dimensions become available in the browser. Omit `out` and use `await snap()` for captures without output files. Each capture has a `sha256` and only named captures have a `path`. The initial file record is `report.out` when requested. Named and unnamed browser frames stay in memory with the report. Each call to `report.png()` or `report.captures[i].png()` copies the checked bytes into a new Buffer. JSON excludes these methods and bytes.

If staging, linking or cleanup fails after measurement and input checks, `error.frames` holds the opening image followed by every `snap()` in order, including unnamed frames. The array and its records are frozen. Each record has only `sha256` and `png()`, which returns a fresh Buffer of the original PNG. JSON omits `error.frames`. Incomplete measurements and changed inputs leave it unavailable.

Paths resolve from the calling directory. Before saving any PNG, the browser workflow checks the original and reference hashes again and checks all destination names. It stages all named images before exposing each complete file with an exclusive hard link. Use a local volume with hard-link support. If a later name is claimed concurrently, earlier complete files may remain.

## Compare HTML drafts

Use [`await compare(sources, options = {}, action)`](../../README.md#compare-html-drafts) in Node with a local browser. Give an ordered array of 1 to 12 nonblank trusted HTML strings with no gaps or unpaired surrogates. The limit is 64 MiB of UTF-8 in total. Every string is document content, even a string like `draft.html`. Buffers are refused. Scripts execute and may make network requests. Use only code you trust.

For trusted HTML, `view` and `compare` accept `pointer: 'mouse'` (the default) or `pointer: 'touch'`. Touch emulation sets `navigator.maxTouchPoints` to 1 before scripts run and keeps the chosen viewport. Each `await input(target, ...points)` starts one contact at the target, moves it once per additional point, releases it and waits for repaint. The browser and page determine whether a click or drag follows. [Replay one action in both modes](../../README.md#compare-html-drafts) to check for differences. This does not cover physical devices or multi-touch.

The browser opens up to two drafts concurrently, each with its own tab, history and storage. The viewport defaults to `width: 1024` and `height: 768` in positive integer pixels. Set `raster` to `software` (default) or `gpu`. The browser session shares one `timeoutMs` budget across all drafts, an integer from 100 to 300000 (default 60000). Browser cleanup and image comparison can add time. Keep callback state local to each invocation. A timeout cannot undo your callback's side effects.

For the drawing alone, pass a CSS selector such as `canvas: '#art'` that matches exactly one canvas. This reads its PNG at intrinsic resolution, even when hidden. Omit the selector to inspect the visible viewport, including layout and overlays. Browser compositing can change individual screenshot pixels even when the canvas is identical. When reopening a draft, match the capture method, viewport, raster settings and input sequence.

The optional `action({ run, input, key, controls, snap }, index)` receives the [browser controls](../../README.md#view-an-existing-file) and the zero-based draft index. Await each call. Step 0 is the initial image. Each `await snap()` adds a step in memory and takes no path. Use the same number of steps across drafts and matching dimensions at corresponding steps. Limits are 64 images per draft including step 0, 24 million pixels per image and 256 MiB of PNG data in total.

The returned array follows input order. Each row has the original `html` (omitted from JSON), its UTF-8 `sha256`, initial `controls`, callback `result` and ordered `frames`. Each frame gives `width`, `height`, PNG `sha256`, `pixelSha256` of the RGBA bytes, and `difference` against draft 0 at the same step. It reports changed pixel count, the largest absolute channel change and inclusive bounds. Call `png()` or `rgba()` for fresh copies.

- `rows.steps` lists step indices that together distinguish every pair with different captured pixels. Removing any listed step would lose a distinction. Another set could be shorter.
- `rows.ties` groups indices of two or more drafts with identical pixels at every captured step. Later interactions can still reveal differences. Controls and callback results do not affect ties.

JSON serialization of an array omits these extra properties. Save `{ rows, steps: rows.steps, ties: rows.ties }` to include them. The choice of draft stays with you.

## Edit pixels and samples

The [Node examples](../../README.md#make-a-png-or-wav-in-node) create a picture and a recording, then edit fresh copies of their pixels and samples.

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

## Work from source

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
