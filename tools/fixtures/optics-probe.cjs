// optics-probe -- neutral geometric/DSP timeline fixture with WebGPU preview
// exercising armature, deform, camera, solid, raster3d, maps, particles,
// captions, instruments, score, and piece.preview.
'use strict';

const { rng } = require('../../core/rand.js');
const { pose, project } = require('../../core/armature.js');
const { shapeMesh, deformer } = require('../../core/deform.js');
const { rig } = require('../../core/camera.js');
const { cylinder, place, camera, outlines } = require('../../core/solid.js');
const { createTexture, solidToMesh, createRenderer } = require('../../core/raster3d.js');
const { noise, shade, toImage } = require('../../core/maps.js');
const { particles } = require('../../core/particles.js');
const { timeCaptions, wrapCaption } = require('../../core/captions.js');
const { play: playNote } = require('../../core/instruments.js');
const { euclid, scale } = require('../../core/score.js');
const { sumInto, hertz } = require('../../core/sound.js');
const font = require('../../core/stroke-font.js');

const W = 480, H = 300, DUR = 1, HZ = 12;
let cachedRenderer = null;
function getRenderer(w, h) {
  const key = `${w}x${h}`;
  if (!cachedRenderer || cachedRenderer.key !== key) cachedRenderer = { key, r: createRenderer(w, h, { shadowSize: 64 }) };
  return cachedRenderer.r;
}

const WGSL = `
fn artifexPixel(position: vec2f) -> vec3f {
  let uv = position / vec2f(artifex.size);
  let tilt = artifex.values[0].x;
  let gain = artifex.values[0].y;
  let phase = artifex.values[0].z + artifex.time.y * 6.2831853;
  let wave = 0.5 + 0.5 * sin((uv.x * 14.0 + uv.y * tilt * 8.0) + phase);
  let band = clamp(0.18 + gain * 0.65 * wave, 0.0, 1.0);
  return vec3f(0.10 + 0.25 * band, 0.14 + 0.45 * band, 0.22 + 0.55 * band);
}
`;

