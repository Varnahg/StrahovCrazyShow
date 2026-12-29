import { createHash } from "node:crypto";

const accepted = new Set([
  "311c043ed39ad615066cdb4e2e1098c48181615cb2c627dc2b936fa778ed7767", // 9.40.0 measurement
  "0e1af67ee6b3a5e3a59304c490f89713837c65bd094e446af3b8307be1de630f", // live bounds check
]);

function once(source, before, after) {
  if (!before || source.split(before).length !== 2) throw Error("Unexpected NearView source: " + before);
  return source.replace(before, () => after);
}

// Po změně středu procházejí původním výběrem všechny objekty. Zachováme
// snímek vstupu, protože callback matice může mezitím změnit živý seznam.
// Ze stejné smyčky odvodíme metodu pro obnovu, aby běžné snímky neměly
// žádné další podmínky na položku. Matice i meze stále spravuje Babylon.
export function farBandSource(source) {
  if (!accepted.has(createHash("sha256").update(source).digest("hex")))
    throw Error("Unexpected NearView implementation");
  const marker = "  select(input: Candidates) {";
  const method = source.slice(source.indexOf(marker), source.indexOf("  release()"));
  const reset = `      far.length=0;
      this.x=eye.x;
      this.z=eye.z;
      this.reach=this.camera.maxZ;`;
  const ordinary = once(method, reset, "      return this.refreshBand(input);");
  const scan = method.slice(method.indexOf("    if (Math.abs("), method.indexOf("    for(let i=0;i<remaining;i++)"));
  let refresh = once(method, marker, "  private refreshBand(input: Candidates) {");
  refresh = once(refresh, scan, `    if(this.reach!==this.camera.maxZ) far.length=0;
    this.x=eye.x;
    this.z=eye.z;
    this.reach=this.camera.maxZ;
    const border=this.reach+4, remaining=input.length;
    const rest=input.data.slice(0,remaining);
    if(far.length>remaining)far.length=remaining;
    let count=0;
`);
  refresh = once(refresh, "const m=rest[i], tag=m.metadata;", `const m=rest[i], tag=m.metadata, previous=far[i];
      if(previous)far[i]=undefined;`);
  refresh = once(refresh, `while(slot<input.length && input.data[slot]!==m)slot++;
                if(slot<input.length)far[slot++]={mesh:m,root:m.parent,revision:m._childUpdateId};`,
    `if(i>=input.length || input.data[i]!==m) continue;
                if(previous && previous.mesh===m && previous.root===m.parent && previous.revision===m._childUpdateId)
                  far[i]=previous;
                else far[i]={mesh:m,root:m.parent,revision:m._childUpdateId};`);
  return once(source, method, once(refresh, "    rest.length=0;\n", "") + ordinary);
}

export function farBandPlugin() {
  let transformed = false;
  return {
    name: "strahov-far-band",
    apply: "build",
    enforce: "pre",
    buildStart() { transformed = false; },
    transform(source, id) {
      if (!id.replaceAll("\\", "/").endsWith("/client/frame-priority.ts")) return;
      const code = farBandSource(source);
      transformed = true;
      return code;
    },
    buildEnd(error) {
      if (!error && !transformed) throw Error("Missing NearView source");
    },
  };
}
