---
type: knowledge
summary: "Technical workflow for Artifex replica mode: explicit-request study of a reference PNG using reference measurement, containment/hole loop fitting, and pixel-level --compare scoring without embedding the reference."
related_files: ["skills/artifex/SKILL.md", "tools/measure-reference.js", "tools/contact-sheet.js", "tools/still-cli.js", "core/geom.js"]
---

# Replica mode

Read with [the core skill](../SKILL.md) before making a replica (a piece built to match one reference image as a named study or mark-calibration target; to use an image directly as piece data, see [images in](images-in.md)).

1. **Explicit request and provenance.** Enter replica mode only when the user explicitly asks to copy/study an image or calibrate a style pack's marks from it. Record replica status, work title, creator and source/rights in the piece header; keep replicas in the user's project, never in library `examples/`, and never declare the reference in `images`.
2. **Measure regions (`measure`).** Run `npm --prefix "<library root>" run measure -- "./ref.png" --out "./ref.json"` ([measuring a reference image](../../../docs/knowledge/command-line-tools.md#measuring-a-reference-image)), set piece `size` to the report's `size` (1 design unit = 1 pixel), and raise `--tolerance` to simplify outlines. Paint regions outer-to-inner by containment rather than `share`. Outlines marked `hole: true` bound interior cutouts rather than fills of that region's colour; cut transparent holes out of the enclosing fill in a single path (`g.beginPath()`, outer loop + hole loops via `moveTo`/`lineTo`/`closePath`, then `g.fill('evenodd')` or `g.save()` / `g.clip('evenodd')` / `g.restore()`; see [holes](../../../docs/knowledge/command-line-tools.md#holes)).
3. **Fit compact parametric shapes.** Author `<= 12` control points per region (splitting complex regions into named sub-shapes) and draw with `fill(g, spline(pts, 1, { corners, close: true }))` or `bezier(path, 1, true)` ([geometry and fields](geometry-fields.md); do not paste raw `measure` point dumps or use `outline(..., { closed: true })`, which strokes a ring). Re-run `measure` on the rendered PNG to confirm `hole: true` and `transparent` counts match.
4. **Score and converge (`seeds --compare`).** Render `npm --prefix "<library root>" run still -- "./replica.cjs" --out "./replica.png"` and evaluate `npm --prefix "<library root>" run seeds -- --compare "./replica.png" "./ref.png" --json` ([comparing a render with a reference](../../../docs/knowledge/command-line-tools.md#comparing-a-render-with-a-reference)). Refine the `worst` cell region, keeping edits that reduce `off`, stopping once two consecutive iterations each reduce `off` by `< 10%` (or hit a user target), and inspect 100% crops (`--loupe`).
