# WebGPU pixel preview

Read with [the core skill](../SKILL.md) and the [GPU pixel ABI](../../../docs/apis/piece-api.md#optional-webgpu-pixel-preview) before declaring `preview`.

Raster-only pieces with heavy per-pixel fields may declare `preview: { kind: 'webgpu-pixels', wgsl, uniforms }`. The WGSL shader implements `artifexPixel(position: vec2f) -> vec3f` returning sRGB, receiving `(seed, time, size)` and `<= 16` `f32` uniforms. Keep `draw` as the complete CPU authority using the same `state.seed` and quantised `clock`; there is no JS-to-WGSL translation or arbitrary GPU buffer/texture binding API.

The viewer starts on CPU, marks GPU output approximate, caps preview dimensions at `4096` per axis and `8,294,400` pixels, and falls back to CPU on missing/software adapters, limit refusals, errors, timeouts or device loss. CLI exports (`still`, `film`), page exports, sheets (`seeds`) and `replay` run on CPU by default; programmatic callers may opt into headless `rgba16float` GPU rendering via `createHeadlessGpu`, `drawFrame.gpu(..., { gpu })` or `exportFilm(..., { gpu })` (lazy-loaded on demand; failing closed unless `fallback: 'cpu'` or `gpuFallback: 'cpu'`). Compare native CPU vs GPU frames directly before claiming parity or speedup.
