import type { Scene } from "@babylonjs/core/scene";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";

/** The synchronous initializer runs before the caller can assign this material
 * to a mesh. Babylon's final markDirty() would walk every unrelated draw wrapper
 * to invalidate a binding which cannot exist yet. Preserve forced invalidation
 * and every subsequent update, including later atomicMaterialsUpdate calls. */
export class AvatarMaterial extends PBRMaterial {
  private initializing = true;

  constructor(name: string, scene: Scene, configure: (material: PBRMaterial) => void) {
    super(name, scene);
    try {
      this.atomicMaterialsUpdate(() => configure(this));
    } finally {
      this.initializing = false;
    }
  }

  override markDirty(forceMaterialDirty = false) {
    if (this.initializing && !forceMaterialDirty) return;
    super.markDirty(forceMaterialDirty);
  }
}
