---
type: knowledge
summary: "How to deliver an Artifex piece as a plotter or print SVG: declaring vector output, chaining segments into pen-down paths and the raster operations a vector surface refuses; read before claiming vector output."
related_files: ["skills/artifex/SKILL.md", "core/render.js", "core/surface-vector.js", "core/geom.js", "examples/contours.js"]
---

# Vector and plotter output

Read this with [the core skill](../SKILL.md) when a piece declares
`outputs: ['raster', 'vector']`. `renderVector(piece)` in `core/render.js`
returns the SVG; `examples/contours.js` is the plotter-native example. For a
piece in its own `.cjs` file, `npm --prefix "<library root>" run still -- "./my-piece.cjs"
--out "./my-piece.svg"` saves it, because a plain `require` of the
piece cannot resolve `artifex/core/...`. For where `./name` paths resolve, see
[start here](../SKILL.md#start-here).

**Chain your segments before you draw them.** A plotter lifts its pen between
paths. `chain(segs)` in `core/geom.js` joins connected segments into longer
pen-down paths. Endpoints match exactly: generate shared endpoints with the same
arithmetic. The implementation uses numeric `Map` keys, which treat `-0` and `0`
as equal. Rounding coordinates into string keys can merge distinct endpoints and
can distinguish tiny negative values rounded to `"-0.000000"` from values rounded
to `"0.000000"`.

**Tone on a plotter is how close the lines lie, and a light can set it.** For a
modelled form, lay each line as a curve on the surface and ask a ray at each
point whether the eye sees it and how much light arrives (`bvh` in
`core/solid.js`). Number the lines so every eighth joins first where the surface
darkens, then the ones between: spacing halves as the light falls, and lit
surfaces stay bare paper. Stand the light on the viewer's side of the form. A
light behind it leaves every visible face in shade, and the drawing turns into
one even grid. A crossing layer reads best kept to the deepest shade.
`examples/raking-light.cjs` works this through.

**A tone you already have compiles to hatch lines.** A gradient or a shade map
prints on screen, but a pen cannot draw it.
`hatchField(region, toneField, angleField, { spacing })` in `core/field.js`
returns polylines to stroke: `toneField` is the light, 0 darkest to 1 bare
paper, and `angleField` the way the lines run. The same lines draw on the canvas
and in the SVG; stroke them in one solid colour, since `plotSVG` leaves a
translucent or gradient stroke as it is. Turn the angle with the form (along a
contour, or across the slope of a height) so the lines model it; one angle
everywhere reads as a flat screen. A second call at another angle, given a tone
that is dark only in the deepest shade, crosses it.

A map goes in with the rectangle it covers. `shade` of `core/maps.js` returns
light as it is. For a solid, march it, light the normals and give the cells it
misses bare paper. The edge is then only as sharp as the map's cells; for a
crisp one, pass the outline as `region`.

```js
const { camera, sdfSphere, marchSdf } = require('artifex/core/solid.js');
const { fill } = require('artifex/core/maps.js');
const { hatchField } = require('artifex/core/field.js');
const frame = [100, 100, 600, 600];
const view = camera({ eye: [4, -5, 3], target: [0, 0, 0], frame });
const m = marchSdf(sdfSphere(1), view, { w: 150, h: 150 });
const lamp = [0.48, -0.6, 0.64]; // towards the light, one unit long
const light = fill(m.w, m.h, (x, y) => {
  const i = y * m.w + x;
  return m.hit[i] ? Math.max(0, m.normal[3 * i] * lamp[0] + m.normal[3 * i + 1] * lamp[1] + m.normal[3 * i + 2] * lamp[2]) : 1;
});
const sheet = [[100, 100], [700, 100], [700, 700], [100, 700]];
const lines = hatchField(sheet, light, 0.7, { spacing: 6, rect: frame });
```

How it places and cuts the lines is in
[fields and paths](../../../docs/apis/fields.md#hatching-a-tone).

A vector surface **refuses every raster operation by name** —
`drawImage`, `putImageData`, `fillText`, `createPattern`, `clearRect` and the
rest — and tells you what to do instead. It will never hand back a file quietly
missing half the picture.

The paths it writes carry no compositing, filter or shadow, so setting one also
throws, naming the property. `globalCompositeOperation` takes only
`'source-over'` (no `'multiply'`, `'screen'` or `'lighter'`), `filter` takes
only `'none'`, and `shadowBlur`, `shadowOffsetX` and `shadowOffsetY` take only
`0`. `shadowColor` takes any value, because with no blur and no offset no
shadow is drawn. Draw an overlap or a shadow as its own shape in the colour it
should have, or declare the piece raster-only. A blur or an offset is refused
even with a transparent `shadowColor`, and a misspelt mode is refused rather
than ignored. `shadow()` in `styles/kit.js` throws there unless its blur and
offsets are `0`.

`reset()` discards every mark drawn before it, as a canvas `reset()` clears
its bitmap, so the SVG holds only what comes after it. A `background` passed
to `renderVector` still paints its rectangle first.

An SVG keeps the bare marks: a film's finish is drawn only on raster frames.
For clipping, offsets and fields that end in paths, read
[geometry and fields](geometry-fields.md); for the output scale an SVG uses,
[scaling to print](stills.md#scaling-to-print).
