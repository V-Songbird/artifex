---
type: knowledge
summary: "Says what Artifex is for: why it exists, its mission and vision, the four promises and how each is judged, what it makes, what it refuses to do, and the rule for adding anything; read before proposing, adding or removing a feature."
related_files: ["README.md", "AGENTS.md", "skills/artifex/SKILL.md", "docs/CONTRIBUTING.md", "docs/knowledge/subject-neutrality.md", "docs/knowledge/verification-culture.md", "tests/promise.test.js"]
---

# What Artifex is

Artifex is the workshop where a coding agent makes pictures, animations and films. You ask in a sentence and receive a finished, checked file. When you ask for a change, what you named changes and the rest stays.

This page says why it exists, what belongs in it and how to judge it. The rest of the repository answers to it.

## Why it exists

A coding agent can already draw with code, and a strong one can finish a film alone. What it does not have is a workshop, so every request starts from nothing:

- **It makes the tools first.** A way to draw, to make sound, to write the file and to look at its own frames, set up again for each request and thrown away after it.
- **It checks what it remembers to check.** An empty frame, a soundtrack too quiet to hear or a flash that is not safe gets through when nobody thought of it.
- **A correction stays small only by care.** Ask for twenty more leaves and, when one running list of random numbers feeds the whole drawing, every bird in the sky jumps too. Nothing says so unless somebody compares.
- **The program often stays behind.** You receive a file. When what made it was left in a temporary folder, the picture you approved last month cannot be drawn again, and changing one thing in it means repairing the finished file.

Artifex exists so that the tools, the checks and the program are there before you ask and stay when the work is delivered. What to draw, and whether it is any good, belongs to the person who asked.

## Mission

Let anyone who can describe a picture, an animation or a film get it finished by their agent, and stay in control of it afterwards.

## Vision

Asking for art becomes as dependable as asking for code: you can review it, correct one thing, and make it again years later.

## The four promises

| When | What you get | How it is judged |
| --- | --- | --- |
| **You ask** | A finished file in the format you wanted, looked at and measured before you open it | A new agent, given one sentence and no manual, has to deliver it on the first try |
| **You correct it** | What you named changes, and the reply says what stayed the same | The marks, pixels, frames and sound outside the change are equal |
| **You come back** | Any version you saved, the picture and its program, ready to continue from | The restored folder equals the saved one, file by file |
| **You doubt it** | A file that holds its own recipe, and a redraw from its program that tests it | An altered file fails `artifex replay`, which compares every byte of an SVG, every pixel of a PNG within a small tolerance and [a sample of a film](output-formats.md#replaying-a-saved-file) |

These four are the whole product. A feature that improves none of them does not belong here, however good it is.

## What it makes

| Work | Delivered as |
| --- | --- |
| Picture | PNG or SVG |
| Pen plotter sheet | SVG in centimetres or inches, one layer per pen |
| Animation | MP4, or a page that plays it |
| Film with sound | MP4 |
| Self-contained page | One HTML file that loads nothing else |
| Interactive piece | One HTML file, and a film of a recorded session |
| 3D object | Any of the above, or a GLB model |
| New takes of a recorded sound | WAV files |

A GLB model holds no recipe, so keep the piece that wrote it. Neither does a WAV, so keep the recording and the command.

[`tests/promise.test.js`](../../tests/promise.test.js) works from a folder outside the library: it makes each of these that Node can draw alone, lives the four promises and plants the fault each one prevents. It runs the commands itself, so whether a new agent manages it on the first try is judged by trial, not by this test. `npm run browser` makes PNG and MP4 files in a real browser and checks them.

## What it does not do

- **Generate images with a model.** Every mark comes from code you can read and change.
- **Edit footage.** It makes films. It does not cut, grade or caption video that somebody recorded.
- **Invent a sound from a description.** New takes start from a recording you supply. A film's own sound is written in its piece.
- **Give you an editor to click in.** You talk to your agent. The controls on a page are for looking and for choosing values.
- **Decide taste.** It assumes no subject and prescribes no composition, palette, story or mood; see [subject neutrality](subject-neutrality.md). A style worth keeping is packed and installed as a [style pack](../apis/style-packs.md), never built in.
- **Promise cheaper, faster or prettier.** Those depend on the agent, the request and the eye of whoever looks.

## How it is built

1. **The agent is the user.** One command carries the whole intent. Its reply shows the effect, says what was not checked and names the next step.
2. **The same recipe draws the same picture.** The library gives every random number an address, so a piece that uses them can add one thing without moving another.
3. **Tools check facts, people judge art.** A tool may say that a frame is empty, a film flashes or a file does not match its recipe. It never scores a picture.
4. **Unknown is not a pass.** What could not be measured is reported as unknown.
5. **Nothing to install and nothing sent away.** Node and the browser already on the machine, with no account, service or dependency.
6. **A delivery carries only what it uses.** A page holds the modules its piece reaches and no more.

## What may be added

Name the promise it improves and show the improvement against doing without it. Then:

- **A function in `core/`** needs all four: it fixes a fault seen in finished pieces, or makes possible something within [what Artifex makes](#what-it-makes) that a piece cannot do well today; no existing function solves it in about ten lines; writing it correctly by hand is long or has a known trap; and an agent uses it when one line names it. That no piece uses it yet is not a reason to refuse it.
- **A command or an option** replaces steps that agents already take by hand.
- **A check** measures a fact and fails on a planted fault.
- **A style** is never added to the library. It is a style pack.

An idea that does not pass is dropped, and whoever proposed it is told why and what would reopen it.

`main` is the only line of development. An experiment stays out of the repository until it passes; then it lands whole, with its tests and its documentation.

## Limits to know before you rely on it

- A piece is a program, and the library cannot prove that arbitrary drawing code is pure. `artifex replay` tests the file instead, and needs the unchanged program and the version of Artifex that made it.
- The same source, machine and browser draw the same picture; a GPU may move a few pixels by a few levels. Other browsers can differ. See [verification limits](verification-culture.md).
- SVG files and pages need only Node. PNG and MP4 files need Microsoft Edge on the machine, or Chrome or Chromium, where saving films has not been tested.
- The checks find empty frames, flashes, broken recipes and faults in the contract. They cannot say whether the picture is good, so look at it.

## Where to go next

- Use it: the [README](../../README.md).
- Write a piece: the [piece API](../apis/piece-api.md).
- Change the project: [contributing](../CONTRIBUTING.md).
