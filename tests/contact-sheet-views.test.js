'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  page, parseArgs, printData, photoCrop, cropReference, cellViews, styleStats, styleGap, styleText, frameGap, frameText, FRAME_THRESHOLD, FRAME_GRID, planStrip, stripFlags, STRIP_RULES, main, sheetStem, USAGE, declaredValues,
} = require('../tools/contact-sheet.js');
const { loadExternal } = require('../tools/piece-input.js');
const { validate } = require('../core/piece.js');
const { oklch } = require('../core/colour.js');
const EXAMPLES = require('../examples/index.js');
const { PRINT_FILE, PRINT, rgbaImage, greyImage, pngBytes, near, runStrip, touching } = require('./contact-sheet-helpers.js');

const lightnessOf = (v) => oklch('#' + v.toString(16).padStart(2, '0').repeat(3))[0];

const discFrame = (cx, tone = () => 0) => rgbaImage(160, 80, (x, y) => (Math.hypot(x - cx, y - 40) < 15 ? [40, 70, 160, 255] : [250 - tone(x, y), 245 - tone(x, y), 235 - tone(x, y), 255]));

function patchRows(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const fields = lines.slice(lines.indexOf('BEGIN_DATA_FORMAT') + 1, lines.indexOf('END_DATA_FORMAT')).join(' ').split(/\s+/);
  const column = ['CMYK_C', 'CMYK_M', 'CMYK_Y', 'CMYK_K', 'LAB_L', 'LAB_A', 'LAB_B'].map((name) => fields.indexOf(name));
  return lines.slice(lines.indexOf('BEGIN_DATA') + 1, lines.indexOf('END_DATA')).filter((l) => l && !l.startsWith('#'))
    .map((l) => { const words = l.split(/\s+/); return column.map((c) => Number(words[c])); });
}

// The reference print gamut that the print-gamut view's Limits text counts against, built from the patches
// [C, M, Y, K, L, a, b] of characterization data with the view's black-point compensation (the paper and black L
// of `data`, read from the tool), taking a patch no lighter than black as black. It is two closed triangle meshes in OKLab: the surface of the
// CMY cube without black, each cell of its measured grid split in two each way in linear light, and the hexagon of
// the solids and overprints at 0, 20, 40, 60, 80 and 100% black, each edge taken at the cube's coverages, linear in
// linear light between the coverages measured at that black, and capped at CMY 100% and at CMYK 100%. `distance`
// gives a colour's OKLab distance to the union of the two: 0 inside either mesh, else the nearest triangle's.
function printGamutReference(patches, data) {
  const inv = (f) => (f * f * f > 216 / 24389 ? f * f * f : (116 * f - 16) * 27 / 24389);
  // The tool's paper and black L, read from the edges its gamut view builds from `data`.
  cellViews(rgbaImage(1, 1, () => [0, 0, 0, 255]), { values: false, grey: false, colourVision: false, gamut: data });
  const { paperL, blackL } = cellViews.gamutEdges;
  assert.equal(patches.find((p) => p.slice(0, 4).join() === '100,100,0,100')[4], blackL, 'the tool\'s black is the data\'s C100 M100 Y0 K100 patch');
  assert.equal(patches.find((p) => p.slice(0, 4).every((v) => v === 0))[4], paperL, 'the tool\'s paper is the data\'s C0 M0 Y0 K0 patch');
  const Yp = inv((paperL + 16) / 116), Yk = inv((blackL + 16) / 116);
  const linOf = ([L, a, b]) => {
    if (L <= blackL) return [0, 0, 0];
    const fy = (L + 16) / 116, bpc = (v, w) => (v - Yk * w) / (Yp - Yk);
    const X = bpc(0.96422 * inv(fy + a / 500), 0.96422), Y = bpc(inv(fy), 1), Z = bpc(0.82521 * inv(fy - b / 200), 0.82521);
    return [3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z, -0.9787684 * X + 1.9161415 * Y + 0.0334540 * Z, 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z];
  };
  // Linear sRGB to OKLab; a mix darker than black that falls outside the cone of real colours clips into it.
  const oklab = ([r, g, b]) => {
    const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b));
    const m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b));
    const s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b));
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
  };
  // A repeated patch keeps its first line, as printData keeps it.
  const at = new Map();
  for (const [c, m, y, k, ...lab] of patches) if (!at.has(`${c},${m},${y},${k}`)) at.set(`${c},${m},${y},${k}`, linOf(lab));
  const get = (c, m, y, k) => at.get(`${c},${m},${y},${k}`) ?? assert.fail(`no patch C${c} M${m} Y${y} K${k} in the data`);
  const mix = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);
  const LV = [0, 10, 20, 30, 40, 55, 70, 85, 100], SUB = 2, n = (LV.length - 1) * SUB, cubeTris = [], blackTris = [];
  const vertex = new Map();
  // The cube's surface point at sub-grid (i, j, k), bilinear in linear light within its face's measured cell.
  const vert = (...ijk) => {
    const key = ijk.join();
    if (!vertex.has(key)) {
      const cell = ijk.map((v) => Math.min(LV.length - 2, Math.floor(v / SUB))), f = ijk.map((v, x) => v / SUB - cell[x]);
      const sum = [0, 0, 0];
      for (let a = 0; a < 8; a++) {
        const bit = (x) => (a >> x) & 1, w = (bit(0) ? f[0] : 1 - f[0]) * (bit(1) ? f[1] : 1 - f[1]) * (bit(2) ? f[2] : 1 - f[2]);
        // On a face the fixed coverage has weight 0 or 1, so only that face's patches count.
        if (w) get(LV[cell[0] + bit(0)], LV[cell[1] + bit(1)], LV[cell[2] + bit(2)], 0).forEach((v, x) => { sum[x] += w * v; });
      }
      vertex.set(key, oklab(sum));
    }
    return vertex.get(key);
  };
  const quad = (tris, p, q, r, s) => tris.push([p, q, r], [p, r, s]);
  for (let u = 0; u < n; u++) for (let v = 0; v < n; v++) for (const f of [0, n]) {
    quad(cubeTris, vert(f, u, v), vert(f, u + 1, v), vert(f, u + 1, v + 1), vert(f, u, v + 1));
    quad(cubeTris, vert(u, f, v), vert(u + 1, f, v), vert(u + 1, f, v + 1), vert(u, f, v + 1));
    quad(cubeTris, vert(u, v, f), vert(u + 1, v, f), vert(u + 1, v + 1, f), vert(u, v + 1, f));
  }
  const corners = [[100, 0, 0], [100, 100, 0], [0, 100, 0], [0, 100, 100], [0, 0, 100], [100, 0, 100]], KS = [0, 20, 40, 60, 80, 100];
  const rings = KS.map((k) => corners.flatMap((p, e) => {
    const q = corners[(e + 1) % 6], x = p.findIndex((v, i) => v !== q[i]), cov = (t) => p.map((v, i) => (i === x ? t : v));
    const measured = LV.filter((t) => at.has(`${cov(t)},${k}`));
    return (p[x] === 0 ? LV : [...LV].reverse()).slice(0, -1).map((t) => {
      const j = Math.max(0, measured.findLastIndex((c) => c <= t)), t0 = measured[j], t1 = measured[Math.min(j + 1, measured.length - 1)];
      return oklab(mix(get(...cov(t0), k), get(...cov(t1), k), t1 === t0 ? 0 : (t - t0) / (t1 - t0)));
    });
  }));
  const N = rings[0].length, top = oklab(get(100, 100, 100, 0)), bottom = oklab(get(100, 100, 100, 100));
  for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i < N; i++) quad(blackTris, rings[r][i], rings[r][(i + 1) % N], rings[r + 1][(i + 1) % N], rings[r + 1][i]);
  for (let i = 0; i < N; i++) blackTris.push([top, rings[0][(i + 1) % N], rings[0][i]], [bottom, rings[KS.length - 1][i], rings[KS.length - 1][(i + 1) % N]]);
  const meshes = [cubeTris, blackTris].map((tris) => Float64Array.from(tris.flat(2)));
  // Inside a closed mesh when a ray from the point crosses it an odd number of times (Möller and Trumbore's test).
  const D0 = 0.5773, D1 = 0.6123, D2 = 0.5401;
  const inside = (t, p0, p1, p2) => {
    let count = 0;
    for (let i = 0; i < t.length; i += 9) {
      const a0 = t[i], a1 = t[i + 1], a2 = t[i + 2], e0 = t[i + 3] - a0, e1 = t[i + 4] - a1, e2 = t[i + 5] - a2, f0 = t[i + 6] - a0, f1 = t[i + 7] - a1, f2 = t[i + 8] - a2;
      const h0 = D1 * f2 - D2 * f1, h1 = D2 * f0 - D0 * f2, h2 = D0 * f1 - D1 * f0, det = e0 * h0 + e1 * h1 + e2 * h2;
      if (Math.abs(det) < 1e-15) continue;
      const s0 = p0 - a0, s1 = p1 - a1, s2 = p2 - a2, u = (s0 * h0 + s1 * h1 + s2 * h2) / det;
      if (u < 0 || u > 1) continue;
      const q0 = s1 * e2 - s2 * e1, q1 = s2 * e0 - s0 * e2, q2 = s0 * e1 - s1 * e0, v = (D0 * q0 + D1 * q1 + D2 * q2) / det;
      if (v >= 0 && u + v <= 1 && (f0 * q0 + f1 * q1 + f2 * q2) / det > 0) count++;
    }
    return count % 2 === 1;
  };
  // The distance from p to the triangle a, a + e, a + f: the nearest point minimises over the triangle's
  // barycentric coordinates, clamped to its edges (Ericson, Real-Time Collision Detection, 5.1.5).
  const triangle = (t, i, p0, p1, p2) => {
    const a0 = t[i], a1 = t[i + 1], a2 = t[i + 2], e0 = t[i + 3] - a0, e1 = t[i + 4] - a1, e2 = t[i + 5] - a2, f0 = t[i + 6] - a0, f1 = t[i + 7] - a1, f2 = t[i + 8] - a2;
    const w0 = p0 - a0, w1 = p1 - a1, w2 = p2 - a2, ee = e0 * e0 + e1 * e1 + e2 * e2, ef = e0 * f0 + e1 * f1 + e2 * f2, ff = f0 * f0 + f1 * f1 + f2 * f2;
    const we = w0 * e0 + w1 * e1 + w2 * e2, wf = w0 * f0 + w1 * f1 + w2 * f2, det = ee * ff - ef * ef;
    const at = (u, v) => Math.hypot(w0 - u * e0 - v * f0, w1 - u * e1 - v * f1, w2 - u * e2 - v * f2);
    const clamp = (x) => Math.max(0, Math.min(1, x));
    let u = (we * ff - wf * ef) / det, v = (wf * ee - we * ef) / det;
    if (det > 1e-18 && u >= 0 && v >= 0 && u + v <= 1) return at(u, v);
    // Otherwise the nearest point lies on an edge: a to a + e, a to a + f, or a + e to a + f.
    u = ee ? clamp(we / ee) : 0; v = ff ? clamp(wf / ff) : 0;
    const gg = ee - 2 * ef + ff, g = gg ? clamp((wf - we - ef + ee) / gg) : 0;
    return Math.min(at(u, 0), at(0, v), at(1 - g, g));
  };
  // Each triangle's centroid and the radius of the sphere about it that holds the triangle: the triangle is no nearer
  // than the centroid's distance less the radius, and no farther than the centroid's distance.
  const spheres = meshes.map((t) => {
    const s = new Float64Array((t.length / 9) * 4);
    for (let i = 0, j = 0; i < t.length; i += 9, j += 4) {
      for (let x = 0; x < 3; x++) s[j + x] = (t[i + x] + t[i + 3 + x] + t[i + 6 + x]) / 3;
      s[j + 3] = Math.max(...[0, 3, 6].map((v) => Math.hypot(t[i + v] - s[j], t[i + v + 1] - s[j + 1], t[i + v + 2] - s[j + 2])));
    }
    return s;
  });
  return {
    distance: ([p0, p1, p2]) => {
      if (meshes.some((t) => inside(t, p0, p1, p2))) return 0;
      let d = Infinity;
      for (const s of spheres) for (let j = 0; j < s.length; j += 4) d = Math.min(d, Math.hypot(p0 - s[j], p1 - s[j + 1], p2 - s[j + 2]));
      meshes.forEach((t, m) => {
        for (let i = 0, j = 0; i < t.length; i += 9, j += 4) {
          const s = spheres[m];
          if (Math.hypot(p0 - s[j], p1 - s[j + 1], p2 - s[j + 2]) - s[j + 3] < d) d = Math.min(d, triangle(t, i, p0, p1, p2));
        }
      });
      return d;
    },
    oklabOf: (lab) => oklab(linOf(lab)),
    oklab,
  };
}

