import type { Scene } from "@babylonjs/core/scene";
import type { AssetContainer } from "@babylonjs/core/assetContainer";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { PackedSource, PackedRegistration } from "./static-packed-ranges.mjs";

export declare function canLoadPackedCad(scene: Scene): boolean;
export declare function loadPackedCadContainer(scene: Scene, bytes: Uint8Array<ArrayBuffer> | ArrayBuffer,
  pin: { packedSha256: string; sourceSha256: string; signal?: AbortSignal }): Promise<AssetContainer>;
export declare function registerPackedCadSources(scene: Scene, meshes: Iterable<AbstractMesh>, state?: object): PackedRegistration;
/** Diagnostic read-only views into one owner's vertex and index subranges.
 * Indices remain group-relative. Detach before modifying original mesh data. */
export declare function logicalCadSource(mesh: AbstractMesh): (PackedSource & {
  group: number; min: readonly number[]; max: readonly number[]; originalStart: number;
  groupIndices: Readonly<Uint16Array | Uint32Array>;
  vertexData(kind: string): Readonly<Float32Array> | null;
}) | null;
export declare function detachPackedCadSource(mesh: AbstractMesh): boolean;
