'use strict';

// toGlb writes meshes as a binary glTF 2.0 file. The file is read back here by
// a reader of its own, written from the glTF 2.0 layout, not from core/gltf.js.

const test = require('node:test');
const assert = require('node:assert');
const { box } = require('../core/solid.js');
const { solidToMesh, sphereMesh } = require('../core/raster3d.js');
const { toGlb } = require('../core/gltf.js');

function read(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = { magic: String.fromCharCode(...bytes.subarray(0, 4)), version: dv.getUint32(4, true), length: dv.getUint32(8, true) };
  const jsonLen = dv.getUint32(12, true), jsonType = String.fromCharCode(...bytes.subarray(16, 20));
  const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
  const b = 20 + jsonLen, binLen = dv.getUint32(b, true), binType = String.fromCharCode(...bytes.subarray(b + 4, b + 8));
  const bin = new DataView(bytes.buffer, bytes.byteOffset + b + 8, binLen);
  const floats = (index) => {
    const acc = doc.accessors[index], view = doc.bufferViews[acc.bufferView], n = acc.count * (acc.type === 'VEC3' ? 3 : 2);
    return Float32Array.from({ length: n }, (_, i) => bin.getFloat32(view.byteOffset + i * 4, true));
  };
  return { header, jsonLen, jsonType, binLen, binType, doc, floats };
}

const firstDiff = (a, b) => (a.length !== b.length ? -2 : a.findIndex((v, i) => !Object.is(v, b[i])));

test('a box and a sphere read back as the meshes they were', () => {
  const cube = solidToMesh(box([2, 3, 4], [1, -1, 0.5]), { color: '#336699' });
  const ball = sphereMesh([5, 0, 1], 1.5, { color: '#ffffff', metallic: 0.25 });
  const bytes = toGlb([cube, ball]);
  const f = read(bytes);
  assert.deepStrictEqual(f.header, { magic: 'glTF', version: 2, length: bytes.length });
  assert.strictEqual(f.jsonType, 'JSON');
  assert.strictEqual(f.binType, 'BIN\0');
  assert.strictEqual(f.jsonLen % 4, 0);
  assert.strictEqual(20 + f.jsonLen + 8 + f.binLen, bytes.length);
  assert.strictEqual(f.doc.asset.version, '2.0');
  assert.strictEqual(f.doc.meshes.length, 2);
  // A box is 12 triangles, 36 vertices; the default sphere 2 * 28 * 15 triangles.
  assert.strictEqual(cube.count * 3, 36);
  const expect = [[cube, 36], [ball, 2 * 28 * 15 * 3]];
  expect.forEach(([mesh, vertices], i) => {
    const { attributes, material } = f.doc.meshes[i].primitives[0];
    for (const key of ['POSITION', 'NORMAL', 'TEXCOORD_0']) assert.strictEqual(f.doc.accessors[attributes[key]].count, vertices, `${key} of mesh ${i}`);
    assert.strictEqual(firstDiff(f.floats(attributes.POSITION), mesh.positions), -1, `positions of mesh ${i}`);
    assert.strictEqual(firstDiff(f.floats(attributes.NORMAL), mesh.normals), -1, `normals of mesh ${i}`);
    assert.strictEqual(firstDiff(f.floats(attributes.TEXCOORD_0), mesh.uvs), -1, `uvs of mesh ${i}`);
    const pbr = f.doc.materials[material].pbrMetallicRoughness;
    assert.deepStrictEqual(pbr.baseColorFactor, [...mesh.material.color, 1]);
    assert.strictEqual(pbr.metallicFactor, mesh.material.metallic);
  });
  // The box from [1, -1, 0.5] measuring [2, 3, 4] has exactly these bounds.
  const pos = f.doc.accessors[f.doc.meshes[0].primitives[0].attributes.POSITION];
  assert.deepStrictEqual([pos.min, pos.max], [[1, -1, 0.5], [3, 2, 4.5]]);
  // glTF defaults metallic to 1, so a matt mesh must say 0.
  assert.strictEqual(f.doc.materials[0].pbrMetallicRoughness.metallicFactor, 0);
  // z up becomes y up on the root node; the meshes hang under it.
  const root = f.doc.nodes[f.doc.scenes[f.doc.scene].nodes[0]];
  assert.deepStrictEqual(root.rotation, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  assert.deepStrictEqual(root.children.map((c) => f.doc.nodes[c].mesh), [0, 1]);
});

test('the same meshes give the same bytes', () => {
  const make = () => toGlb([solidToMesh(box([1, 1, 1]), { color: '#ff0000' }, { doubleSided: true }), sphereMesh([0, 0, 3], 1)]);
  const a = make(), b = make();
  assert.strictEqual(a.length, b.length);
  assert.strictEqual(a.findIndex((v, i) => v !== b[i]), -1);
  assert.strictEqual(read(a).doc.materials[0].doubleSided, true);
});

test('a mesh with no triangles is left out', () => {
  const empty = solidToMesh({ points: [], faces: [] });
  const f = read(toGlb([empty, solidToMesh(box([1, 1, 1]))]));
  assert.strictEqual(f.doc.meshes.length, 1);
  assert.strictEqual(f.doc.accessors[0].count, 36);
});

test('refusals', async (t) => {
  await t.test('not meshes', () => assert.throws(() => toGlb([{}]), { name: 'TypeError', message: 'toGlb: meshes must be a list of meshes from solidToMesh or sphereMesh' }));
  await t.test('not a list', () => assert.throws(() => toGlb(solidToMesh(box([1, 1, 1]))), { name: 'TypeError' }));
  await t.test('no triangles', () => assert.throws(() => toGlb([]), { name: 'RangeError', message: 'toGlb: meshes must hold at least one triangle, got 0 meshes with none' }));
});
