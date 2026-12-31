import { assetSha256 } from "./asset-sha256";

type Pin = Readonly<{sha256: string; bytes: number}>;
const released = /^\/(?:models\/cad-buildings\/key79\/b0[16]-surface-repair-20261114|cad-budget\/v1\/b0[16])\.glb\?v=([a-f0-9]{64})$/;

export function isVersionedCad(url: string, pin: Pin): boolean {
  const match = released.exec(url);
  return !!match && match[0] === url && match[1] === pin.sha256;
}

// The browser owns compressed representations and eviction. Only reuse a cached
// hit when the caller pinned the exact decoded bytes in both URL and manifest.
export async function readCadAsset(url: string, pin: Pin, signal?: AbortSignal): Promise<ArrayBuffer> {
  const { bytes, sha256 } = pin;
  const reusable = isVersionedCad(url, pin);
  for (let attempt = 0; attempt < (reusable ? 2 : 1); attempt++) {
    signal?.throwIfAborted();
    const response = await fetch(url, reusable
      ? { signal, mode: "same-origin", redirect: "error", cache: attempt ? "reload" : "force-cache" }
      : { signal });
    if (!response.ok) throw new Error(`Načtení renderu budovy selhalo (${response.status}).`);
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch (error) {
      // A broken stored encoding can fail before the byte check.
      signal?.throwIfAborted();
      if (reusable && !attempt && error instanceof TypeError) continue;
      throw error;
    }
    signal?.throwIfAborted();
    if (buffer.byteLength === bytes && await assetSha256(buffer, signal) === sha256) {
      signal?.throwIfAborted();
      return buffer;
    }
    // Never let an invalid hit lock the player out until the cache expires.
  }
  throw new Error("Render budovy neodpovídá vydané geometrii.");
}

// Only overlap bytes, never glTF parsing or scene changes. Convert a failure to
// data immediately, even if the primary import fails before the proxy is used.
export function readCadExterior(url: string, pin: Pin, signal: AbortSignal) {
  return readCadAsset(url, pin, signal).then(
    buffer => ({ ok: true as const, buffer }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}
