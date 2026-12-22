# Vector and plotter output

[Core skill](../SKILL.md) · `outputs: ['raster', 'vector']` · `renderVector(piece).svg` (`core/render.js`) or `node "<library root>/tools/still-cli.js" "./my-piece.cjs" --out "./my-piece.svg"`.

- `still-cli.js … --out "./sheet.svg" --plot 21cm` (or `8.5in`) saves a pen plotter's page, which `replay.js` checks. It runs `plotSVG(svg, { width: 21, unit: 'cm' })` (`core/surface-vector.js`), which returns `{ svg, before, after }`. Positive width in `cm` or `in` sets proportional height and preserves the viewBox, recipe and design-unit metrics. [Pen layers](../../../docs/knowledge/output-formats.md#preparing-an-svg-for-a-plotter) group solid strokes (3/6-digit hex or opaque numeric RGB/HSL) by exact colour in first-use order. Crossings can change. Paper `background` is omitted. Fills (including `fillRect`), clips, gradients, dashes, transparency and raw SVG transforms throw. Omit options for ordinary route optimization.
- `chain(segs)` (`core/geom.js`) joins exact numeric endpoints (`Map` equates ±0) to reduce pen lifts.
- `hatchField(region, toneField, angleField, { spacing, rect })` (`core/field.js`) maps light (0 dark to 1 paper) and direction to [solid strokes](../../../docs/apis/fields.md#hatching-a-tone).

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

- `VectorSurface` rejects `drawImage`, `putImageData`, `fillText`, `createPattern`, `clearRect`, `globalCompositeOperation` beyond `source-over`, `filter` beyond `none` and nonzero `shadowBlur`, `shadowOffsetX` or `shadowOffsetY` (also in `styles/kit.js` `shadow()`).
- `reset()` clears paths and keeps `background`. SVG skips raster `finish`. See [geometry](geometry-fields.md) and [stills](library.md#stills-checks-and-layers).
