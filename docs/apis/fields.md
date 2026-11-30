---
type: api_spec
summary: "Defines field sampling, derivative and composition helpers, Sparse Gabor directional surface noise, isoline topology, fixed-step flow paths and tone hatching; read when turning scalar or vector fields into drawing geometry."
related_files: ["core/field.js", "core/rand.js", "core/geom.js", "examples/contours.js", "examples/drift.js", "tests/field.test.js", "tests/negative.js"]
---

# Fields and paths

Import helpers from `core/field.js`. The samples below require `artifex/core/...`, which the Artifex tools resolve for a piece they load; a plain Node `require` does not, so load such a piece with `loadExternal` ([external pieces](../knowledge/command-line-tools.md#external-pieces)). A scalar field is a pure function `(x, y) => number`; a vector field returns a finite two-element `[dx, dy]` array. Coordinates and finite-difference distances use the field's own units. Derivative and tracing helpers choose no noise source; `gabor(R, options)` takes the caller's addressed `R = rng(seed)`. No helper chooses a seed, palette, or drawing surface.

## Grid sampling

`sampleGrid(field, cols, rows, bounds = [0, 0, 1, 1])` samples all `(cols + 1) * (rows + 1)` vertices, including the bounds. `cols` and `rows` count cells, must be positive integers, and must yield a safe integer sample count. Samples are stored in row order at `j * (cols + 1) + i`.

Bounds are finite `[x0, y0, x1, y1]` with positive, finite extents. The first sample determines whether the result is a scalar `Float64Array` or an array of copied vector pairs. Every later sample must have the same type. Reusing one array inside a vector callback is safe: sampling copies its values.

```js
const { sampleGrid, isolines } = require('artifex/core/field.js');
const values = sampleGrid((x, y) => x * x + y * y, 80, 60, [-2, -1.5, 2, 1.5]);
const { paths } = isolines(values, 80, 60, [0.25, 1, 2]);
// Convert grid coordinates into a 1000 by 750 drawing domain.
const drawing = paths.map((pts) => pts.map(([x, y]) => [x / 80 * 1000, y / 60 * 750]));
```

## Derivatives and composition

| Helper | Returned field |
| --- | --- |
| `gradient(field, epsilon = 1e-4)` | Vector `[df/dx, df/dy]`, using symmetric samples at `x +/- epsilon` and `y +/- epsilon`. |
| `curl(field, epsilon = 1e-4)` | Vector `[df/dy, -df/dx]` from a scalar potential, tangent to that potential's contours. This is not the scalar vorticity of a vector field. |
| `warp(field, displacement, amount = 1)` | `field(x + amount * dx, y + amount * dy)`, with `[dx, dy]` sampled once at the original coordinates. Scalar or vector output is passed through. |
| `threshold(field, level = 0.5)` | `1` when the scalar value is greater than or equal to the level; otherwise `0`. |

Gradient and curl sample outside the queried point and have no boundary policy. The caller must define the field there. Epsilon must be positive and finite, its doubled value must remain finite, and adding or subtracting it must change each queried coordinate without overflowing. This check rejects a step that rounds to zero; it cannot prevent cancellation or guarantee derivative accuracy. Choose epsilon for the field's scale and normalize extreme coordinate ranges before differentiating. Callback values and resulting derivative components must be finite.

For a noisy potential, `gradient2` from `core/rand.js` avoids the zero normal derivative of value noise on its own lattice lines. The derivative helpers do not inject or replace a noise source.

## Isolines

`isolines(values, cols, rows, levels)` accepts a row-ordered scalar grid with exactly `(cols + 1) * (rows + 1)` finite samples. `levels` is one finite number or an array of them; an empty list returns no paths.

The result is `{ segments, paths }`. `segments` holds the marching-squares two-point segments, in input level and row order. `paths` joins matching endpoints through `chain` from `core/geom.js`. Both use **grid coordinates**, with bounds `[0, 0, cols, rows]`; the sampling domain is not inferred from the values. Map into drawing coordinates after chaining, as `examples/contours.js` does. `segments` and `paths` may share returned point arrays; neither changes the input samples.

Corners strictly greater than a level are on the high side. Equal corners belong to the low side. Crossings use linear edge interpolation. The two ambiguous saddle orientations compare the arithmetic mean of the four corners with the level; equality takes the low branch. Flat cells emit nothing. A contour touching a vertex can produce a zero-length segment; tracing preserves it. There is no smoothing, tolerance welding, plateau-boundary extraction, or asymptotic saddle decider. Ordinary double arithmetic can lose accuracy at extreme value ranges; normalize those inputs. Only emitted edges are used, so flat unused edges do not create nonfinite path points for ordinary finite ranges.

## Streamlines

`streamline(field, start, options)` returns one polyline. Its direction callback returns an angle in radians or a vector. Vector magnitude is ignored; `[0, 0]` stops the walk. This is fixed-distance direction integration, not velocity integration over time.

| Option | Default | Meaning |
| --- | --- | --- |
| `steps` | `100` | Maximum recorded points, a nonnegative safe integer. |
| `step` | `1` | Positive finite distance travelled after each sample. |
| `turn` | `1` | Steering fraction in `[0, 1]`: `1` follows the current direction immediately; `0` preserves the initial heading. |
| `heading` | Initial field direction | Initial angle in radians. |
| `bounds` | Unbounded | Finite `[x0, y0, x1, y1]` with positive extents. Boundaries are inclusive. |
| `axial` | `false` | `true` reads the field as an orientation, where a direction and its opposite mean the same line: the walk keeps the way it is heading and never turns back. |

Each iteration records the current point, reads the direction, steers along the shortest angular difference, and advances by `step`. A final advanced point is not appended. Therefore an uninterrupted walk with `steps: n` contains `n` points and `n - 1` visible segments. A zero-vector sample remains the last recorded point. Zero steps or a start outside bounds returns `[]`; a stationary start with positive steps returns `[start]`. Returned points are independent copies.

If an advance leaves the bounds, it is discarded and the walk ends; the path is not interpolated to the boundary. A finite step count is always required even without bounds, and loops are not detected. Fixed-step integration is approximate; smaller steps improve curved flow accuracy while increasing point count. `turn` below `1` deliberately adds directional inertia, as in `examples/drift.js`.

`streamlines(field, seeds, options)` applies the same options independently to each seed and returns one polyline per seed in the original order. Empty walks remain empty entries; paths are never joined across seeds.

```js
const { curl, streamlines } = require('artifex/core/field.js');
const flow = curl((x, y) => (x * x + y * y) / 2);
const paths = streamlines(flow, [[1, 0], [2, 0]], { step: 0.02, steps: 200 });
```

### Evenly spaced streamlines

Two more options make `streamlines` keep its traces apart, for hatching, fur, grain or a plotter line field where lines must not cross or bunch. They apply to `streamlines` only; `streamline` ignores them.

| Option | Default | Meaning |
| --- | --- | --- |
| `separation` | None | Positive finite distance. A seed starts only when it is at least this far from every point of every earlier kept trace. A trace ends before a point that would come closer than this to an earlier kept trace. |
| `minLength` | `0` | Nonnegative finite length in field units. A trace shorter than this is dropped. |

Seeds are traced in the order given, so an earlier seed keeps a contested space and reordering the seeds changes the picture. The result still has one entry per seed: a refused start or a dropped trace is an empty entry, so the number of empty entries is the shortfall against the seeds asked for. A dropped trace does not block later seeds. The work is bounded by the seed count and `steps`: each point is compared only with earlier points in the nine nearby cells of a grid whose cells are `separation` wide, not with every earlier point.

The distance holds between points, not between the segments that join them. Two segments of different traces stay at least `separation - step` apart, so keep `step` well under `separation`; with `step` under half of `separation`, traces never cross. A trace is not kept apart from itself, so a closed or spiralling flow can bring a trace back near its own earlier points.

```js
const seeds = [];
for (let j = 0; j <= 20; j++) for (let i = 0; i <= 20; i++) seeds.push([i * 0.1 - 1, j * 0.1 - 1]);
const spaced = streamlines(flow, seeds, { step: 0.01, steps: 400, bounds: [-1, -1, 1, 1], separation: 0.05, minLength: 0.2 });
const shortfall = spaced.filter((pts) => pts.length === 0).length;
```

Without `separation` and `minLength`, `streamlines` returns exactly what it returned before these options existed.

### Lines that fill a region

`evenStreamlines(field, bounds, options)` fills `bounds` with lines along the field, evenly spaced and as long as the space allows, after Jobard and Lefer (1997). Use it when the lines are the picture: grain, hair, hatching that follows a form. `streamlines` with a `separation` walks one way from each seed and ends a trace as soon as it comes within `separation` of another, so where a flow narrows it leaves short traces. `evenStreamlines` differs in three ways:

- Each line is walked both ways from its seed and returned as one polyline.
- A seed starts only `separation` away from every line laid before it, but a line ends only when it comes within `gap` of another, so lines run on where the flow narrows.
- Each line laid offers seeds `separation` to its two sides, and these are tried before any other seed, so neighbours lie side by side.

| Option | Default | Meaning |
| --- | --- | --- |
| `separation` | Required | Positive finite distance between a new line's seed and every line laid before it. |
| `gap` | `separation / 2` | Positive distance, at most `separation`. A line ends before a point that would come closer than this to another line, or to its own earlier part. |
| `step` | `separation / 5` | Positive distance between a line's points, at most `gap`. |
| `steps` | `1000` | Maximum points each way from the seed. |
| `minLength` | `0` | A line shorter than this is dropped, and its space stays free. |
| `axial` | `false` | Read the field as an orientation, as in `streamline`. |
| `seeds` | A lattice | Points tried in order once no neighbour seed is left. By default a lattice `separation` apart over the bounds, nearest the middle first. |
| `avoid` | None | Polylines already there. The new lines keep away from their points as from each other, and they offer seeds as laid lines do, so a second call fills between them. Only the new lines are returned. A seed may then start at `separation` less one part in a billion, so rounding does not decide a seed midway between two of them. |

It returns the polylines in the order laid. It takes no random source: the same field, bounds and options give the same lines. With the default lattice, every lattice point where the field is not still has a line within `separation`, unless `minLength` dropped that line. A line that closes on itself, as round a vortex, ends where it meets its own start. The bounds may hold at most 2^22 cells of `separation`; more is refused.

```js
const { evenStreamlines } = require('artifex/core/field.js');
const lines = evenStreamlines(flow, [-1, -1, 1, 1], { separation: 0.05, minLength: 0.12 });
```

## Hatching a tone

`hatchField(region, toneField, angleField, options)` turns a tone into polylines, so shading reaches a canvas, an SVG and a pen plotter as strokes. It draws nothing itself and takes no random source: stroke the result in a solid colour.

| Argument | Contract |
| --- | --- |
| `region` | A closed ring of three or more finite `[x, y]` points, or a list of rings filled by the even-odd rule. |
| `toneField` | The light, `0` darkest to `1` bare paper, clamped. A function `(x, y)`, or a map `{ w, h, data }` of `core/maps.js` laid on `options.rect`: read bilinearly between cell centres, with the edge value held outside them. A value that is not finite is refused where it is read. |
| `angleField` | The way the lines run: an angle in radians, or a function `(x, y)` returning an angle or a vector. It is read axially, so a direction and its opposite are the same. A `[0, 0]` vector lays no line there. |

| Option | Default | Meaning |
| --- | --- | --- |
| `spacing` | `4` | Positive distance between the lines in full dark. |
| `rect` | None | `[x, y, w, h]` where a tone map lies. Required with a map. |
| `minLength` | `spacing` | A run shorter than this is left out. |

The lines are four sets from `evenStreamlines`, each later one filling between those before. Where the darkness, `1 - light`, is over 3/4 all four are drawn, `spacing` apart. Below that they thin in turn: over 3/8 the lines lie 2 spacings apart, over 3/16 4, over 1/16 8, and at 1/16 or less the paper is bare. Those are even figures for a straight field; on a curved one the gaps vary. On concentric circles over a 200 by 200 box at spacing 4, ink length times `spacing` covered 1.00, 0.49, 0.24 and 0.12 of the area at light 0, 0.5, 0.75 and 0.875.

The lines are placed without reading the tone, which only cuts them. So under a moving light, or a tone that changes over a film, each line stays where it was and only its ends move. The tone and the region are read every third of `spacing`, and each cut between a kept and a dropped reading is found by halving: a gap in the region or a spot of tone narrower than that may be drawn across or missed. Points that bend a line by less than `spacing / 40` are removed, so a straight line is its two ends.

All the lines are laid over the box of the region before they are cut. A box, one `spacing` wider on each side, holding more than 2^22 cells of `spacing` is refused before any line is laid. The cost follows that box and `spacing`, whatever the tone: a 1000 by 1000 box at spacing 5 took 174 ms in Node on one machine. In a film where only the paint moves, compute the lines once in `solve`.

```js
const { hatchField } = require('artifex/core/field.js');
const { stroke } = require('artifex/core/path.js');
const ring = [[100, 100], [700, 100], [700, 700], [100, 700]];
const lines = hatchField(ring, (x) => (x - 100) / 600, (x, y) => Math.atan2(y - 900, x - 400) + Math.PI / 2, { spacing: 6 });
for (const pts of lines) stroke(g, pts);
```

## Sparse Gabor noise

`gabor(R, options)` builds deterministic Sparse Gabor Noise after Lagae et al. (2009), seeded through `R = rng(seed)` from `core/rand.js`, and returns a pure scalar field `(x, y) => value` with zero mean and standard deviation `1 / 3` (about `[-1, 1]`, unclamped). Unlike isotropic lattice noise, it sets spatial frequency, frequency bandwidth and local feature orientation at the same time.

| Option | Default | Meaning |
| --- | --- | --- |
| `frequency` | `1` | Positive finite spatial frequency in cycles per coordinate unit. |
| `bandwidth` | `1` | Octave half-magnitude bandwidth in `(0, 8]`. Smaller values give purer narrowband waves; larger values give tighter, rougher packets. |
| `orientation` | `0` | Streak and crest direction: a finite radian angle, a finite `[dx, dy]` vector, or a field `(x, y) => angle \| [dx, dy]` (as in `streamline` and `structureField`). The harmonic carrier oscillates perpendicular to this direction. A `[0, 0]` vector makes that sample locally isotropic. |
| `anisotropy` | `1` | Directional alignment in `[0, 1]`, or `(x, y) => number` in `[0, 1]`: `1` aligns every impulse with `orientation`, `0` spreads impulse angles uniformly for narrowband isotropic noise. |
| `impulses` | `16` | Expected impulses per kernel disk, in `[1, 128]`. Variance is normalised across densities. |
| `octaves` | `1` | Whole number of summed independent Gabor octaves, from `1` to `12`, variance-normalised so overall RMS contrast stays near `1 / 3`. |
| `lacunarity` | `2` | Frequency multiplier per octave, finite and above `1`. |
| `gain` | `0.5` | Amplitude multiplier per octave, in `(0, 1]`. |
| `name` | `'gabor'` | String key passed to `R` so separate Gabor fields at one seed stay independent. |

Each impulse uses an even cosine carrier and a compactly supported `C1` radial envelope that reaches zero with zero slope at the kernel radius, so values and finite-difference `gradient` / `curl` reads cross Poisson cell boundaries without seams, and flipping an axial vector `[vx, vy]` to `[-vx, -vy]` leaves every sample unchanged. Evaluations cache recent Poisson cells internally without changing any output bit: repeated or out-of-order calls return identical numbers. Extreme coordinates whose cell indices leave safe integers throw `RangeError`.

```js
const { rng } = require('artifex/core/rand.js');
const { gabor, sampleGrid } = require('artifex/core/field.js');

const R = rng(7);
const surface = gabor(R, {
  frequency: 0.08,
  bandwidth: 0.9,
  orientation: (x, y) => 0.5 * Math.sin(x * 0.02),
  anisotropy: 0.92,
  octaves: 3,
  name: 'surface',
});
const grid = sampleGrid((x, y) => 0.5 + 0.5 * surface(x, y), 120, 90, [0, 0, 240, 180]);
```

Run `node --test tests/field.test.js` for analytic derivatives, saddle topology, chaining, bounded walks, steering, streamline spacing, seed order, the seed cap, `minLength`, lines that fill a region, Sparse Gabor determinism, directional concentration, bandwidth, anisotropy, cell continuity, and numerical-input checks. These tests do not establish visual quality or cross-engine byte identity.
