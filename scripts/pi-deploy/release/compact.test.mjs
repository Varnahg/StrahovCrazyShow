import assert from "node:assert/strict";
import {readFile,readdir,mkdtemp,writeFile,mkdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {checkTreeCatalog,productionPaths} from "./compact.mjs";

test("the Pi image skips only the audited alternate tree payload",async()=>{
  const base="models/vegetation/seasonal-geometry-20261111";
  const pinned=new Set(["catalog-4314257259-lod0.glb","catalog-ipr-crown-019-lod0.glb"].map(s=>base+"/"+s));
  const inputs=(await readdir("public/"+base,{withFileTypes:true})).filter(f=>f.isFile()).map(f=>base+"/"+f.name);
  const active=base+"/quarter-20261113/catalog-packed-395811c40a8da5f2.json";
  const selection=productionPaths([...inputs,active,"cad-budget/v1/b06.glb"],pinned);
  assert.deepEqual(selection.sort(),[...pinned,active,"cad-budget/v1/b06.glb"].sort());
  assert.throws(()=>productionPaths([...inputs,base+"/new.glb"],pinned),/audit/);
  const file=await readFile(new URL("./Dockerfile.pi",import.meta.url),"utf8");
  assert.equal(file.match(/@sha256:[0-9a-f]{64} AS pi-/g)?.length,2);
  assert.equal(file.match(/^USER node$/gm)?.length,2);
});

test("the active catalog must resolve through nested manifests, with bytes and hashes",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"park-pi-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,"models"));
  const catalog=join(dir,"models/catalog.json");
  const pin={url:"/models/catalog.json"};
  await writeFile(catalog,JSON.stringify([{url:"/models/a.glb",bytes:3}]));
  await assert.rejects(checkTreeCatalog(dir,pin),/ENOENT/);
  await writeFile(join(dir,"models/a.glb"),"abc");
  assert.equal(await checkTreeCatalog(dir,pin),2);
  await assert.rejects(checkTreeCatalog(dir,[pin,{url:"/models/a.glb",bytes:4}]));
  await assert.rejects(checkTreeCatalog(dir,[pin,{...pin,nested:{url:"/models/b.glb"}}]),/ENOENT/);
  await assert.rejects(checkTreeCatalog(dir,[pin,{...pin,sha256:"0".repeat(64)}]));
  await assert.rejects(checkTreeCatalog(dir,{...pin,sha256:"0".repeat(64)}));
  await assert.rejects(checkTreeCatalog(dir,{url:"/models/../a.glb"}));
});
