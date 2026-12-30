import { Material } from "@babylonjs/core/Materials/material";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import { groundHeight } from "../../shared/terrain";
import { treeTrunkCollision } from "../../shared/vegetation";
import { TREES } from "../../shared/world";
import type { SignalMap } from "../../shared/signal/maps";
import { add, paint, Parts, random, rectUV, tau, tint, type P } from "./materials";

/** Source trees only. Fit small static branch and leaf batches to the IPR
 * crown outline without starting the main scene's seasonal streaming loop. */
export function campusTrees(scene: Scene, map: SignalMap) {
  const bark = paint(scene,"campus bark",.045);
  const leaves = paint(scene,"campus foliage",.055);
  leaves.specularColor.setAll(.024);
  // Explicit alpha testing happens after material alpha is assembled in
  // StandardMaterial. Include the authored mask or every card is opaque.
  leaves.transparencyMode = Material.MATERIAL_ALPHATEST;
  leaves.useAlphaFromDiffuseTexture = true;
  leaves.alphaCutOff = .46;
  leaves.twoSidedLighting = true;
  if (typeof document !== "undefined") {
    bark.diffuseTexture = new Texture("/models/vegetation/bark-authored.png",scene);
    const cutout = new Texture("/models/vegetation/leaves-authored.png",scene);
    cutout.hasAlpha = true;
    leaves.diffuseTexture = cutout;
  }
  for (const tree of TREES) {
    const {x,z,osmId,reconstruction:shape} = tree;
    if (Math.max(Math.abs(x-map.origin.x),Math.abs(z-map.origin.z)) > map.halfSize + 26) continue;
    const wood = new Parts().at(x,z), crown = new Parts().at(x,z);
    const base = groundHeight(x,z), trunk = treeTrunkCollision(tree);
    const h = shape?.height ?? tree.size;
    const r = (shape?.crownDiameter ?? tree.crownDiameter ?? h*.66)/2;
    const pine = shape?.appearance === "conifer", bare = shape?.appearance === "bare";
    const rnd = random(shape?.seed ?? Math.round(tree.yaw*1e6));
    const color = 0xc3aea0;
    const top = base + h;
    const fork = base + Math.min(h*.6,trunk.height);
    wood.tube([0,base-.17,0],[0,fork,0],trunk.radius,color,trunk.radius,9,false);
    wood.tube([0,fork,0],[0,top-.12,0],trunk.radius,color,.025,8,false);
    // The azimuth is measured from east toward south. Offsets and trunk
    // positions are already in world metres and require no map translation.
    const [ox,oz] = shape?.crownOffset ?? [0,0];
    const count = pine ? 52 : 32;
    for (let i=0; i<count; i++) {
      const t = (i+.5)/count;
      const angle = (shape?.crownAzimuth ?? tree.yaw) + i*2.399963;
      const a = Math.cos(angle), b = Math.sin(angle);
      const outline = shape?.radialOutline;
      const sector = Math.floor((angle/tau % 1) * (outline?.length ?? 0));
      const reach = r * (outline?.[sector] ?? 1) *
        (pine ? 1-t*.94 : (.5+.5*Math.sin(t*Math.PI))) * (.73+.27*rnd());
      const start: P = [0, base+h*(pine ? .19+.77*t : .28+.52*t), 0];
      const tip: P = [ox*t + a*reach, base + h*(pine ? .17+.8*t : .4+.53*t), oz*t + b*reach];
      const mid = add(start,add(tip,start,-1),.47);
      mid[1] -= .16*rnd();
      const radius = trunk.radius*(pine ? .16 : .34)*(1-t*.64);
      wood.tube(start,mid,radius,color,radius*.61,5,false);
      wood.tube(mid,tip,radius*.61,color,.016,4,false);
      for (let j=0; j<5; j++) {
        const side = j%2 === 0 ? 1 : -1;
        const anchor = add(mid,add(tip,mid,-1),j/5);
        const span = (.3+.7*rnd())*Math.min(1.2,r*.37)*(pine ? 1-t*.8 : 1);
        const twig = add(anchor,[-side*b,pine ? -.19 : .62,side*a],span);
        wood.tube(anchor,twig,radius*.4,color,.009,3,false);
        if (bare) continue;
        const size = Math.min(1.35,r*.33) * (.58+.42*rnd()) * (pine ? 1-t*.68 : 1);
        const shade = tint(pine ? 0x7bada0 : 0xb1c99a, .72+.27*rnd());
        for (let k=0; k<3; k++) {
          const theta = angle + k*tau/3 + rnd()*.33;
          const u: P = [Math.cos(theta)*size,0,Math.sin(theta)*size];
          const v: P = [-u[2]*.55,Math.min(top-twig[1],size*(.32+.52*rnd())),u[0]*.55];
          const low = add(twig,v,-1), high = add(twig,v);
          crown.face([add(low,u,-1),add(low,u),add(high,u),add(high,u,-1)],
            tint(shade,.7),undefined,shade,rectUV);
        }
      }
    }
    const meta = {sourceId:osmId,provenance:tree.provenance,sourcePack:"signal-tree"};
    wood.mesh(scene,"trunk "+osmId,bark).metadata = {...meta,trunkRadius:trunk.radius};
    if (crown.count) crown.mesh(scene,"leaves "+osmId,leaves).metadata = {...meta,shadowCaster:false};
  }
}
