import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Request, Response } from "express";
import repairs from "../shared/data/assets/cad-surface-repair-20261114.json";
import exteriors from "../shared/data/assets/cad-budget-exteriors-20261213.json";

type Pin = { url: string; sha256: string; bytes: number };
const release: Pin[] = (["b01", "b06"] as const).flatMap(id => [
  repairs[id], { url: `/cad-budget/v1/${id}.glb`, ...exteriors[id] },
]);

// The build verifies the Brotli round trip before publishing its manifest.
// Check both representations once against that image and the client pins.
async function verify(root: string, name: string, bytes: number, sha256: string) {
  const file = join(root, name);
  const stamp = await lstat(file);
  if (!stamp.isFile() || stamp.size !== bytes) throw Error("Unexpected CAD file");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest("hex") !== sha256) throw Error("Unexpected CAD content");
  return { root, name, file, stamp, etag: `"sha256-${sha256}"` };
}

type VerifiedFile = Awaited<ReturnType<typeof verify>>;
type Pair = { identity: VerifiedFile; br: VerifiedFile };

async function unchanged({ file, stamp }: VerifiedFile) {
  const current = await lstat(file).catch(() => undefined);
  return current?.isFile() && current.size === stamp.size && current.dev === stamp.dev && current.ino === stamp.ino &&
    current.ctimeMs === stamp.ctimeMs && current.mtimeMs === stamp.mtimeMs;
}

/** URL keys come only from the shipped catalogs. A missing or incomplete
 * optional layer leaves the original static handler in sole control. */
export async function prepareCadDelivery(
  directory: string, transfer: string | undefined, pins: readonly Pin[] = release,
): Promise<ReadonlyMap<string, Pair> | undefined> {
  if (!transfer || !isAbsolute(transfer)) return;
  try {
    const root = await realpath(transfer);
    const location = relative(await realpath(directory), root);
    if (!isAbsolute(location) && !location.startsWith(".." + sep)) return;
    const manifest = join(root, "manifest.json");
    const info = await lstat(manifest);
    if (!info.isFile() || info.size > 8192) return;
    const data = JSON.parse(await readFile(manifest, "utf8"));
    if (data?.version !== 1 || !Array.isArray(data.files) || data.files.length !== pins.length) return;
    const pairs = new Map<string, Pair>();
    for (const { url, sha256, bytes } of pins) {
      const entry = data.files.find((item: Partial<Pin> | null) => item?.url === url);
      if (entry?.sha256 !== sha256 || entry.bytes !== bytes ||
          !Number.isSafeInteger(entry.brBytes) || entry.brBytes <= 0 || entry.brBytes >= bytes ||
          typeof entry.brSha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.brSha256)) return;
      const identity = await verify(directory, url.slice(1), bytes, sha256);
      const br = await verify(root, sha256 + ".glb.br", entry.brBytes, entry.brSha256);
      pairs.set(`${url}?v=${sha256}`, { identity, br });
    }
    return pairs;
  } catch {
    return;
  }
}

// Negotiator accepts invalid weights such as q=2 or an empty q as preferred.
// Only offer compression for valid weights on the two matching selectors.
const validChoice = /^(?:br|\*)(?:\s*;\s*q\s*=\s*(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i;
function canCompress(req: Request) {
  if (req.method === "GET" && /^bytes=/i.test(req.headers.range ?? "")) return false;
  const choices = req.headers["accept-encoding"]?.split(",") ?? [];
  return choices.every(value => !/^\s*(?:br|\*)\s*;/i.test(value) || validChoice.test(value.trim()));
}

// Only our exact SHA-256 tags can match. A force-validation request with a
// matching entity tag still needs a response, not another copy of the model.
function matches(value: string, etag: string, weak: boolean) {
  return value.trim() === "*" || value.split(",").some(item => {
    const tag = item.trim();
    return tag === etag || (weak && tag === "W/" + etag);
  });
}

const cacheControl = "public, max-age=31536000, immutable, no-transform";

export async function sendCad(
  pair: Pair, req: Request, res: Response, fail: (error: { status?: number }) => void,
  fallback: () => void,
) {
  // Express negotiates q-values, case, wildcard and implicit identity.
  // Byte offsets in an original GLB must never slice a compressed stream.
  res.vary("Accept-Encoding");
  const encoding = canCompress(req) ? req.acceptsEncodings("br", "identity") : req.acceptsEncodings("identity");
  if (!encoding) return fail({ status: 406 });
  const compressed = encoding === "br";
  const selected = compressed ? pair.br : pair.identity;
  if (!await unchanged(pair.identity) || (compressed && !await unchanged(selected))) {
    res.setHeader("Cache-Control", "no-store");
    if (!req.acceptsEncodings("identity")) return fail({ status: 406 });
    return fallback();
  }
  const required = req.headers["if-match"];
  if (required !== undefined) {
    if (!matches(required, selected.etag, false)) return fail({ status: 412 });
  } else {
    const since = req.headers["if-unmodified-since"];
    if (since && Math.floor(selected.stamp.mtimeMs / 1000) * 1000 > Date.parse(since))
      return fail({ status: 412 });
  }
  const cached = req.headers["if-none-match"];
  if (cached && matches(cached, selected.etag, true)) {
    res.setHeader("ETag", selected.etag);
    res.setHeader("Cache-Control", cacheControl);
    res.status(304).end();
    return;
  }
  const ifRange = req.headers.range === undefined ? undefined : req.headers["if-range"];
  res.sendFile(selected.name, {
    root: selected.root,
    // These URLs include the verified content hash. Unlike the entry HTML,
    // the same URL can safely honour dates for the original file.
    lastModified: true,
    acceptRanges: !compressed && req.method === "GET" && (ifRange === undefined || ifRange === selected.etag),
    headers: {
      "Cache-Control": cacheControl,
      "Content-Type": "model/gltf-binary",
      ETag: selected.etag,
      ...(compressed ? { "Content-Encoding": "br" } : {}),
    },
  }, error => {
    if (error && !res.destroyed) fail(error as Error & { status?: number });
  });
}
