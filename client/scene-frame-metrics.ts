import type { Scene } from "@babylonjs/core/scene";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Observable } from "@babylonjs/core/Misc/observable";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { SceneTriangleMeasurement } from "./scene-triangle-measurement";

/** Constant-cost counters. Index submissions include occluded/alpha-discarded
 * geometry and omit non-indexed draws. Full-scene inventory remains on demand. */
export class SceneFrameMetrics {
  private readonly detach: (() => void)[] = [];
  private readonly forward = Vector3.Zero();
  private mainIndices = 0;
  private mainDrawCalls = 0;
  private mainPasses = 0;
  private start?: { indices: number; calls: number };
  private valid = true;
  private readonly colorTriangles?: SceneTriangleMeasurement;
  private colorFrameOpen = false;

  constructor(private readonly scene: Scene, private readonly camera: Camera,
    private readonly drawCalls: { current: number }, measureColorTriangles = false) {
    if (measureColorTriangles) this.colorTriangles = new SceneTriangleMeasurement(scene);
    this.observe(scene.onBeforeRenderObservable, () => {
      this.mainIndices = this.mainDrawCalls = this.mainPasses = 0;
      this.start = undefined;
      this.valid = true;
    });
    this.observe(scene.onBeforeDrawPhaseObservable, () => {
      if (scene.activeCamera !== camera) return;
      this.start = { indices: scene.getActiveIndices(), calls: drawCalls.current };
      if (this.colorFrameOpen && scene.getEngine().currentRenderPassId === camera.renderPassId)
        this.colorTriangles?.beginPass(camera.renderPassId);
    });
    this.observe(scene.onAfterDrawPhaseObservable, () => {
      if (!this.start) return;
      const indices = scene.getActiveIndices() - this.start.indices;
      const calls = drawCalls.current - this.start.calls;
      this.valid &&= indices >= 0 && calls >= 0;
      this.mainIndices += indices;
      this.mainDrawCalls += calls;
      this.mainPasses++;
      this.start = undefined;
      this.colorTriangles?.endPass();
    });
    this.observe(scene.onDisposeObservable, () => this.dispose());
  }

  private observe<T>(observable: Observable<T>, callback: () => void) {
    const observer = observable.add(callback);
    this.detach.push(() => { observable.remove(observer); });
  }

  startColorFrame() {
    if (!this.colorTriangles) return;
    this.finishColorFrame();
    this.colorTriangles.reset();
    this.colorFrameOpen = true;
  }

  finishColorFrame(completed = false) {
    if (!this.colorFrameOpen) return;
    this.colorFrameOpen = false;
    if (completed) this.colorTriangles?.completeFrame();
    else this.colorTriangles?.abortFrame();
  }

  mainTriangleReadout() {
    return this.colorFrameOpen ? undefined : this.colorTriangles?.readout();
  }

  snapshot(frameId: number, renderCompletedAtMs: number) {
    const indices = this.scene.getActiveIndices();
    this.camera.getDirectionToRef(this.scene.useRightHandedSystem ? Vector3.Backward() : Vector3.Forward(), this.forward);
    this.forward.normalize();
    const position = this.camera.globalPosition;
    return {
      frameId, renderCompletedAtMs,
      camera: {
        position: { x: position.x, y: position.y, z: position.z },
        forward: { x: this.forward.x, y: this.forward.y, z: this.forward.z },
        fov: this.camera.fov, minZ: this.camera.minZ, maxZ: this.camera.maxZ,
        fogStart: this.scene.fogStart, fogEnd: this.scene.fogEnd,
        viewMatrix: Array.from(this.camera.getViewMatrix().m),
        projectionMatrix: Array.from(this.camera.getProjectionMatrix().m),
      },
      geometry: {
        counterScope: "Babylon active mesh indices / 3; excludes non-indexed draws; includes depth/alpha-discarded geometry",
        valid: this.valid && !this.start && this.mainPasses > 0 && indices >= this.mainIndices,
        mainCameraPasses: this.mainPasses,
        indicesMainCamera: this.mainIndices,
        indicesAllPasses: indices,
        triangleEquivalentMainCamera: this.mainIndices / 3,
        triangleEquivalentAllPasses: indices / 3,
        drawCallsMainCamera: this.mainDrawCalls,
        drawCallsAllPasses: this.drawCalls.current,
        registeredMeshes: this.scene.meshes.length,
        ...(this.colorTriangles ? { colorSubmission: this.colorTriangles.snapshot() } : {}),
      },
    };
  }

  dispose() {
    this.finishColorFrame();
    for (const detach of this.detach.splice(0)) detach();
  }
}
