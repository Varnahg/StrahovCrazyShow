import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { selectionSource } from "../../../scripts/performance/scene-fast-plugin.mjs";

globalThis.selectionTrial=true;
globalThis.carArm=true;
globalThis.carHits=0;
registerHooks({
  load(url,context,next) {
    if (!url.endsWith("/@babylonjs/core/scene.pure.js")) return next(url,context);
    return {format:"module",shortCircuit:true,source:selectionSource(readFileSync(new URL(url),"utf8"),"unit",true)};
  }
});
