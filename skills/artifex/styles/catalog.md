---
type: knowledge
summary: "Says what a named style is in Artifex, a guide of its marks and creative direction plus a module of functions that draw those marks, where installed styles are listed, and what the shared modules kit.js, paint.js and render.js do; read when someone asks which styles exist or names one."
related_files: ["skills/artifex/styles/builtin.json", "skills/artifex/styles/kit.js", "skills/artifex/styles/paint.md", "skills/artifex/styles/render.md", "skills/artifex/SKILL.md", "tools/styles.js"]
---

# Style catalog

## Contents

- [Use a style](#use-a-style)
- [Shared helpers](#shared-helpers)
- [Painting and 3D](#painting-and-3d)
- [Variable-width marks](#variable-width-marks)
- [Installed style packs](#installed-style-packs)
- [Reference photos](#reference-photos)

Artifex can draw any subject in a named style. Each style is knowledge in two
files, never a picture to copy:

- **The guide** (`guide.md`): what makes the style read as itself, how each
  mark is made, creative direction (framing, lighting, colour, motion, timing,
  levers), palette and pitfalls.
- **The marks** (`marks.cjs`): pure functions that draw the style's marks on any
  path, outline or area a piece supplies. The module draws nothing by itself and
  holds no subject, scene or layout.

The open library ships no built-in styles (`builtin.json` is empty). Styles come
as [style packs](#installed-style-packs); `node "<library root>/tools/styles.js"`
lists installed packs.

## Use a style

1. Decide the piece's own idea first; see [Named styles](../SKILL.md#named-styles).
2. Read the style's guide in full (signature, marks, creative direction, pitfalls).
3. Direct framing, scale, value, motion and timing for your subject.
4. Require the pack's module as `artifex/styles/<name>.js` and pass your own geometry.
5. Check marks in 100% crops (`--loupe`) against the guide's signature.

## Shared helpers

Shared helpers live in [`kit.js`](kit.js), importable by any piece or style pack
as `artifex/styles/kit.js`. Run `artifex api kit` (or
`node "<library root>/tools/api.js" kit <export>`) for exact signatures, defaults
and option keys directly from source.

- **Canvas effects:** `shadow(g, colour, blur, dx, dy)` scales blur and offset by
  the current transform (Canvas2D does not). `soft(g, x, y, w, h, scale, draw)`
  paints a lost edge or haze into a small offscreen buffer and draws it back
  smoothed (draws sharp on `VectorSurface`). `grain(g, R, name, w, h, n, light, dark)`
  scatters addressed light/dark specks (put opacity in colours or `globalAlpha`).
- **Geometry and lettering helpers:** `place`, `path`, `sub` (add closed subpaths
  for unions/even-odd clips without resetting the current path), `wobble`,
  `ellipse`, `star` and `caption`.
- **Organic and dry marks:** `handStroke(pts, R, name, opts)` returns
  `{ points, press }` with exact shared endpoints, spatially correlated drift,
  wrist-angle bow, small-form steadiness and stroke-direction pressure (split at
  sharp corners/joints; pass `points` and `press` to `outline` or `bristles`).
  `bristles(R, name, spine, opts)` returns dry-brush or charcoal hair polylines
  `{ side, w, runs }` that break into streaks past `dryFrom` over a `tooth(x, y)`
  field without drawing. `upTo(lines, share, label)` cuts polylines by cumulative
  length for a mark's `grow` option.
- **Progressive reveal and timing:** `stageTimes(stages, seconds, opts)` allocates
  drawing time across `{ cost, change }` stages within `floor`/`ceiling` bounds
  (see [Draw the drawing](../reference/films.md#draw-the-drawing)).
  `batchReveal(strokes, opt)` groups timed strokes into chunked `(style, alpha, cap, join, quantizedWidth)`
  buckets, caching finished buckets as `Path2D` on raster canvases and falling
  back to batched `beginPath`/`stroke()` on `VectorSurface` and proof surfaces.
  Use separate handles when strict cross-colour overlap order matters; store plain
  stroke arrays in solved state and construct `batchReveal` lazily in `draw` for
  `solve` cache and worker `exportFilm` compatibility.
- **Optional OKLab value tools:** `valueKey(colour, key)` maps a colour into
  `'high'`, `'mid'`, `'low'` or `'chiaroscuro'` preserving hue and alpha;
  `perceptualPalette(opt)` builds contrast-checked harmony swatches; `notan(samples, opt)`
  bins sampled colours into dark/mid/light shares and contrast span.

## Painting and 3D

Two more shared modules make pixels in memory, for any piece or style pack. They
are tools, not styles: every colour, shape and light comes from the caller.

| Module | What it gives | Guide |
| --- | --- | --- |
| `artifex/styles/paint.js` | A sheet painted with fills that break up on a tooth, bristle strokes, dabs, washes, hairs, hatching and light | [Painting in memory](paint.md) |
| `artifex/styles/render.js` | 3D scenes with lamps of a real size, bounced light, gloss, glass and a lens, traced on the processor or the graphics card | [Building in 3D](render.md) |

A scene of `render.js` can be the ground of a sheet of `paint.js`, with masks,
outlines and light to paint by.

## Variable-width marks

Fill a variable-width mark as one ribbon per run using `outline(pts, width)` from
`artifex/core/path.js` (see [variable-width strokes](../reference/geometry-fields.md#variable-width-strokes)).
Splitting a stroke wherever width changes leaves seams, darkens translucent
joints and mottles hairline widths.

## Installed style packs

Style packs live under `~/.artifex/styles/` (or `$ARTIFEX_HOME/styles`). Each pack
bundles a guide, a mark module and a deterministic proof; it holds no piece.
Run `node "<library root>/tools/styles.js"` to list installed packs, their trust
state, marks and file paths, or `artifex styles pack --help` to package your own
(see [style packs](../../../docs/apis/style-packs.md)). For an uninstalled style,
follow [Named styles](../SKILL.md#named-styles).

## Reference photos

A reference photo shows a real material a style imitates (such as paper or thread).
Outside [replica mode](../reference/replica.md), take only material qualities from
a photo, never its composition, subject or backdrop.

Compare a piece with a photo at the same pixel scale using `--reference` on a
`--loupe` strip (`@x,y` sets the crop centre; `--reference-scale k` scales photo
pixels; see [how to choose k](../../../docs/knowledge/command-line-tools.md#time-strips)):

```shell
node "<library root>/tools/contact-sheet.js" "./my-piece.cjs" --at 0 --loupe 300,420 --reference "./torn-paper.webp" --png
```
