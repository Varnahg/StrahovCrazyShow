import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { type TestContext } from "node:test";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import express from "express";
import { prepareCadDelivery } from "../server/cad-delivery";
import { createStaticClientHandler } from "../server/runtime";

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const br = { "Accept-Encoding": "gzip, br" };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "strahov-cad-delivery-"));
  t.after(async () => {
    assert.match(relative(tmpdir(), root), /^strahov-cad-delivery-[a-zA-Z0-9]+$/);
    await rm(root, { recursive: true, force: true });
  });
  const dist = join(root, "dist"), transfer = join(root, "cad-transfer");
  await mkdir(join(dist, "cad-budget", "v1"), { recursive: true });
  await mkdir(transfer);
  await writeFile(join(dist, "index.html"), "<!doctype html>");
  const raw = Buffer.from("glTF" + "0".repeat(512));
  const encoded = brotliCompressSync(raw);
  const pin = { url: "/cad-budget/v1/b01.glb", sha256: digest(raw), bytes: raw.length };
  const entry = { ...pin, brSha256: digest(encoded), brBytes: encoded.length };
  const source = join(dist, pin.url.slice(1)), packed = join(transfer, pin.sha256 + ".glb.br");
  const manifest = join(transfer, "manifest.json");
  await writeFile(source, raw);
  await writeFile(packed, encoded);
  await writeFile(manifest, JSON.stringify({ version: 1, files: [entry] }));
  const url = pin.url + "?v=" + pin.sha256;
  return { dist, transfer, raw, encoded, pin, entry, source, packed, manifest, url };
}

