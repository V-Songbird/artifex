# A·R·T

The workshop where a coding agent makes pictures, animations and films: asked for in a sentence, delivered as a finished file, changed one thing at a time. [What A·R·T is](docs/knowledge/artifex.md) holds its purpose, its four promises, its limits and the rule for adding anything.

In code it is a library, a command line and an agent skill around one idea, the *piece*: a seeded `.cjs` file that renders to a page, PNG, SVG and an MP4 film with sound. CommonJS on Node 22 or later, pinned in [`.nvmrc`](.nvmrc). Nothing to install or build: no dependencies, no compile step. Run every command from the repository root.

## Start here

- Before proposing, adding or removing a feature: [What may be added](docs/knowledge/artifex.md#what-may-be-added).
- Before changing a piece field, validation or rendering behaviour: [the piece API](docs/apis/piece-api.md), then [the runtime skill](skills/artifex/SKILL.md); `FIELDS` in [`core/piece.js`](core/piece.js) is the contract both describe.
- Before running a command not listed below, or a flag you have not used: [the full command reference](docs/knowledge/development.md#commands) and [command-line tools](docs/knowledge/command-line-tools.md).
- Before choosing which tests prove a change, or claiming a browser, export or visual result: [verifying changes](docs/knowledge/verification.md#focused-checks-by-area).
- Before changing `kit.js`, `paint.js`, `render.js` or style packs: [the style catalog](skills/artifex/styles/catalog.md) and [style packs](docs/apis/style-packs.md).

## Rules that outrank everything

- Every change improves one of the four promises (you ask, you correct it, you come back, you doubt it) or keeps one working. What improves none is not added.
- `main` is the only line of development. Work lands on it whole, with its tests and docs, or is dropped with its reason; no branch, draft or worktree is kept as a place for ideas.
- Pure-tool neutrality: shared helpers, `tools/` and `skills/artifex/` assume nothing about subject matter AND prescribe no art direction, composition, palette, lighting, anatomy, story structure or authoring ceremony ([subject neutrality](docs/knowledge/subject-neutrality.md)). Tools and scaffolds validate mathematical, contract and accessibility invariants only, never throwing on an aesthetic choice unless the piece asks with `LINT`; `skills/artifex/` documents engine APIs and CLI flags only (under 54,000 bytes of Markdown in `SKILL.md` and `reference/` together, enforced in `tests/skill-limits.test.js`).
- External piece pages bundle only reached modules (`reach()`), never all `core/` or `examples/`, so delivered output stays lean against standalone HTML.
- When the public contract changes, `FIELDS`, [the piece API](docs/apis/piece-api.md) and [the runtime skill](skills/artifex/SKILL.md) with its references change together.
- **The product is A·R·T and its command is `art`; `artifex` stays where saved work depends on it.** Never rename `artifex/core`, `artifex/styles` and `artifex-engine` imports, the marks inside saved files, `~/.artifex`, `ARTIFEX_` settings or the `artifex` command: [which names stay](docs/knowledge/development.md#plugin-metadata).
- Public files never link to or depend on private working records; `tests/skill-links.test.js` lists those folders and refuses such a link.
- The open library ships no named style and no showcase site: `builtin.json` stays empty (`tests/styles.test.js` checks it). Styles come as style packs.

## Commands

| Command | What it does | Cost |
| --- | --- | --- |
| `npm run lint` | Unread declarations and contract keys. | Seconds. |
| `npm run test:changed` | Only the tests a change against `main` reaches; `-- --list` prints the selection. | Up to minutes; waits for any other test run on the machine. |
| `npm run test:all` | Every test file. Run with lint before merging. | Several minutes; run in the background with output written to a file. |
| `node --test tests/<file>.test.js` | One test file. | Seconds. |
| `npm run check` | Lint plus `npm run test:all`, as CI runs it. | Several minutes. |
| `npm run page` | Builds `out/index.html`, the self-contained page (`-- --player` builds a standalone player without studio controls or exports). | Seconds. |
| `npm run browser` | Checks the built page and its film export in installed Edge. Run `npm run page` first. | Minutes; needs Microsoft Edge. |
| `npm run seeds -- <piece> 9 0.5` | Contact sheets, parameter sweeps, time strips (`--frames`, `--at`, `--shots`), and `--inspect` PNG + JSON; `--png` and `--json` draw in Edge. | Seconds to minutes. |
| `npm run film -- <piece>` / `npm run still -- <piece>` | Saves an MP4 film or one frame (PNG or Node-only `--out file.svg`); `--check` strips and replays in one Edge launch. | Seconds to minutes. |
| `npm run flashes -- <piece>` / `npm run replay -- <file>` / `npm run stitch -- <a.mp4> <b.mp4> -o <out.mp4>` | Counts WCAG 2.3.1 flashes, replays saved outputs against manifests, or joins scene MP4s. | Seconds to minutes. |
| `npm run edition` / `npm run view` | Saves, revises, forks, checks, or restores editable local edition folders; inspects and diffs HTML, SVG, PNG, or PCM WAV (`art edition` / `art view`). | Seconds. |
| `npm run sound -- <recording.wav>` | Writes new takes of a recording as WAV files: `--way changed\|imitated\|both`, `--takes`, `--pitch`, `--length`, `--echo`, `--reverb`. | Seconds. |
| `npm run image` / `npm run measure` / `npm run styles` | Builds `.image.js` modules, extracts reference image colours/regions as JSON, or manages installed style packs. | Seconds. |
| `npm run doctor` / `npm run api` / `npm run edge -- start\|status\|stop` | Checks machine export readiness, reads the signatures of `core/` and of the shared modules in `styles/` from source, or manages a warm Edge instance (`art --help --json` lists every command's usage). | Seconds. |
| `npm run negative` | Mutation suite: proves each check rejects its mutation. | Hours; CI runs it when started by hand. |

## Where things live

| Path | Holds |
| --- | --- |
| `core/` | The library: contract and validation (`piece.js`), drawing and sound rendering, film export, geometry, fields, time, simulation, sound. |
| `examples/` | Registered example pieces, listed in `examples/index.js`; the tools find them by that name. |
| `tools/` | Every `npm run` and `art` command: `cli.js`, page build, Edge checks, `work.js`, `run.js`, `edition.js`, `view.js`, seeds, film, still, replay, stitch, styles. `tools/fixtures/` holds the three pieces `npm run browser` draws (`flash-film.cjs`, `image-piece.cjs`, `play-piece.cjs`), plus four test-only `*-probe.cjs` fixtures excluded from npm packs, since installs leave out `tests/`. |
| `tests/` | Node tests (`*.test.js`), fixtures in `tests/fixtures/`, mutations in `tests/negative.js`. |
| `skills/artifex/` | The runtime skill (`SKILL.md`), its `reference/` docs, the film scaffold. |
| `skills/artifex/styles/` | The style catalog, the shared helpers `kit.js`, the painting sheet `paint.js` and the 3D path tracer `render.js` (its graphics card half is `render-gpu.js`) with their guides, and an empty `builtin.json`. |
| `skills/style-pack/` | The skill for packing a style's guide, mark functions and their proof as an installable style pack. |
| `docs/apis/`, `docs/knowledge/` | Public contracts and guides. [Contributing](docs/CONTRIBUTING.md) and [security](docs/SECURITY.md) sit in `docs/`. |
| `out/` | Generated pages, artwork, sheets, films and reports. Ignored by Git. |
| `assets/` | The plugin's icon: its piece `icon.cjs` and the `icon.png` and `icon.svg` drawn from it; and the README's before-and-after picture. |
| `plugin.json`, `.claude-plugin/`, `.agents/plugins/` | Plugin manifests and marketplace catalogs; `tests/plugin-manifests.test.js` keeps them consistent ([plugin metadata](docs/knowledge/development.md#plugin-metadata)). |

## Conventions

- Refusal messages follow one pattern, and `tests/cli.test.js` checks them: see [messages and terms](docs/CONTRIBUTING.md#messages-and-terms).
- Generated output goes under `out/`; an external piece's sheets go beside it.
- To run an external piece from a Node script, load it with `loadExternal` from `tools/piece-input.js`; a plain `require` cannot resolve its `artifex/core/...` imports.

## Pitfalls

- **Other agents may be working in this checkout.** Stage and commit by path (`git commit -- <paths>`), leave a file someone else has modified, and never run `git stash`, `git checkout .`, `git reset --hard` or `git clean`.
- **Only one test run at a time per machine.** `test:changed` and `test:all` take a lock in the system temp directory, so a second run waits instead of failing.
- **A test must fail cheaply.** Compare thousands of values with `same` from `tests/same.js`, which names the first difference, never with `deepEqual` or `equal`, not even to check that a buffer is gone: a failed one takes memory that grows with the square of their number, enough to stop the machine, and over 1 MiB of output makes a mutation report as infrastructure (`ENOBUFS`).
- **Editing a line that `tests/negative.js` patches makes that mutation stale.** Run `node --test tests/mutation-patches.test.js`; it names each stale patch in under a second.
- **`--style <name>` draws nothing.** Every style pack is a guide and mark functions with no picture; each tool refuses `--style` with the style's guide and module paths.
- **A `node --test` run that stops names only the file.** To find a hanging test, run each title alone with `--test-name-pattern` under a timeout.
