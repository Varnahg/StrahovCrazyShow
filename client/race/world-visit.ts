import type { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { TrackId } from "../../shared/race/route-catalog";
import { hideRacePassage } from "../distant-buildings";
import { captureRaceCamera } from "./return-look";

export type RaceWorld = {
  camera: UniversalCamera;
  isolate: (hide: (node: TransformNode | undefined | null) => void) => void;
  prepare: (car: TransformNode, dt: number) => number | void;
  draw: () => void;
  canLook: () => boolean;
};

/** One visibility change on entering and one on leaving. The main scene,
 * its mesh registry, lighting, terrain and camera all keep their identity. */
export class WorldVisit {
  private readonly hidden = new Set<TransformNode>();
  private readonly folded: AbstractMesh[] = [];
  private readonly restoreCamera: () => void;
  private restorePassage?: () => void;
  constructor(world: RaceWorld, trackId: TrackId = 0) {
    const camera = world.camera;
    this.restoreCamera = captureRaceCamera(camera);
    try {
      const scene = camera.getScene();
      world.isolate(this.hide);
      this.hide(scene.getMeshByName("race-entry"));
      this.hide(scene.getMeshByName("simulated-priority-signs"));
      if (trackId === 0) {
        // The original course passes under a building whose solid proxy fills the passage.
        this.hide(scene.getTransformNodeByName("world-asset:building:osm:way:49379059"));
        this.restorePassage = hideRacePassage(scene);
      }
      if (trackId === 2 || trackId === 3) {
        // This foldable bollard is on the crossing used by both halves of the campus.
        // Outdoor LOD owns setEnabled, so mask all its meshes, including inactive detail.
        const pole = scene.getTransformNodeByName("world-asset:outdoor:node/4002100657");
        for (const mesh of pole?.getChildMeshes() ?? []) {
          if (!mesh.isVisible) continue;
          this.folded.push(mesh);
          mesh.isVisible = false;
        }
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private hide = (node: TransformNode | undefined | null) => {
    if (node && !node.isDisposed() && node.isEnabled(false)) {
      this.hidden.add(node);
      node.setEnabled(false);
    }
  };

  dispose() {
    const restore = this.restorePassage;
    this.restorePassage = undefined;
    try { restore?.(); }
    finally {
      for (const mesh of this.folded) if (!mesh.isDisposed()) mesh.isVisible = true;
      this.folded.length = 0;
      for (const node of this.hidden) if (!node.isDisposed()) node.setEnabled(true);
      this.hidden.clear();
      this.restoreCamera();
    }
  }
}
