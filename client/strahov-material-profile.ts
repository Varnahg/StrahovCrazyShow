import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import type { Scene } from "@babylonjs/core/scene";
import {
  DETAIL_PLUGIN,
  LEAF_BANK,
  StrahovDetail,
  type DetailKind,
} from "./strahov-material-detail";
import {
  createDetailField,
  type DetailField,
  type TextureQuality,
} from "./strahov-material-map";

export function textureQuality(
  url: Pick<Location, "hostname" | "search"> | undefined,
) {
  if (!url || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    return undefined;
  const values = new URLSearchParams(url.search).getAll("textureQuality");
  const value = values[0];
  return values.length === 1 && (value === "high" || value === "ultra")
    ? value
    : undefined;
}

const facadeFinishes = new Map<string, DetailKind>([
  ["B6 / b6_facade_ivory", "plaster"],
  ["B6 / b6_facade_service", "plaster"],
  ["B6 / b6_exterior_concrete", "concrete"],
  ["B6 / b6_frame_bronze", "frame"],
  ["B6 / b6_frame_white", "frame"],
  ["B6 / b6_exterior_rail", "frame"],
  ["B01 / plaster", "plaster"],
  ["B01 / frame", "frame"],
  ["B01 / handrail", "frame"],
]);

// Výhradně rozpoznané výstupy producentů. Samotná barva, libovolný
// materiál s UV či slovo „glass“ v názvu nejsou dokladem původu.
export function finishFor(material: PBRMaterial): DetailKind | undefined {
  const tag = material.metadata;
  if (
    !tag ||
    tag.cadOpaqueGlass ||
    tag.nightWindows ||
    tag.containsWindows ||
    material.alpha < 0.99 ||
    material.unlit
  )
    return;
  if (
    tag.sourcePack === "cad-buildings" &&
    (tag.buildingId === "b01" || tag.buildingId === "b06")
  ) {
    if (
      tag.buildingId === "b01" &&
      material.name.startsWith("B01 / plaster / IPR / ")
    )
      return "plaster";
    if (material.name.startsWith(tag.buildingId === "b01" ? "B01 / " : "B6 / "))
      return facadeFinishes.get(material.name);
    return;
  }
  if (tag.treeNormalSource === "authored-local" && material.albedoTexture) {
    if (tag.materialKey === "Bark012" && !material.opacityTexture)
      return "bark";
    if (
      (tag.treeClusterBank ||
        tag.materialKey === "LeafSet024" ||
        tag.materialKey === "fir_tree_01") &&
      material.opacityTexture &&
      material.pluginManager?.getPlugin("StrahovTreeSeason")
    )
      return "foliage";
  }
  if (
    tag.vegetation === "grass" &&
    tag.sourceDerivedLeafAtlas &&
    material.opacityTexture &&
    material.pluginManager?.getPlugin("PhotographicLeafGrassWind")
  )
    return "blade";
  if (!tag.physicallyBased || !tag.materialFamily) return;
  switch (tag.materialSurfaceKind) {
    case "plaster":
      return "plaster";
    case "concrete":
      return "concrete";
    case "grass":
    case "soil":
      return tag.groundCover === "source-field-v1" ? "lawn" : undefined;
    case "paving":
    case "sett":
    case "gravel":
      return tag.authoredPavingJoints ? undefined : "paving";
    default:
      return undefined;
  }
}

const fieldByKind: Partial<Record<DetailKind, DetailField>> = {
  plaster: "mineral",
  concrete: "mineral",
  paving: "mineral",
  bark: "bark",
  lawn: "turf",
};

export class MaterialProfile {
  private maps = new Map<DetailField, RawTexture>();
  private owners = new Map<PBRMaterial, StrahovDetail>();
  private readonly forget = (material: unknown) => {
    this.owners.delete(material as PBRMaterial);
  };

  constructor(
    private readonly scene: Scene,
    readonly quality: TextureQuality,
  ) {}
  apply(material: PBRMaterial) {
    if (this.owners.has(material)) return;
    const kind = finishFor(material);
    if (!kind) return;
    const previous = material.pluginManager?.getPlugin(DETAIL_PLUGIN);
    if (previous && !(previous instanceof StrahovDetail)) return;
    const field = fieldByKind[kind];
    const veins =
      kind === "foliage" &&
      this.quality === "ultra" &&
      material.metadata.treeClusterBank === LEAF_BANK
        ? this.leafMap()
        : undefined;
    const map = field ? this.texture(field) : veins;
    const plugin = previous ?? new StrahovDetail(material);
    plugin.setFinish(veins ? "leafVeins" : kind, this.quality, map);
    this.owners.set(material, plugin);
    material.onDisposeObservable.addOnce(this.forget);
  }

  // Zdroj zůstává vlastnictvím téhož stromového rendereru. Nenahrávat
  // nový soubor a nepoužívat jiný atlas, pokud chybí původní sada.
  private leafMap() {
    const source = this.scene.getMaterialByName("CC0 source tree LeafSet024");
    if (
      source instanceof PBRMaterial &&
      source.metadata?.materialKey === "LeafSet024" &&
      source.metadata?.treeNormalSource === "authored-local" &&
      source.albedoTexture
    )
      return source.albedoTexture;
    return undefined;
  }

  private texture(field: DetailField) {
    let map = this.maps.get(field);
    if (!map) {
      map = createDetailField(this.scene, field, this.quality);
      this.maps.set(field, map);
    }
    return map;
  }

  dispose() {
    for (const [material, plugin] of this.owners) {
      material.onDisposeObservable.removeCallback(this.forget);
      plugin.detach();
    }
    this.owners.clear();
    for (const map of this.maps.values()) map.dispose();
    this.maps.clear();
  }
}
