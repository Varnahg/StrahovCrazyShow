import { createHash } from "node:crypto";

const target="/@babylonjs/core/Engines/WebGPU/webgpuCacheRenderPipelineTree.js";
const pin="0c7c6312b193ee2fbb4b8089f95e312ac2d2c3f07430d4ab68df8e76c3f526e5";

// Každý uzel patří jedinému prefixu stavů. Dítě nikdy nemění identitu,
// ani když se pipeline do něj doplní později. Tabulka je stále úplná.
// NaN nelze vybrat pomocí ===, ani kdyby přímo vstoupil do stavů.
export function treeSource(source) {
  if(createHash("sha256").update(source).digest("hex")!==pin)
    throw Error("Neznámý strom WebGPU pipeline, očekáván Babylon 9.40.0");
  const start=source.indexOf("            let nn = node.values[this._states[i]];");
  const end=source.indexOf("            node = nn;",start);
  if(start<0 || end<=start)throw Error("Chybí vyhledávání ve stromu pipeline");
  const prefix=source.slice(0,start).replace("this.values = {};",`this.values = {};
        this._scsFirstKey = NaN;
        this._scsFirstChild = null;`);
  return prefix+`            const key = this._states[i];
            let nn;
            if (key === node._scsFirstKey) {
                nn = node._scsFirstChild;
            } else {
                nn = node.values[key];
                if (!nn) {
                    nn = new NodeState();
                    node.values[key] = nn;
                    if (!node._scsFirstChild && typeof key === "number" && key === key) {
                        node._scsFirstKey = key;
                        node._scsFirstChild = nn;
                    }
                }
            }
`+source.slice(end);
}

export function pipelineTreePlugin() {
  let found=false;
  return {
    name:"strahov-pipeline-tree",apply:"build",enforce:"pre",
    buildStart(){found=false;},
    transform(source,id) {
      if(!id.replaceAll("\\","/").endsWith(target))return;
      const code=treeSource(source);
      found=true;
      return code;
    },
    buildEnd(error) {
      if(!error && !found)throw Error("Chybí modul stromu WebGPU pipeline");
    },
  };
}
