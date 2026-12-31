'use strict';

// One scene traced twice, on the left by the processor and on the right by the
// graphics card. It refuses to be drawn when the two halves part, so this is the
// check of skills/artifex/styles/render-gpu.js in a real browser:
//   node tools/still-cli.js ./tests/fixtures/scene-card.cjs --out out/scene-card.png
// A browser without a card has nothing to check, and that is refused as well.

const { stage, box, ball, lathe, tube, noiseAt } = require('../../skills/artifex/styles/render.js');
const { sheet } = require('../../skills/artifex/styles/paint.js');
const { show } = require('../../core/image.js');

const W = 240, H = 180, CELL = 30;
const VIEW = { eye: [0, -4, 1.4], target: [0, 0, 0.5], lens: 36, aperture: 0.02, focus: [0, 0, 0.4], beams: 1e5 };

/** A room with a lamp in it: gloss by place, varnish, relief, colour by place, glass that gathers light, a leaf, a shadow. */
function room() {
  const s = stage({ seed: 3, sky: { top: '#8899bb', horizon: '#ddccbb', power: 0.15 } });
  s.add(box([6, 6, 0.1]), { colour: ([x, y]) => ((Math.floor(x * 2) + Math.floor(y * 2)) & 1 ? [0.75, 0.6, 0.45] : [0.6, 0.48, 0.38]), rough: ([x]) => 0.3 + 0.2 * Math.sin(x * 9), gloss: ([, y]) => 0.06 + 0.05 * Math.sin(y * 9), coat: { amount: 0.6, rough: 0.2 }, name: 'floor' }, { at: [0, 0, -0.05] });
  s.add(box([6, 0.1, 3]), { colour: '#c9b48c' }, { at: [0, 1.6, 1.5] });
  s.add(lathe([[0, 0], [0.4, 0], [0.5, 0.4], [0.3, 0.8]]), { colour: '#3b7a86', rough: 0.25, gloss: 0.06, name: 'jug' }, { at: [-0.6, 0, 0] });
  s.add(ball(0.35), { colour: '#b03a2e', bump: (x, y, z) => 0.01 * Math.sin(x * 40) * Math.sin(z * 40), name: 'ball' }, { at: [0.5, -0.2, 0.35] });
  s.add(ball(0.22), { clear: 1.5, colour: '#d8f0e0' }, { at: [0.05, -0.7, 0.22] });
  s.add(box([0.5, 0.02, 0.5]), { colour: '#6a9a3a', through: 0.4 }, { at: [1.1, -0.5, 0.5], turn: [0.3, 0, 0.6] });
  s.lamp({ at: [1.4, -1.2, 2], radius: 0.2, colour: '#ffcf90', power: 9 });
  return s;
}

/** A shot asked of the card, refused when the processor drew it instead. */
function drawn(shot, gpu) {
  if (gpu && !shot.card) throw new Error('scene-card: this browser has no graphics card for a shot, so the card is not checked');
  return shot;
}

/** The mean light of each square of a shot, and how much of the frame a part fills. */
function sums(shot) {
  const cells = [], mask = shot.mask('jug');
  let jug = 0;
  for (let j = 0; j < H; j += CELL) for (let i = 0; i < W; i += CELL) for (let q = 0; q < 3; q++) {
    let c = 0;
    for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) c += shot.light[((j + y) * W + i + x) * 3 + q];
    cells.push(c / (CELL * CELL));
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) jug += mask(x + 0.5, y + 0.5);
  return { cells, jug };
}