module.exports = {
  name: 'optics-probe',
  size: { w: W, h: H },
  outputs: ['raster'],
  time: { duration: DUR, hz: HZ },
  seed: 5,
  params: {
    tilt: { min: -0.8, max: 0.8, value: 0.25, meaning: 'elevation tilt angle controlling the optical axis and linkage' },
    gain: { min: 0.2, max: 1.0, value: 0.6, meaning: 'amplitude multiplier applied to surface relief and harmonic level' },
  },
  state: () => ({ camRig: null, mesh: null, bendFn: null, stream: null, cues: { captions: [] }, notes: null, tex: null, relief: null, phase: 0 }),
  build: [
    ['prepare relief map texture, optics rig and score', (s) => {
      const R = rng(s.seed);
      s.phase = R('optics', 'phase', 0) * Math.PI * 2;
      const lit = shade(noise(R, 24, 16, { scale: 5, octaves: 2, name: 'relief' }), { azimuth: 0.7 + s.params.tilt, elevation: 0.6 });
      s.relief = lit.data;
      s.tex = createTexture(toImage(lit, ['#1a2230', '#96b4d4']));
      s.camRig = rig({ focal: 400, frame: [0, 0, W, H], moves: [[DUR, [-14 * (R('cam', 'dx', 0) - 0.5), 8, 20, -0.05]]] });
      s.mesh = shapeMesh([[190, 90], [270, 90], [270, 185], [190, 185]], 40);
      s.bendFn = deformer(s.mesh);
      s.stream = particles(R, { length: DUR, rate: 16, position: [125, 145], speed: [24, 62], life: [0.4, 0.8] });
      const wrappedA = wrapCaption(`OPTICS ${s.seed} BAND A`, 92);
      const wrappedB = wrapCaption(`OPTICS ${s.seed} BAND B`, 92);
      s.cues = {
        captions: timeCaptions([
          { lines: wrappedA.lines, start: 0, end: 0.5 },
          { lines: wrappedB.lines, start: 0.5, end: DUR },
        ], { duration: DUR, minDuration: 0.45 }),
      };
      const pattern = euclid(3, 8, s.seed % 3);
      const pitches = scale((s.seed + 2) % 12, 'lydian');
      s.notes = pattern.map((hit, i) => (hit ? { at: (i / 8) * DUR, midi: 60 + pitches[i % pitches.length] } : null)).filter(Boolean);
    }],
  ],
  preview: {
    kind: 'webgpu-pixels',
    wgsl: WGSL,
    uniforms: (s) => [s.params.tilt, s.params.gain, s.phase, 0],
  },
  draw(g, s, _t, clock) {
    const sec = clock.seconds;
    g.fillStyle = '#121722';
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 16; i++) {
      const v = s.relief[i * 12] * s.params.gain;
      g.fillStyle = `rgb(${Math.round(32 + 70 * v)}, ${Math.round(52 + 95 * v)}, ${Math.round(78 + 110 * v)})`;
      g.fillRect(24 + i * 27, 24, 22, 14 + 18 * v);
    }
    const m = s.camRig.planeAt(sec, 0);
    g.save();
    if (m) g.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    const a = s.params.tilt + 0.35 * Math.cos(sec * Math.PI * 2 + s.phase);
    const proj = project(pose([42, 155, 0], { forward: [1, 0, 0], side: [0, 0, 1] }, [
      { length: 54, radius: [6, 5], bend: a, twist: 0.25 * sec },
      { length: 44, radius: [5, 3], bend: -0.7 * a, twist: 0.1 * sec },
    ]), { view: [0, 0, 1], centre: [0, 0, 0] });
    g.strokeStyle = '#89d4cf';
    g.lineWidth = 2.8;
    for (const seg of proj.segments) {
      g.beginPath(); g.moveTo(seg.a[0], seg.a[1]); g.lineTo(seg.b[0], seg.b[1]); g.stroke();
    }
    const tip = proj.segments[1].b;
    const pts = s.bendFn([
      [s.mesh.outline[0], [190 + (tip[0] - 155) * 0.1, 90 + (tip[1] - 155) * 0.1]],
      [s.mesh.outline[2], [270 + 8 * s.params.gain * Math.sin(sec * Math.PI * 2), 185]],
    ]);
    g.strokeStyle = '#f0c674';
    g.lineWidth = 2;
    g.beginPath();
    s.mesh.outline.forEach((idx, i) => g[i ? 'lineTo' : 'moveTo'](pts[idx][0], pts[idx][1]));
    g.closePath();
    g.stroke();
    g.restore();
    const cyl = place(cylinder(1.0, 2.0, { sides: 14 }), { rotate: [0.4 + s.params.tilt, sec * 1.2 + s.phase * 0.2, 0] });
    const cam3d = camera({ eye: [0, -6.0, 2.2], target: [0, 0, 0], focal: 92, frame: [0, 0, 120, 90] });
    const ren = getRenderer(120, 90);
    ren.render([solidToMesh(cyl, { color: '#9ab4cf', texture: s.tex })], cam3d, { frame: [0, 0, 120, 90] });
    ren.present(g, 330, 86, 120, 90);
    g.strokeStyle = '#cfe0f0';
    g.lineWidth = 1.4;
    for (const seg of outlines([cyl], cam3d)) {
      g.beginPath();
      seg.points.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](330 + p[0], 86 + p[1]));
      g.stroke();
    }
    g.fillStyle = '#e58c73';
    for (const p of s.stream.at(sec)) {
      g.beginPath(); g.arc(p.x, p.y, 2.2, 0, Math.PI * 2); g.fill();
    }
    const cue = s.cues.captions.find((c) => sec >= c.start && sec < c.end);
    if (cue) {
      g.strokeStyle = '#dce4ee'; g.lineWidth = 1.4;
      cue.lines.forEach((line, i) => font.text(g, line, 24, 242 + i * Math.ceil(font.leading * 13), 13));
    }
  },
  sound(ctx, s, timeline) {
    const R = rng(s.seed);
    const out = ctx.createGain();
    out.gain.value = 0.65 * s.params.gain;
    out.gain.setValueAtTime(out.gain.value, Math.max(0, timeline.duration - 0.1));
    out.gain.linearRampToValueAtTime(0, timeline.duration);
    const voices = s.notes.map((n, i) => playNote(ctx, R, `opt ${i}`, n.at, 'vibraphone', { pitch: hertz(n.midi), length: 0.22, level: 0.32, pan: (i % 2 ? -0.2 : 0.2) }));
    sumInto(ctx, voices, out);
    out.connect(ctx.destination);
  },
};
