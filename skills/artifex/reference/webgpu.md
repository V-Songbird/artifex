---
type: knowledge
summary: "Technical ABI and limits for the optional WebGPU pixel preview on raster-only Artifex pieces."
related_files: ["skills/artifex/SKILL.md", "core/webgpu-preview.js", "docs/apis/piece-api.md"]
---

# WebGPU pixel preview

Read with [the core skill](../SKILL.md) and the [GPU pixel ABI](../../../docs/apis/piece-api.md#optional-webgpu-pixel-preview) before declaring `preview`.

Raster-only pieces with heavy opaque per-pixel fields may declare `preview: { kind: 'webgpu-pixels', wgsl, uniforms }`. The WGSL shader implements `artifexPixel(position: vec2f) -> vec3f` returning encoded sRGB, receiving fixed `(seed, time, size)` bindings and at most 16 `f32` uniforms. Keep `draw` as the complete CPU reference implementation using the same solved `state.seed` and quantised `clock`; there is no automatic JS-to-WGSL translation or arbitrary GPU buffer/texture binding API.

The viewer starts on CPU, labels GPU rendering as approximate, caps preview dimensions at `4096` per axis and `8,294,400` total pixels, and falls back automatically to CPU on missing/software adapters, device-limit refusals, compile/render errors, timeouts or device loss. All exports (`still`, `film`), contact sheets (`seeds`) and `replay` checks run exclusively on CPU. Compare native browser CPU vs GPU frames directly before claiming visual parity or speedup.