// The view's verdict on every sRGB colour whose channels are multiples of 17 against the reference gamut of the
// characterization data in `file`: the counts of colours outside, false flags and false passes, and helpers.
function printGamutLimits(file) {
  // The patches the reference is built from: without black, the surface of the CMY cube at the coverages LV; with 20
  // to 100% black, the edges between the solids and overprints, one ink 100%, one 0%; and C, M, Y and K 100%.
  const LV = [0, 10, 20, 30, 40, 55, 70, 85, 100];
  const used = ([c, m, y, k]) => [c, m, y].every((v) => LV.includes(v)) && (k === 0 ? [c, m, y].some((v) => v === 0 || v === 100)
    : [20, 40, 60, 80, 100].includes(k) && (([c, m, y].includes(0) && [c, m, y].includes(100)) || c + m + y + k === 400));
  const text = fs.readFileSync(file, 'utf8'), patches = patchRows(text).filter(used), data = printData(text, file);
  const reference = printGamutReference(patches, data);
  // Every measured patch lies on or inside the reference gamut.
  const off = patches.filter((p) => reference.distance(reference.oklabOf(p.slice(4))) > 1e-9);
  assert.deepEqual(off.map((p) => p.slice(0, 4).join('/')), [], 'patches outside the reference gamut');
  // Every sRGB colour whose channels are multiples of 17, with its distance from the reference gamut.
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)), grid = [];
  const colour = (r, g, b) => ({ hex: '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''), rgba: [r, g, b, 255], d: reference.distance(reference.oklab([r, g, b].map((v) => lin(v / 255)))) });
  for (let r = 0; r < 256; r += 17) for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 17) grid.push(colour(r, g, b));
  const only = { values: false, grey: false, colourVision: false, gamut: data };
  const view = (colours) => cellViews(rgbaImage(colours.length, 1, (x) => colours[x].rgba), only);
  const painted = view(grid).gamut.data;
  grid.forEach((c, x) => { c.flagged = painted[x * 4] === 255 && painted[x * 4 + 1] === 0 && painted[x * 4 + 2] === 255; });
  const flags = grid.filter((c) => c.flagged && c.d <= 0.02), passes = grid.filter((c) => !c.flagged && c.d > 0.02);
  const got = {
    colours: grid.length, outside: grid.filter((c) => c.d > 0.02).length,
    flags: flags.length, flagExcess: flags.length ? view(flags).outside.excess : 0,
    passes: passes.length, passMiss: +Math.max(0, ...passes.map((c) => c.d)).toFixed(4),
  };
  const named = (hex) => {
    const c = colour(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
    return { ...c, flagged: view([c]).outside.share === 1 };
  };
  return { got, flags, passes, named, view, colour, said: `flagged inside: ${flags.map((c) => c.hex).join(' ')}; passed outside: ${passes.map((c) => c.hex).join(' ')}` };
}

describe('contact sheet: views and print gamut', { concurrency: true }, () => {
test('contact sheet: --reference shows a photo at its centre, pixel for pixel, the size of a 100% crop', async () => {
  const photo = path.join(__dirname, '..', 'assets', 'icon.png');
  const ref = (...more) => parseArgs(['readout', '--frames', '3', '--loupe', '--reference', ...more]).reference;
  assert.deepEqual(ref(photo), { file: photo, at: null, scale: 1 });
  assert.deepEqual(ref('a@2x.webp@512,300.5', '--reference-scale', '0.5'), { file: 'a@2x.webp', at: { x: 512, y: 300.5 }, scale: 0.5 });
  assert.equal(parseArgs(['readout', '--frames', '3']).reference, null);
  assert.throws(() => parseArgs(['readout', '--frames', '3', '--reference', photo]), /--reference shows the photo beside the 100% crops; add --loupe/);
  for (const bad of ['photo.gif', 'photo.webp@512', 'photo.webp@-1,2', 'photo.webp@1,2,3', 'photo.webp@', '@1,2']) {
    assert.throws(() => ref(bad), /--reference needs a photo: a \.webp, \.png or \.jpg file, then optionally @x,y/, bad);
  }
  for (const bad of ['0', '-1', 'x', undefined]) {
    assert.throws(() => ref(photo, '--reference-scale', ...(bad === undefined ? [] : [bad])), /--reference-scale needs a positive plain decimal number/, String(bad));
  }
  assert.throws(() => ref(photo, '--reference-scale', '2', '--reference-scale', '2'), /use --reference-scale only once/);
  assert.throws(() => parseArgs(['readout', '--frames', '3', '--loupe', '--reference-scale', '2']), /--reference-scale scales the --reference photo; add --reference/);
  assert.throws(() => parseArgs(['drift', '9', '--reference', photo]), /add --loupe and --frames, --at, --shots or --contacts/);

  // The part of the photo each crop takes: the centre at 1, a point kept inside the photo, and scaled.
  const loupe = { w: 640, h: 427 };
  assert.deepEqual(photoCrop(1024, 1024, loupe), { x: 512, y: 512, scale: 1, w: 640, h: 427, sx: 192, sy: 298, sw: 640, sh: 427 });
  assert.deepEqual(photoCrop(1024, 1024, loupe, { x: 1000, y: 10 }), { x: 1000, y: 10, scale: 1, w: 640, h: 427, sx: 384, sy: 0, sw: 640, sh: 427 });
  assert.deepEqual(photoCrop(1024, 1024, loupe, null, 2), { x: 512, y: 512, scale: 2, w: 640, h: 427, sx: 352, sy: 405, sw: 320, sh: 213 },
    'a scale that does not divide the crop takes whole photo rows, so the last row is drawn full');
  assert.deepEqual(photoCrop(1024, 1024, loupe, null, 3), { x: 512, y: 512, scale: 3, w: 640, h: 427, sx: 405, sy: 441, sw: 213, sh: 142 });
  assert.deepEqual(photoCrop(1024, 1024, loupe, null, 0.5), { x: 512, y: 512, scale: 0.5, w: 640, h: 427, sx: 0, sy: 85, sw: 1024, sh: 854 },
    'a crop wider than the photo takes the whole width');
  assert.equal(photoCrop(1024, 1024, loupe, null, 427).sh, 1, 'the largest scale that fits keeps one photo row');
  for (const bad of [428, 500]) {
    assert.throws(() => photoCrop(1024, 1024, loupe, null, bad), new RegExp(`--reference-scale ${bad} leaves no whole photo pixel in the 640 x 427 crop; the largest scale that fits is 427`), String(bad));
  }
  assert.throws(() => photoCrop(1024, 1024, loupe, { x: 1025, y: 0 }), /--reference point 1025,0 is outside the photo's 1024 x 1024 pixels/);
  for (const [x, y] of [[1024, 0], [0, 1024], [1024, 1024]]) {
    assert.throws(() => photoCrop(1024, 1024, loupe, { x, y }), new RegExp(`--reference point ${x},${y} is outside`), 'a point at the photo\'s width or height is past its last pixel');
  }
  assert.equal(photoCrop(1024, 1024, loupe, { x: 1023.5, y: 1023 }).sx, 384, 'the last pixel is inside');

  // The crop is cut in the browser and read back in pieces, as a reply over 4 MiB
  // is refused, and only its data URL reaches the sheet.
  const expressions = [];
  const held = JSON.stringify('data:image/png;base64,CROP');
  const client = {
    async send(method, { expression }) {
      expressions.push(expression);
      const piece = /__artifexValue\.slice\((\d+), (\d+)\)/.exec(expression);
      const value = expression.includes('toDataURL') ? held.length
        : expression.includes('createImageBitmap') ? { W: 1024, H: 1024 } : piece ? held.slice(Number(piece[1]), Number(piece[2])) : true;
      return { result: { value } };
    },
  };
  const edge = async (html, options, work) => { assert.equal(options.file.length, require('node:fs').statSync(photo).size); return work(client, { errors: [], phase: null }); };
  const cut = await cropReference(photo, loupe, { at: null, scale: 1 }, undefined, edge);
  assert.deepEqual({ ...cut, bytes: undefined }, { name: 'icon.png', at: null, bytes: undefined, photo: { W: 1024, H: 1024 }, src: 'data:image/png;base64,CROP',
    x: 512, y: 512, scale: 1, w: 640, h: 427, sx: 192, sy: 298, sw: 640, sh: 427 });
  const drawn = expressions.find((e) => e.includes('toDataURL'));
  assert.match(drawn, /"sx":192,"sy":298,"sw":640,"sh":427/, 'the browser draws the crop photoCrop chose');
  assert.ok(expressions.some((e) => e.includes('__artifexValue.slice(')), 'the data URL is read back in pieces');
  assert.match(drawn, /imageSmoothingEnabled = c\.scale < 1[\s\S]*toDataURL\('image\/png'\), webp = canvas\.toDataURL\('image\/webp', 1\)/, 'unsmoothed at 1 and encoded losslessly');
  assert.match(drawn, /webp\.length >= png\.length\) return png;[\s\S]*if \(want\[i\] !== got\[i\]\) return png;\s*return webp;/,
    'a WebP is kept only when smaller than the PNG and decoded to the same pixels');
  await assert.rejects(cropReference(photo, loupe, { at: { x: 2000, y: 0 }, scale: 1 }, undefined, edge), /^Error: seeds: --reference point 2000,0 is outside/);
  await assert.rejects(cropReference('missing.webp', loupe, {}, undefined, edge), /--reference cannot read missing\.webp: ENOENT/);

  const html = page(['readout'], 3, 1, [], null, null, { frames: 3, loupe: true }, cut);
  assert.ok(html.includes('<div class="photo" style="width:640px;height:427px"><img id="reference-photo" src="data:image/png;base64,CROP"'));
  assert.ok(!html.includes(require('node:fs').readFileSync(photo).toString('base64').slice(0, 200)), 'the whole photo is not inlined');
  assert.match(html, /reference photo icon\.png · 100%, centre, 640 × 427 photo px from \(192, 298\)<\/figcaption>/);
  const captioned = (W, H, at, scale) => page(['readout'], 3, 1, [], null, null, { frames: 3, loupe: true }, { ...cut, at, ...photoCrop(W, H, loupe, at, scale) });
  assert.match(captioned(1024, 1024, { x: 1000, y: 10 }, 0.5), /reference photo icon\.png · 50%, around \(1000, 10\), 1024 × 854 photo px from \(0, 0\)<\/figcaption>/);
  assert.match(captioned(300, 200, null, 1), /reference photo icon\.png · 100%, centre, 300 × 200 photo px from \(0, 0\)<\/figcaption>/,
    'a photo smaller than the crop is captioned with its own size, not the cell\'s');
  assert.match(captioned(1024, 1024, null, 2), /· 200%, centre, 320 × 213 photo px from \(352, 405\)<\/figcaption>/);
  // A test, not assert.match, so a miss does not print the whole page.
  assert.ok(/if \(photo\) sheet\.appendChild\(photo\)/.test(html), 'the photo is the strip\'s first cell');
  assert.ok(!page(['readout'], 3, 1, [], null, null, { frames: 3, loupe: true }).includes('id="reference"'));
});

test('contact sheet: styleStats bins colour in OKLab and measures lightness, chroma and brightness over the counted pixels', () => {
  const [L, C, h] = oklch('#c8643c');
  const flat = styleStats(rgbaImage(8, 6, () => [0xc8, 0x64, 0x3c, 255]));
  assert.equal(flat.pixels, 48);
  near(flat.chroma, C, 'chroma is OKLab chroma, as core/colour.js has it');
  const bin = (v, lo, size, count) => Math.max(0, Math.min(count - 1, Math.floor((v - lo) / size)));
  const at = (bin(L, 0, 0.1, 10) * 11 + bin(C * Math.cos(h), -0.33, 0.06, 11)) * 11 + bin(C * Math.sin(h), -0.33, 0.06, 11);
  assert.equal(flat.colour.length, 10 * 11 * 11);
  assert.equal(flat.colour[at], 1, 'one colour fills one bin');
  assert.equal(flat.lightness[Math.floor(L / 0.05)], 1);
  assert.deepEqual([flat.bright, flat.gradient, flat.fine, flat.textureLight, flat.textureDark], [0, 0, 0, null, null], 'a flat mid tone has no edge, no texture and no highlight');
  const white = styleStats(rgbaImage(5, 5, () => [255, 255, 255, 255]));
  assert.deepEqual([white.bright, white.textureLight, white.textureDark], [1, 0, null]);
  near(white.chroma, 0, 'white has no chroma', 1e-6);
  assert.equal(white.colour[(9 * 11 + 5) * 11 + 5], 1, 'grey sits in the middle a and b steps');
  const none = styleStats(rgbaImage(4, 4, () => [0, 0, 0, 0]));
  assert.deepEqual([none.pixels, none.chroma, none.gradient, none.textureDark], [0, null, null, null], 'a crop with no pixel measures nothing');
});

test('contact sheet: styleStats counts fine lines, the gradient and texture from each pixel\'s neighbours', () => {
  // Black one-pixel lines four apart on white: on 14 inner columns, the 4 lines
  // and the 6 columns beside them pass the Laplacian; the 7 beside them have a gradient of 1/2.
  const lines = styleStats(rgbaImage(16, 8, (x) => (x % 4 ? [255, 255, 255, 255] : [0, 0, 0, 255])));
  near(lines.fine, 10 / 14, 'fine');
  near(lines.gradient, 7 / 14 * 0.5 * lightnessOf(255), 'gradient');
  near(lines.bright, 12 / 16, 'bright');
  // A checkerboard of two tones: every 3 x 3 mean is 5/9 of the centre and 4/9 of the other.
  const board = (a, b) => styleStats(rgbaImage(10, 10, (x, y) => ((x + y) % 2 ? [a, a, a, 255] : [b, b, b, 255])));
  const light = board(230, 250), dark = board(20, 40);
  near(light.textureLight, (4 / 9) * (lightnessOf(250) - lightnessOf(230)), 'light texture');
  near(dark.textureDark, (4 / 9) * (lightnessOf(40) - lightnessOf(20)), 'dark texture');
  assert.deepEqual([light.textureDark, dark.textureLight], [null, null]);
});

test('contact sheet: styleStats holds no layout term, so a mirrored picture reads the same', () => {
  const tone = (x, y) => [(x * 37 + y * 11) % 256, (x * x + 3 * y) % 256, (x * y * 7) % 256, 255];
  const W = 23, H = 17, a = styleStats(rgbaImage(W, H, tone)), b = styleStats(rgbaImage(W, H, (x, y) => tone(W - 1 - x, H - 1 - y)));
  for (const k of ['colour', 'lightness']) assert.deepEqual(a[k], b[k], k);
  for (const k of ['pixels', 'chroma', 'bright', 'gradient', 'fine', 'textureLight', 'textureDark']) near(a[k], b[k], k, 1e-12);
});

test('contact sheet: styleStats skips transparent pixels, and lays a partly transparent one over white', () => {
  const orange = [0xc8, 0x64, 0x3c, 255];
  const half = styleStats(rgbaImage(8, 8, (x) => (x < 4 ? orange : [0, 0, 0, 0]))), alone = styleStats(rgbaImage(4, 8, () => orange));
  assert.equal(half.pixels, 32);
  assert.deepEqual(half.colour, alone.colour, 'the transparent margin is not white');
  assert.deepEqual(half.lightness, alone.lightness);
  near(half.chroma, alone.chroma, 'chroma');
  assert.equal(half.gradient, 0, 'no pixel beside the transparent margin is measured as an edge');
  const glazed = styleStats(rgbaImage(3, 3, () => [0, 0, 0, 128])), grey = styleStats(rgbaImage(3, 3, () => [127, 127, 127, 255]));
  near(glazed.lightness.indexOf(1), grey.lightness.indexOf(1), 'black at half alpha over white is mid grey', 0.5);
  near(glazed.chroma, grey.chroma, 'chroma', 1e-6);
});

test('contact sheet: styleGap reports each part and the colour bins that differ most, with no weight or total', () => {
  const X = [0xc8, 0x64, 0x3c, 255], Y = [0x20, 0x30, 0x90, 255];
  const ref = styleStats(rgbaImage(8, 8, () => X)), mixed = styleStats(rgbaImage(8, 8, (x) => (x < 4 ? X : Y)));
  const same = styleGap(ref, ref);
  assert.deepEqual([same.colour, same.lightness.gap, same.chroma.ratio, same.bins], [0, 0, 1, []], 'a crop against itself');
  assert.deepEqual(same.textureLight, { piece: null, reference: null, ratio: null });
  assert.deepEqual(same.fine, { piece: 0, reference: 0, ratio: null }, 'no ratio to a reference of 0');
  const gap = styleGap(ref, mixed);
  assert.equal(gap.colour, 0.5, 'half the pixels moved to another bin');
  assert.deepEqual(gap.pixels, { piece: 64, reference: 64 });
  near(gap.chroma.ratio, +((oklch('#c8643c')[1] + oklch('#203090')[1]) / 2 / oklch('#c8643c')[1]).toFixed(4), 'chroma ratio', 1e-12);
  assert.equal(gap.bins.length, 2);
  for (const [colour, piece, reference] of [['#c8643c', 0.5, 1], ['#203090', 0.5, 0]]) {
    const [L, C, h] = oklch(colour);
    const b = gap.bins.find((x) => Math.abs(x.L - L) <= 0.05 && Math.abs(x.a - C * Math.cos(h)) <= 0.03 && Math.abs(x.b - C * Math.sin(h)) <= 0.03);
    assert.ok(b, `a bin centred within half a step of ${colour}: ${JSON.stringify(gap.bins)}`);
    assert.deepEqual([b.piece, b.reference], [piece, reference], colour);
  }
  assert.deepEqual(Object.keys(gap), ['pixels', 'colour', 'lightness', 'chroma', 'gradient', 'fine', 'bright', 'textureLight', 'textureDark', 'bins'], 'style parts only');
  const empty = styleGap(styleStats(rgbaImage(2, 2, () => [0, 0, 0, 0])), ref);
  assert.deepEqual([empty.colour, empty.lightness.gap, empty.bins], [null, null, []], 'nothing to compare against an empty crop');
  const n = '[\\d.]+', p = '[\\d.]+%';
  assert.match(styleText(gap), new RegExp(`^colour 0\\.5 · lightness ${n} · chroma ${n} vs photo ${n} · gradient ${n} vs photo 0 · fine ${p} vs photo 0\\.0% · bright 0\\.0% vs photo 0\\.0%`
    + ' · light texture none vs photo none · dark texture none vs photo none · colours most apart, OKLab L a b: [-\\d. ]+ 50\\.0% vs photo (100\\.0|0\\.0)%, [-\\d. ]+ 50\\.0% vs photo (100\\.0|0\\.0)%$'));
});

test('contact sheet: frameGap scores a shape shifted 20 px with the same colours clearly worse than one in place, where styleGap sees no gap', () => {
  const reference = discFrame(60), shifted = discFrame(80);
  const style = styleGap(styleStats(reference), styleStats(shifted));
  assert.deepEqual([style.colour, style.lightness.gap], [0, 0], 'the same colours in another place read as the same style');
  const same = frameGap(reference, discFrame(60));
  assert.deepEqual([same.mean, same.off, same.worst], [0, 0, null], 'a render in place');
  // Paper grain of up to 6 per channel moves the mean but leaves no pixel off.
  const grain = frameGap(reference, discFrame(60, (x, y) => (x * 7 + y * 13) % 7));
  assert.equal(grain.off, 0, 'grain under the threshold');
  assert.ok(grain.mean > 0 && grain.mean < 6, `grain mean ${grain.mean}`);
  const gap = frameGap(reference, shifted);
  assert.equal(FRAME_THRESHOLD, 32);
  assert.ok(gap.off > 0.05, `the two crescents a 20 px shift uncovers are off: ${gap.off}`);
  assert.ok(gap.mean > 5, `mean channel difference ${gap.mean}`);
  // The misses sit in the regions the disc moved across, 20 x 10 px each, and nowhere else.
  assert.deepEqual([gap.grid.cols, gap.grid.rows, gap.grid.off.length, gap.grid.off[0].length], [FRAME_GRID, FRAME_GRID, 8, 8]);
  gap.grid.off.forEach((row, r) => row.forEach((v, c) => {
    if (c < 2 || c > 4 || r < 2 || r > 5) assert.equal(v, 0, `region ${c}, ${r} is away from the disc`);
  }));
  const w = gap.worst;
  assert.ok(w.col >= 2 && w.col <= 4 && w.row >= 2 && w.row <= 5, JSON.stringify(w));
  assert.deepEqual([w.x, w.y, w.width, w.height, w.off], [w.col * 20, w.row * 10, 20, 10, gap.grid.off[w.row][w.col]]);
  const total = gap.grid.off.flat().reduce((s, v) => s + v * 200, 0);
  near(total / (160 * 80), gap.off, 'the regions hold every pixel off', 1e-3);
});

test('contact sheet: frameGap lays pixels over white, takes a threshold, bounds uneven regions and refuses two sizes', () => {
  const white = rgbaImage(4, 4, () => [255, 255, 255, 255]);
  assert.deepEqual([frameGap(rgbaImage(4, 4, () => [0, 0, 0, 0]), white).mean, frameGap(white, rgbaImage(4, 4, () => [0, 0, 0, 0])).off], [0, 0], 'transparent reads as white');
  const grey = rgbaImage(4, 4, () => [235, 235, 235, 255]);
  assert.deepEqual([frameGap(white, grey).mean, frameGap(white, grey).off, frameGap(white, grey, 10).off, frameGap(white, grey, 20).off], [20, 0, 1, 0], 'off is over the threshold, not at it');
  // 10 x 5 px in 8 x 5 regions: columns 2, 1, 1, 1, 2, 1, 1, 1 px wide.
  const one = frameGap(rgbaImage(10, 5, () => [255, 255, 255, 255]), rgbaImage(10, 5, (x, y) => (x === 6 && y === 3 ? [0, 0, 0, 255] : [255, 255, 255, 255])));
  assert.deepEqual([one.grid.cols, one.grid.rows, one.off], [8, 5, 0.02]);
  assert.deepEqual(one.worst, { col: 4, row: 3, x: 5, y: 3, width: 2, height: 1, off: 0.5 });
  assert.throws(() => frameGap(rgbaImage(8, 5, () => [0, 0, 0, 255]), rgbaImage(10, 5, () => [0, 0, 0, 255])),
    /^Error: seeds: the render is 10 x 5 px and the reference 8 x 5 px; the comparison is pixel by pixel at the same place and rescales nothing, so draw the render at the reference's size/);
  assert.deepEqual(frameText(one), [
    '10 x 5 px: mean channel difference 5.10 of 255; 2.0% of pixels off by more than 32', 'share off by region, 8 x 5, top row first:',
    ...[0, 0, 0, 1, 0].map((r) => [0, 0, 0, 0, r * 50, 0, 0, 0].map((v) => (v.toFixed(1) + '%').padStart(7)).join('')),
    'most off: column 5 of 8, row 4 of 5, pixels 5 to 6 across and 3 to 3 down: 50.0% off']);
});

test('contact sheet: --compare prints the frame gap of two PNG files and refuses its other arguments', () => {
  assert.deepEqual(parseArgs(['--compare', 'a.png', 'b.PNG']), { compare: { render: 'a.png', reference: 'b.PNG' }, threshold: FRAME_THRESHOLD, json: false });
  assert.deepEqual(parseArgs(['--json', '--threshold', '0', '--compare', 'a.png', 'b.png']).threshold, 0);
  assert.equal(parseArgs(['--compare', 'a.png', 'b.png', '--threshold', '12.5']).threshold, 12.5);
  for (const [args, cause] of [
    [['--compare', 'a.png'], '--compare needs a render and a reference, two .png files, got a.png'],
    [['--compare', 'a.png', 'b.webp'], '--compare needs a render and a reference, two .png files, got a.png b.webp'],
    [['--compare', 'a.png', 'b.png', '--threshold', '255'], '--threshold takes a plain decimal channel difference from 0 to under 255, such as 24, got 255'],
    [['--compare', 'a.png', 'b.png', '--threshold'], '--threshold takes a plain decimal channel difference from 0 to under 255, such as 24, got nothing'],
    [['--compare', 'a.png', 'b.png', '--png'], '--compare takes only --threshold and --json beside its two files, got --png'],
    [['--compare', 'a.png', 'b.png', '--values'], '--compare takes only --threshold and --json beside its two files, got --values'],
    [['drift', '--compare', 'a.png', 'b.png'], '--compare takes only --threshold and --json beside its two files, got drift'],
  ]) assert.throws(() => parseArgs(args), (e) => e.message === `seeds: ${cause}\n${USAGE}`, args.join(' '));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-compare-'));
  try {
    const file = (name, image) => { fs.writeFileSync(path.join(dir, name), pngBytes(image)); return path.join(dir, name); };
    const ref = file('ref.png', discFrame(60)), render = file('render.png', discFrame(80)), small = file('small.png', rgbaImage(8, 8, () => [0, 0, 0, 255]));
    const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), '--compare', ...args], { encoding: 'utf8' });
    const text = run(render, ref);
    assert.equal(text.status, 0, text.stderr);
    const gap = frameGap(discFrame(60), discFrame(80));
    assert.equal(text.stdout, [`${render} against ${ref}, ${frameText(gap)[0]}`, ...frameText(gap).slice(1)].join('\n') + '\n');
    const json = run(render, ref, '--threshold', '100', '--json');
    assert.deepEqual(JSON.parse(json.stdout), { ok: true, tool: 'seeds', ...frameGap(discFrame(60), discFrame(80), 100) });
    const mismatch = run(small, ref);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /^seeds: the render is 8 x 8 px and the reference 160 x 80 px; .*, such as with node "[^"]+\/tools\/still-cli\.js" "<piece>" --scale "<k>", or crop the reference to the render's\n/);
    const missing = run(path.join(dir, 'none.png'), ref);
    assert.match(missing.stderr, /^seeds: --compare cannot read .*none\.png: ENOENT/);
    fs.writeFileSync(path.join(dir, 'fake.png'), 'not a png');
    assert.match(run(path.join(dir, 'fake.png'), ref).stderr, /^seeds: .*fake\.png is not a PNG file/);
    // A JPEG named .png: the advice names the file that is one, the render or the reference.
    fs.writeFileSync(path.join(dir, 'jpeg.png'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]));
    assert.match(run(path.join(dir, 'jpeg.png'), ref).stderr, /^seeds: .*jpeg\.png is a JPEG image; this tool reads PNG only, so save the render as PNG first/);
    assert.match(run(render, path.join(dir, 'jpeg.png')).stderr, /^seeds: .*jpeg\.png is a JPEG image; this tool reads PNG only, so save the reference as PNG first/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('contact sheet: a --reference strip measures each 100% crop against the decoded photo before it offers window.__sheet', async () => {
  // Small cells, so the stand-in's crops are quick to measure.
  const strip = { frames: 3, loupe: true, scale: 0.1 }, { w, h, W } = planStrip(validate(EXAMPLES.readout), strip).loupe;
  const cut = { w, h, name: 'photo.png', src: 'data:image/png;base64,CROP', at: null, x: 1, y: 1, scale: 1, sx: 0, sy: 0, sw: w, sh: h };
  const html = page(['readout'], 3, 1, [], null, null, strip, cut);
  assert.match(html, /<img id="reference-photo" src="data:image\/png;base64,CROP"/);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  assert.doesNotMatch(page(['readout'], 3, 1, [], null, null, strip), /function styleStats/, 'a strip without a photo is unchanged');
  const { window, elements, draws, reads } = runStrip(strip, {}, 'readout', [], 3, null, cut);
  assert.equal(window.__sheet, undefined, 'the sheet waits for the photo to decode');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(window.__sheet.cells.length, 3);
  // The photo is drawn whole at its own size and read at that size.
  const photo = draws.filter((d) => d.args[0] && d.args[0].tag === 'reference-photo');
  assert.deepEqual(photo.map((d) => [d.canvas.width, d.canvas.height, ...d.args.slice(1)]), [[w, h, 0, 0]]);
  assert.deepEqual(reads.filter((r) => r.canvas === photo[0].canvas).map((r) => r.rect), [[0, 0, w, h]]);
  // Each crop is measured over white, cut from the film at the cell's own crop rectangle, and read whole.
  const isFilm = (d) => d.args[0] && d.args[0].tag === 'canvas' && d.args[0].width === W;
  // The measure canvas is the one read back that the film is drawn into; each shown crop is drawn into but never read.
  const measure = reads.map((r) => r.canvas).find((c) => draws.some((d) => d.canvas === c && isFilm(d)));
  const ops = draws.filter((d) => d.canvas === measure).map((d) => (d.fill !== undefined ? [d.fill, ...d.args] : [isFilm(d) ? 'film' : 'other', ...d.args.slice(1)]));
  assert.deepEqual(ops, JSON.parse(JSON.stringify(window.__sheet.cells.flatMap((cell) => [['#fff', 0, 0, w, h], ['film', cell.loupe.x, cell.loupe.y, w, h, 0, 0, w, h]]))));
  assert.deepEqual(reads.filter((r) => r.canvas === measure).map((r) => r.rect), Array(3).fill([0, 0, w, h]));
  // The stand-in canvases read back transparent pixels, so neither side has any to measure.
  for (const cell of window.__sheet.cells) assert.deepEqual(JSON.parse(JSON.stringify([cell.style.pixels, cell.style.colour])), [{ piece: 0, reference: 0 }, null]);
  assert.equal(elements.filter((el) => /^style gap from the photo: colour none · /.test(el.textContent || '')).length, 3, 'each crop is captioned with its gap');
});

test('contact sheet: --values, --grey and --colour-vision add views to any sheet or strip, and leave the arguments unchanged without them', () => {
  assert.deepEqual(parseArgs(['drift', '--values']).views, { values: true, grey: false, colourVision: false, gamut: false });
  const strip = parseArgs(['readout', '--frames', '3', '--grey', '--colour-vision']);
  assert.deepEqual([strip.strip.frames, strip.views], [3, { values: false, grey: true, colourVision: true, gamut: false }]);
  assert.deepEqual(parseArgs(['drift', '3', '--param', 'reach', '--values']).views, { values: true, grey: false, colourVision: false, gamut: false }, 'a sweep takes them');
  assert.deepEqual(parseArgs(['drift', '--gamut', 'FOGRA39L.txt']).views, { values: false, grey: false, colourVision: false, gamut: 'FOGRA39L.txt' }, '--gamut on a seed sheet, with the file it reads');
  assert.deepEqual(parseArgs(['readout', '--at', '0', '--gamut', 'data/FOGRA39L.txt']).views, { values: false, grey: false, colourVision: false, gamut: 'data/FOGRA39L.txt' }, 'and on a strip');
  assert.equal('views' in parseArgs(['drift']), false, 'without the flags a seed sheet\'s arguments are unchanged');
  assert.equal('views' in parseArgs(['readout', '--frames', '3']), false, 'and so are a strip\'s');
  const out = path.join(__dirname, '..', 'out');
  const all = { values: true, grey: true, colourVision: true };
  assert.equal(sheetStem(['readout'], [], null, null, { frames: 3 }, null, { values: true, grey: false, colourVision: false }), path.join(out, 'readout-frames+values'));
  assert.equal(path.basename(sheetStem(['readout'], [], null, null, { at: [2] }, null, all)), 'readout-at+values+grey+colour-vision');
  assert.equal(path.basename(sheetStem(['drift'], [], null, null, null, null, { values: true, grey: true, colourVision: false })), 'drift-seeds+values+grey');
  assert.equal(path.basename(sheetStem(['drift'], [], null, null, null, null, { values: false, grey: false, colourVision: false, gamut: true })), 'drift-seeds+gamut');
  assert.equal(path.basename(sheetStem(['readout'], [], null, null, { at: [2] }, null, { ...all, gamut: true })), 'readout-at+values+grey+colour-vision+gamut');
  assert.equal(sheetStem(Object.keys(EXAMPLES), [], null, null, null, null, { values: true }), path.join(out, 'seeds+values'));
  for (const view of ['values', 'grey']) {
    assert.notEqual(sheetStem(['drift'], ['reach', view]), sheetStem(['drift'], ['reach'], null, null, null, null, { [view]: true }), `a parameter named ${view} never takes the --${view} sheet's name`);
  }
  assert.equal(sheetStem(['readout'], [], null, null, { frames: 3 }, null, null), path.join(out, 'readout-frames'), 'without views the name is unchanged');
});

test('contact sheet: cellViews\' grey is the grey of each pixel\'s OKLCh lightness over white', () => {
  const { toSRGB } = require('../core/colour.js');
  const greyOf = (c) => Math.round(255 * toSRGB(oklch(c)[0] ** 3));
  const views = (rgba) => cellViews(rgbaImage(4, 2, () => rgba), { values: false, grey: true, colourVision: false });
  const flat = views([0xc0, 0x40, 0x40, 255]);
  assert.ok(flat.grey.data.every((v, i) => (i % 4 === 3 ? v === 255 : Math.abs(v - greyOf('#c04040')) <= 1)), 'a colour gives its own grey, opaque');
  assert.equal(views([0, 0, 0, 0]).grey.data[0], 255, 'a transparent pixel is the sheet\'s white');
  assert.ok(Math.abs(views([0, 0, 0, 128]).grey.data[0] - greyOf('#7f7f7f')) <= 1, 'half-transparent black is laid over white');
  assert.deepEqual([flat.values, flat.deuteranopia, flat.protanopia, flat.tritanopia, flat.peak, flat.radius], [null, null, null, null, null, null], 'views not asked for are null, and there is no peak without values');
  near(flat.lightness.mean, oklch('#c04040')[0], 'the cell\'s mean lightness', 1e-4);
});

test('contact sheet: cellViews\' value view blurs 2% of the width, then cuts lightness into 3 levels', () => {
  const { toSRGB } = require('../core/colour.js');
  const only = { values: true, grey: false, colourVision: false };
  const halves = cellViews(greyImage(200, 100, (x) => (x < 100 ? 0 : 255)), only);
  assert.equal(halves.radius, 4);
  const at = (v, x, y) => v.values.data[(y * v.values.width + x) * 4];
  const levels = [1 / 6, 0.5, 5 / 6].map((L) => Math.round(255 * toSRGB(L ** 3)));
  assert.deepEqual([at(halves, 100 - 13, 50), at(halves, 100 + 13, 50)], [levels[0], levels[2]], 'the dark and light levels away from the edge');
  assert.deepEqual([halves.lightness.min, halves.lightness.max], [0, 1]);
  const ramp = cellViews(greyImage(256, 8, (x) => x), only);
  assert.equal(new Set(ramp.values.data.filter((_, i) => i % 4 === 0)).size, 3, 'a full ramp gives exactly 3 values');
  const line = cellViews(greyImage(200, 100, (x) => (x === 60 ? 0 : 255)), only);
  assert.equal(line.values.data.filter((v, i) => i % 4 === 0 && v !== levels[2]).length, 0, 'a one-pixel line blurs into the light level before the cut');
  const mid = cellViews(greyImage(20, 10, () => Math.round(255 * toSRGB(0.5 ** 3))), only);
  assert.equal(at(mid, 5, 5), levels[1], 'lightness near 0.5 is the middle level');
});

test('contact sheet: --readout adds the value view and reports the share of each level it paints', () => {
  const args = parseArgs(['drift', '--readout']);
  assert.deepEqual(args.views, { values: true, grey: false, colourVision: false, gamut: false, readout: true });
  assert.equal(path.basename(sheetStem(['drift'], [], null, null, null, null, args.views)), 'drift-seeds+values+readout', 'its sheet never replaces the plain --values sheet');
  const only = { values: true, readout: true };
  const thirds = cellViews(greyImage(300, 30, (x) => (x < 75 ? 0 : x < 150 ? 118 : 255)), only);
  const painted = [0, 0, 0], levels = [...new Set(thirds.values.data.filter((_, i) => i % 4 === 0))].sort((a, b) => a - b);
  for (let i = 0; i < thirds.values.data.length; i += 4) painted[levels.indexOf(thirds.values.data[i])]++;
  assert.deepEqual(Object.values(thirds.valueShares), painted.map((c) => +(c / (300 * 30)).toFixed(4)), 'the shares count the levels the view paints');
  assert.equal('valueShares' in cellViews(greyImage(20, 10, () => 90), { values: true }), false, 'plain --values reports no shares');
});

test('contact sheet: cellViews\' peak is the strongest step of blurred lightness, null on a flat image', () => {
  const only = { values: true, grey: false, colourVision: false };
  const disc = (cx) => greyImage(160, 80, (x, y) => (Math.hypot(x - cx, y - 40) < 15 ? 0 : 255));
  const v = cellViews(disc(50), only);
  assert.ok(Math.abs(Math.hypot(v.peak.x - 50, v.peak.y - 40) - 15) <= v.radius + 1, `peak ${JSON.stringify(v.peak)} on the disc's edge`);
  assert.ok(v.peak.contrast > 0.1);
  assert.equal(cellViews(disc(109), only).peak.contrast, v.peak.contrast, 'the mirrored disc gives the same contrast');
  assert.equal(cellViews(greyImage(40, 20, () => 90), only).peak, null, 'a flat image has no peak');
});

test('contact sheet: cellViews\' colour-vision views use the Machado 2009 matrices, keeping greys and merging what each dichromat cannot tell apart', () => {
  const views = (pixels) => cellViews(rgbaImage(pixels.length, 1, (x) => [...pixels[x], 255]), { values: false, grey: false, colourVision: true });
  const grey = views([[128, 128, 128]]);
  for (const name of ['deuteranopia', 'protanopia', 'tritanopia']) {
    assert.ok([0, 1, 2].every((c) => Math.abs(grey[name].data[c] - 128) <= 1), `${name} keeps a grey`);
  }
  // A red and the green of the same OKLab lightness, #00a600.
  near(oklch('#00a600')[0], oklch('#ff0000')[0], 'the pair shares a lightness', 1e-3);
  const pair = views([[255, 0, 0], [0, 166, 0]]);
  const apart = (d) => Math.hypot(d[0] - d[4], d[1] - d[5], d[2] - d[6]);
  for (const name of ['deuteranopia', 'protanopia']) {
    assert.ok(apart(pair[name].data) < 0.3 * Math.hypot(255, 166), `${name} merges red and green: ${apart(pair[name].data).toFixed(1)}`);
  }
  assert.ok(apart(pair.tritanopia.data) > 0.8 * Math.hypot(255, 166), 'tritanopia keeps them apart');
  const blue = views([[0, 0, 255]]), moved = (d) => Math.hypot(d[0], d[1], d[2] - 255);
  assert.ok(moved(blue.tritanopia.data) > 100 && moved(blue.tritanopia.data) > 2 * moved(blue.deuteranopia.data), 'tritanopia moves blue most');
});

test('contact sheet: cellViews\' print-gamut view flags colours outside an approximate coated-paper gamut and paints them magenta', () => {
  const { mixOklch, rgb, toSRGB } = require('../core/colour.js');
  const only = { values: false, grey: false, colourVision: false, gamut: PRINT };
  const bytes = (hex) => [...rgb(hex).slice(0, 3).map((c) => Math.round(255 * c)), 255];
  const view = (pixels) => cellViews(rgbaImage(pixels.length, 1, (x) => pixels[x]), only);
  const greyHex = (hex) => '#' + Math.round(255 * toSRGB(oklch(hex)[0] ** 3)).toString(16).padStart(2, '0').repeat(3);
  for (const hex of ['#00ff00', '#0000ff']) {
    const v = view([bytes(hex)]);
    assert.equal(v.outside.share, 1, `${hex} is outside`);
    assert.ok(v.outside.excess > 0.1, `${hex} is far from the gamut: ${v.outside.excess}`);
    assert.deepEqual([...v.gamut.data], [255, 0, 255, 255], `${hex} is painted magenta`);
    // Drained by chroma alone, as stills.md's soft proof says, it comes inside.
    const drained = view([bytes(mixOklch(hex, greyHex(hex), 0.9))]);
    assert.deepEqual({ ...drained.outside }, { share: 0, excess: 0 }, `${hex} drained by 0.9 is inside`);
  }
  for (const pixel of [[128, 128, 128, 255], [255, 255, 255, 255], [0, 0, 0, 255], [0, 0, 0, 0], bytes('#9a7b64')]) {
    const v = cellViews(rgbaImage(1, 1, () => pixel), { ...only, grey: true });
    assert.deepEqual({ ...v.outside }, { share: 0, excess: 0 }, `${pixel} is inside`);
    assert.deepEqual([...v.gamut.data], [...v.grey.data], `${pixel} is painted its grey`);
  }
  // The press's own colours print: the sRGB renditions of the data's C, M, Y, R, G and B solids and of its 20%
  // magenta tint, absolute and after black-point compensation, and a mid-chroma red.
  const inv = (f) => (f * f * f > 216 / 24389 ? f * f * f : (116 * f - 16) * 27 / 24389);
  const Yp = inv((PRINT.faces[0][0][0][0] + 16) / 116), Yk = inv((PRINT.blackL + 16) / 116);
  const rendition = ([L, a, b], bpc) => {
    const fy = (L + 16) / 116, xyz = [0.96422 * inv(fy + a / 500), inv(fy), 0.82521 * inv(fy - b / 200)];
    const [X, Y, Z] = bpc ? xyz.map((v, i) => (v - Yk * [0.96422, 1, 0.82521][i]) / (Yp - Yk)) : xyz;
    const lin = [3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z, -0.9787684 * X + 1.9161415 * Y + 0.0334540 * Z, 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z];
    return [...lin.map((v) => Math.round(255 * toSRGB(Math.max(0, Math.min(1, v))))), 255];
  };
  const [cm, my, yc] = PRINT.faces, own = [yc[0][5], cm[0][5], my[0][5], my[5][5], yc[5][5], cm[5][5], cm[0][2]];
  const solids = view([...own.map((lab) => rendition(lab, false)), ...own.map((lab) => rendition(lab, true)), bytes('#c03030')]);
  assert.deepEqual({ ...solids.outside }, { share: 0, excess: 0 }, 'the data\'s solids and tints are inside');
  // Near-white grounds and pale tints the synthetic press prints within 0.02 of OKLab, as the reference gamut of
  // the test below measures them.
  for (const hex of ['#fffff0', '#ffffe0', '#f0fff0', '#e0e0ff', '#fffad5']) {
    assert.deepEqual({ ...view([bytes(hex)]).outside }, { share: 0, excess: 0 }, `${hex} is inside`);
  }
  // The other sRGB primary and pale colours the data cannot reach within 0.03 stay outside.
  for (const hex of ['#ff0000', '#ccffcc', '#ccffff']) assert.equal(view([bytes(hex)]).outside.share, 1, `${hex} is outside`);
  const mixed = view([bytes('#00ff00'), bytes('#9a7b64')]);
  assert.equal(mixed.outside.share, 0.5, 'one pixel of two is outside');
  assert.deepEqual([mixed.values, mixed.grey, mixed.deuteranopia, mixed.protanopia, mixed.tritanopia, mixed.peak], [null, null, null, null, null, null], 'views not asked for stay null');
  assert.equal(cellViews(rgbaImage(1, 1, () => bytes('#00ff00')), { values: true }).outside, null, 'no gamut without --gamut');
  // Fixed colour grids keep their share and excess, as the data's two-ink patches and its solids with black set them.
  const grids = [
    [rgbaImage(64, 64, (x, y) => [x * 4, y * 4, (x * 7 + y * 13) & 255, 255]), { share: 0.5264, excess: 0.1696 }],
    [rgbaImage(32, 32, (x, y) => [200 + x, 200 + y, 255 - x - y, 255]), { share: 0.0254, excess: 0.0298 }],
    [rgbaImage(32, 32, (x, y) => [x * 8, 255 - y * 8, 128, x * 8]), { share: 0.2285, excess: 0.068 }],
  ];
  for (const [image, outside] of grids) assert.deepEqual({ ...cellViews(image, only).outside }, outside, `a ${image.width}x${image.height} grid`);
  const edges = cellViews.gamutEdges;
  cellViews(grids[0][0], only);
  assert.equal(cellViews.gamutEdges, edges, 'the edges are built once and reused');
  // Other data builds other edges, and the first data's come back with it.
  const darker = { ...PRINT, blacks: PRINT.blacks.map((pair) => pair.map(([L, a, b]) => [L * 0.9, a, b])) };
  assert.notDeepEqual({ ...cellViews(grids[0][0], { gamut: darker }).outside }, grids[0][1], 'darker solids with black give the grid another share');
  assert.equal(cellViews.gamutEdges.data, darker, 'the edges follow the data');
  assert.deepEqual({ ...cellViews(grids[0][0], only).outside }, grids[0][1], 'and the first data gives its share again');
});

test('contact sheet: the print-gamut view searches each colour once and paints and counts as a search of every pixel would', () => {
  const only = { values: false, grey: false, colourVision: false, gamut: PRINT };
  // Copies of cellViews from its source holding no searched colour, or at most 8.
  const holding = (max) => {
    const source = cellViews.toString();
    assert.ok(source.includes('MAX_SEARCHED = 65536'), 'the source bounds its searched colours at 65536');
    return vm.runInThisContext(`(${source.replace('MAX_SEARCHED = 65536', `MAX_SEARCHED = ${max}`)})`);
  };
  // A saturated cell: on the left six primaries and secondaries in blocks that repeat down the rows, on the right a
  // sweep of hue across and of value down, each colour at four opacities in turn, nearly every pixel its own colour.
  const hsv = (h, v) => [5, 3, 1].map((n) => { const k = (n + h * 6) % 6; return Math.round(255 * v * (1 - Math.max(0, Math.min(k, 4 - k, 1)))); });
  const image = rgbaImage(160, 96, (x, y) => (x < 60 ? [...hsv(((x >> 3) + (y >> 3)) % 6 / 6, 1), 255] : [...hsv((x - 60) / 100, 1 - (y >> 2) / 40), 255 - (y & 3) * 40]));
  const keys = new Set();
  for (let i = 0; i < image.data.length; i += 4) keys.add(image.data.slice(i, i + 4).join());
  assert.ok(keys.size > 5000 && image.width * image.height - keys.size > 5000, `many distinct and many repeated colours: ${keys.size} of ${image.width * image.height}`);
  const cached = cellViews(image, only);
  assert.ok(cached.outside.share > 0.3 && cached.outside.share < 0.9, `some pixels outside, some inside: ${cached.outside.share}`);
  for (const max of [0, 8]) {
    const fresh = holding(max)(image, only);
    assert.deepEqual({ ...fresh.outside }, { ...cached.outside }, `holding ${max} searched colours, the share and excess match`);
    assert.equal(fresh.gamut.data.findIndex((v, i) => v !== cached.gamut.data[i]), -1, `holding ${max} searched colours, every painted byte matches`);
  }
});

test('contact sheet: every cellViews view keeps its recorded output, alone or with the others, over flat runs and a varied ramp', () => {
  // Flat runs of a colour outside the gamut, paper, a half-transparent blue and transparency on the left; a ramp of
  // colour and opacity on the right.
  const flats = [[0, 255, 0, 255], [250, 250, 240, 255], [30, 40, 200, 128], [0, 0, 0, 0]];
  const image = rgbaImage(64, 40, (x, y) => (x < 24 ? flats[(y >> 3) % 4] : [x * 4, y * 6, (x * 7 + y * 13) & 255, 255 - (x & 3) * 60]));
  const digest = (v) => createHash('sha256').update(JSON.stringify(v, (k, x) => (x instanceof Uint8ClampedArray ? Buffer.from(x).toString('base64') : x))).digest('hex').slice(0, 16);
  const recorded = { values: '713c5ddf9e3d8b2c', grey: '9fcb9b9326717957', colourVision: '1a19bf945c3654d7', gamut: '583a4bbfb4bfa0bd', all: 'a56b301282ff3497' };
  const sets = { values: { values: true }, grey: { grey: true }, colourVision: { colourVision: true }, gamut: { gamut: PRINT }, all: { values: true, grey: true, colourVision: true, gamut: PRINT } };
  // The chroma readout and the samples have their own tests; leaving them out keeps these hashes pinned to the views.
  for (const [name, views] of Object.entries(sets)) assert.equal(digest({ ...cellViews(image, views), chroma: undefined, saturated: undefined, samples: undefined }), recorded[name], `${name}: every output as recorded`);
});

test('contact sheet: the print-gamut view refuses rings that do not rise in hue or do not darken level by level', () => {
  const pixel = rgbaImage(1, 1, () => [128, 128, 128, 255]);
  const edges = (cellViews(pixel, { gamut: PRINT }), cellViews.gamutEdges);
  // C+M and M swapped among the solids with black: the ring steps back from magenta to blue.
  const swapped = { ...PRINT, blacks: [PRINT.blacks[0], PRINT.blacks[2], PRINT.blacks[1], ...PRINT.blacks.slice(3)] };
  assert.throws(() => cellViews(pixel, { gamut: swapped }), /^Error: seeds: print-gamut ring 6 steps from hue [\d.]+ to [\d.]+ degrees at patch \d+; each ring must rise in hue at every step, so the --gamut view has no edge to test against$/);
  // The cyan solid with 40% black lighter than with 20%: level 7 rises above level 6 at cyan hues.
  const [k20, [L, a, b]] = PRINT.blacks[0];
  const lifted = { ...PRINT, blacks: [[k20, [k20[0] + 18, a, b]], ...PRINT.blacks.slice(1)] };
  assert.throws(() => cellViews(pixel, { gamut: lifted }), /^Error: seeds: print-gamut level 7 is not darker than level 6 at hue [\d.]+ degrees \(L [\d.]+ under [\d.]+\); each ring must be darker than the one before it at every hue, so the --gamut view has no edge to test against$/);
  assert.ok(L < k20[0], 'the data\'s own cyan with 40% black is darker than with 20%');
  assert.equal(cellViews.gamutEdges, edges, 'a refused build keeps the edges it found');
});

test('contact sheet: printData reads the patches the print-gamut view needs from FOGRA39L.txt\'s layout, and refuses what it cannot read', async (t) => {
  const text = fs.readFileSync(PRINT_FILE, 'utf8');
  // The fields by name, in any order, with others between them, and CRLF endings.
  const rows = text.split('\n'), format = rows.indexOf('BEGIN_DATA_FORMAT') + 1, begin = rows.indexOf('BEGIN_DATA');
  const order = [0, 5, 6, 7, 1, 2, 3, 4], swap = (row) => { const v = row.split('\t'); return [...order.map((i) => v[i]), 'x'].join('\t'); };
  const moved = [...rows.slice(0, format), swap(rows[format]).replace(/x$/, 'SAMPLE_NAME'), ...rows.slice(format + 1, begin + 1),
    ...rows.slice(begin + 1, rows.indexOf('END_DATA')).map(swap), ...rows.slice(rows.indexOf('END_DATA'))].join('\r\n');
  assert.deepEqual(printData(moved, 'moved.txt'), PRINT, 'fields are found by name');
  // A repeated patch: the first line counts.
  const paper = rows.find((row) => /^\d+\t0\t0\t0\t0\t/.test(row));
  const twice = text.replace(`\n${paper}\n`, `\n${paper}\n${paper.replace(/\t[\d.-]+$/, '\t9.99')}\n`);
  assert.notEqual(twice, text);
  assert.deepEqual(printData(twice, 'twice.txt'), PRINT, 'a repeated patch keeps its first line');
  assert.equal(PRINT.faces[0][0][0][0], 94.75, 'the paper patch\'s L, as the fixture gives it');
  const hint = 'download FOGRA39L.txt, Fogra\'s data for offset printing on coated paper, from https://registry.color.org/cmyk-registry/fogra39 and pass its path, such as --gamut FOGRA39L.txt';
  assert.throws(() => printData('CGATS.17\n', 'empty.txt'), { message: `seeds: empty.txt holds no BEGIN_DATA_FORMAT ... END_DATA_FORMAT and BEGIN_DATA ... END_DATA blocks, so it is not characterization data in the layout of FOGRA39L.txt; ${hint}` });
  assert.throws(() => printData(text.replace('\tLAB_A\t', '\tLAB_X\t'), 'nolab.txt'), { message: `seeds: nolab.txt has no LAB_A field; the print-gamut view reads each patch's CMYK coverage and CIELAB, as FOGRA39L.txt holds them; ${hint}` });
  const cyan = rows.find((row) => /^\d+\t100\t0\t0\t20\t/.test(row));
  assert.throws(() => printData(text.replace(`${cyan}\n`, ''), 'short.txt'), { message: 'seeds: short.txt has no patch C100 M0 Y0 K20; the print-gamut view reads the tints of C, M and Y at 10, 20, 40, 70, 100% with their two-ink patches, the solids with 20 and 40% black, and C, M and K 100%, as FOGRA39L.txt holds them; pass the whole file the registry publishes' });
  const line = rows.indexOf(cyan) + 1;
  assert.throws(() => printData(text.replace(cyan, cyan.replace(/\t[\d.-]+$/, '')), 'cut.txt'), { message: `seeds: cut.txt line ${line} holds 7 values where its data format names 8 fields, or a CMYK or LAB value that is not a number: ${cyan.replace(/\t[\d.-]+$/, '')}` });
  // A file seeds cannot read is refused before anything is written.
  const argv = process.argv, missing = path.join(os.tmpdir(), 'artifex-no-such-FOGRA39L.txt');
  t.after(() => { process.argv = argv; });
  process.argv = [process.execPath, 'contact-sheet.js', 'drift', '--gamut', missing];
  await assert.rejects(main(), { message: `seeds: --gamut cannot read ${missing}: ENOENT; nothing was written; ${hint}` });
  // So is a file it reads but cannot use.
  const empty = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-gamut-')), 'FOGRA39L.txt');
  t.after(() => fs.rmSync(path.dirname(empty), { recursive: true, force: true }));
  fs.writeFileSync(empty, 'CGATS.17\n');
  process.argv = [process.execPath, 'contact-sheet.js', 'drift', '--gamut', empty];
  await assert.rejects(main(), { message: `seeds: ${empty} holds no BEGIN_DATA_FORMAT ... END_DATA_FORMAT and BEGIN_DATA ... END_DATA blocks, so it is not characterization data in the layout of FOGRA39L.txt; ${hint}; nothing was written` });
});

test('contact sheet: the print-gamut view keeps its false flags and false passes against a denser reference of the synthetic data', () => {
  const { got, flags, passes, named, said } = printGamutLimits(PRINT_FILE);
  // The model between the view's patches errs both ways against the denser reference, by little.
  assert.deepEqual(got, { colours: 4096, outside: 2330, flags: 61, flagExcess: 0.032, passes: 14, passMiss: 0.0237 }, said);
  for (const c of [...flags, ...passes]) assert.ok(Math.abs(c.d - 0.02) < 0.03, `${c.hex} errs by little: ${c.d}`);
  for (const hex of ['#00ff00', '#0000ff', '#ff0000', '#000080']) assert.ok(named(hex).d > 0.02 && named(hex).flagged, `${hex} is outside and flagged`);
  for (const hex of ['#fffff0', '#e0e0ff', '#808080']) assert.ok(named(hex).d <= 0.02 && !named(hex).flagged, `${hex} is inside and passed`);
});

test('contact sheet: the print-gamut view keeps the false flags and false passes its Limits text counts against FOGRA39L', { skip: !process.env.ARTIFEX_FOGRA39L && 'set ARTIFEX_FOGRA39L to the path of FOGRA39L.txt to run it' }, () => {
  const { got, flags, passes, named, view, colour, said } = printGamutLimits(process.env.ARTIFEX_FOGRA39L);
  assert.deepEqual(got, { colours: 4096, outside: 1912, flags: 34, flagExcess: 0.0265, passes: 9, passMiss: 0.0215 }, said);
  // The examples the Limits text names, with the reference's distance and the view's verdict.
  for (const hex of ['#9900aa', '#33bb00', '#00ccbb', '#000080', '#ccffcc', '#e0ffe0', '#ccffff', '#ffff99']) {
    assert.ok(named(hex).d > 0.02 && named(hex).flagged, `${hex} is outside and flagged`);
  }
  // The documented excess of navy is about 0.09 with this black; a black of L 16 would give about 0.04.
  assert.ok(Math.abs(view([colour(0, 0, 128)]).outside.excess - 0.086) < 0.01, 'navy #000080 lies about 0.086 outside');
  for (const hex of ['#fffff0', '#ffffcc', '#e0e0ff', '#f0fff0']) assert.ok(named(hex).d <= 0.02 && !named(hex).flagged, `${hex} is inside and passed`);
  const hexes = (list) => list.map((c) => c.hex);
  for (const hex of ['#eeee00', '#ffffbb', '#0077cc', '#66aaee', '#447700', '#99cc22', '#ee3399', '#ffccee', '#ee0000', '#220033', '#440044']) assert.ok(hexes(flags).includes(hex), `${hex} is a false flag`);
  for (const hex of ['#22bb99', '#66ccbb', '#44ccee', '#883399', '#ff9999', '#ff99aa']) assert.ok(hexes(passes).includes(hex), `${hex} is a false pass`);
});

test('contact sheet: a sheet or strip with --gamut reports each cell\'s share outside the print gamut and draws its view', () => {
  const views = { values: false, grey: false, colourVision: false, gamut: PRINT };
  const green = (w, h) => new Uint8ClampedArray(w * h * 4).fill(255).map((v, i) => (i % 4 === 0 || i % 4 === 2 ? 0 : v));
  // Cells 240 x 160 pixels, not 640 wide: every pixel is one colour, so the shares and excess do not depend on the size,
  // and each outside pixel's search of the gamut's edges is the cost.
  const strip = { frames: 3, scale: 0.25 };
  const painted = runStrip(strip, {}, 'readout', [], 3, null, null, null, views, green);
  assert.equal(painted.window.__sheet.cells.length, 3);
  assert.ok(painted.window.__sheet.cells.every((cell) => cell.gamut.share === 1 && cell.gamut.excess > 0.15), 'every pure-green cell lies outside');
  assert.equal(painted.elements.filter((el) => el.tag === 'figcaption' && typeof el.textContent === 'string' && el.textContent.startsWith('print gamut')).length, 3, 'one print-gamut caption per cell');
  // The stand-in canvases read back transparent pixels, which lie on white.
  assert.ok(runStrip(strip, {}, 'readout', [], 3, null, null, null, views).window.__sheet.cells.every((cell) => cell.gamut.share === 0), 'a white cell lies inside');
  assert.ok(painted.window.__sheet.cells.every((cell) => typeof cell.viewMs === 'number' && cell.viewMs >= 0), 'each cell times its views');
  assert.equal(painted.elements.filter((el) => typeof el.textContent === 'string' && / · views [\d.]+ ms · detail /.test(el.textContent)).length, 3, 'each stats line shows the view time');
  const plain = runStrip(null, {}, 'drift', [], 2).window.__sheet.cells;
  assert.ok(plain.every((cell) => !('gamut' in cell)), 'a sheet without --gamut has no gamut key');
  assert.ok(plain.every((cell) => cell.viewMs === null), 'a sheet without views has no view time');
});

test('contact sheet: a sheet or strip with views draws them under each cell and reports the peak in design units', () => {
  const all = { values: true, grey: true, colourVision: true };
  // Cells 48 x 32 pixels, not 640 wide: the stand-in canvases read back one flat colour, so nothing here depends on the size.
  const strip = { frames: 3, scale: 0.05 };
  const plain = runStrip(strip);
  const viewed = runStrip(strip, {}, 'readout', [], 3, null, null, null, all);
  assert.equal(viewed.cells.length - plain.cells.length, 15, 'five views under each of three cells');
  const captions = viewed.elements.filter((el) => el.tag === 'figcaption' && typeof el.textContent === 'string').map((el) => el.textContent);
  for (const start of ['values:', 'greyscale', 'deuteranopia', 'protanopia', 'tritanopia']) {
    assert.equal(captions.filter((text) => text.startsWith(start)).length, 3, start);
  }
  // The stand-in canvases read back transparent pixels, which lie flat on white.
  assert.ok(viewed.window.__sheet.cells.every((cell) => cell.peak === null && cell.lightness.mean === 1), 'a flat cell has no peak');
  assert.ok(plain.window.__sheet.cells.every((cell) => !('peak' in cell) && cell.lightness.mean === 1), 'without views a strip cell has its lightness and no peak');
  const sheet = runStrip(null, {}, 'drift', [], 2, null, null, null, { values: false, grey: true, colourVision: false });
  assert.equal(sheet.elements.filter((el) => el.tag === 'figcaption' && el.textContent === 'greyscale (OKLCh lightness)').length, 2, 'a seed sheet gets them too');
  assert.ok(sheet.window.__sheet.cells.every((cell) => !('peak' in cell)), 'no peak without --values');
  const html = page(['readout'], 3, 1, [], null, null, { frames: 3 }, null, null, all);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  assert.ok(!page(['drift'], 3, 1).includes('function cellViews'), 'without views a seed sheet is unchanged');
});

test('contact sheet: every time-strip cell reports the mean, min, max, range, p5 and p95 of its OKLCh lightness, with or without views', () => {
  // Left half opaque black, right half white: L runs from 0 to 1 and averages 0.5.
  const halves = (w, h) => {
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w / 2; x++) data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
    return data;
  };
  const { window } = runStrip({ frames: 3 }, {}, 'readout', [], 3, null, null, null, null, halves);
  const cells = window.__sheet.cells;
  assert.equal(cells.length, 3);
  for (const [i, cell] of cells.entries()) assert.deepEqual({ ...cell.lightness }, { mean: 0.5, min: 0, max: 1, range: 1, p5: 0, p95: 1 }, `cell ${i}`);
  near(cellViews(greyImage(4, 1, (x) => [40, 40, 200, 200][x]), {}).lightness.range, lightnessOf(200) - lightnessOf(40), 'range is max minus min', 1e-4);
  // Nearest rank on 20 pixels: p5 is the 1st lowest (ceil(0.05 * 20)) and p95 the 19th. One rank up changes p5 (the 2nd
  // is white) and one rank down changes p95 (the 18th is white); a rank down cannot change p5, as the rank is at least 1.
  const ranked = (blacks, n = 20) => cellViews(greyImage(n, 1, (x) => (x < blacks ? 0 : 255)), {}).lightness;
  assert.equal(ranked(1).p5, 0, 'p5 is the 1st lowest pixel, black, not the 2nd');
  assert.equal(ranked(19).p95, 0, 'p95 is the 19th lowest pixel, black, not the 20th');
  assert.equal(ranked(18).p95, 1, 'p95 is the 19th lowest pixel, white, not the 18th');
  // A rank that is not a whole number rounds up: ceil(1.5) = 2 and ceil(28.5) = 29 on 30 pixels, ceil(1.25) = 2 and
  // ceil(23.75) = 24 on 25, so floor and round-to-nearest each take the rank below on at least one of these.
  assert.equal(ranked(1, 30).p5, 1, '30 pixels: p5 is the 2nd lowest, white, not the 1st');
  assert.equal(ranked(2, 30).p5, 0, '30 pixels: p5 is the 2nd lowest, black');
  assert.equal(ranked(28, 30).p95, 1, '30 pixels: p95 is the 29th lowest, white, not the 28th');
  assert.equal(ranked(29, 30).p95, 0, '30 pixels: p95 is the 29th lowest, black');
  assert.equal(ranked(1, 25).p5, 1, '25 pixels: p5 is the 2nd lowest, white, not the 1st');
  assert.equal(ranked(23, 25).p95, 1, '25 pixels: p95 is the 24th lowest, white, not the 23rd');
  assert.equal(ranked(24, 25).p95, 0, '25 pixels: p95 is the 24th lowest, black');
  const sheet = runStrip(null, {}, 'drift', [], 2, null, null, null, null, halves);
  assert.ok(sheet.window.__sheet.cells.every((cell) => !('lightness' in cell) && !('chroma' in cell) && !('saturated' in cell)), 'a seed sheet without views reports none');
});

test('contact sheet: cellViews takes chroma p50 and p95 by nearest rank, rounding a fractional rank up', () => {
  const red = [208, 32, 32, 255], grey = [128, 128, 128, 255], redC = oklch('#d02020')[1];
  // `reds` red pixels after grey ones in a row of `n`: grey has no chroma, so a percentile reads one or the other.
  const chroma = (n, reds) => cellViews(rgbaImage(n, 1, (x) => (x >= n - reds ? red : grey)), {}).chroma;
  const is = (got, want, what) => near(got, want, what, 1e-3);
  // 25 pixels: p50 is the ceil(12.5) = 13th lowest; p95 the ceil(23.75) = 24th.
  is(chroma(25, 12).p50, 0, 'p50 of 25 with 13 grey is the 13th lowest, grey, not the 14th');
  is(chroma(25, 13).p50, redC, 'p50 of 25 with 12 grey is the 13th lowest, red, not the 12th');
  is(chroma(25, 2).p95, redC, 'p95 of 25 with 23 grey is the 24th lowest, red, not the 23rd');
  is(chroma(25, 1).p95, 0, 'p95 of 25 with 24 grey is the 24th lowest, grey');
  // 30 pixels: p95 is the ceil(28.5) = 29th lowest.
  is(chroma(30, 2).p95, redC, 'p95 of 30 with 28 grey is the 29th lowest, red, not the 28th');
  is(chroma(30, 1).p95, 0, 'p95 of 30 with 29 grey is the 29th lowest, grey, not the 30th');
  // 32 pixels: p95 is the ceil(30.4) = 31st lowest; the fraction .4 is below .5, so round-to-nearest takes the 30th.
  is(chroma(32, 2).p95, redC, 'p95 of 32 with 30 grey is the 31st lowest, red, not the 30th');
  is(chroma(32, 1).p95, 0, 'p95 of 32 with 31 grey is the 31st lowest, grey, not the 32nd');
});

test('contact sheet: cellViews reports OKLCh chroma percentiles and the most saturated small areas', () => {
  // A pale ground with a small saturated square at (40, 8) and a larger low-chroma patch at (4, 20); `patch` paints it.
  const ground = [232, 228, 220, 255], red = [208, 32, 32, 255];
  const frame = (patch) => rgbaImage(64, 40, (x, y) => (x >= 40 && x < 46 && y >= 8 && y < 14 ? red : x >= 4 && x < 24 && y >= 20 && y < 32 ? patch : ground));
  const hex = (c) => '#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
  const deg = (c) => (oklch(hex(c))[2] * 180) / Math.PI;
  const plain = cellViews(frame([150, 130, 110, 255]), {});
  near(plain.chroma.max, oklch(hex(red))[1], 'max is the square\'s chroma', 1e-4);
  near(plain.chroma.p50, oklch(hex(ground))[1], 'the median is the ground\'s chroma', 0.001);
  assert.equal(plain.chroma.high, +(36 / 2560).toFixed(4), 'only the square is over C 0.1');
  assert.equal(plain.chroma.areas, 1, 'one area over C 0.1: the square');
  const top = plain.saturated[0];
  assert.ok(plain.saturated.length >= 1 && plain.saturated.length <= 3, `one to three areas: ${plain.saturated.length}`);
  assert.deepEqual([top.x, top.y, top.w, top.h], [40, 8, 6, 6], 'the first area is the square, blocks of one pixel at width 64');
  near(top.chroma, oklch(hex(red))[1], 'its chroma', 1e-3);
  assert.ok(Math.abs(top.hue - deg(red)) < 1, `its hue ${top.hue} is the square's ${deg(red)}`);
  near(top.share, 36 / 2560, 'its share', 1e-4);
  const grey = cellViews(greyImage(32, 8, (x) => x * 8), {});
  assert.ok(grey.chroma.max < 1e-3, `a grey ramp has no chroma: ${grey.chroma.max}`);
  assert.equal(grey.saturated.length, 0, 'and no saturated area');
  // The patch tinted by a saturated light is found and counted.
  const tinted = cellViews(frame([200, 120, 40, 255]), {});
  const lit = tinted.saturated.find((a) => a.x === 4 && a.y === 20);
  assert.ok(lit && lit.w === 20 && lit.h === 12 && lit.chroma > 0.1, `the tinted patch is an area over C 0.1: ${JSON.stringify(tinted.saturated)}`);
  assert.equal(tinted.saturated[0].x, 40, 'the square stays the most saturated');
  assert.equal(tinted.chroma.high, +((36 + 240) / 2560).toFixed(4), 'the tinted patch counts as high chroma');
});

test('contact sheet: chroma.areas counts every area over C 0.1, listed or not', () => {
  // Blocks of one pixel at width 64; 4 px squares 4 px apart, so no two touch even on a corner.
  const ground = [232, 228, 220, 255], low = [150, 130, 110, 255];
  const squares = [[208, 32, 32, 255], [40, 60, 230, 255], [40, 170, 70, 255], [220, 120, 30, 255], [200, 40, 180, 255]];
  const hex = (c) => '#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
  for (const c of squares) assert.ok(oklch(hex(c))[1] > 0.1, `${hex(c)} is over C 0.1`);
  const lowC = oklch(hex(low))[1];
  assert.ok(lowC > 0.03 && lowC < 0.1, `the patch is between C 0.03 and 0.1: ${lowC}`);
  // `count` squares in a row at y 4, and the low-chroma patch at (50, 20) when `patch` is set.
  const frame = (count, patch) => rgbaImage(64, 40, (x, y) => {
    const k = Math.floor((x - 4) / 8);
    if (y >= 4 && y < 8 && x >= 4 && k < count && (x - 4) % 8 < 4) return squares[k];
    return patch && x >= 50 && x < 54 && y >= 20 && y < 24 ? low : ground;
  });
  const five = cellViews(frame(5, false), {});
  assert.equal(five.saturated.length, 3, 'three areas listed');
  assert.equal(five.chroma.areas, 5, 'five areas over C 0.1: a full list is not every area');
  const two = cellViews(frame(2, true), {});
  assert.equal(two.saturated.length, 3, 'two squares and the patch listed');
  assert.equal(two.chroma.areas, 2, 'the patch is listed but not counted');
  assert.equal(cellViews(greyImage(32, 8, (x) => x * 8), {}).chroma.areas, 0, 'a grey ramp has no area over C 0.1');
});

test('contact sheet: a saturated area keeps one form whole, splits touching hues and lists the most saturated first', () => {
  // At 640 pixels wide the blocks are 10 pixels, so forms only partly cover their edge blocks.
  const page = [245, 243, 238, 255], red = [210, 40, 40, 255], green = [40, 170, 70, 255];
  const areas = (paint) => cellViews(rgbaImage(640, 400, (x, y) => paint(x, y) || page), {}).saturated;
  const show = (list) => JSON.stringify(list);
  // A red disc with a soft edge 15 pixels wide, and a smaller green disc that a split red disc would push off the list.
  const discs = areas((x, y) => {
    const dr = Math.hypot(x - 160, y - 200), t = Math.min(1, (63 - dr) / 15);
    if (dr < 63) return page.map((v, i) => (i < 3 ? Math.round(v + t * (red[i] - v)) : 255));
    return Math.hypot(x - 460, y - 200) < 47 ? green : null;
  });
  assert.equal(discs.length, 2, `one area per disc: ${show(discs)}`);
  // Its outermost pixels are nearly the page's colour, so the box need only reach within a block of the disc's rim.
  assert.ok(discs[0].x <= 107 && discs[0].x + discs[0].w >= 213 && discs[0].hue < 60, `the red disc whole: ${show(discs[0])}`);
  assert.ok(discs[1].x <= 413 && discs[1].x + discs[1].w >= 507 && discs[1].hue > 120 && discs[1].hue < 180, `the green disc listed: ${show(discs[1])}`);
  // A red wedge narrowing from 40 pixels to 1 along its length.
  const taper = areas((x, y) => (x >= 100 && x < 500 && Math.abs(y - 200) < 20 - ((x - 100) * 19.5) / 400 ? red : null));
  assert.ok(taper.length === 1 && taper[0].x === 100 && taper[0].w >= 380, `the wedge is one area: ${show(taper)}`);
  // A red rectangle touching a green one: two areas, each with its own hue, never a mixed one.
  const touching = areas((x, y) => (y >= 100 && y < 300 && x >= 100 && x < 300 ? (x < 200 ? red : green) : null));
  assert.deepEqual(touching.map((a) => [a.x, a.w]), [[100, 100], [200, 100]], `one area per rectangle: ${show(touching)}`);
  assert.ok(touching[0].hue < 60 && touching[1].hue > 120 && touching[1].hue < 180, `each keeps its hue: ${show(touching)}`);
  // A large pale orange square seeded first in reading order, and a small more saturated blue block later: the blue comes first.
  const order = areas((x, y) => (x >= 50 && x < 250 && y >= 50 && y < 250 ? [200, 120, 60, 255] : x >= 400 && x < 410 && y >= 300 && y < 310 ? [40, 60, 230, 255] : null));
  assert.deepEqual(order.map((a) => a.x), [400, 50], `most saturated first: ${show(order)}`);
  assert.ok(order[0].chroma > order[1].chroma, `chroma falls down the list: ${show(order)}`);
});

test('contact sheet: every strip cell carries its chroma and saturated areas in design units', () => {
  // A saturated disc at a known design position on white.
  const size = validate(EXAMPLES.readout).size, disc = { x: 0.3 * size.w, y: 0.4 * size.h, r: 0.1 * size.w };
  const dims = {};
  const image = (w, h) => {
    const k = w / size.w, data = new Uint8ClampedArray(w * h * 4);
    dims.w = w; dims.h = h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (Math.hypot((x + 0.5) / k - disc.x, (y + 0.5) / k - disc.y) < disc.r) data.set([30, 90, 220, 255], (y * w + x) * 4);
    }
    return data;
  };
  const { window } = runStrip({ frames: 3 }, {}, 'readout', [], 3, null, null, null, null, image);
  const k = dims.w / size.w, slack = (Math.max(1, Math.round(dims.w / 64)) + 1) / k;
  const direct = cellViews({ width: dims.w, height: dims.h, data: image(dims.w, dims.h) }, {});
  const cells = window.__sheet.cells;
  assert.equal(cells.length, 3);
  for (const [i, { chroma, saturated }] of cells.entries()) {
    assert.deepEqual({ ...chroma }, { ...direct.chroma }, `cell ${i} chroma is cellViews'`);
    const a = saturated[0];
    assert.ok(a.x <= disc.x && disc.x <= a.x + a.w && a.y <= disc.y && disc.y <= a.y + a.h, `cell ${i} area ${JSON.stringify(a)} holds the disc's centre`);
    const off = Math.max(Math.abs(a.x - (disc.x - disc.r)), Math.abs(a.y - (disc.y - disc.r)), Math.abs(a.x + a.w - (disc.x + disc.r)), Math.abs(a.y + a.h - (disc.y + disc.r)));
    assert.ok(off <= slack, `cell ${i} area edges lie ${off.toFixed(2)} design units from the disc's box, over ${slack.toFixed(2)}`);
  }
});

test('contact sheet: chroma.areas compares the rounded C the listed areas show', () => {
  // #000c40 has C just over 0.1, which rounds to 0.1: listed with chroma 0.1, so not counted as over 0.1.
  const deep = [0x00, 0x0c, 0x40, 255], C = oklch('#000c40')[1];
  assert.ok(C > 0.1 && +C.toFixed(4) === 0.1, `#000c40 is just over C 0.1: ${C}`);
  const v = cellViews(rgbaImage(64, 40, (x, y) => (x >= 10 && x < 14 && y >= 10 && y < 14 ? deep : [255, 255, 255, 255])), {});
  assert.equal(v.saturated[0].chroma, 0.1);
  assert.equal(v.chroma.areas, v.saturated.filter((a) => a.chroma > 0.1).length, 'areas counts what the list shows over 0.1');
});

test('contact sheet: --sample names design points on a time strip with --json, and is refused anywhere else', async (t) => {
  const args = parseArgs(['readout', '--at', '2', '--sample', '10,20', '--sample', '30.5,40', '--json']);
  assert.deepEqual(args.strip.samples, [{ x: 10, y: 20 }, { x: 30.5, y: 40 }]);
  assert.ok(!('samples' in parseArgs(['readout', '--at', '2']).strip), 'a strip without --sample keeps its shape');
  assert.equal(sheetStem(['readout'], [], null, null, args.strip), sheetStem(['readout'], [], null, null, parseArgs(['readout', '--at', '2']).strip), 'the file name stays the strip\'s');
  const refusals = [
    [['readout', '--at', '2', '--json', '--sample'], /--sample needs a design point as x,y, such as 480,300, got nothing/],
    [['readout', '--at', '2', '--json', '--sample', '1,2,3'], /--sample needs a design point as x,y, such as 480,300, got 1,2,3$/m],
    [['readout', '--at', '2', '--json', '--sample', '-1,2'], /--sample needs a design point as x,y, such as 480,300, got -1,2$/m],
    [['readout', '--at', '2', '--json', '--sample', '1,2', '--sample', '1,2'], /use --sample 1,2 only once/],
    [['drift', '--sample', '1,2', '--json'], /--sample reads the frames of a time strip; add --frames, --at, --shots or --contacts/],
    [['readout', '--at', '2', '--sample', '1,2'], /--sample reports in the sheet's JSON; add --json/],
  ];
  for (const [bad, message] of refusals) {
    await t.test(bad.join(' '), () => assert.throws(() => parseArgs(bad), (e) => message.test(e.message) && e.message.startsWith('seeds: ') && e.message.endsWith(USAGE)));
  }
});

test('contact sheet: planStrip refuses a --sample point outside the box and carries the rest into the layout', () => {
  const p = validate(EXAMPLES.readout), { w, h } = p.size;
  assert.throws(() => planStrip(p, { frames: 3, samples: [{ x: w + 1, y: 0 }] }), (e) => e.message.startsWith(`seeds: --sample ${w + 1},0 is outside readout's ${w} x ${h} box\n`));
  assert.deepEqual(planStrip(p, { frames: 3, samples: [{ x: w, y: h }] }).samples, [{ x: w, y: h }], 'the far edge is inside');
  assert.ok(!('samples' in planStrip(p, { frames: 3 })), 'a strip without samples has no samples key');
});

test('contact sheet: cellViews samples the mean OKLab within one pixel of each point, over white', () => {
  const [L, C, h] = oklch('#c8643c');
  const img = rgbaImage(12, 6, (x) => (x < 4 ? [0xc8, 0x64, 0x3c, 255] : x < 8 ? [0, 0, 0, 0] : [0, 0, 0, 128]));
  const [patch, clear, half, corner] = cellViews(img, { samples: [[1, 2], [5, 2], [10, 2], [0, 0]] }).samples;
  near(patch.L, L, 'L', 1e-4); near(patch.C, C, 'C', 1e-4); near(patch.h, (h * 180) / Math.PI, 'h in degrees', 0.1);
  near(Math.hypot(patch.a, patch.b), C, 'C is the length of a, b', 2e-4);
  assert.deepEqual(clear, { L: 1, a: 0, b: 0, C: 0, h: null }, 'a transparent pixel reads as the white under it');
  const grey = 255 - 128;
  near(half.L, lightnessOf(grey), 'half-transparent black reads as its blend over white', 1e-4);
  assert.equal(half.h, null, 'a neutral colour has no hue');
  assert.deepEqual(corner, patch, 'a corner averages only the pixels inside the image');
  assert.equal(cellViews(img, {}).samples, null, 'no samples asked, none given');
});

test('contact sheet: --sample gives every strip cell the colour at each design point', () => {
  const size = validate(EXAMPLES.readout).size, disc = { x: 0.3 * size.w, y: 0.4 * size.h, r: 0.1 * size.w };
  const dims = {};
  const image = (w, h) => {
    const k = w / size.w, data = new Uint8ClampedArray(w * h * 4);
    dims.w = w; dims.h = h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (Math.hypot((x + 0.5) / k - disc.x, (y + 0.5) / k - disc.y) < disc.r) data.set([30, 90, 220, 255], (y * w + x) * 4);
    }
    return data;
  };
  const points = [{ x: disc.x, y: disc.y }, { x: 0.9 * size.w, y: 0.9 * size.h }];
  const { window } = runStrip({ frames: 3, samples: points }, {}, 'readout', [], 3, null, null, null, null, image);
  const k = dims.w / size.w;
  const direct = cellViews({ width: dims.w, height: dims.h, data: image(dims.w, dims.h) }, { samples: points.map((s) => [Math.floor(s.x * k), Math.floor(s.y * k)]) }).samples;
  const [L, C] = oklch('#1e5adc');
  near(direct[0].L, L, 'the disc point reads the disc', 1e-4); near(direct[0].C, C, 'its C', 1e-4);
  assert.deepEqual(direct[1], { L: 1, a: 0, b: 0, C: 0, h: null }, 'the ground point reads white');
  const cells = window.__sheet.cells;
  assert.equal(cells.length, 3);
  for (const [i, cell] of cells.entries()) {
    assert.deepEqual(JSON.parse(JSON.stringify(cell.samples)), points.map((s, j) => ({ x: s.x, y: s.y, ...direct[j] })), `cell ${i} samples`);
  }
});

test('contact sheet: cellViews measures the share of pixels more than 0.05 from both declared values, only when asked', () => {
  const d = lightnessOf(20), l = lightnessOf(230);
  // A 100 x 10 cell: half dark, then light, with a mid-grey stripe 10 pixels wide.
  const img = greyImage(100, 10, (x) => (x >= 90 ? 128 : x < 50 ? 20 : 230));
  near(cellViews(img, { twoValues: [d, l] }).between, 0.1, 'the mid-grey stripe is a tenth of the cell', 1e-4);
  near(cellViews(greyImage(100, 10, (x) => (x < 50 ? 20 : 230)), { twoValues: [d, l] }).between, 0, 'two values alone have none between', 1e-4);
  // Declared 0.04 under the dark grey and 0.06 over the light one: the dark half counts as on, the light half as between.
  near(cellViews(img, { twoValues: [d - 0.04, l + 0.06] }).between, 0.5, 'within 0.05 is on a value, past it is between', 1e-4);
  const g = 255 - 128;
  near(cellViews(greyImage(10, 10, () => 0, 128), { twoValues: [lightnessOf(g), 0.98] }).between, 0, 'half-transparent black is measured over white', 1e-4);
  assert.ok(!('between' in cellViews(img, {})), 'no declared values, no between key');
});

test('contact sheet: --two-values takes dark,light on a time strip and refuses anything else by name', async (t) => {
  const args = parseArgs(['readout', '--frames', '3', '--two-values', '0.12,0.88']);
  assert.deepEqual(args.strip.twoValues, [0.12, 0.88]);
  assert.ok(!('twoValues' in parseArgs(['readout', '--frames', '3']).strip), 'a strip without --two-values keeps its shape');
  assert.equal(sheetStem(['readout'], [], null, null, args.strip), sheetStem(['readout'], [], null, null, parseArgs(['readout', '--frames', '3']).strip), 'the file name stays the strip\'s');
  const malformed = (got) => new RegExp(`--two-values needs two OKLCh lightnesses, dark then light, from 0 to 1, such as 0\\.12,0\\.88, got ${got}$`, 'm');
  const unheld = (got) => new RegExp(`--two-values needs the dark value 0\\.2 or more under the light one, both from 0 to 1, as a declared two-value film holds them, got ${got}$`, 'm');
  const refusals = [
    [['readout', '--frames', '3', '--two-values'], malformed('nothing')],
    [['readout', '--frames', '3', '--two-values', '0.12'], malformed('0\\.12')],
    [['readout', '--frames', '3', '--two-values', '0.12,x'], malformed('0\\.12,x')],
    [['readout', '--frames', '3', '--two-values', '1e-1,0.9'], malformed('1e-1,0\\.9')],
    [['readout', '--frames', '3', '--two-values', '0.9,0.12'], unheld('0\\.9,0\\.12')],
    [['readout', '--frames', '3', '--two-values', '0.5,0.6'], unheld('0\\.5,0\\.6')],
    [['readout', '--frames', '3', '--two-values', '0.1,1.2'], unheld('0\\.1,1\\.2')],
    [['readout', '--frames', '3', '--two-values', '0.1,0.9', '--two-values', '0.1,0.9'], /use --two-values only once/],
    [['drift', '--two-values', '0.1,0.9'], /--two-values reads the frames of a time strip; add --frames, --at, --shots or --contacts/],
  ];
  for (const [bad, message] of refusals) {
    await t.test(bad.join(' '), () => assert.throws(() => parseArgs(bad), (e) => message.test(e.message) && e.message.startsWith('seeds: ') && e.message.endsWith(USAGE)));
  }
});

test('contact sheet: declaredValues reads `two values: <dark>, <light>` from a beat sheet', () => {
  assert.deepEqual(declaredValues('// Beat sheet\n// two values: 0.12, 0.88\nmodule.exports = {};', 'film.cjs'), [0.12, 0.88]);
  assert.equal(declaredValues('// Beat sheet\nmodule.exports = {};', 'film.cjs'), null, 'no line, no values');
  assert.equal(declaredValues('// two values: <dark L>, <light L>', 'film.cjs'), null, 'the placeholder declares nothing');
  assert.throws(() => declaredValues('// two values: 0.6, 0.5', 'film.cjs'), (e) => e.message.startsWith(
    'seeds: film.cjs declares two values: 0.6, 0.5 in its beat sheet; a declared two-value film\'s dark value lies 0.2 or more under its light one, both from 0 to 1\n'));
  assert.deepEqual(declaredValues('/* two values: 0.12, 0.88 */', 'film.cjs'), [0.12, 0.88], 'a closing comment is not part of the values');
  assert.deepEqual(declaredValues('// two values: <dark L>, <light L>\n// two values: 0.2, 0.9', 'film.cjs'), [0.2, 0.9], 'the placeholder line is passed over');
});

test('contact sheet: declaredValues reads a beat sheet saved with CRLF endings', () => {
  assert.deepEqual(declaredValues('// Beat sheet\r\n// two values: 0.12, 0.88\r\nmodule.exports = {};\r\n', 'film.cjs'), [0.12, 0.88]);
  assert.deepEqual(declaredValues('/**\r\n * Beat sheet\r\n * two values: 0.2, 0.9\r\n */\r\n', 'film.cjs'), [0.2, 0.9], 'a block comment line');
});

test('contact sheet: declaredValues reads only a comment line that opens with two values:', () => {
  assert.equal(declaredValues('// This film keeps to two values: ink and paper.\nmodule.exports = {};', 'film.cjs'), null, 'prose in a comment declares nothing');
  assert.equal(declaredValues("const note = 'two values: 0.12, 0.88';", 'film.cjs'), null, 'code declares nothing');
  assert.deepEqual(declaredValues(' * keeps to two values: ink and paper.\n * two values: 0.12, 0.88', 'film.cjs'), [0.12, 0.88], 'the declaring line counts after prose');
});

test('contact sheet: declaredValues warns of a line holding two values: and a number that is not a declaring comment line', () => {
  const notes = [];
  const text = '// Beat sheet\nconst ink = 1; // two values: 0.12, 0.88\n// - two values: 0.2, 0.9\n// keeps to two values: ink and paper.\nmodule.exports = {};';
  assert.equal(declaredValues(text, 'film.cjs', (m) => notes.push(m)), null, 'a near miss declares nothing');
  assert.deepEqual(notes, [
    'warning: film.cjs line 2 holds two values: 0.12, 0.88, but seeds reads two values only from a comment line that opens with them, such as // two values: 0.12, 0.88',
    'warning: film.cjs line 3 holds two values: 0.2, 0.9, but seeds reads two values only from a comment line that opens with them, such as // two values: 0.12, 0.88',
  ]);
  notes.length = 0;
  const typos = 'x(); // two values: .19, .92\ny(); // two values: 0.12 / 0.88\nz(); // two values: 0.12, 0.88e5 */';
  assert.equal(declaredValues(typos, 'film.cjs', (m) => notes.push(m)), null);
  assert.deepEqual(notes.map((m) => m.slice(0, m.indexOf(', but '))), [
    'warning: film.cjs line 1 holds two values: .19, .92',
    'warning: film.cjs line 2 holds two values: 0.12 / 0.88',
    'warning: film.cjs line 3 holds two values: 0.12, 0.88e5 */',
  ], 'a mistyped line after code is quoted as written');
  notes.length = 0;
  assert.deepEqual(declaredValues('/* two values: 0.12, 0.88 */\n * two values: <dark L>, <light L>', 'film.cjs', (m) => notes.push(m)), [0.12, 0.88]);
  assert.deepEqual(notes, [], 'the declaring line and a placeholder line get no note');
});

test('contact sheet: declaredValues warns of a worded value after code and keeps an ellipsis in prose silent', () => {
  const notes = [];
  const text = 'x(); // two values: dark 0.12, light 0.88\n// It keeps to two values: ... ink and paper.\nconst a = 1; // two values: ... ink and paper';
  assert.equal(declaredValues(text, 'film.cjs', (m) => notes.push(m)), null);
  assert.deepEqual(notes, [
    'warning: film.cjs line 1 holds two values: dark 0.12, light 0.88, but seeds reads two values only from a comment line that opens with them, such as // two values: 0.12, 0.88',
  ]);
});

test('contact sheet: declaredValues warns of each declaring line after the first, quoting it', () => {
  const notes = [];
  const text = '// two values: 0.12, 0.88\n  // two values: .2, .9\n/* two values: 0.2, 0.9 */\n * two values: ink and paper';
  assert.deepEqual(declaredValues(text, 'film.cjs', (m) => notes.push(m)), [0.12, 0.88]);
  assert.deepEqual(notes, [
    'warning: film.cjs line 2 holds // two values: .2, .9, but seeds reads two values only from the first comment line that declares them, line 1',
    'warning: film.cjs line 3 holds /* two values: 0.2, 0.9 */, but seeds reads two values only from the first comment line that declares them, line 1',
    'warning: film.cjs line 4 holds * two values: ink and paper, but seeds reads two values only from the first comment line that declares them, line 1',
  ]);
  notes.length = 0;
  assert.deepEqual(declaredValues('// two values: 0.12, 0.88\n// two values: ... ink and paper', 'film.cjs', (m) => notes.push(m)), [0.12, 0.88]);
  assert.deepEqual(notes, ['warning: film.cjs line 2 holds // two values: ... ink and paper, but seeds reads two values only from the first comment line that declares them, line 1'],
    'a digitless line after a real declaration warns');
});

test('contact sheet: declaredValues passes over only the <dark L> placeholder silently and warns of another value opening with <', () => {
  const notes = [];
  assert.deepEqual(declaredValues('// two values: <0.12>, 0.88\n// two values: <dark L>, <light L>\n// two values: 0.2, 0.9', 'film.cjs', (m) => notes.push(m)), [0.2, 0.9]);
  assert.deepEqual(notes, ['warning: film.cjs line 1 holds // two values: <0.12>, 0.88, but seeds reads a value that opens with < as declaring nothing; write two plain decimals, such as // two values: 0.12, 0.88']);
});

test('contact sheet: declaredValues reads the two values of tests/fixtures/two-value-film.cjs', () => {
  const fixture = loadExternal(path.join(__dirname, 'fixtures', 'two-value-film.cjs'));
  const notes = [];
  assert.deepEqual(declaredValues(fs.readFileSync(fixture.entry, 'utf8'), 'two-value-film.cjs', (m) => notes.push(m)), [0.19, 0.92]);
  assert.deepEqual(notes, []);
});

test('contact sheet: declaredValues refuses a beat-sheet line that is not two plain decimals by name', async (t) => {
  for (const [line, got] of [['two values: .12, .88', '.12, .88'], ['two values: 0.12 / 0.88', '0.12 / 0.88'], ['two values: 0.12, 0.88e5', '0.12, 0.88e5'], ['two values: .12, .88\n// two values: 0.12, 0.88', '.12, .88'], ['two values: 0.12 0.88\r\n// two values: 0.12, 0.88', '0.12 0.88'], ['two values: ... ink and paper', '... ink and paper']]) {
    await t.test(JSON.stringify(line), () => assert.throws(() => declaredValues(`// ${line}`, 'film.cjs'), (e) => e.message.startsWith(
      `seeds: film.cjs declares two values: ${got} in its beat sheet; a declared two-value film's line reads two values: <dark>, <light> in plain decimals, such as two values: 0.12, 0.88\n`)));
  }
});

test('contact sheet: stripFlags lists cells over STRIP_RULES.between only with two declared values', () => {
  const cells = [0.01, 0.1, null, 0.03].map((between, i) => ({ frame: i, seconds: i, t: i / 3, detail: 5, error: i === 2 ? 'boom' : null, between }));
  const lumas = cells.map(() => ({ w: 8, h: 8, block: 2, data: new Float64Array(64).fill(100) }));
  assert.deepEqual(stripFlags(cells, lumas, STRIP_RULES, 640, [0.2, 0.9]).between,
    [{ cell: 1, frame: 1, seconds: 1, t: 1 / 3, share: 0.1 }, { cell: 3, frame: 3, seconds: 3, t: 1, share: 0.03 }]);
  assert.deepEqual(stripFlags(cells, lumas, STRIP_RULES, 640).between, [], 'no declared values, an empty between list');
});

test('contact sheet: stripFlags leaves a cell with no luma out of the between list, as trustedCell does', () => {
  const cells = [0.1, 0.1].map((between, i) => ({ frame: i, seconds: i, t: i, detail: 5, error: null, between }));
  const lumas = [{ w: 8, h: 8, block: 2, data: new Float64Array(64).fill(100) }, null];
  assert.deepEqual(stripFlags(cells, lumas, STRIP_RULES, 640, [0.2, 0.9]).between.map((f) => f.cell), [0]);
});

test('contact sheet: a strip with two declared values reports each cell\'s share and flags cells over STRIP_RULES.between', () => {
  const d = lightnessOf(20), l = lightnessOf(230);
  // Every read-back: dark on the left, light on the right, and with `band` a mid-grey band over the last tenth.
  const painter = (band) => (w, h) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = band && x >= Math.ceil(0.9 * w) ? 128 : x < w / 2 ? 20 : 230;
      data.set([v, v, v, 255], (y * w + x) * 4);
    }
    return data;
  };
  const run = (strip, band) => runStrip(strip, {}, 'readout', [], 3, null, null, null, null, painter(band));
  const banded = run({ frames: 3, twoValues: [d, l] }, true);
  // Through JSON, as the page's arrays come from another realm.
  const sheet = JSON.parse(JSON.stringify(banded.window.__sheet));
  assert.deepEqual(sheet.strip.twoValues, [d, l]);
  for (const cell of sheet.cells) assert.ok(Math.abs(cell.between - 0.1) < 0.01, `a banded cell reads about 0.1 between, got ${cell.between}`);
  assert.deepEqual(sheet.flags.between.map((f) => f.cell), [0, 1, 2]);
  assert.equal(banded.elements.filter((el) => el.className === 'flag' && /^tone between the two values: /.test(el.textContent)).length, 3, 'one flag under each cell');
  const clean = JSON.parse(JSON.stringify(run({ frames: 3, twoValues: [d, l] }, false).window.__sheet));
  assert.deepEqual(clean.cells.map((c) => c.between), [0, 0, 0]);
  assert.deepEqual(clean.flags.between, []);
  const plainRun = run({ frames: 3 }, true), plain = JSON.parse(JSON.stringify(plainRun.window.__sheet));
  assert.ok(plain.cells.every((c) => !('between' in c)), 'no declared values, no between');
  assert.deepEqual(plain.flags.between, [], 'no declared values, an empty between list');
  assert.ok(!plainRun.elements.some((el) => /two values/.test(el.textContent)), 'no declared values, no two-value report');
});

