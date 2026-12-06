---
type: knowledge
summary: "Notes on Artifex core helpers: noise derivatives, colour spaces, toneMap, angles, raster vs plotter lettering, stateless particles, still/replay/gamut, and layers/sprites."
related_files: ["skills/artifex/SKILL.md", "core/colour.js", "core/num.js", "core/stroke-font.js", "core/particles.js", "core/layer.js", "core/piece.js", "tools/still-cli.js", "tests/skill-exports.test.js"]
---

# Library notes

Read with [the core skill](../SKILL.md#what-the-library-gives-you).

## Noise

`noise2` is value noise (normal derivative vanishes on lattice lines); use `gradient2` whenever gradients drive `curl`, `streamlines` or hatch angles.

## Colour and tone

- **Mixing spaces (`core/colour.js`).** `mix` interpolates linear light (`mix('#000', '#fff', 0.5)` is `#bcbcbc`; complementaries cross grey). `mixOklch` interpolates OKLCh `[L, C, h]` (`h` in radians) along the short hue arc, clamping out-of-gamut chroma first. `mixPigment` multiplies subtractive reflectance; `mixSpectral` mixes Kubelka-Munk spectral curves (~2–4× cost; precompute ramps in `build`). `gradientStops(gradient, stops, space)` subdivides canvas/SVG stops in `'oklch'` or `'pigment'` space.
- **Chroma-only drain.** Mix in OKLCh toward equal-lightness grey (`L ** 3` linear) so lightness and hue hold:

```js
const { hex, mixOklch, oklch, rgb, toSRGB } = require('artifex/core/colour.js');
const greyOf = (c) => { const v = toSRGB(oklch(c)[0] ** 3); return hex([v, v, v, rgb(c)[3]]); };
const drain = (c, u) => mixOklch(c, greyOf(c), u);
```

- **`toneMap(values, opts)`.** Maps density arrays to linear `[0, 1]` via non-zero mean exposure + peak-whitened Extended Reinhard (`toSRGB` before perceptual ramps). Pass `exposure: mean / REF` from a reference seed's mean to preserve inter-seed brightness differences.

## Angles, lettering and particles

- **Angles and spread (`core/num.js`).** Use `turn(from, to)` for headings across `±π` (`turn(from, to, Math.PI)` for undirected lines); `centred(u, v)` averages two uniforms.
- **Raster text vs plotter strokes.** `outputs: ['raster']` (PNG stills, MP4 films) supports native Canvas2D `g.font`, `g.fillText` and `g.strokeText` (`eye.js` audits collisions, clipping and contrast); use `core/stroke-font.js` polylines for SVG (`outputs: ['raster', 'vector']`) or explicit plotter strokes. Every face (`mono`, `sans`, `serif`, `italic`, `bold`, `script`, `gothic`) covers `áéíóúüñÁÉÍÓÚÜÑ¿¡` and `+ % = ° — « » €` (`font.missing(str, { face })`); step lines by `size * font.metrics(face).leading + lineWidth`, pass `kern: true` at display sizes, and keep `lineWidth >= 0.05 * size` on `bold`/`gothic`.
- **`particles` vs `simulate`.** `particles(rng(s.seed), SPEC)` (`core/particles.js`) evaluates `at(seconds, key)` and `ribbons(seconds, key)` statelessly in `draw` (optional integer/string `key` seeds instances; keep `SPEC` at module scope, outside `state`; [particles and ribbons](../../../docs/apis/piece-api.md#particles-and-ribbons)). Use `simulate` (`core/sim.js`) in `build` for collisions and `contactCues`.

## Stills, checks and layers

```shell
npm --prefix "<library root>" run still -- "./my-piece.cjs" --scale 8
npm --prefix "<library root>" run still -- "./my-piece.cjs" --out "./my-piece.svg"
npm --prefix "<library root>" run replay -- "./my-piece.png" --piece "./my-piece.cjs"
```

- **Print scale, `--gamut` and replay.** Set `--scale` from `(inches * dpi) / size.w`. Soft-proof coated print gamut via `npm --prefix "<library root>" run seeds -- "./my-piece.cjs" --at 0 --gamut "./FOGRA39L.txt" --json` (`drain` pulls flagged colours in). Create test readback canvases with `{ willReadFrequently: true }`.
- **`layer` and `sprite` (`core/layer.js`).** `layer(g, s, 'ground', [0, 0, W, H], paintGround)` caches opaque, playhead-free backdrops on raster canvases while keeping vector paths on SVG ([static layers](../../../docs/apis/piece-api.md#static-layers)). `sprite(g, s, name, box, paint, { key, at })` bakes transformed cutouts within `BUDGET`, `MAX_SCALE` and `MAX_BAKE` ([sprites](../../../docs/apis/piece-api.md#sprites)).

## Core modules a piece does not require

The other core modules run the contract, the page and its exports, not a
piece: `piece.js` validates and solves, `surface-vector.js` serves
`renderVector`, `finish.js` draws a declared `finish`, `webgpu-preview.js`
serves the [WebGPU preview](webgpu.md), `film.js` and `export.js` save
films and stills, `flash.js` counts flashes in an exported film's frames for
the export's warning and for `npm --prefix "<library root>" run flashes`, and vendored third-party code sits behind five modules:
`robust-predicates.js` behind `geom.js`, `earcut.js`, `delaunator.js` and
`d3-delaunay.js` behind `mesh.js`, `kdbush.js`, `polylabel.js`, `tinyqueue.js`
and `poisson-disk.js` behind `spatial.js`, `clipper2.js` behind `clip.js`, and
`planck.js` behind `sim.js`.
