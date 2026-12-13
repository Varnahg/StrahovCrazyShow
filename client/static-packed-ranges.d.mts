import type { Scene } from "@babylonjs/core/scene";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Geometry } from "@babylonjs/core/Meshes/geometry";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { RenderingGroup } from "@babylonjs/core/Rendering/renderingGroup";
import type { SmartArray } from "@babylonjs/core/Misc/smartArray";

export type StaticRangeSelector = (sorted: readonly SubMesh[], first: number) => number;
export type VisibleRangeChooser = (group: RenderingGroup, queue: SmartArray<SubMesh>,
  original: StaticRangeSelector | undefined) => StaticRangeSelector | undefined;
export type PackedComparator = ((a: SubMesh, b: SubMesh) => number) & {
  getIndexedRangeEnd: StaticRangeSelector;
  chooseVisibleCadRange?: VisibleRangeChooser;
};
export interface PackedSource {
  source: Mesh; sub: SubMesh; geometry: Geometry; packedStart: number; count: number;
  baseVertex: number; vertexCount: number;
}
export declare function attachLogicalPackedSource(mesh: Mesh, range: {
  vertexStart: number; vertexCount: number; indexStart: number; indexCount: number;
  min: number[]; max: number[];
}, properties: {
  family: "district"; group: number; paletteMaterial: import("@babylonjs/core/Materials/material").Material;
}): PackedSource;
export interface PackedRegistration {
  dispose(): void;
  sources: ReadonlyMap<Mesh, PackedSource>;
  packed: ReadonlyMap<Mesh, readonly PackedSource[]>;
  stats: { packedSources: number; groups: number; holders: number; sourceVertexBytes: number;
    sourceIndexBytes: number; additionalGeometryBytes: number; constructionMs: number };
}
export declare function logicalPackedSource(mesh: import("@babylonjs/core/Meshes/abstractMesh").AbstractMesh): (PackedSource & {
  family: string; role?: string;
  group: number; min: readonly number[]; max: readonly number[]; originalStart: number;
  groupIndices: Readonly<Uint16Array | Uint32Array>;
  vertexData(kind: string): Readonly<Float32Array> | null;
}) | null;
export declare function createPackedState(): object;
export declare function registerStaticPackedParts(scene: Scene, parts: Iterable<PackedSource>, state?: object): PackedRegistration;
export declare function packedRangeSelectors(scene: Scene, comparator: PackedComparator, state?: object, fixedCamera?: Camera):
  { select: StaticRangeSelector; choose: VisibleRangeChooser };
