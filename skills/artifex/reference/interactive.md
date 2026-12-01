---
type: knowledge
summary: "How to design an Artifex piece that answers a person: state first and changed only in step, ticks instead of a timeline, reactions planned as contacts with a sound cue, the margin that watches the game, keys and a drawn focus mark beside the pointer, describe for a screen reader, reduced motion, flashes the player can cause, frame cost while playing, and checking a session by its saved file, film, still and time strip."
related_files: ["skills/artifex/SKILL.md", "docs/apis/piece-api.md", "core/play.js", "core/flash.js", "core/sound.js", "core/layer.js", "examples/noughts.js", "tools/build-page.js"]
---

# Interactive pieces

Read this with [the core skill](../SKILL.md) when a piece declares `play`.
The contract, the session file and the commands are in
[the piece API](../../../docs/apis/piece-api.md#interactive-pieces); this page
is how to make such a piece good. The example `noughts` is one, small enough
to read whole.

## Contents

- [State first](#state-first)
- [Ticks, not a timeline](#ticks-not-a-timeline)
- [Reactions are contacts](#reactions-are-contacts)
- [The whole frame answers](#the-whole-frame-answers)
- [Keys, focus and words](#keys-focus-and-words)
- [Reduced motion](#reduced-motion)
- [Flashing](#flashing)
- [Frame cost](#frame-cost)
- [Check it from a saved session](#check-it-from-a-saved-session)

## State first

Write down what the state holds before any drawing: whatever the person's
input changes and when it changed, such as whose turn it is in a game, where
each placed thing sits in a toy, or what a tool has drawn so far. Every change happens in `play.step`, one
tick at a time, from the inputs of that tick and the seeded source `R`. `draw`
only looks, so it can be called at any time between ticks and in any order,
as an export does.

Keep the tick each thing happened on (`{ cell, who, tick }`), not a flag that
something is happening. `draw` then works out how far along each change is
from `t`, and the same state draws every moment of it.

A choice the piece makes for itself, an opponent's move or a gust, comes from
`R` with an address that never repeats, such as `R('reply', 'pick', move)`. A
wall clock, `Math.random` or the device makes a session that does not run
again.

## Ticks, not a timeline

A session has no length: it lasts as long as somebody plays. Time is `tick /
hz` seconds, 60 ticks a second unless the piece says otherwise. Give each
change a length in ticks and draw it growing over them: a mark drawn over a
third of a second (20 ticks) reads as drawn, one that appears at once reads as
stamped. A reply that waits half a second reads as thought about.

## Reactions are contacts

Plan each answer as a film plans a contact: the thing touched reacts, on the
tick it was touched, and the reaction carries a sound. Push the sound as a cue
onto `state.cues.sounds` in the same `step` that makes the change, with the
tick it plays at; the page plays it at once and the film renders it at that
tick. Give each cue its own `name`, or two cues share their noise.

Pick the voice from what is touched, as [sound](sound.md) says: a pen on paper
is noise through a few high modes (`shaker`) or stick-slip `friction`, a knock
is `impact` (`material: 'wood'`, `hardness`), a swift swipe is `wind` with a
`speed` curve, liquid is `bubble`, an arcade blip is `chip`, and a phrase is
`pluck`, `formant`, `bowed`, `reed` or `voice`. Start every interactive cue on
its first sample (under 1 ms onset, within the 20 to 70 ms touch-feedback
budget), keep pitched interface earcons in 150 Hz to 5 kHz with notes at least
30 ms long (82.5 ms in longer figures, first note slightly louder and last note
longer), move upward for opening, starting or confirming and downward for
closing, cancelling or going back (mirroring confirm and back on one motif),
and reserve 30 to 150 Hz `tremolo` roughness for refused or invalid actions.
Keep frequent small cues (`hover`, `tick`) dry and 6 to 9 dB under rare reward
cues; give the moment that matters most, such as winning a round, the fuller
layered sound and a little of the room (`wet`).

## The whole frame answers

What makes a played picture charming is often outside the part that is
played: something at the edge of the frame that answers too. It reads the
same state: a shape that leans toward the last pointer position, a change as
the turn or the mode changes, a reaction when it is pressed itself. Keep it to
one or two such things, each with a few clear states, and let every state come
from the session rather than from a timer.

## Keys, focus and words

Every action a pointer can take needs a key path. Arrows move a cursor;
Enter or Space acts under it. The piece draws its own focus mark, in its own
medium, while the keys are in use, and hides it when the pointer takes over.

`play.describe(state)` returns one sentence the page announces when it
changes: what the person can do now, what has changed, what is where, and
where the cursor is when the keys are in use. Write it for someone who cannot
see the picture.

## Reduced motion

`clock.reducedMotion` is true when the player asked for reduced motion. Hold
still what moves on its own, such as a slow turn or a bob; keep what the
player's input moves, since that is the piece answering. The saved session keeps the flag,
so its film shows what was played.

## Flashing

The [flash limit](films.md#what-every-scene-holds), three flashes a second,
applies to what the player sees. While a piece is played, in the page or its
live player, nothing counts flashes. The
[flash count](../../../docs/apis/piece-api.md#the-exports-flash-count) comes
only with a saved session's film (`npm run film` with `--session`), the only
film an interactive piece has. A film over the limit is still saved: the
summary line warns, and `flashes` in `<film>.mp4.json` holds the count.
`npm run still` and `npm run seeds` draw a session but count nothing.

**Warning: testing for flashes can cause seizures.** Making a piece flash on
screen, which happens before anything is counted, or watching that session's
film can cause one. Nobody who is or may be photosensitive should do either, or
be able to see the screen. Judge the result by the reported count, not by
watching.

**What the count covers.** It covers one session's inputs, seed, parameters
and length. A session that tries to cause flashes tells more than a calm one:
fast and slow input both ways, with stops, quick reversals and repeated
presses, over the strongest contrast, fine and coarse. The film draws one frame
a tick, by default with its long edge at 1920 pixels or more. The page also
draws between ticks, at the display's rate and its own size, and drops time
after a stall, so fine detail and what changes between ticks can look
different in play. A low count does not prove that play is safe.

**What can flash.** When input turns or drags a pattern, many pixels can
change at once, so fine and coarse patterns can both flash. Stops and quick
reversals can add flashes to a steady move. More speed can raise the count or
lower it, so the fastest move is not always the worst. The count first
shrinks each frame to at most 300 pixels on its long edge. Fine, even detail
can average out there; uneven detail and the shimmer of a texture
[read once per pixel](materials.md#a-texture-a-piece-samples-itself) can
remain. Repeated input can also flash: one large change in brightness, or
into or out of saturated red, can be harmless once, but not on every press.

**What can lower it.** Each change below acts on one cause, and none proves the
result. After any of them, export the same saved session again, which plays
its inputs through the changed piece:

- Average a texture over each pixel's footprint. This helps most with detail
  much finer than a pixel; broad light and dark areas still change.
- Lower the luminance contrast of fine detail. Or, as it moves faster, fade it
  towards its own mean luminance, not towards the ground, black or white:
  changing an area's mean can add a flash each time the motion stops and
  starts. Ease the fade slowly in and out, so stops and reversals do not switch
  it quickly: a quick switch can flash even with the mean held. Coarse detail
  can count the same until each swing falls below the count's threshold.
  Saturated red is counted separately, so it can still flash.
- Bound the motion in `play.step`: the most it moves in a tick, times
  `play.hz`, is its top speed. Moves within a tick fold to the last, but that
  one can still jump any distance; easing towards the pointer by a bounded
  step limits the jump, and the picture follows late. A slower move can also
  count more, so try several speeds.
- Change a smaller area at once, return more slowly, or limit how many
  reactions to repeated input can overlap.

`clock.reducedMotion` is only a flag: when it is true, the piece should hold
still what moves on its own. What the input moves stays, so reduced motion
alone does not limit the flashes the player causes.

## Frame cost

The page draws every animation frame, so a frame over about 10 ms makes the
input feel late. Keep what never changes, the paper and the board, in one
`layer`; it is drawn twice and then put back as a copy. What settled for good
can go on a `sprite` keyed by how many things have settled. Draw only what moves
or grows each frame. Measure a played frame in the page before adding detail.

## Check it from a saved session

Play it in the page (`npm --prefix "<library root>" run page -- "./my-piece.cjs"`),
then **save session**. Everything that judges a film then judges the session:

- `npm --prefix "<library root>" run film -- "./my-piece.cjs" --session <file>`
  makes its film with sound and counts the session's [flashes](#flashing), and
  `npm --prefix "<library root>" run replay -- <film>` checks it.
- `npm --prefix "<library root>" run still -- "./my-piece.cjs" --session <file> --at <seconds>`
  makes one frame.
- `npm --prefix "<library root>" run seeds -- "./my-piece.cjs" --frames 12 --session <file> --sound --png`
  lays its frames out as a time strip, so you can see every change grow and
  every reaction land.

Look at the strip at readable size before calling the piece done.
