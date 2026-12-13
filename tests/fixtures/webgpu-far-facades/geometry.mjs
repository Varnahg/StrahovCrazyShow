import { Geometry } from "@babylonjs/core/Meshes/geometry.js";
import { extractMinAndMax } from "@babylonjs/core/Maths/math.functions.js";
import { attachLogicalPackedSource, registerStaticPackedParts } from "../../../client/static-packed-ranges.mjs";

const attributes = [
  ["position", "positions", 3], ["normal", "normals", 3], ["uv", "uvs", 2], ["color", "colors", 4],
];

/** The Batch still allocates each logical Mesh in its normal place. Keep the
 * authored arrays only until the physical vertex/index streams are uploaded. */
export function createFarFacadePacker(scene, palette) {
  const engine = scene.getEngine();
  if (engine.isWebGPU !== true || engine.compatibilityMode !== true || engine.snapshotRendering !== false) return null;
  const roles = new Map(["plaster", "base", "sill"].map(role => [palette[role], role]));
  const layouts = new Map();
  const pages = [];
  function defer(mesh, material, data) {
    const role = roles.get(material);
    if (!role) return false;
    let variants = layouts.get(material);
    if (!variants) layouts.set(material, variants = new Map());
    const color = !!data.colors;
    const vertexCount = data.positions.length / 3;
    let page = variants.get(color);
    // Native WebGPU reserves the all-ones uint16 value for primitive restart.
    // Keep each Batch intact; an individually larger owner can use uint32.
    if (!page || page.vertices + vertexCount > 65535) {
      page = { geometry: new Geometry("static-far-" + role + "-" + pages.length, scene),
        role, material, color, vertices: 0, indices: 0, owners: [], ordinal: pages.length };
      variants.set(color,page);
      pages.push(page);
    } else {
      // Stock VertexData.applyToMesh would allocate one scene unique ID for
      // this owner's Geometry. Preserve subsequent mesh and material sort IDs.
      scene.getUniqueId();
    }
    page.owners.push({mesh, data, vertexStart: page.vertices, indexStart: page.indices, vertexCount});
    page.vertices += vertexCount;
    page.indices += data.indices.length;
    return true;
  }

  function finish() {
    const started = performance.now(), parts = [];
    try {
      for (const page of pages) {
        const {geometry,vertices,indices,owners} = page;
        for (const [kind,property,size] of attributes) {
          if (kind === "color" && !page.color) continue;
          const stream = new Float32Array(vertices * size);
          for (const owner of owners) stream.set(owner.data[property], owner.vertexStart * size);
          geometry.setVerticesData(kind,stream,false,size);
        }
        const stream = vertices <= 65535 ? new Uint16Array(indices) : new Uint32Array(indices);
        for (const {data,indexStart,vertexStart} of owners) {
          for (let i=0; i<data.indices.length; i++) stream[indexStart+i] = data.indices[i] + vertexStart;
        }
        geometry.setIndices(stream,vertices,false);
        for (const {mesh,data,vertexStart,vertexCount,indexStart} of owners) {
          // The original Geometry computed local bounds from authored JS
          // numbers before the GPU conversion to float32.
          const {minimum,maximum} = extractMinAndMax(data.positions,0,vertexCount);
          geometry.applyToMesh(mesh);
          parts.push(attachLogicalPackedSource(mesh, {vertexStart,vertexCount,indexStart,
            indexCount:data.indices.length,min:minimum.asArray(),max:maximum.asArray()},
            {family:"far-facade",role:page.role,paletteMaterial:page.material,group:page.ordinal}));
        }
      }
      const registration = registerStaticPackedParts(scene,parts);
      registration.stats.constructionMs = performance.now() - started;
      return registration;
    } catch (error) {
      for (const {geometry,owners} of pages) {
        for (const {mesh} of owners) if (!mesh.isDisposed()) mesh.dispose(false,false);
        if (!geometry.isDisposed()) geometry.dispose();
      }
      throw error;
    } finally {
      pages.length = 0;
      layouts.clear();
    }
  }
  return {defer,finish};
}
