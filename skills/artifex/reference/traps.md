# Traps

Read with [the core skill](../SKILL.md). Each item breaks determinism, fidelity or verification without throwing:

- **Blends reading their own destination.** An accumulator kept across frames or re-rolls makes output depend on view history, not `(seed, t)`.
- **Cached layers reading the playhead.** `layer()` (`core/layer.js`) freezes after its capture frame: marks in it that read the playhead stop moving.
- **A filter on every mark.** Under `g.filter` each fill takes a canvas-sized layer: 500 blurred marks took over 12 GB of graphics memory. Draw them on one canvas and filter it.
- **Stepping simulations inside `draw`.** It breaks scrubbing and worker export. Solve once in `build` via `simulate` (`at(clock.frame, i)`, `pose(clock.frame, k)`, `contacts`) or `fluid` (`density(clock.frame)`, `sample(frame, x, y)`) from `core/sim.js`, so `draw` only looks up `clock.frame`.
- **Writing linear light to 8-bit sRGB.** Encode with `toSRGB` (`core/colour.js`) before `Math.round(v * 255)` or hex formatting.
- **Always-binding displacement clamps.** A ceiling that clamps every step drives the motion, not the force model; log clamp hits across frames and seeds.
- **Output-length RNG addresses.** `R('item', 'jit', kept.length)` shifts later draws when an earlier candidate is culled; index `R` by candidate, before filtering.
- **Vacuous zero-difference checks.** `diff === 0` alone passes on a blank canvas; require a floor of drawn pixels too.
- **Timing deferred Canvas2D submission.** Force it (e.g. 1×1 `getImageData` on a scratch canvas) before stopping a frame timer.
- **Dead or cyclic endpoint parameters.** Verify every `params` knob moves output across `min`, `value` and `max` (`seeds --param <key> --json` checks `sensitivity.state`).
- **Browser launch.** An agent sandbox (such as Windows `workspace-write`) can block Edge at launch: re-run outside it. Root Chromium in containers needs `ARTIFEX_BROWSER_ARGS=--no-sandbox` (Artifex never adds it). No-browser refusals list every path checked.
