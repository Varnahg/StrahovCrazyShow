import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Scene } from "@babylonjs/core/scene";

/** Babylon derives receiver defines from a nonempty caster list, independently
 * of how often the map is refreshed. During an unshadowed interval the owner
 * keeps its existing map, with a fully lit uniform and an empty draw list. */
export class SolarReceiver {
  private paused?: RenderTargetTexture;
  private attempted?: RenderTargetTexture;
  private meshCount = -1;
  private lastX = 0;
  private lastZ = 0;
  private nextReceiver = 0;
  private detach?: () => void;

  needsCandidates(map: RenderTargetTexture, count: number, x: number, z: number) {
    if (map.renderList?.length) return false;
    if (this.attempted === map && this.meshCount === count &&
        (this.lastX - x) ** 2 + (this.lastZ - z) ** 2 < 1) return false;
    this.attempted = map;
    this.meshCount = count;
    this.lastX = x;
    this.lastZ = z;
    return true;
  }

  // Scene.addMesh appends synchronously but notifies observers later. Account
  // for a remove plus an append within the same tick, before the next render.
  updateReceivers(scene: Scene, complete: boolean) {
    if (!this.detach) {
      const removed = scene.onMeshRemovedObservable.add(() => {
        this.nextReceiver = Math.max(0, this.nextReceiver - 1);
        this.meshCount = -1;
      });
      this.detach = () => { scene.onMeshRemovedObservable.remove(removed); };
    }
    const meshes = scene.meshes;
    if (!complete) for (let i = this.nextReceiver; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (!mesh.isDisposed()) mesh.receiveShadows = mesh.metadata?.receiveShadows !== false;
    }
    this.nextReceiver = meshes.length;
  }

  pause(map: RenderTargetTexture) {
    if (this.paused && this.paused !== map) this.resume();
    if (!map.renderList?.length) return false;
    if (this.paused === map) return map.refreshRate === 0;
    if (map.refreshRate !== 1) return false;
    // The setter resets Babylon's refresh counter even on an identical
    // assignment. Schedule one empty clear, not a pass every night frame.
    map.refreshRate = 0;
    this.paused = map;
    return true;
  }

  resume() {
    const map = this.paused;
    if (map && map.refreshRate === 0) map.refreshRate = 1;
    this.paused = this.attempted = undefined;
    this.meshCount = -1;
  }

  dispose() {
    this.resume();
    this.detach?.();
    this.detach = undefined;
    this.nextReceiver = 0;
  }
}
