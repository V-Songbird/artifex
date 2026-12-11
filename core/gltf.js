// Meshes as a binary glTF 2.0 file (.glb), for a model viewer or another 3D
// program: each mesh of core/raster3d.js as it is, its triangles, normals and
// texture coordinates, with its base colour and how metallic it is. A texture,
// specular light, shadows and everything a piece paints over its pixels stay
// behind. The same meshes give the same bytes.
//
// It returns the bytes and writes nothing, so a page may reach it too; a Node
// script saves them with fs.writeFileSync.
'use strict';

const ARRAY_BUFFER = 34962;
const FLOAT = 5126;
// Artifex models with z up and glTF with y up: the root node turns the model a
// quarter turn about x, so the stored points stay exactly the mesh's own.
const Z_UP = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

const isMesh = (m) => !!m && Number.isInteger(m.count) && m.count >= 0
  && m.positions instanceof Float32Array && m.positions.length === m.count * 9
  && m.normals instanceof Float32Array && m.normals.length === m.count * 9
  && m.uvs instanceof Float32Array && m.uvs.length === m.count * 6
  && !!m.material && Array.isArray(m.material.color) && m.material.color.length === 3 && m.material.color.every(Number.isFinite);

/**
 * The bytes of a .glb file holding `meshes` from solidToMesh or sphereMesh:
 * one glTF mesh and one material per mesh that has triangles, under a root
 * node that stands z up as y up. A mesh with no triangles is left out.
 */
function toGlb(meshes) {
  const who = 'toGlb';
  if (!(Array.isArray(meshes) && meshes.every(isMesh))) throw new TypeError(`${who}: meshes must be a list of meshes from solidToMesh or sphereMesh`);
  const kept = meshes.filter((m) => m.count > 0);
  if (!kept.length) throw new RangeError(`${who}: meshes must hold at least one triangle, got ${meshes.length} mesh${meshes.length === 1 ? '' : 'es'} with none`);
  const views = [], accessors = [], gltfMeshes = [], materials = [], parts = [];
  let length = 0;
  const add = (data, type, bounds) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: data.byteLength, target: ARRAY_BUFFER });
    const acc = { bufferView: views.length - 1, componentType: FLOAT, count: data.length / (type === 'VEC3' ? 3 : 2), type };
    if (bounds) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < data.length; i++) { const c = i % 3; if (data[i] < min[c]) min[c] = data[i]; if (data[i] > max[c]) max[c] = data[i]; }
      Object.assign(acc, { min, max });
    }
    accessors.push(acc);
    parts.push(data);
    length += data.byteLength;
    return accessors.length - 1;
  };
  for (const m of kept) {
    const attributes = { POSITION: add(m.positions, 'VEC3', true), NORMAL: add(m.normals, 'VEC3'), TEXCOORD_0: add(m.uvs, 'VEC2') };
    const metallic = Number.isFinite(m.material.metallic) ? m.material.metallic : 0;
    materials.push({ pbrMetallicRoughness: { baseColorFactor: [...m.material.color, 1], metallicFactor: metallic }, doubleSided: !!m.doubleSided });
    gltfMeshes.push({ primitives: [{ attributes, material: materials.length - 1 }] });
  }
  const nodes = [{ rotation: Z_UP, children: kept.map((_, i) => i + 1) }, ...kept.map((_, i) => ({ mesh: i }))];
  const doc = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: length }],
  };
  const text = new TextEncoder().encode(JSON.stringify(doc));
  const jsonLen = (text.length + 3) & ~3, binLen = (length + 3) & ~3;
  const out = new Uint8Array(12 + 8 + jsonLen + 8 + binLen), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + jsonLen);
  let o = 20 + jsonLen;
  dv.setUint32(o, binLen, true);
  dv.setUint32(o + 4, 0x004e4942, true); // 'BIN\0'
  o += 8;
  for (const data of parts) {
    for (let i = 0; i < data.length; i++, o += 4) dv.setFloat32(o, data[i], true);
  }
  return out;
}

module.exports = { toGlb };
