---
type: knowledge
summary: "The Artifex piece contract past its field list: the normalised playhead and the clock, authored motion, build stages and the params they read, declared parameters, boxes and reframing, a finish's white balance, vibrance and dispersion, sharpening and resizing an image, and the WebGPU preview; read with the core skill when writing a piece's fields."
related_files: ["skills/artifex/SKILL.md", "core/piece.js", "core/time.js", "core/finish.js", "core/colour.js", "core/image.js", "docs/apis/piece-api.md"]
---

# The contract

**`t` is normalised and quantised**: always in `[0, 1]`, always on the drawn-frame
grid, never seconds and never a frame number. The fourth argument is where those
live:

```js
draw(g, s, t, clock) {
  clock.frame      // which drawn frame this is, 0 .. frames-1
  clock.frames     // how many there are
  clock.seconds    // where that frame sits in the piece's own time
  clock.hz         // and the rate it was declared at
  clock.loop       // whether t=1 is t=0 again
}
```

Use `clock.frame` for fixed-step lookups and `clock.hz` for the declared rate. Do
not duplicate `duration` and `hz` as separate constants to recover a frame index.

**Author motion with `core/time.js`**, not with hand-written clamps and curves:

```js
const { ease, tween, shots, shotAt } = require('artifex/core/time.js');
const { lerp } = require('artifex/core/num.js');
const SCORE = [['open', 2], ['close', 4]];   // fills a six-second timeline
const lift = tween(0.5, 1.3, ease.out);      // a move, timed in seconds

draw(g, s, t, clock) {
  const shot = shotAt(shots(SCORE, clock), clock.frame);   // integers, not seconds
  const y = lerp(400, 120, lift(clock.seconds));
}
```

- **Cut on whole frames.** A cut summed in seconds can land a float either side
  of a frame: `0.1 + 0.2` is not `0.3`. `shots` puts each cut on its nearest
  frame once, and `shotAt` compares integers. Resolve the same list in `sound`
  with its `timeline`, and the soundtrack cuts on the frame the picture does.
- **A zero-length `span` is a cut**, 0 before its instant and 1 from it on.
  `unlerp` answers 0 there, which for time is a change that never happens.
- **A `span` window finishes only if it closes by the last frame's playhead**,
  `1` when the timeline does not loop and `(n - 1) / n` when it loops, with `n`
  from `clock.frames`; close it by then, as drift does with
  `span(st.birth, Math.min(st.birth + st.span, 1), t)`, or count in frames and
  close it by `clock.frames - 1`.
- **`ease` curves hold their end values outside `[0, 1]`**, exactly. `back`
  passes its mark and settles; `bump` goes out and comes back, an event such as
  a blink. The table is frozen because every piece in a page shares it.
