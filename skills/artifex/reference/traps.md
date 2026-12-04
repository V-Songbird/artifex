---
type: knowledge
summary: "Silent determinism, numerical, caching, timing and sandbox traps in Artifex pieces: self-reading blends, playhead reads in cached layers, stateful draw simulations, sRGB vs linear light, clamp saturation, unstable RNG addresses, vacuous tests, deferred canvas timing, dead params, and Edge sandboxes."
related_files: ["skills/artifex/SKILL.md", "core/sim.js", "core/layer.js", "core/rand.js"]
---

# Traps

Read with [the core skill](../SKILL.md). Each item below silently breaks determinism, fidelity or verification without throwing an error:

- **Blends reading their own destination.** Mutating an accumulator read across frames or re-rolls makes output depend on view history rather than `(seed, t)`.
- **Cached layers reading the playhead.** `layer()` (`core/layer.js`) freezes after its capture frame; any playhead-dependent mark inside it stops animating silently.
- **Stepping simulations inside `draw`.** Advancing physics or fluids in `draw` breaks scrubbing and worker-pool frame export. Solve full trajectories once in `build` via `simulate` (`at(clock.frame, i)`, `pose(clock.frame, k)`, `contacts`) or `fluid` (`density(clock.frame)`, `sample(frame, x, y)`) from `core/sim.js`, and keep `draw` a pure lookup on `clock.frame`.
- **Writing linear light directly to 8-bit sRGB channels.** Encode linear values with `toSRGB` (`core/colour.js`) before `Math.round(v * 255)` or hex formatting.
- **Always-binding displacement clamps.** When a ceiling clamps every step of a simulation, the ceiling rather than the force model dictates motion; log clamp-hit rates across frames and seeds.
- **Output-length RNG addresses.** Addressing `R('item', 'jit', kept.length)` shifts every later draw when an earlier candidate is culled; index `R` by stable candidate IDs before filtering.
- **Vacuous zero-difference checks.** An assertion requiring only `diff === 0` passes on a blank canvas; pair equality bounds with a non-zero mark/pixel floor.
- **Timing deferred Canvas2D submission.** Force rasterisation (e.g. a 1×1 `getImageData` on a scratch canvas) before stopping a frame timer.
- **Dead or cyclic endpoint parameters.** Verify every declared `params` knob moves output across `min`, `value` and `max` (`seeds --param <key> --json` checks `sensitivity.state`).
- **Host sandboxes blocking headless Edge.** Restricted agent sandboxes (such as Windows `workspace-write`) can terminate Edge at launch during `film`, `still`, `browser`, `flashes` or `seeds --png`; re-run the reported command outside the sandbox when the host permits.
