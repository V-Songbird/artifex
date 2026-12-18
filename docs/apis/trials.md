---
type: api_spec
summary: "Inspect a trusted piece and compare changes to its solved state and SVG paths in memory."
related_files: [tools/trials.js, tests/trials.test.js]
---

# Trying settings in memory

Use an absolute path to a trusted [piece](piece-api.md). Opening it executes JavaScript with your Node process's permissions. Keep the source and its dependencies fixed during a batch. Interactive pieces and session recordings are unsupported.

```js
const { trials } = require('./tools/trials.js');

async function compareFrames(absolutePath) {
  const work = trials(absolutePath);
  const first = work.sample({ frame: 1 });
  const changes = await work.batch([{ frame: 1 }, { frame: work.info.frames }]);
  return { name: work.info.name, firstTime: first.t, changes };
}
```

## Read the available settings

`trials(source, base = {})` reads optional `seed`, `params` and normalized `t` from a recipe. You can also set a one-based `base.frame`. If you supply both `frame` and `t`, they must select the same frame. It does not verify recipe identity. Defaults come from the piece, with `t = 1` for the completed frame. On a loop this wraps to the start.

Read `info` without running build stages or drawing. It gives the name, source digest (`sourceDigest`), size, time, outputs, current seed and numeric params, control specifications (`controls`), current frame and playhead (`frame`, `t`), frame count (`frames`), dependencies (relative files and library modules), interventions and observation scope. In `build`, each stage has a name and declared `reads`. A null list means undeclared, so any parameter may matter. An empty list declares no direct parameter reads.

## Sample a frame

`sample(edit = {})` returns the resolved seed, params, frame, t and solved state. Each edit starts from the same base and accepts just these keys.

- `seed` is an integer from 0 through 4294967295.
- `params` supplies any subset of declared controls as finite numbers within their inclusive bounds.
- `frame` is an integer from 1 through `info.frames`. A still has only frame 1. A loop omits the repeated endpoint.

Seed and parameter values of `-0` become `0` before solving, as in a saved JSON recipe.

For vector output, `svg` contains the drawing with its recipe and `paths` holds the painted SVG path tags in order, including repetitions. Clip definitions are excluded. For raster-only pieces both fields are null. See `scope` for coverage. Pixels and audio remain unobserved. Equal path lists can still differ in clipping, and a change to state alone cannot prove a visible difference.

## Compare edits

`await batch(edits, { workers, observe })` accepts an optional options object. Results follow input order. Each item is `{ ok: true, value }` or `{ ok: false, error }` with a message for a failed edit, build, drawing or observation.

Use `{}` to sample the base. An array hole or `undefined` produces a failed item. The batch reads all settings before calling any observer. If a worker exits unexpectedly, the batch stops the other workers and rejects.

By default each value reports settings, scope, changed top-level enumerable state keys (`stateChanged`) and a path comparison against the base. For vectors, `paths.count` is the new count and `orderedChanged` detects any difference in the sequence. The `added` and `removed` counts ignore order and count each copy separately. Without vector output, `paths` is null.

By default, edits run on the calling thread (`workers: 1`). For CPU-heavy batches choose up to eight workers. The batch distributes edits that pass validation in round-robin order, skipping invalid slots. It starts at most one worker per valid edit. If fewer than two edits pass validation, the batch stays on the calling thread.

Supply `observe(sample)` to return your own value instead. It runs in order on the caller and may return a promise. When workers run, the observer receives structured clones of full samples, so use small batches and plain data, or keep one worker for functions and custom prototypes.

Each standalone sample and batch checks the bytes of the external files opened with the piece. A changed file fails the call before workers start. Reopen the piece after editing. These checks cannot prevent concurrent changes or detect every change in how module names resolve.
