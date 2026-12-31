import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { createPragueTexture, mobileSize, panoramaFragment, pragueCredits, pragueSize } from "./join-panorama";
import { RENDER_ORIGIN } from "./render-options.mjs";

const bytes = 3_663_838;
const sha256 = "588ca63de4bed9f27386231201e554b979f7c9903cf787f7cd83f9ee458f9496";
const url = "/prague/aerial/praha.webp";

export function pragueRequested(location?: Pick<Location,"hostname" | "search"> & {origin?:string}) {
  if (!location) return false;
  const production = location.origin === RENDER_ORIGIN;
  if (!production && !["localhost","127.0.0.1","[::1]"].includes(location.hostname)) return false;
  const values = new URLSearchParams(location.search).getAll("panorama");
  return values.length ? values.length === 1 && values[0] === "1" : production;
}

/** assetSha256 is already used by the local asset loaders. Keep
 * importing it on demand so no other camera needs its validation chunk. */
async function source(signal: AbortSignal) {
  const response = await fetch(url, { signal, mode:"same-origin", redirect:"error", credentials:"omit" });
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > bytes) {
    void response.body?.cancel().catch(() => {});
    throw Error("Prague atlas unavailable");
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > bytes - offset) throw Error("Oversized Prague atlas");
      buffer.set(value, offset);
      offset += value.byteLength;
    }
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  if (offset !== bytes) throw Error("Truncated Prague atlas");
  const { assetSha256 } = await import("./asset-sha256");
  if (await assetSha256(buffer,signal) !== sha256) throw Error("Unverified Prague atlas");
  return buffer;
}

export async function decodePragueAtlas(buffer: Uint8Array<ArrayBuffer>, signal: AbortSignal, compact = false) {
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(new Blob([buffer],{ type:"image/webp" }), {
    colorSpaceConversion:"none",
  });
  try {
    // createImageBitmap cannot be cancelled. A late result owns only its
    // bitmap and must not allocate a canvas or touch a subsequent scene.
    signal.throwIfAborted();
    if (bitmap.width !== pragueSize[0] || bitmap.height !== pragueSize[1]) throw Error("Wrong Prague atlas dimensions");
    const [width,height] = compact ? mobileSize : pragueSize;
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width,height) :
      Object.assign(document.createElement("canvas"),{width,height});
    const context = canvas.getContext("2d");
    if (!context) throw Error("Missing canvas context");
    context.drawImage(bitmap,0,0,width,height);
    return new Uint8Array(context.getImageData(0,0,width,height).data.buffer);
  } finally { bitmap.close(); }
}

async function load(signal: AbortSignal, compact: boolean) {
  return decodePragueAtlas(await source(signal), signal, compact);
}

type Preview = {
  state: "loading" | "photo" | "fallback" | "disposed";
  width: number;
  sha256?: string;
  credits?: string;
};

/** Called exactly once on an opted-in follow layer. Babylon's shader and
 * pipeline preparation should see only one program, even after a load error. */
export function preparePraguePreview(mesh: Mesh, material: ShaderMaterial, read = load,
    compose: (fragment:string)=>string = panoramaFragment) {
  const scene = mesh.getScene();
  const path = material.shaderPath;
  if (mesh.metadata.praguePreview || typeof path === "string" || !path.fragmentSource ||
      mesh.isDisposed() || scene.isDisposed || mesh.material !== material) return;
  const cap = scene.getEngine().getCaps().maxTextureSize;
  const compact = cap < pragueSize[0] ||
    (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  const status: Preview = { state:"loading", width: compact ? mobileSize[0] : pragueSize[0] };
  mesh.metadata.praguePreview = status;
  if (cap < status.width) {
    status.state = "fallback";
    return;
  }
  const controller = new AbortController();
  const saved = Object.getOwnPropertyDescriptor(material,"isReady");
  const wait = () => false;
  let texture: RawTexture | undefined;
  let resolve!: () => void;
  const finished = new Promise<void>(done => { resolve = done; });
  material.isReady = wait;
  scene.addPendingData(status);
  const timer = setTimeout(() => finish("fallback"), 8_000);
  function finish(state: Exclude<Preview["state"],"loading">) {
    if (status.state !== "loading") return;
    status.state = state;
    clearTimeout(timer);
    if (state !== "photo") controller.abort();
    if (material.isReady === wait) {
      if (saved) Object.defineProperty(material,"isReady",saved);
      else Reflect.deleteProperty(material,"isReady");
    }
    scene.removePendingData(status);
    resolve();
  }
  function dispose() {
    finish("disposed");
    status.state = "disposed";
    texture?.dispose();
    texture = undefined;
  }
  mesh.onDisposeObservable.addOnce(dispose);
  material.onDisposeObservable.addOnce(dispose);
  const fragment = path.fragmentSource;
  void read(controller.signal, compact).then(pixels => {
    if (status.state !== "loading" || scene.isDisposed || mesh.isDisposed() ||
        mesh.material !== material || material.isReady !== wait) {
      finish("fallback");
      return;
    }
    const fragmentSource = compose(fragment);
    const photo = createPragueTexture(scene,pixels,compact);
    if (status.state !== "loading" || scene.isDisposed || mesh.isDisposed()) {
      photo.dispose();
      finish("fallback");
      return;
    }
    // The existing colour, fog, mesh, winter buffers and camera survive.
    // setTexture registers its sampler before the first readiness check.
    const samplers = material.options.samplers;
    const previousCount = samplers.length;
    try {
      material.setTexture("pragueMap",photo);
      material.shaderPath = { ...path,fragmentSource };
      texture = photo;
    } catch (error) {
      material.removeTexture("pragueMap");
      samplers.length = previousCount;
      material.shaderPath = path;
      photo.dispose();
      throw error;
    }
    status.credits = pragueCredits;
    status.sha256 = sha256;
    finish("photo");
  }).catch(() => {
    if (status.state !== "loading") return;
    texture?.dispose();
    texture = undefined;
    finish("fallback");
  });
  return finished;
}
