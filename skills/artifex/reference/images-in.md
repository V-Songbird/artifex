---
type: knowledge
summary: "Reference for user-supplied input images in Artifex: packing with source/rights, core/image.js sampling/analysis, straight alpha, SVG guards, and digests."
related_files: ["skills/artifex/SKILL.md", "core/image.js", "core/piece.js", "docs/apis/piece-api.md", "docs/knowledge/command-line-tools.md"]
---

# Images in

Read with [the core skill](../SKILL.md) and [reading an image](../../../docs/apis/piece-api.md#reading-an-image) before declaring `images` (`npm --prefix "<library root>" run page -- --player "./my-piece.cjs"` compiles `reach()` + `.image.js` into one 0-dep HTML file; [replica mode](replica.md)'s no-`images` `<= 12`-point rule targets compact geometric studies only).

1. **Pack with source and rights.** In the caller's folder, run `npm --prefix "<library root>" run image -- "./photo.jpg" --source "<origin>" --rights "<owner and terms>"` ([turning an image into a module](../../../docs/knowledge/command-line-tools.md#turning-an-image-into-a-module-a-piece-declares)); both flags are required, and `.image.js` stays in the user's project. Declare `images: { photo: require('./photo.image.js') }`.
2. **Sample and analyse via `core/image.js` (`state.images.photo`).** Sample in `build` whenever derived geometry does not depend on the playhead:
   - `tone(img, u, v)` (`[0, 1]`) and `sample(img, u, v)` (`[r, g, b, a]` in `0..255`) over normalised `[0, 1]` coordinates.
   - `fit(img, [x, y, w, h], mode)` (`'cover'` default or `'contain'`) returns `[x, y, w, h]`; `show(g, img, ...fit(img, box))` draws pixels; `drawMesh(g, source, restMesh, points, opt)` warps an image or `OffscreenCanvas`/sprite across mesh triangles without seams; `inpaintMask(img, mask, opt)` fills masked holes; `sharpen(img, amount)` sharpens once in `build` after resizing ([sharpening and resizing](../../../docs/apis/piece-api.md#sharpening-and-resizing)).
   - `toneField(img, rect)` and `structureField(img, rect, { smooth })` bridge into `core/field.js` (`structureField` is an undirected orientation in `[0, 1]`; walk with `axial: true`).
   - `palette(img, k)` (`[{ colour, share }]`) and `values(img)` (`5/25/50/75/95%` lightness percentiles) extract position-free statistics.
   - `regions(img, n)` segments ~`n` colour blocks (`colour`, `share`, `centre`, `box`, `at(u, v)`). `inkRegions(inkMap, { gap })` extracts enclosed regions from a `core/maps.js` ink mask (`>= 0.5` ink; multiply `(1 - tone) * (alpha / 255)` so transparent black is not treated as ink; [regions of a line drawing](../../../docs/apis/piece-api.md#regions-of-a-line-drawing)).
   - `img.data` holds row-major straight (unpremultiplied) bytes (`channels`: `1`, `3` or `4`); weight linear RGB by `filterWeight * alpha` when resampling.
3. **Packing, SVG guard and provenance.** The `image` tool trims transparent RGBA margins (`trim: [x, y, tw, th]`, `--no-trim`) and stores lossless RFC 1951 deflate (`encoding: 'deflate'`, `--raw`), inflated synchronously via `inflateRaw` (`--width 384 --channels 1` shrinks tone-only inputs). Guard `show`/`drawMesh` behind `if (g.canvas)` when `outputs` includes `'vector'`. Manifests record source, rights and pixel digest (`replay` refuses mismatches); cite source and rights in header and handoff.
