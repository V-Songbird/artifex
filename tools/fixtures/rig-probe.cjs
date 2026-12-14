// rig-probe -- neutral geometric/DSP smoke fixture exercising armature, deform,
// camera, solid, raster3d, particles, captions, instruments, and score.
'use strict';

const { rng } = require('../../core/rand.js');
const { pose, project } = require('../../core/armature.js');
const { shapeMesh, deformer } = require('../../core/deform.js');
const { rig } = require('../../core/camera.js');
const { box, place, camera, outlines } = require('../../core/solid.js');
const { solidToMesh, createRenderer } = require('../../core/raster3d.js');
const { particles } = require('../../core/particles.js');
const { timeCaptions } = require('../../core/captions.js');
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

module.exports = {
  name: 'rig-probe',
  size: { w: W, h: H },
  outputs: ['raster'],
  time: { duration: DUR, hz: HZ },
  seed: 3,
  params: {
    bend: { min: -0.9, max: 0.9, value: 0.35, meaning: 'angular deflection in radians applied along the articulated test linkage' },
    density: { min: 8, max: 32, value: 18, meaning: 'emission rate per second for the deterministic radial particle stream' },
  },
  state: () => ({ camRig: null, mesh: null, bendFn: null, stream: null, cues: { captions: [] }, notes: null, jitter: 0 }),
  build: [
    ['solve rig, deformer, solid, particles and score', (s) => {
      const R = rng(s.seed);
      s.jitter = (R('rig', 'phase', 0) - 0.5) * 0.5;
      s.camRig = rig({ focal: 420, frame: [0, 0, W, H], moves: [[DUR, [18 * (R('cam', 'x', 0) - 0.5), 10 * (R('cam', 'y', 0) - 0.5), 24, 0.06]]] });
      s.mesh = shapeMesh([[185, 95], [275, 95], [275, 195], [185, 195]], 45);
      s.bendFn = deformer(s.mesh);
      s.stream = particles(R, { length: DUR, rate: s.params.density, position: [130, 150], speed: [28, 72], life: [0.35, 0.75] });
      s.cues = {
        captions: timeCaptions([
          { text: `RIG A ${s.seed}`, start: 0, end: 0.5 },
          { text: `RIG B ${s.seed}`, start: 0.5, end: DUR },
        ], { duration: DUR, minDuration: 0.45 }),
      };
      const pattern = euclid(4, 8, s.seed % 4);
      const pitches = scale(s.seed % 12, 'dorian');
      s.notes = pattern.map((hit, i) => (hit ? { at: (i / 8) * DUR, midi: 60 + pitches[i % pitches.length] } : null)).filter(Boolean);
    }],
  ],
  draw(g, s, _t, clock) {
    const sec = clock.seconds;
    g.fillStyle = '#141820';
    g.fillRect(0, 0, W, H);

    const m = s.camRig.planeAt(sec, 0);
    g.save();
    if (m) g.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    const a = s.params.bend + 0.4 * Math.sin(sec * Math.PI * 2 + s.jitter);
    const chain = pose([42, 150, 0], { forward: [1, 0, 0], side: [0, 0, 1] }, [
      { length: 58, radius: [7, 5], bend: a, twist: 0.2 * sec },
      { length: 48, radius: [5, 3], bend: -a * 0.8, twist: -0.15 * sec },
    ]);
    const proj = project(chain, { view: [0, 0, 1], centre: [0, 0, 0] });
    g.strokeStyle = '#7ec8e3';
    g.lineWidth = 3;
    for (const seg of proj.segments) {
      g.beginPath();
      g.moveTo(seg.a[0], seg.a[1]);
      g.lineTo(seg.b[0], seg.b[1]);
      g.stroke();
      g.fillStyle = '#e8eef5';
      g.beginPath();
      g.arc(seg.b[0], seg.b[1], 4, 0, Math.PI * 2);
      g.fill();
    }

    const tip = proj.segments[1].b;
    const o0 = s.mesh.outline[0];
    const o2 = s.mesh.outline[Math.floor(s.mesh.outline.length / 2)];
    const pts = s.bendFn([
      [o0, [185 + (tip[0] - 160) * 0.12, 95 + (tip[1] - 150) * 0.12]],
      [o2, [275 + 10 * Math.cos(sec * Math.PI * 2), 195 + 8 * Math.sin(sec * Math.PI * 2)]],
    ]);
    g.strokeStyle = '#e6b86a';
    g.lineWidth = 2;
    g.beginPath();
    s.mesh.outline.forEach((idx, i) => g[i ? 'lineTo' : 'moveTo'](pts[idx][0], pts[idx][1]));
    g.closePath();
    g.stroke();
    g.restore();

    const solidObj = place(box([1.8, 1.8, 1.8]), { rotate: [0.35 + sec * 1.1, 0.4 + s.params.bend, s.jitter] });
    const cam3d = camera({ eye: [0, -6.2, 2.4], target: [0, 0, 0], focal: 96, frame: [0, 0, 120, 90] });
    const ren = getRenderer(120, 90);
    ren.render([solidToMesh(solidObj, { color: '#7898b8' })], cam3d, { frame: [0, 0, 120, 90] });
    ren.present(g, 330, 80, 120, 90);
    g.strokeStyle = '#d4e2f0';
    g.lineWidth = 1.5;
    for (const seg of outlines([solidObj], cam3d)) {
      g.beginPath();
      seg.points.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](330 + p[0], 80 + p[1]));
      g.stroke();
    }

    g.fillStyle = '#f28b66';
    for (const p of s.stream.at(sec)) {
      g.beginPath();
      g.arc(p.x, p.y, 2.4, 0, Math.PI * 2);
      g.fill();
    }

    const cue = s.cues.captions.find((c) => sec >= c.start && sec < c.end);
    if (cue) {
      g.strokeStyle = '#d8dee9';
      g.lineWidth = 1.4;
      font.text(g, cue.text, 24, 260, 14);
    }
  },
  sound(ctx, s, timeline) {
    const R = rng(s.seed);
    const out = ctx.createGain();
    out.gain.value = 0.7;
    out.gain.setValueAtTime(0.7, Math.max(0, timeline.duration - 0.1));
    out.gain.linearRampToValueAtTime(0, timeline.duration);
    const voices = s.notes.map((n, i) => playNote(ctx, R, `rig ${i}`, n.at, 'marimba', {
      pitch: hertz(n.midi), length: 0.18, level: 0.35, pan: (i % 2 ? 0.25 : -0.25),
    }));
    sumInto(ctx, voices, out);
    out.connect(ctx.destination);
  },
};
