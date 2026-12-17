---
type: api_spec
summary: "Open a trusted piece or pinned edition in Node, compare settings, combine edits and check a new edition before saving it."
related_files:
  - tools/work.js
  - tests/work.test.js
---

# Work on a piece in Node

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
- `work(directory, id)` checks the receipt and inventory before executing saved code. A matching hash establishes identity only. Use trusted editions from the same Artifex version. Interactive pieces and recordings are unsupported.
- `w.info` gives the name, source digest, controls, current params, seed, one-based frame, frame count, size and, for editions, receipt id and format.
- `w.sample(edit)` returns the solved state, effective seed, params, frame and normalized time `t`. For vector pieces inspect `svg` and ordered `paths`. An edit can set `seed`, `frame` and partial `params`. Omit it for the current settings. Each request starts from the open work. Loose pieces start at frame 1.
- `await w.batch(edits, { workers, observe })` returns one `{ ok: true, value }` or `{ ok: false, error }` per edit, in input order. Omit options for a comparison with the open work, including changed state keys and path counts. Choose 1 to 8 workers. Parallel trials reload the trusted source. Use `observe(sample)` to return just what you need.

## Combine and undo

From a pinned edition, `w.merge(otherDirectory, otherId)` checks another edition of the same program and returns an edit. Changes since the last common receipt carry over where your values still match that ancestor. Equal choices agree. Different changes to the same field raise a conflict. The saved parent remains the open edition.

`w.undo(id)` reverses the settings change made by that receipt in the open history, including the current receipt. It needs a preceding edition. To reverse only selected fields, pass names such as `w.undo(id, ['params.width', 'seed'])`. Use `frame` for the playhead. A conflicting later value stops the operation. Both methods return ordinary edits for `sample` or `save`. Neither modifies source or history.

For a program change, use `const revised = w.fork('./replacement.cjs')` from a pinned edition. Review the replacement first and keep it outside the edition. Keep the timeline and existing controls compatible. Check the result again, since the same numbers may draw differently.

## Save and check

`await w.save(newDirectory, edit, checks, format)` saves a new edition. Pass `{}` for unchanged settings. A new piece defaults to SVG when available and PNG otherwise. Choose `'svg'`, `'png'` or `'mp4'` as supported. A revision keeps the edition format. Films cover the entire timeline. Leave the frame at 1. PNG and MP4 need a [supported browser](../knowledge/command-line-tools.md).

Supply one or more named functions in `checks`. Each receives `(sample, stage)` before publication and must return or resolve to exactly `true`. A throw, rejection or any other return stops the save. Checks receive separate copies, so use state that supports structured cloning. The temporary `stage.directory` contains `art.svg`, `art.png` or `art.mp4`. Inspect those bytes for checks on the delivered file. The sample describes one solved frame. It cannot establish final pixels, audio or every frame of a film.

The result includes `directory`, `id`, `recipe`, replay `scope` and the names of passed `checks`. Replay measures reproducibility. The checks cover only the properties you tested. Keep the functions separately to run them again. Reopen the new folder with its id to continue from there.
