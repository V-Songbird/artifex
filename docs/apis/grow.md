---
type: api_spec
summary: "Defines core/grow.js: stippled tone, lines that branch towards attractors, L-systems and their turtle lines, a line that folds as it lengthens, and Gray-Scott reaction-diffusion; read when a piece grows a form by rule."
related_files: ["core/grow.js", "core/d3-delaunay.js", "core/geom.js", "core/spatial.js", "core/maps.js", "core/field.js", "tests/grow.test.js", "skills/artifex/reference/geometry-fields.md"]
---

# Growth by rule

Import helpers from `core/grow.js`. Where a helper takes `R`, pass the seeded source `rng(seed)` of [`core/rand.js`](../../core/rand.js): on one engine, the same seed and arguments give the same result. `opt.name`, by default the helper's own name, separates one use from another. Node and a browser can round `Math.sin`, `Math.cos` and `Math.atan2` differently in the last digit, so a result computed from them, such as `turtle`'s coordinates, can differ there in that digit too.

## Tone as dots

`stipple(R, tone, bounds, n, opt)` returns `n` points over `bounds`, `[x0, y0, x1, y1]`, crowded where `tone(x, y)` is high and sparse where it is low, each evenly spaced among its neighbours, after Secord (2002). `tone` returns 0 to 1: how much ink a place takes. The points start where `R` and the tone put them and then move, `opt.rounds` times (default 30), to the weighted middle of the region nearer to each than to any other. `opt.grid` (default 512, from 8 to 2048) is how many samples of the tone the longer side takes; keep it well above the number of dots across, or dots in the darkest places share a sample and clump. `opt.name` (default `'stipple'`) separates one set from another. A tone that is 0 everywhere gives no dots. The result is plain points, the same for a canvas and an SVG.

## Lines that branch

`colonise(attractors, roots, opt)` grows from `roots`, `[x, y]` points, towards `attractors`, `[x, y]` points, after Runions and others (2007). Each round every attractor within `opt.reach` of the growth pulls on its nearest point; a pulled point grows a new one `opt.step` away, towards the mean of its pulls; an attractor nearer than `opt.kill` is used up. It ends when nothing pulls or after `opt.rounds` (default 400).

