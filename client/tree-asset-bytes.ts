import type { TreeAssetFile } from "../shared/tree-asset-types";
import { assetSha256 } from "./asset-sha256";

export const treeLoadAborted = () => new DOMException("Tree loading disposed", "AbortError");

// Restrict reuse to public model families from the packed tree catalogue.
// The same code runs in the window and the detail worker. Offline readers
// resolve plain filesystem names and have no HTTP cache.
const seasonal = /^\/models\/vegetation\/seasonal-catalog\/[a-f0-9]{16}\/[\w-]+\/(?:lod2\.glb|placements\.bin)$/;
const far = /^\/models\/vegetation\/seasonal-r6-far\/(?:bank\.json|own-broadleaf-lod2-exact\.glb|placements\.bin)$/;
const quarter = /^\/models\/vegetation\/seasonal-geometry-20261111\/quarter-20261113\/[\w-]+-([a-f0-9]{8}|[a-f0-9]{16})\.(?:glb|json)$/;

function canReuse(url: string, limit: number, file: TreeAssetFile) {
  const protocol = globalThis.location?.protocol;
  if ((protocol !== "https:" && protocol !== "http:") || url !== file.url ||
      !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes !== limit ||
      typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)) return false;
  if (seasonal.test(url) || far.test(url)) return true;
  const match = quarter.exec(url);
  return !!match && file.sha256.startsWith(match[1]);
}

export async function readTreeAssetBytes(
  url: string,
  maxBytes: number,
  expected: TreeAssetFile | undefined,
  signal: AbortSignal,
  onRead: (bytes: number) => void,
): Promise<ArrayBuffer> {
  const pin = expected && { url: expected.url, bytes: expected.bytes, sha256: expected.sha256 };
  const target = pin && canReuse(url, maxBytes, pin) ? url + "?v=" + pin.sha256 : url;
  let cache: RequestCache | undefined = target !== url ? "force-cache" : undefined;
  for (;;) {
    const buffer = await readBody(target, maxBytes, signal, cache);
    if (signal.aborted) throw treeLoadAborted();
    onRead(buffer.byteLength);
    if (!pin) return buffer;
    const sized = buffer.byteLength === pin.bytes;
    const valid = sized && (await assetSha256(buffer, signal)) === pin.sha256;
    if (signal.aborted) throw treeLoadAborted();
    if (valid) return buffer;
    // Only a completed but invalid lookup warrants a single repair. HTTP,
    // stream, digest, cancellation and budget errors propagate immediately.
    if (cache !== "force-cache") throw Error(sized ? "Tree asset SHA-256 mismatch" : "Tree asset byte length mismatch");
    cache = "reload";
  }
}

async function readBody(url: string, maxBytes: number, signal: AbortSignal, cache?: RequestCache) {
  const check = () => { if (signal.aborted) throw treeLoadAborted(); };
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    check();
    response = await fetch(url, cache ? { signal, mode: "same-origin", redirect: "error", cache } : { signal });
    check();
    if (!response.ok) throw Error(`Tree HTTP ${response.status}: ${url}`);
    if (Number(response.headers.get("content-length")) > maxBytes)
      throw Error("Tree response exceeds budget");

    // Content-Length is only a hint. Enforce the cap before retaining each chunk.
    let buffer: ArrayBuffer;
    if (response.body) {
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      while (true) {
        const result = await reader.read();
        check();
        if (result.done) break;
        length += result.value.byteLength;
        if (length > maxBytes) throw Error("Tree response exceeds budget");
        chunks.push(result.value);
      }
      const joined = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      buffer = joined.buffer;
    } else {
      buffer = await response.arrayBuffer();
      if (buffer.byteLength > maxBytes) throw Error("Tree response exceeds budget");
    }
    check();
    return buffer;
  } catch (error) {
    // Cancel this body, without delaying the original failure or aborting peers.
    try {
      void (reader ? reader.cancel(error) : response?.body?.cancel(error))?.catch(() => {});
    } catch { /* Preserve the original error. */ }
    throw error;
  } finally {
    try { reader?.releaseLock(); } catch { /* Best effort for a broken stream adapter. */ }
  }
}