test('contact sheet: one bright highlight sets a cell\'s lightness max but not its 95th percentile', () => {
  // A 10 x 10 grey cell, a darker speck at (0, 0) and one white pixel at (9, 9).
  const spot = cellViews(greyImage(10, 10, (x, y) => (x === 9 && y === 9 ? 255 : x === 0 && y === 0 ? 20 : 100)), {}).lightness;
  near(spot.max, 1, 'max follows the highlight', 1e-4);
  near(spot.min, lightnessOf(20), 'min follows the speck', 1e-4);
  near(spot.p95, lightnessOf(100), 'the 95th percentile stays on the grey', 1e-4);
  near(spot.p5, lightnessOf(100), 'the 5th percentile stays on the grey', 1e-4);
  const split = cellViews(greyImage(200, 1, (x) => (x < 100 ? 0 : 255)), {}).lightness;
  assert.deepEqual([split.p5, split.p95], [0, 1], 'percentiles by nearest rank over two halves');
});

test('contact sheet: --light-page puts any sheet or strip on a light surround, and the dark page stays the default', () => {
  assert.equal(parseArgs(['readout', '--frames', '3', '--light-page']).lightPage, true);
  assert.equal(parseArgs(['drift', '--light-page']).lightPage, true, 'a seed sheet takes it');
  assert.equal('lightPage' in parseArgs(['readout', '--frames', '3']), false, 'without the flag a strip\'s arguments are unchanged');
  const ground = (html) => [...html.matchAll(/--bg:(#[0-9a-f]{6})/g)].map((m) => m[1]).pop();
  const lightness = (hex) => oklch(hex)[0];
  const dark = page(['readout'], 3, 1, [], null, null, { frames: 3 });
  const light = page(['readout'], 3, 1, [], null, null, { frames: 3 }, null, null, null, null, true);
  assert.ok(lightness(ground(dark)) < 0.3, `the default ground ${ground(dark)} is dark`);
  assert.ok(lightness(ground(light)) > 0.9, `the light-page ground ${ground(light)} is light`);
  assert.doesNotThrow(() => new vm.Script([...light.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
});

test('contact sheet: a page cell reports the value view\'s peak at its design-unit position with cellViews\' contrast', () => {
  // A dark disc at a known design position; the peak lies on its edge.
  const size = validate(EXAMPLES.readout).size, disc = { x: 0.4 * size.w, y: 0.5 * size.h, r: 0.2 * size.w };
  const dims = {};
  const image = (w, h) => {
    const k = w / size.w, data = new Uint8ClampedArray(w * h * 4);
    dims.w = w; dims.h = h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (Math.hypot((x + 0.5) / k - disc.x, (y + 0.5) / k - disc.y) < disc.r) data[(y * w + x) * 4 + 3] = 255;
    }
    return data;
  };
  const views = { values: true, grey: false, colourVision: false };
  const { window } = runStrip({ frames: 3 }, {}, 'readout', [], 3, null, null, null, views, image);
  const k = dims.w / size.w, slack = Math.max(1, Math.round(0.02 * dims.w)) / k;
  assert.ok(k < 0.9, `the check needs a scale well below 1: ${k}`);
  const direct = cellViews({ width: dims.w, height: dims.h, data: image(dims.w, dims.h) }, views).peak;
  assert.ok(direct, 'the disc has a peak');
  const cells = window.__sheet.cells;
  assert.equal(cells.length, 3);
  for (const [i, { peak }] of cells.entries()) {
    assert.ok(peak, `cell ${i} has a peak`);
    assert.equal(peak.contrast, direct.contrast, `cell ${i} contrast`);
    const off = Math.abs(Math.hypot(peak.x - disc.x, peak.y - disc.y) - disc.r);
    assert.ok(off <= slack, `cell ${i} peak (${peak.x}, ${peak.y}) is ${off.toFixed(2)} design units from the disc edge, over ${slack.toFixed(2)}`);
    assert.ok(Math.abs(peak.x - (direct.x + 0.5) / k) < 0.01 && Math.abs(peak.y - (direct.y + 0.5) / k) < 0.01, `cell ${i} peak is cellViews' pixel in design units`);
  }
});
});
