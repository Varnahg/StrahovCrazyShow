import type { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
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
  private readonly restoreCamera: () => void;
  private restorePassage?: () => void;
  constructor(world: RaceWorld) {
    const camera = world.camera;
    this.restoreCamera = captureRaceCamera(camera);
    try {
      const scene = camera.getScene();
      world.isolate(this.hide);
      this.hide(scene.getMeshByName("race-entry"));
      this.hide(scene.getMeshByName("simulated-priority-signs"));
      // The map marks this building as starting on level one above a
      // covered road. The existing solid proxy also fills the passage.
      this.hide(scene.getTransformNodeByName("world-asset:building:osm:way:49379059"));
      this.restorePassage = hideRacePassage(scene);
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
      for (const node of this.hidden) if (!node.isDisposed()) node.setEnabled(true);
      this.hidden.clear();
      this.restoreCamera();
    }
  }
}