- **A cut is a hard cut.** The module has no transitions; a film authors them
  as cues ([continuity](films.md#continuity)).
- **`spring` and `follow` move with weight.** `spring({ stiffness, damping,
  delay })(s)` takes seconds since a cue and rises from 0 to 1: `damping` is a
  ratio, below 1 it passes the mark and rings, 1 arrives soonest without
  passing it, above 1 it creeps in. Its `settle` is when it stays within 0.1%.
  `follow(driver, opts)(s)` is a part hung behind any driver of the same
  seconds: it trails, passes the driver when it stops, and settles. Use them
  instead of hand-written recoil arrays and decays.
- **`looped`, `palindrome` and `cadence` close loops and pace drawings.**
  `looped(f, length, blend)` eases the last `blend` of a cycle into `f` before
  0; `palindrome(length, rate)` runs 0 to 1 and back over one path (in seconds,
  both take `length` as `clock.frames / clock.hz`, not `clock.duration`, and in
  frames as `clock.frames`). `cadence(clock, rate)`
  counts drawings a second at any frame rate, rounding on a looping clock to a
  whole number of drawings
  ([authored time](../../../docs/apis/piece-api.md#authored-time)).
- **`keys` and `gait` pose figures.** `keys([[at, value, rate], ...])(x)`
  strings key poses, breakdowns and holds on one line, each key's rate shaping
  the move to the next. `gait(start, lengths)(x)` counts steps, its fraction
  the phase, and its `contacts` place the footfalls. `gaitAt(walk, x, opts)`
  resolves per-channel `planted`, `anchor`, `nextAnchor` and `u` over
  multi-contact cycles. For a person or creature
  read [plan poses before motion](films.md#plan-poses-before-motion)
  (painted over a [hidden mannequin](films.md#paint-over-a-hidden-mannequin));
  read [hinged figures](films.md#hinged-figures) only for machines,
  puppets, cut-outs and styles that show their joints.
- **`keyOutline` steps through key outlines.** `keyOutline(keys, v)` returns
  the outline at track value `v` from keys traced with the same points: the
  floor picks the pair, the fraction blends it. Per-point `weights` over
  several track values give each point its own value, for succession.
  `keyFaults(keys, { ratio })` lists outlines that cross themselves and spans
  that stretch past `ratio` between keys; run it in a test
  ([paint over a hidden mannequin](films.md#paint-over-a-hidden-mannequin)).
- **`pose`, `reach` and `project` give any jointed thing depth.** `pose` chains
  segments in 3D, each joint a twist then a bend; `reach`'s `bendDir` puts a
  two-segment solve's middle joint on its side, such as a body's forward for a
  knee and its back for an elbow, instead of sideways. `fabrik` solves a chain
  of any length, such as a tail, a tentacle or a crane boom, toward a target,
  its `pole` choosing the side every middle joint bends to; its per-joint
  `constraints` add hinge axes, signed angle ranges and circular or 4-way
  cones. `stance` solves several chains hung from one root toward
  world-locked contacts, lowering the root smoothly where a reach falls short.
  `project` returns each segment's picture ends, its
  foreshortening and a section ellipse at each end with the rim half nearer the
  viewer, so strokes know which way a surface turns; its `centre` sets where
  weak perspective scales and where depth starts (default the world origin), so
  pass the figure's middle to pose in canvas coordinates; `perspective: 'joint'`
  divides each joint by its own depth, so a part aimed at the camera widens at
  its near end, and each segment's `scale` [start, end] goes into its widths
  ([depth armature](../../../docs/apis/piece-api.md#depth-armature)). For closed
  turned volumes of stacked sections, `volumeOutline` returns the outer ring,
  `trace` splits a curve on or off the surface into stretches in front, past the
  outline or hidden, and `recess` returns what shows of a ball behind an opening
  ([closed volumes and recesses](../../../docs/apis/piece-api.md#closed-volumes-and-recesses)).
  `crossContours(seg, R, name)` in `path.js` lays seeded arcs over each
  section's visible half (within a tilt of 0.2 of end-on, they can reach the
  far half), from the shade side thinning toward the light, ready
  for `outline` ([cross-contours](../../../docs/apis/piece-api.md#cross-contours)).
  Without `eye`, every arc on a straight part is the same ellipse, as an
  orthographic view shows it; `eye: { at, focal }`, the picture point `centre`
  maps to and the `focal` given to `project`, opens each arc by its own
  section's direction from the eye (on an upright part, its height from eye
  level), straight at it and bowing the other way past it. `stop: [low, high]`
  ends each arc where the surface under it reaches a seeded light level between
  the two, and scales a shortened arc's `width` by the share of its span it
  keeps. The cut eases in over 0.2 of full light, so a bend never halves or
  drops an arc in one frame, and an arc can run up to 0.2 past its level.

`examples/cues.js` shows the whole pattern: its build writes every move, bump and
scene change as a cue in frames, and `draw` and `sound` read only that table. A
scene change there blends from its boundary frame, one part after another, and
each part's note sounds on the frame that first shows it turning.
The film scaffold keeps its cues in `s.cues` the same way; its optional
`BLOCKING` rows, each shot's subject marks and line of attention, land in
`s.cues.blocking`, where `seeds --plan` draws them and flags a view on the
wrong side of the line ([continuity](films.md#continuity)). Its
`FOCUS` rows land in `s.cues.focus` for `seeds --cuts`
([cut pairs](films.md#look-at-a-film)).

Read the [piece API](../../../docs/apis/piece-api.md#authored-time) for the contracts.

**Declared parameters arrive as `state.params.<name>`**, already validated
against the range you declared. An unknown or out-of-range one is refused by
name. Each one's `meaning` must say what it does to the picture in at most 120
characters. A knob is continuous: a slider can hand a whole-number one any
value between, so take it with `Math.round` in `build`. Set `min` and `max`
where the picture stops working, not where the code breaks: sweep the range
and pull each end in to the last cell that still reads. A `--param` sweep of
`count` samples spaces them evenly from `min` to `max`. When `min` and `max` are
whole, both within 2^53 (about ±9e15), and `(max - min) * (count - 1)` stays
under 2^53, a sample that falls on a whole value is exactly that value, so for
one whole-number knob `max - min + 1` samples give one cell per whole value. A
two-knob grid uses one count for both axes: when both knobs meet that bound,
pick a count whose `count - 1` divides both spans, and every cell gets whole
values. The sheet labels each cell with its sample rounded for display; the
piece gets the sample itself.

**A build stage can declare the params it reads**, as a third item:
`['push', fn, ['spread']]`. `[]` says it reads none, and a stage without the
item can read any. A stage that declares gets `state.params` as a frozen copy
in every solve, with its names as plain values: reading any other declared
param throws, naming the stage and the param, and the error comes back in
`stages.error`. Beyond those params it must depend only on the state and the
seed. `validate` refuses a name the piece does not declare or lists twice.

**A declared build lets `solve(piece, seed, params, { cache })` rerun less.**
Keep one `cache`, an object that starts as `{}`, between solves. The first
solve runs every stage and keeps the state as it stood before each stage that
reads a param. A later solve that moves only params starts from the kept state
before the first stage that reads a param that moved, or that declares nothing,
runs that stage and every stage after it, and returns the state a full solve
returns; when no stage reads a param that moved, it runs the last stage that
reads a param. `stages.reused` counts the stages at the start that did not run
again, and a new piece, seed, box or images starts the cache again.

**A piece gains when a slow stage comes before the first stage that reads the
param a slider moves.** Put the slowest stages, and those that read the fewest
params, first. Write `[]` rather than leave the item out: a stage without it,
and every stage after it, runs on every solve. End the build with a cheap stage
that reads the params only `draw` uses. Every stage still runs when the first
stage reads the param that moved, when no stage after the first reads a param,
when the caller passes no `cache`, or when the state holds what a copy cannot
hold exactly, such as a function or a class instance. Each copy costs memory
and time, so time a slider move before and after you declare reads. The built
page passes a cache of its own on every slider move of a piece without `play`,
and solves a piece with `play` in full; the
[piece API](../../../docs/apis/piece-api.md#declaring-what-a-build-stage-reads)
has the full rules and a worked table.

**`loop` decides where the frames sit.** For n > 1, a looping piece has n frames
at `i/n` and `t=1` is `t=0` again, so it can repeat seamlessly. A piece that does
not loop has n frames at `i/(n-1)` and its last frame is the completed one, so a
reveal finishes. A one-frame timeline has the single playhead 0. Use the shared
frame helpers for drawing and export so they agree on the frame grid.

The **design box never changes** unless the piece declares `boxes`. Aspect
ratio, device scale and output medium are render-time choices — that is the
whole reason one piece serves four outputs.

**A piece that should recompose to its box declares `boxes`**: the ranges of
width and height, in design units, it can lay itself out in. `size` must lie
in them and is the box used when nobody chooses one. `atBox(piece, { w, h })`
returns the piece at another box, refusing one outside the ranges by name.
Build stages and `draw` read the box they were solved for from `state.box`,
and decide the composition from it: keep marks at their size in design units
and change how many fit, rather than scaling everything. Address each element
by its index, so the same elements appear at every box and only their
arrangement changes. The recipe records the box as `size`, and replay draws the
file again at it. `examples/refit.js` shows the whole pattern, and bounds
the cost of a box roomier or taller than its default by scaling its things
up there, by one factor that is never below one and changes with the box
without a jump, so that a box with four times the room holds fewer, bigger
things rather than four times as many. The page shows
width and height sliders for such a piece; its **live player**
(`index.html?player=1`, linked beside the playhead) shows the piece alone,
takes the window's box and recomposes as the window changes, without stopping.
A film's frame size cannot change while it plays, but its box can: declare
`reframe: [{ t, w, h }, ...]`, boxes at strictly increasing playheads, with
`size` the largest (max w by max h), which stays the frame. Either lay out
once per box from `state.reframe` and, in `draw`, move each element from its
place in layout `clock.box.from` to its place in `clock.box.to` by
`clock.box.u`, or, as `examples/refit.js` does, solve the piece frame by frame
along the list in a build stage, the box of each frame read from
`state.reframe`, so that a box change only rearranges what is there: never a
cut, and nothing emptied or laid out again. `clock.box` gives `{ w, h, x, y,
from, to, u }` either way. Replay follows the recipe's `reframe`. The live
player plays a timeline fitted whole instead of taking the window's box. Try
another timeline, written `t:WxH,t:WxH,...`, with the page's
`&reframe=0:1280x720,1:405x720` or `--reframe` on `npm run film` and
`npm run seeds`; `atBox` refuses by name one the piece cannot play.

**Each box is a new composition, not a crop.** Before you lay out a box,
decide what it must keep: whether what matters lies across the width or down
the height, and keep that whole at every box. Crop unevenly when one side
holds where the subject is heading. What a box adds says something: more of
the subject makes it the force, more of its surroundings makes the world the
force. Name what each added area means, or give it nothing that pulls the
eye. A subject left at its size in a much roomier box loses rank, so let it
grow there, or recompose around a telling detail, and keep its share of the
frame and its contrast first at every box; `examples/refit.js` scales its
things up in a roomier box. Keep what sets the action going at the same place
relative to the box, and when the box changes, anchor each element's move on
the point the action flows from. Each shape has its strengths: wide for space,
long horizons and numbers; tall for hierarchy, height and falls; square for
weight, sturdiness and the uncanny. Work against a shape when the beat needs
it: tall forms over tiny ones give height in a wide box, and dark masses at
its sides narrow it. Draw a contact sheet at each declared box with `--box`
and check that every cell reads as composed for its shape. A `reframe`
timeline changes the box with the feeling, narrowing over a beat that
confines and opening on the release, and holds it still around each change;
see [films](films.md#camera-and-framing).

**A film's `finish` can balance, enrich and disperse its colour.** Each part is
off unless declared, and the [piece API](../../../docs/apis/piece-api.md#film-finish)
has the ranges, the order and the costs:

- `grade.kelvin: { tempK, mix }` shows the frame under light of that
  temperature: below 6500 K warms, 6500 K changes nothing and above it cools.
  A camera's setting runs the other way. Each pixel keeps its luminance and
  CIE L\*, so the values hold. Black, white and the pure sRGB primaries keep
  their colour, and a grey near white takes little tint. A colour whose
  channel the balance raises is already full keeps its colour: `#ffe0b0` and
  `#ffff00` below 6500 K, `#b0e0ff` above it, and also `#00ffff` below it, so
  light colours never wash out. Below about 3000 K a near-pure blue's red of 1
  becomes many levels (`[1, 0, 246]` turns `[53, 0, 234]` at 2000 K), and the
  balance runs after `grain` and `bloom`, so deep blue gradients band and
  speckle violet there: keep their red at 0 or well above it, or stay at
  3000 K or above. For one colour rather than the frame, reuse
  the function that `kelvin(tempK, mix)` of `core/colour.js` returns;
  `kelvinLinear` is the same for linear light.
- `grade.vibrance` scales a colour's distance from its own grey by
  `1 + vibrance * (1 - saturation)`: dull colours move most, saturated ones
  least. Greys stay grey, and below 0 it drains dull colours first.
- `dispersion` moves red out and blue in, by a share of the distance from the
  middle of the frame. Red and blue meet at the middle and part most in the
  corners, where fine lines and small text break into colours first, so look at
  a corner at full size.

**Sharpen an image after resizing it, never before.** `sharpen(img, amount)` of
`core/image.js` returns a sharper copy for `show`, where no channel passes the
range of the 3 x 3 pixels around it, so no halo forms. A neighbour counts by
its alpha, in that range too, so a nearly invisible one changes almost
nothing. RGBA bytes are straight: a transparent pixel still stores a colour, and `sample` reads it. To
resize an image with alpha, weight each neighbour's colour, in linear light, by its filter weight
times its alpha and divide by the sum of those weights; filter alpha on its
own, and keep alpha 0 where no neighbour is visible. See
[reading an image](../../../docs/apis/piece-api.md#reading-an-image).

For a costly opaque per-pixel field, an author may add
`preview: { kind: 'webgpu-pixels', wgsl, uniforms }` to a raster-only piece.
Read the [WebGPU preview](webgpu.md) first: `draw` stays the CPU
implementation, and exports, contact sheets and replay stay on the CPU.
