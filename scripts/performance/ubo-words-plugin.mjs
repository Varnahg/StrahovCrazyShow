import { createHash } from "node:crypto";

const pin="f9f67940c80ff6a50292f4ce4819c7a28730f728a991183fa3527c4a07c240f3";
const target="/@babylonjs/core/Materials/uniformBuffer.js";

// Už existující Uint32 pohledy zachovávají bitový význam integerů, NaN
// i znaménka nuly. OR rozdílných bitů se nikdy nemůže vzájemně vyrušit.
// Při kratším druhém poli ponecháme původní porovnání s undefined.
export function wordSource(source) {
  if(createHash("sha256").update(source).digest("hex")!==pin)
    throw Error("Neznámá implementace Babylon UniformBuffer 9.40.0");
  const method=source.indexOf("    _buffersEqual(buf1, buf2) {");
  const loop="        for (let i = 0; i < words1.length; ++i) {";
  const offset=source.indexOf(loop,method);
  if(method<0 || offset<method || offset>source.indexOf("    static _GetWordView",method))
    throw Error("Chybí porovnání slov uniformního bufferu");
  const batch=`        let i = 0;
        const count = words1.length;
        if (words2.length >= count) {
            for (; i + 7 < count; i += 8) {
                const scsWordDiff = (words1[i] ^ words2[i]) |
                    (words1[i + 1] ^ words2[i + 1]) | (words1[i + 2] ^ words2[i + 2]) |
                    (words1[i + 3] ^ words2[i + 3]) | (words1[i + 4] ^ words2[i + 4]) |
                    (words1[i + 5] ^ words2[i + 5]) | (words1[i + 6] ^ words2[i + 6]) |
                    (words1[i + 7] ^ words2[i + 7]);
                if (scsWordDiff !== 0) return false;
            }
        }
        for (; i < count; ++i) {`;
  return source.slice(0,offset)+batch+source.slice(offset+loop.length);
}
export function uboWordsPlugin(){
  let found=false;
  return {
    name:"strahov-ubo-words",apply:"build",enforce:"pre",
    buildStart(){found=false;},
    transform(source,id){
      if(!id.replaceAll("\\","/").endsWith(target))return;
      const code=wordSource(source);
      found=true;
      return code;
    },
    buildEnd(error){
      if(!error && !found)throw Error("Chybí modul UniformBuffer");
    },
  };
}
