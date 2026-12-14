# Traps

Read with [the core skill](../SKILL.md). Each item silently breaks determinism, fidelity or verification without throwing:

- **Blends reading their own destination.** Mutating an accumulator across frames or re-rolls makes output depend on view history rather than `(seed, t)`.
- **Cached layers reading the playhead.** `layer()` (`core/layer.js`) freezes after its capture frame; playhead-dependent marks inside it stop animating silently.
- **Stepping simulations inside `draw`.** Advancing physics/fluids in `draw` breaks scrubbing and worker export. Solve trajectories once in `build` via `simulate` (`at(clock.frame, i)`, `pose(clock.frame, k)`, `contacts`) or `fluid` (`density(clock.frame)`, `sample(frame, x, y)`) from `core/sim.js`, keeping `draw` a pure lookup on `clock.frame`.
- **Writing linear light to 8-bit sRGB.** Encode linear values via `toSRGB` (`core/colour.js`) before `Math.round(v * 255)` or hex formatting.
- **Always-binding displacement clamps.** When a ceiling clamps every step, the ceiling rather than the force model drives motion; log clamp-hit rates across frames and seeds.
- **Output-length RNG addresses.** Addressing `R('item', 'jit', kept.length)` shifts later draws when an earlier candidate is culled; index `R` by stable candidate IDs before filtering.
- **Vacuous zero-difference checks.** Requiring only `diff === 0` passes on a blank canvas; pair equality bounds with a non-zero mark/pixel floor.
- **Timing deferred Canvas2D submission.** Force rasterisation (e.g. 1×1 `getImageData` on a scratch canvas) before stopping a frame timer.
- **Dead or cyclic endpoint parameters.** Verify every `params` knob moves output across `min`, `value` and `max` (`seeds --param <key> --json` checks `sensitivity.state`).
- **Browser launch.** An agent sandbox (such as Windows `workspace-write`) can block Edge at launch: re-run outside it. Root Chromium in containers needs `ARTIFEX_BROWSER_ARGS=--no-sandbox` (Artifex never adds it). No-browser refusals list every path checked.
