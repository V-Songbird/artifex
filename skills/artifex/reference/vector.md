---
type: knowledge
summary: "Technical reference for Artifex vector and plotter SVG output: declaring vector output, chaining connected segments, compiling tone maps with hatchField, and VectorSurface raster/compositing refusals."
related_files: ["skills/artifex/SKILL.md", "core/render.js", "core/surface-vector.js", "core/geom.js", "core/field.js"]
---

# Vector and plotter output

Read with [the core skill](../SKILL.md) when declaring `outputs: ['raster', 'vector']`. Render programmatically via `renderVector(piece)` (`core/render.js`) or from the CLI via `npm --prefix "<library root>" run still -- "./my-piece.cjs" --out "./my-piece.svg"`.

- **Join connected segments (`chain`).** Plotters lift the pen between subpaths; `chain(segs)` in `core/geom.js` merges exact shared numeric endpoints (`Map` keys treat `-0` and `0` as equal; avoid string-rounded coordinate keys).
- **Compile scalar tone to strokes (`hatchField`).** Pen plotters ignore CSS/SVG gradients and translucent alpha. `hatchField(region, toneField, angleField, { spacing, rect })` in `core/field.js` compiles scalar light (`0` dark to `1` bare paper) and local stroke orientation into solid-colour polylines ([fields and paths](../../../docs/apis/fields.md#hatching-a-tone)):

```js
const { camera, sdfSphere, marchSdf } = require('artifex/core/solid.js');
const { fill } = require('artifex/core/maps.js');
const { hatchField } = require('artifex/core/field.js');
const frame = [100, 100, 600, 600];
const view = camera({ eye: [4, -5, 3], target: [0, 0, 0], frame });
const m = marchSdf(sdfSphere(1), view, { w: 150, h: 150 });
const lamp = [0.48, -0.6, 0.64];
const light = fill(m.w, m.h, (x, y) => {
  const i = y * m.w + x;
  return m.hit[i] ? Math.max(0, m.normal[3 * i] * lamp[0] + m.normal[3 * i + 1] * lamp[1] + m.normal[3 * i + 2] * lamp[2]) : 1;
});
const sheet = [[100, 100], [700, 100], [700, 700], [100, 700]];
const lines = hatchField(sheet, light, 0.7, { spacing: 6, rect: frame });
if (!lines.length) throw new Error('expected hatch lines');
```

- **`VectorSurface` refusals.** Raster calls (`drawImage`, `putImageData`, `fillText`, `createPattern`, `clearRect`), non-`'source-over'` `globalCompositeOperation`, `filter !== 'none'`, and non-zero `shadowBlur`/`shadowOffsetX`/`shadowOffsetY` throw by property/method name so SVG output never silently drops marks (`shadow()` in `styles/kit.js` throws unless blur and offsets are `0`).
- **Surface reset and `finish`.** `reset()` clears prior vector subpaths (preserving `renderVector`'s initial `background` rect when given). Declared raster `finish` passes are skipped on SVG output. See [geometry and fields](geometry-fields.md) and [stills, checks and layers](library.md#stills-checks-and-layers).