| Option | Default | Meaning |
| --- | --- | --- |
| `step` | Required | The length of each new piece. |
| `reach` | `6 * step` | How far an attractor pulls. A root farther than this from every attractor grows nothing. |
| `kill` | `2 * step` | How near the growth must come to use an attractor up. Larger leaves a sparser form. |
| `tip`, `power` | `1`, `2.2` | A tip's width, and how widths add up from the tips down: `(sum of children's width ** power) ** (1 / power)`. |

It returns `{ points, parent, width }`: every point grown, the index of the one it grew from (`-1` for a root), and its width, so a stem is as thick as what it carries. Draw each point to its parent. Where the attractors lie decides the form: a cloud fills as a crown, a row is followed, a ring is traced. It takes no random source; place the attractors with `R`.

## A word that rewrites itself

`lsystem(R, axiom, rules, steps, opt)` returns `axiom` rewritten `steps` times (0 to 1000), every module at once: an L-system, after Prusinkiewicz and Lindenmayer (1990). A module is `[symbol, ...numbers]`, and the modules `[` and `]` open and close a side branch. `axiom`, and each rule's `to`, is a list of modules or a string, where each character that is not a space is one module.

| Rule key | Meaning |
| --- | --- |
| `of` | The symbol the rule replaces. Required. |
| `to` | What replaces it: a word, or a function `(p, l, r)` returning one. `p`, `l` and `r` are the number lists of the module, its left context and its right context; a context the rule does not name is `undefined`. |
| `left` | The symbol that must come before, on the way back to the start. |
| `right` | The symbol that must come next on the same branch. |
| `when` | A function `(p, l, r)` that must return true. |
| `weight` | The rule's share among those that fit. Default 1. |

Both contexts are one symbol. They pass over side branches and over the symbols in `opt.ignore`, such as `'+-'`. Of the rules that fit a module, only those naming the most contexts compete, and `R` picks one of them by weight. A module that no rule fits stays. A choice is addressed by where its module came from, so changing what one module grows into does not shift the choices made on another.

A word may hold `opt.limit` modules (default 200000, at most 2000000). A longer one is refused with the step that passed the limit.

## The turtle's lines

`turtle(word, opt)` draws a word, from `lsystem` or written by hand, as lines in the plane. It takes no random source.

| Symbol | What the turtle does |
| --- | --- |
| `F`, or any in `opt.draw` | Draws a line as long as the module's number, or `opt.step`. |
| `f`, or any in `opt.move` | Moves as far without drawing. |
| `+`, `-` | Turns left or right on the canvas by the module's number in radians, or `opt.angle`. |
| `\|` | Turns about. |
| `['!', w]` | Sets the width of what follows. |
| `[`, `]` | Keeps its place, heading and width, then returns to them. |

Other symbols do nothing, so a word can carry symbols that only the rules read.

| Option | Default | Meaning |
| --- | --- | --- |
| `start`, `heading` | `[0, 0]`, `-Math.PI / 2` | Where it begins and which way it faces, in radians. The default faces up the canvas. |
| `step`, `angle`, `width` | `10`, `Math.PI / 2`, `1` | A line's length, a turn in radians and the first width. |
| `tropism` | None | A pull `[x, y]`, or a function `(x, y)` returning one. After each line, the heading turns towards the pull by the pull's length times the sine of the angle between them, never past it. A pull straight behind turns nothing. |
| `free` | None | A function `(x, y)`. A line whose far end it refuses is cut. |
| `clearance` | None | When given, a line is cut where it crosses or touches a kept line, or draws back over one, or comes nearer than `clearance` to a place on one that is more than six clearances of drawing away. `0` cuts only crossings, touches and retraced lines. |

A cut takes the line and everything drawn on from it. Lines nearer the start, counted in lines along their own branch, are settled first, so an early branch wins the room. The nearness rule lets a sharp corner or short steps stand, since their lines are near only because one follows the other. A move adds no drawing distance. A larger `clearance` does not always keep fewer lines: one cut made early frees room for others. Measures within one part in a billion count as equal, so a place exactly one `clearance` off is not nearer, and a regular drawing keeps the same lines on engines that round angles differently.

It returns `{ points, parent, width, pruned }`. Draw each point to its parent (`-1` starts a line); `width` is that of the line ending at the point; `pruned` counts the cuts, not the lines lost with them. A dense word can lose most of its lines, because each cut takes all that grew from it: check `pruned` and look at the picture.

```js
const word = lsystem(rng(11), 'A', [
  { of: 'A', to: 'F[+A]F[-A]+A' },
  { of: 'A', to: 'F[-A]F[+A]-A' },
], 5);
const tree = turtle(word, { step: 10, angle: 0.45, tropism: [0.12, 0], clearance: 2 });
tree.points.forEach((p, i) => {
  if (tree.parent[i] < 0) return;
  const from = tree.points[tree.parent[i]];
  // Draw from `from` to `p`, tree.width[i] wide.
});
```

## A line that folds

`differential(R, path, opt)` lengthens a line until it must fold (differential growth). `path` is at least 2 `[x, y]` points, or 3 when `opt.closed`; pieces longer than one and a half edges are divided first. Each round, every point's two neighbours hold it an edge away and draw it to their middle, and other points within `radius` push it off. Then points too close together are taken out, and long pieces are halved.

| Option | Default | Meaning |
| --- | --- | --- |
| `edge` | Required | The distance neighbouring points are held at. A piece under half of it loses a point; one over one and a half times is halved. |
| `radius` | `3 * edge` | How far the push reaches; at least `edge`. Larger spaces the folds wider. |
| `rounds` | `200` | How long it grows, 0 to 10000. |
| `closed` | `false` | Whether the last point joins the first. The ends of an open line stay put. |
| `rate` | `0.02` | The chance each round that a piece of an edge or more is halved, 0 to 1, or a function `(x, y)` of its middle, so growth is faster in some places. |
| `repel`, `stiffness` | `0.15`, `0.15` | How hard the push is, and how strongly the line smooths itself, 0 to 1. |
| `free` | None | A function `(x, y)`. A point does not move to where it returns false, so keep the starting path inside. Only moves are tested, not the points added halfway along a piece, so the line can cut across something narrow or a corner of what it refuses. |
| `limit` | `5000` | Growth ends at this many points, at most 50000. |

It returns the points; a closed line's first point is not repeated. A move or a removal that would make the line cross itself is not made, so a line that starts uncrossed stays so. It promises no least distance between folds: a stroke or a `ribbon` of [`core/geom.js`](../../core/geom.js) wider than the folds are apart overlaps itself, so check the gap in the picture. A strong `stiffness` and `repel` with a small `radius` can smooth a ring down to almost nothing.

The cost grows with points times rounds, and rises where folds crowd together. A few thousand points over a few hundred rounds took about a second in Node on a desktop PC; with no push at all, a line of that size took many seconds. Grow it in the build, not on every frame.

## Spots and stripes

`grayScott(R, w, h, opt)` runs two substances, u and v, over a `w` by `h` grid of cells until they settle into spots, stripes or mazes: Gray-Scott reaction-diffusion, with feed and kill rates as Pearson (1993) maps them. Each side takes at least 3 cells, the grid at most 4194304 cells, and cells times rounds at most 2147483648.

| Option | Default | Meaning |
| --- | --- | --- |
| `rounds` | `4000` | How long it runs, 0 to 100000. Early rounds show growth from the seeds. |
| `feed`, `kill` | `0.037`, `0.06` | The rates that choose the pattern. Small changes move between spots and stripes, and some pairs leave nothing. |
| `du`, `dv` | `0.16`, `0.08` | How fast u and v spread, over 0 and at most 0.2. A faster step overshoots and turns neighbouring cells to noise. |
| `anisotropy`, `direction` | `0`, `0` | How much spreading across `direction` (radians from the x axis, y down) is slowed, 0 to 0.8, so shapes lengthen along it. |
| `start` | Small squares placed by `R` | A map or a function `(x, y)` of a cell. v is put in where it is 0.5 or more, or true. |
| `wrap` | `false` | Whether opposite sides join, for a tile. Otherwise nothing crosses a side. |

`feed`, `kill` and `direction` are each a number, a map of the same size or a function `(x, y)` of a cell, so one grid can hold spots in one place and stripes that turn in another. Each value of u and v is held from 0 to 1.

It returns `{ u, v }`, two [maps](maps.md): `{ w, h, data }` with one `Float32Array` value a cell. `v` carries the shapes, mostly below 0.5 at the default rates. Read it with the helpers of `core/maps.js`, or outline it with `isolines` of [`core/field.js`](../../core/field.js), which returns lines in cells:

```js
const { v } = grayScott(rng(3), 160, 160, { anisotropy: 0.7, direction: Math.PI / 6 });
const { paths } = isolines(v.data, v.w - 1, v.h - 1, 0.2);
```

Look at the result before using it: a seed that dies out leaves `v` flat. The cost grows with cells times rounds: 128 by 128 cells over 4000 rounds took 0.6 to 0.8 seconds in Node on a desktop PC.

Run `node --test tests/grow.test.js`.