async function listen(t: TestContext, dist: string, load: typeof prepareCadDelivery) {
  const app = express();
  app.use(await createStaticClientHandler(dist, load));
  const server = createServer(app);
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  t.after(() => new Promise<void>((done, reject) => {
    server.close(error => error ? reject(error) : done());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  t.diagnostic(`HTTP PID ${process.pid}, 127.0.0.1:${address.port}`);
  const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    new Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: Buffer }>((done, reject) => {
      const req = request({ host: "127.0.0.1", port: address.port, path, headers, method }, response => {
        const data: Buffer[] = [];
        response.on("data", chunk => data.push(chunk));
        response.once("error", reject);
        response.once("end", () => done({
          status: response.statusCode!, headers: response.headers, body: Buffer.concat(data),
        }));
      });
      req.setTimeout(5000, () => req.destroy(new Error("Local CAD response timeout")));
      req.once("error", reject);
      req.end();
    });
  return Object.assign(get, { origin: `http://127.0.0.1:${address.port}` });
}

test("only exact versioned CAD URLs get long-lived variant-aware responses", async t => {
  const { dist, transfer, raw, encoded, pin, url } = await fixture(t);
  const get = await listen(t, dist, () => prepareCadDelivery(dist, transfer, [pin]));
  for (const accept of ["br", "gzip, BR", "br;q=0.8, identity;q=0.3", "*", "identity;q=0,br"]) {
    const response = await get(url, { "Accept-Encoding": accept });
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-encoding"], "br");
    assert.equal(response.headers["accept-ranges"], undefined);
    assert.deepEqual(response.body, encoded);
  }
  for (const accept of ["", "gzip", "br;q=0", "br;q=0, *", "identity;q=1, br;q=0.3",
    "br;q=1.5", "br;q=", "br;q=0.0009", "*;q=2"]) {
    const response = await get(url, { "Accept-Encoding": accept });
    assert.equal(response.headers["content-encoding"], undefined);
    assert.deepEqual(response.body, raw);
  }
  const identity = await get(url), compressed = await get(url, br);
  const transparent = await fetch(get.origin + url, { headers: br });
  assert.equal(transparent.headers.get("content-encoding"), "br");
  assert.equal(Number(transparent.headers.get("content-length")), encoded.length);
  assert.deepEqual(Buffer.from(await transparent.arrayBuffer()), raw);
  assert.deepEqual(identity.body, raw);
  assert.notEqual(identity.headers.etag, compressed.headers.etag);
  for (const [variant, headers, other] of [[identity, {}, compressed], [compressed, br, identity]] as const) {
    assert.match(variant.headers["cache-control"]!, /max-age=31536000, immutable/);
    assert.equal(variant.headers.vary, "Accept-Encoding");
    assert.equal(variant.headers["content-type"], "model/gltf-binary");
    assert.ok(Number.isFinite(Date.parse(variant.headers["last-modified"]!)));
    assert.equal(variant.headers.etag, `"sha256-${digest(variant.body)}"`);
    const head = await get(url, headers, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(Number(head.headers["content-length"]), variant.body.length);
    assert.equal(head.headers["content-encoding"], variant.headers["content-encoding"]);
    const fresh = await get(url, { ...headers, "If-None-Match": variant.headers.etag! });
    assert.equal(fresh.status, 304);
    assert.equal(fresh.headers.vary, "Accept-Encoding");
    assert.equal(fresh.headers.etag, variant.headers.etag);
    assert.equal(fresh.body.length, 0);
    const stale = await get(url, { ...headers, "If-None-Match": other.headers.etag! });
    assert.equal(stale.status, 200);
    assert.deepEqual(stale.body, variant.body);
  }
  for (const path of [pin.url, pin.url + "?v=old", url + "&v=" + pin.sha256, url + "&extra=1",
    pin.url + "?v=" + pin.sha256.toUpperCase(), pin.url + "?%76=" + pin.sha256]) {
    const response = await get(path, br);
    assert.equal(response.headers["content-encoding"], undefined);
    assert.match(response.headers["cache-control"]!, /max-age=0/);
    assert.deepEqual(response.body, raw);
  }
  for (const path of ["/manifest.json", "/" + pin.sha256 + ".glb.br", pin.url + ".br", "/api/models"]) {
    const response = await get(path, br);
    assert.equal(response.status, 404);
    assert.equal(response.headers["cache-control"], "no-store");
  }
  assert.equal((await get(url, br, "POST")).status, 405);
});

test("a forced validation can avoid the body, but weak validators cannot satisfy If-Match",async t=>{
  const { dist, transfer, pin, url } = await fixture(t);
  const get=await listen(t, dist, () => prepareCadDelivery(dist, transfer, [pin]));
  for(const encoding of ["br","identity"]){
    const request={"Accept-Encoding":encoding,"Cache-Control":"no-cache"};
    const first=await get(url,request);
    const tag=first.headers.etag!;
    assert.equal(first.status,200);
    const weak=await get(url,{...request,"If-Match":"W/"+tag});
    assert.equal(weak.status,412);
    for (const cond of [tag,"W/"+tag,'"previous", W/'+tag,"*"]) {
      const current=await get(url,{...request,"If-None-Match":cond});
      assert.equal(current.status,304);
      assert.equal(current.headers.etag,tag);
      assert.equal(current.headers.vary,"Accept-Encoding");
      assert.equal(current.body.length,0);
    }
    assert.equal((await get(url,{...request,"If-None-Match":'"other"'})).status,200);
    assert.equal((await get(url,{...request,"If-Match":'"old", '+tag})).status,200);
    assert.equal((await get(url,{...request,"If-Match":"*"})).status,200);
    assert.equal((await get(url,{...request,"If-None-Match":tag,"If-Match":'"other"'})).status,412);
    assert.equal((await get(url,{...request,"If-None-Match":tag,"If-Unmodified-Since":"Fri, 02 Jan 1970 00:00:00 GMT"})).status,412);
  }
});

test("If-Range alone and HEAD do not force a byte range or rule out an available representation", async t => {
  const { dist, transfer, pin, url } = await fixture(t);
  const get = await listen(t, dist, () => prepareCadDelivery(dist, transfer, [pin]));
  const full = await get(url, br);
  const brOnly = { "Accept-Encoding": "br, identity;q=0" };
  for (const [headers, method] of [
    [{ ...brOnly, "If-Range": '"stale"' }, "GET"],
    [{ ...brOnly, Range: "bytes=0-3" }, "HEAD"],
    [{ ...brOnly, "If-Range": full.headers.etag!, Range: "bytes=0-3" }, "HEAD"],
  ] as const) {
    const r = await get(url, headers, method);
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-encoding"], "br");
    assert.equal(r.headers["content-range"], undefined);
    assert.equal(r.headers["content-length"], full.headers["content-length"]);
  }
  const head = await get(url, { Range:"bytes=0-3" }, "HEAD");
  assert.equal(head.status,200);
  assert.equal(head.headers["content-range"],undefined);
  const same = await get(url, { ...br, "If-Unmodified-Since":full.headers["last-modified"]! });
  assert.equal(same.status,200);
  assert.deepEqual(same.body,full.body);
  assert.equal((await get(url, { ...br, "If-Unmodified-Since":"Fri, 02 Jan 1970 00:00:00 GMT" })).status,412);
});

test("ranges are always original GLB bytes, and errors cannot be cached as Brotli", async t => {
  const { dist, transfer, raw, pin, url } = await fixture(t);
  const get = await listen(t, dist, () => prepareCadDelivery(dist, transfer, [pin]));
  const plain = await get(url), compressed = await get(url, br);
  const range = { ...br, Range: "bytes=0-3" };
  for (const headers of [range, { ...range, "If-Range": plain.headers.etag! }]) {
    const slice = await get(url, headers);
    assert.equal(slice.status, 206);
    assert.equal(slice.headers["content-encoding"], undefined);
    assert.equal(slice.headers["content-range"], `bytes 0-3/${raw.length}`);
    assert.equal(slice.headers.etag, plain.headers.etag);
    assert.equal(slice.body.toString(), "glTF");
  }
  for (const tag of [compressed.headers.etag!, "W/" + plain.headers.etag]) {
    const stale = await get(url, { ...range, "If-Range": tag });
    assert.equal(stale.status, 200);
    assert.deepEqual(stale.body, raw);
  }
  for (const [status, response] of [
    [406, await get(url, { "Accept-Encoding": "*;q=0" })],
    [406, await get(url, { ...range, "Accept-Encoding": "br, identity;q=0" })],
    [412, await get(url, { ...br, "If-Match": plain.headers.etag! })],
    [416, await get(url, { ...br, Range: "bytes=9999-" })],
  ] as const) {
    assert.equal(response.status, status);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["content-encoding"], undefined);
    assert.equal(response.body.toString(), "Request rejected");
  }
});

test("a missing or altered delivery layer cannot set immutable or replace an original", async t => {
  const { dist, transfer, raw, pin, url, packed, manifest, entry, encoded, source } = await fixture(t);
  const load = () => prepareCadDelivery(dist, transfer, [pin]);
  assert.equal(await prepareCadDelivery(dist, undefined), undefined);
  assert.equal(await prepareCadDelivery(dist, transfer), undefined);
  assert.equal(await prepareCadDelivery(dist, "relative", [pin]), undefined);
  const get = await listen(t, dist, load);
  await writeFile(packed, Buffer.alloc(encoded.length));
  assert.equal(await load(), undefined);
  const result = await get(url, br);
  assert.deepEqual(result.body, raw);
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["content-encoding"], undefined);
  await writeFile(packed, encoded);
  for (const value of [
    {}, { version: 1, files: [entry, entry] }, { version: 2, files: [entry] },
    ...[{ url: "/api/health" }, { bytes: 42 }, { sha256: "a".repeat(64) }, { brBytes: 1 },
      { brSha256: "b".repeat(64) }].map(change => ({ version: 1, files: [{ ...entry, ...change }] })),
  ]) {
    await writeFile(manifest, JSON.stringify(value));
    assert.equal(await load(), undefined);
  }
  await writeFile(manifest, JSON.stringify({ version: 1, files: [entry] }));
  await writeFile(source, Buffer.alloc(raw.length));
  assert.equal(await load(), undefined);
  const replaced = await get(url, br);
  assert.equal(replaced.headers["cache-control"], "no-store");
  assert.equal(replaced.headers["content-encoding"], undefined);
  await rm(manifest);
  const fallback = await listen(t, dist, load);
  const original = await fallback(url, br);
  assert.deepEqual(original.body, await readFile(source));
  assert.match(original.headers["cache-control"]!, /max-age=0/);
});

const real = process.env.STRAHOV_TEST_CAD_PUBLIC;
if (real) test("the packaged layer decodes to all four released CAD binaries through HTTP", async t => {
  const transfer = process.env.STRAHOV_CAD_TRANSFER_DIR;
  assert.ok(transfer);
  const { dist } = await fixture(t);
  const get = await listen(t, dist, (_, configured) => prepareCadDelivery(real, configured));
  const { files } = JSON.parse(await readFile(join(transfer, "manifest.json"), "utf8"));
  assert.equal(files.length, 4);
  for (const pin of files) {
    const url = pin.url + "?v=" + pin.sha256;
    const response = await get(url, br);
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-encoding"], "br");
    assert.equal(response.body.length, pin.brBytes);
    assert.equal(digest(response.body), pin.brSha256);
    const decoded = brotliDecompressSync(response.body, { maxOutputLength: pin.bytes });
    assert.equal(decoded.length, pin.bytes);
    const hash = digest(decoded);
    assert.equal(hash, pin.sha256);
    const range = await get(url, { ...br, Range: "bytes=0-3" });
    assert.equal(range.status, 206);
    assert.equal(range.body.toString(), "glTF");
    t.diagnostic(`${pin.url} ${response.body.length} -> ${decoded.length} ${hash}`);
  }
});