/** The light on a white floor under a thin red pane whose colour is a function. */
function shadow(opt) {
  const s = stage({ seed: 3, sky: 0 });
  s.add(box([4, 4, 0.1]), { colour: '#ffffff' }, { at: [0, 0, -0.05] });
  s.add(box([1.6, 1.6, 0.01]), { colour: () => [0.8, 0.1, 0.1], through: 0.9 }, { at: [0, 0, 1.2] });
  s.lamp({ at: [0, 0, 3], radius: 0.1, power: 20 });
  const { light } = drawn(s.shoot(40, 30, { eye: [0, -3, 0.6], target: [0, 0, 0], lens: 50, ...opt }), opt.gpu), o = (15 * 40 + 20) * 3;
  return [0, 1, 2].map((q) => { let c = 0; for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) c += light[o + (y * 40 + x) * 3 + q]; return c / 49; });
}

/** The shadow of a slanted bar on a wall of fine relief, pixel by pixel: a filter that takes relief for noise wears both away. */
function edge(opt) {
  const s = stage({ seed: 3, sky: 0.3 }), n = noiseAt(5, { size: 0.3, octaves: 3 }), from = [-0.8, -0.5, 0.4], end = (x, z) => [x + from[0] * 6, from[1] * 6, z + from[2] * 6];
  s.add(box([4, 0.1, 4]), { colour: '#a0a090', rough: 0.9, bump: (x, y, z) => 0.006 * n(x, y, z) }); s.add(tube([end(-1.5, 0.7), end(1.5, -0.6)], 0.05, { sides: 8 }), { colour: '#808080' }); s.sun({ from, power: 2, size: 1 });
  return drawn(s.shoot(60, 45, { eye: [0, -5, 0], target: [0, 0, 0], lens: 7, ...opt }), opt.gpu).light;
}

module.exports = {
  name: 'scene-card', size: { w: W * 2, h: H }, seed: 1, time: null, outputs: ['raster'],
  build: [['picture', (state) => {
    const s = room(), ask = (opt) => drawn(s.shoot(W, H, { ...VIEW, gpu: 512, ...opt }), true), fast = ask({}), again = ask({}), slow = s.shoot(W, H, { ...VIEW, samples: 64 });
    const a = sums(slow), b = sums(fast), most = a.cells.reduce((m, v, i) => Math.max(m, Math.abs(v - b.cells[i])), 0);
    if (!(most < 0.02)) throw new Error(`scene-card: a square of the picture has ${most} more or less light on the card`);
    if (!(Math.abs(a.jug - b.jug) < a.jug * 0.01)) throw new Error(`scene-card: the jug fills ${b.jug} pixels on the card, not ${a.jug}`);
    const apart = ask({ apart: true }), c = sums(apart), off = b.cells.reduce((m, v, i) => Math.max(m, Math.abs(v - c.cells[i])), 0);
    if (!(off < 0.01) || c.jug !== b.jug) throw new Error(`scene-card: lights shot apart on the card add up to a square ${off} off`);
    if (String(apart.lights) !== 'lamp 1,sky') throw new Error(`scene-card: the lights apart are ${apart.lights}`);
    if (fast.light.some((v, i) => v !== again.light[i])) throw new Error('scene-card: the card gave two pictures of one scene');
    const [red, card] = [shadow({ samples: 1024, calm: false }), shadow({ gpu: 512 })];
    if (!(red[0] > red[1] * 3) || red.some((v, q) => !(Math.abs(v - card[q]) <= 0.02 * red[0]))) throw new Error(`scene-card: under a red pane the card has light ${card}, not ${red}`);
    const [wall, calmed] = [edge({ samples: 1024, calm: false }), edge({ gpu: 256 })], worn = Math.sqrt(wall.reduce((sum, v, i) => sum + (v - calmed[i]) ** 2, 0) / wall.length);
    if (!(worn < 0.006)) throw new Error(`scene-card: a shadow on fine relief is ${worn} off on the card, pixel by pixel`);
    const left = slow.develop({}), right = fast.develop({}), p = sheet(W * 2, H, { seed: 1, ground: (x, y) => (x < W ? left(x, y) : right(x - W, y)) });
    state.picture = p.image();
  }, []]],
  draw(g, state) { show(g, state.picture, 0, 0, W * 2, H); },
};
