---
type: knowledge
summary: "Workflow for Artifex replica mode: explicit-request compact geometric/emblem study of a reference image via measure, hole-aware spline fitting, and --compare scoring."
related_files: ["skills/artifex/SKILL.md", "tools/measure-reference.js", "tools/contact-sheet.js", "tools/still-cli.js", "core/geom.js"]
---

# Replica mode

Read with [the core skill](../SKILL.md) for compact geometric/emblem studies of one reference image (`npm --prefix "<library root>" run page -- --player "./replica.cjs"` compiles `reach()` into one 0-dep HTML file; to sample or composite user images directly, declare `images` per [images in](images-in.md)).

1. **Explicit request and provenance.** Enter replica mode only when the user explicitly asks to copy/study an image or calibrate a style pack's marks from it. Record replica status, work title, creator and source/rights in the piece header; keep replicas in the user's project, never in library `examples/`, and never declare the reference in `images`.
2. **Measure regions (`measure`).** Run `npm --prefix "<library root>" run measure -- "./ref.jpg" --out "./ref.json"` (`.png` in Node; `.jpg`/`.webp`/ICC via Edge; optional `--regions N` adds OKLab superpixel `curves`, `holes`, `[shadow, mid, lit]` `ramp` and `orientation`; [measuring a reference image](../../../docs/knowledge/command-line-tools.md#measuring-a-reference-image)), set piece `size` to `report.size`, and raise `--tolerance` to simplify outlines. Paint regions outer-to-inner by containment rather than `share`. Outlines marked `hole: true` bound interior cutouts; cut transparent holes out of the enclosing fill in one path (`g.beginPath()`, outer + hole loops, then `g.fill('evenodd')` or `g.clip('evenodd')`; see [holes](../../../docs/knowledge/command-line-tools.md#holes)).
3. **Fit compact parametric shapes (emblems/studies only).** Author `<= 12` control points per region (splitting complex regions) via `fill(g, spline(pts, 1, { corners, close: true }))` or `bezier(path, 1, true)` ([geometry and fields](geometry-fields.md); never paste raw `measure` dumps or use `outline(..., { closed: true })`). Re-run `measure` on the rendered PNG to confirm `hole: true` and `transparent` counts match.
4. **Score and converge (`seeds --compare`).** Render `npm --prefix "<library root>" run still -- "./replica.cjs" --out "./replica.png"` and evaluate `npm --prefix "<library root>" run seeds -- --compare "./replica.png" "./ref.png" --json` ([comparing a render with a reference](../../../docs/knowledge/command-line-tools.md#comparing-a-render-with-a-reference)). Refine the `worst` cell region, keeping edits that reduce `off`, stopping once two consecutive iterations each reduce `off` by `< 10%` (or hit a user target), and inspect 100% crops (`--loupe`).
