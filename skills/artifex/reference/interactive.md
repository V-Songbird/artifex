# Interactive pieces

Read with [the core skill](../SKILL.md) and [interactive pieces in the piece API](../../../docs/apis/piece-api.md#interactive-pieces) when declaring `play` instead of `time`.

## State, ticks and sound cues

- **Pure `play.step(state, inputs, tick, R)`.** Mutate state only in `play.step`, one tick at a time (`tick / hz` s, default `hz: 60`), from `inputs` and `R(entity, prop, index)`. Store prior values/event ticks in `state` so `draw` stays pure at sub-tick instants.
- **Pose-synced hits and reactions.** Derive hit areas (`play.step`/`play.targets`) and focus marks from the same pure pose function `(state, t)` that `draw` paints; check via `seeds --frames` (`--session`) or `targetsAt`. Helpers: `ease`, `spring`, `recoil` (`core/time.js`); `preparePath`, `pathFrames`, `bandEdges`, `outline` (`core/path.js`); `chainOutline` (`core/armature.js`); `partFrames`, `framePoint`, `invFramePoint` (`core/layer.js`).
- **Sound cues.** Push `{ tick, name, wet?, pan?, <kind>: spec }` onto `state.cues.sounds` in `play.step` (`<kind>` in `CUE_KINDS`, `wet` in `[0, 1]`, `pan` in `[-1, 1]`; unknown keys throw `PieceError`). Live play uses a `-6 dB` bus and `-2 dBFS` soft limiter capped at `MAX_LIVE_CUES` (24); session MP4 export renders all cues offline (`renderCues`) via `core/sound.js`/`core/instruments.js` ([sound](sound.md)).

## Accessibility and reduced motion

- **Keyboard parity and focus.** Every pointer action needs a keyboard path (arrows + Enter/Space) and a visible focus indicator during keyboard navigation.
- **Screen-reader live state.** `play.describe(state)` returns one concise sentence announced on change (actions, state change, key positions, keyboard cursor).
- **Declared targets (`play.targets(state, t)`) and `play.panel(state, target)`.** Optional `play.targets` declares up to 256 design-unit regions (`name` 1–64 unique, `label` 1–120, `{ x, y, w, h }`, `{ cx, cy, r }`, or `{ points }` with `targetBounds`): pointer inputs gain `target: name | null` (painter's order), `clock.focus` receives focused target or `null`, `smallTargets` reports `< 24` px targets, and omitting `--session` on `seeds`, `still --at > 0`, `film`, and `flashes` runs `autoSession` (`partFrames`/`framePoint`/`invFramePoint` map animated parts). Optional `play.panel(state, target)` (requires `play.targets`, `panelAt`; 0 bytes when unused) renders a target-tethered `popover="manual"` (`role="dialog"`, Escape closes/restores focus) from `{ title, body?, rows?, actions? }` (`null` closes), queueing `{ kind: 'action', target, action }` (`[tick, 'action', target, action]` in `session.log`).
- **Reduced motion and 2.5D parallax.** `play.step` gets no `reducedMotion`; read `clock.reducedMotion` in `draw` to stop idle motion while keeping direct input responses (saved sessions record it). `pointerParallax(pointer, size, { maxOffset, maxShift, reducedMotion: clock.reducedMotion, deadzone, curve })` (`core/play.js`) returns clamped 2.5D offsets (`{ x, y, normX, normY, at(depth) }`, `0` under `reducedMotion`).

## Flashing and frame budget

- **Session flash counting.** Live play does not count WCAG 2.3.1 flashes (`<= 3`/s); only a session film counts them ([the export's flash count](../../../docs/apis/piece-api.md#the-exports-flash-count)).
- **Photosensitivity warning.** Live play or flashing exports can induce seizures; check `flashes` in `<film>.mp4.json` across rapid reversals, stops and repeated inputs. Mitigate by bounding per-tick displacement in `play.step`, filtering high-frequency textures, or limiting overlapping reaction areas.
- **Frame budget.** Keep `draw` under ~10 ms using `layer` and `sprite` (`core/layer.js`). `layer()` caches per `(canvas, state)` identity, so read only immutable build-time state inside it; draw mutable step state outside or key `sprite` by value.
- **Runtime particles.** Compile `particles(R, SPEC)` once per `draw` and pass a safe-integer or non-empty-string event key to `at(age, key)` / `ribbons(age, key)`.

## Delivery and session verification

Build the standalone player with `node "<library root>/tools/build-page.js" --player "./my-piece.cjs"` (live player with `cursor: pointer` and a `Studio` button for seed, parameters, **save session**, and live PNG/SVG/MP4/WebM exports without resetting; SVG requires `'vector'`). Exports pause stepping, resume at the same tick, and download both the `-t<ticks>` file and `<name>-<seed>-t<ticks>.session.json` for `replay`. Parameter moves re-solve and replay to the current tick (falling back to tick 0 on error or when that takes over 500 ms); seed, piece, or **restart** starts fresh. Declared `finish` (`shutter` included) applies only to session films and exported stills, never live play:

```shell
node "<library root>/tools/film-cli.js" "./my-piece.cjs" --session "./run.session.json" --fps 60
```

`still-cli.js` (`--at`), `contact-sheet.js` and `flash-cli.js` take `--session`; `replay.js "./my-piece-run.mp4" --piece "./my-piece.cjs"` checks the film. Without a saved session, `--events <rows>` (JSON file or inline `[tick, kind, ...values]` rows) and `--ticks N` script one headless in Node for any `play` piece; still and film save `<stem>-auto.session.json` beside the output for `replay.js`.
