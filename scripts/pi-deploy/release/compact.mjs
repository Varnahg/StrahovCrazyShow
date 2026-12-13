// Runs only inside the candidate game layer. Reuse unchanged bytes of the
// immutable public tree installed on the ARM64 host, even when Node changes.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {copyFile,lstat,mkdir,readdir,readFile} from "node:fs/promises";
import {dirname,join,posix} from "node:path";
import {pathToFileURL} from "node:url";

const alternate="models/vegetation/seasonal-geometry-20261111";
const auditedNames="cfb82a1ac1dac45e4926a02f1bd295cdfbb84f92ffad15116433be3dcad9c3b3";

async function digest(file) {
  const hash=createHash("sha256");
  for await (const chunk of createReadStream(file))hash.update(chunk);
  return hash.digest("hex");
}

export function productionPaths(paths,existing) {
  // The unselected VITE_GEOMETRY_TREE_OVERRIDE catalog is kept in Git/LFS
  // and normal Docker builds. Its quarter collection lives one level deeper.
  const excluded=paths.filter(name=>posix.dirname(name)===alternate && !existing.has(name)).sort();
  assert.equal(createHash("sha256").update(JSON.stringify(excluded)).digest("hex"),auditedNames,
    "Changed tree catalog, audit the Pi exclusions before publishing");
  const skip=new Set(excluded);
  return paths.filter(path=>!skip.has(path));
}

async function list(root,base="",result=[]) {
  for (const entry of await readdir(join(root,base),{withFileTypes:true})) {
    const path=posix.join(base,entry.name);
    if(entry.isDirectory())await list(root,path,result);
    else {assert(entry.isFile(),"Unexpected asset type: "+path);result.push(path);}
  }
  return result;
}

export async function checkTreeCatalog(root,pin) {
  const checked=new Map();
  async function visit(item) {
    if(!item || typeof item!=="object")return;
    if(typeof item.url==="string" && item.url.startsWith("/")) {
      assert(/^\/(models|textures)\//.test(item.url) && !item.url.includes("\\") &&
        !item.url.split("/").includes(".."),"Unexpected tree path");
      const file=join(root,item.url.slice(1));
      let actual=checked.get(item.url);
      if(!actual) {
        const stat=await lstat(file);
        assert(stat.isFile() && stat.size>0,item.url);
        actual={bytes:stat.size,sha256:await digest(file)};
        checked.set(item.url,actual);
        if(item.url.endsWith(".json"))await visit(JSON.parse(await readFile(file,"utf8")));
      }
      if(item.bytes!=null)assert.equal(actual.bytes,item.bytes,item.url);
      if(item.sha256)assert.equal(actual.sha256,item.sha256,item.url);
    }
    for(const child of Object.values(item))await visit(child);
  }
  await visit(pin);
  return checked.size;
}

export async function promotePublic(source,dest,pin) {
  const existing=new Set(await list(dest));
  const files=productionPaths(await list(source),existing);
  const desired=new Set(files);
  for(const name of existing) assert(name==="index.html" || desired.has(name),
    "Unexpected or retired public asset on the base image: "+name);
  let changes=0,bytes=0;
  for(const name of files) {
    const src=join(source,name), dst=join(dest,name);
    if(existing.has(name) && (await lstat(src)).size===(await lstat(dst)).size &&
        await digest(src)===await digest(dst))continue;
    await mkdir(dirname(dst),{recursive:true});
    await copyFile(src,dst);
    bytes+=(await lstat(dst)).size;
    changes++;
  }
  const verified=await checkTreeCatalog(dest,pin);
  assert(verified>=330,"Incomplete active catalog");
  return {files:files.length,changes,bytes,verified};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const pin=JSON.parse(await readFile("/compiled/shared/data/assets/tree-quarter-rollout-20261113.json","utf8"));
  assert.equal(process.cwd(),"/app");
  console.log("Pi public assets",await promotePublic("/input-public","/app/dist",pin));
}
