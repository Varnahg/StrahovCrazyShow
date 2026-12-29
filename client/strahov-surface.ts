import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import {
  campusSurfaceArt,
  CampusSurfaceArtPlugin,
  type CampusSurfaceArt,
} from "./cinematic-art";

// IPR Vaníčkova, 2024-06-08. Only the neutral/cool balance is inferred.
// Retain Asphalt033's 2.5 m UVs, linear mean, normal and roughness response.
// The existing plugin fades detail from fineMetres to 4 * coarseMetres.
// See docs/agents/handoffs/surface61-20261229.md for samples and limits.
type AsphaltArt = CampusSurfaceArt & { reference: "vanickova" | "dvur" | "ulice" };
const vanickova: AsphaltArt = Object.freeze({
  ...campusSurfaceArt("asphalt")!,
  reference: "vanickova",
  tint: [0.78, 0.89, 1.23] as const,
  variation: 0.18,
  coarseMetres: 5.3,
  fineMetres: 3.5,
  nearDetail: 1,
  farDetail: 0.2,
});
const court: AsphaltArt = Object.freeze({ ...vanickova, reference: "dvur" });
const street: AsphaltArt = Object.freeze({ ...vanickova, reference: "ulice" });

export function localAsphaltArt(url: Pick<Location, "hostname" | "search"> | undefined) {
  if (!url || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    return undefined;
  const values = new URLSearchParams(url.search).getAll("strahovAsphalt");
  if (values.length !== 1) return undefined;
  if (values[0] === "vanickova") return vanickova;
  if (values[0] === "dvur") return court;
  if (values[0] === "ulice") return street;
  return undefined;
}

// Light strip on the central court, south of the lettering. © IPR Praha,
// 2024-06-08, CC BY. Interpreted from central-parking-ortho-2024.json:
// image (630,478) to (960,612) -> XZ (103,9.8) to (136,23.2) m.
// Neither the material nor the reason for the lighter strip is known.
// Vary only the albedo of the underlying aggregate. The irregular edge and
// feather are artistic; keep them broad at distance without a second sampler.
function courtFinish(wgsl: boolean) {
  const scalar = wgsl ? "let" : "float";
  const position = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  return `
    ${scalar} courtX = ${position}.x - 103.0;
    ${scalar} courtZ = ${position}.z - 9.8 - courtX * (13.4 / 33.0);
    if (abs(courtX - 16.5) < 17.5 && abs(courtZ) < 3.0) {
      ${scalar} edgeNoise = campusArtNoise(${position}.xz * 2.4) - 0.5;
      ${scalar} contour = max(abs(courtX - 16.5) - 16.5, abs(courtZ) - 2.0)
        + 0.54 * edgeNoise + 0.38 * (campusArtVariation - 0.5);
      ${scalar} feather = 0.12 + 0.30 * campusDetailFade;
      ${scalar} strip = 1.0 - smoothstep(-feather, feather, contour);
      surfaceAlbedo *= 1.0 + strip * (0.32 + 0.16 * campusArtVariation + 0.12 * edgeNoise);
    }
  `;
}

const glsl = courtFinish(false);
const wgsl = courtFinish(true);

/** Separate Babylon effect key even when the ordinary asphalt compiles first. */
export class CourtAsphaltPlugin extends CampusSurfaceArtPlugin {
  override getClassName() {
    return "StrahovCourtAsphalt";
  }

  override getCustomCode(type: string, language = ShaderLanguage.GLSL) {
    const code = super.getCustomCode(type, language);
    if (!code) return null;
    return {
      ...code,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS:
        code.CUSTOM_FRAGMENT_BEFORE_LIGHTS + (language === ShaderLanguage.WGSL ? wgsl : glsl),
    };
  }
}
