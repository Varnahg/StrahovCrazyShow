import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";

// A 4 × 2 atlas keeps opaque painted panels, lamps, wheels and trim in the
// same draw. The corner at (0,0) is neutral for unpatterned racing decals.
export enum Finish { Trim, Enamel, Glass, Lens, Rubber, Tread, Alloy, Leather }
const size=128, width=size*4, height=size*2;
const margin=8, span=size-2*margin;
const coord=(n:number)=>Math.min(1,Math.max(0,(n%size+.5-margin)/span));
export function addFinishUV(uv:number[],surface:Finish,u:number,v:number) {
  uv.push(((surface%4)*size+margin+span*u)/width,((surface>>2)*size+margin+span*v)/height);
}

// Authored in panel coordinates. The gutter extends the edge colour so that
// bilinear filtering and small mip levels don't introduce a contrasting seam.
export function finishPixels() {
  const diffuse=new Uint8Array(width*height*4), specular=new Uint8Array(diffuse.length);
  let seed=1931;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const tile=Math.floor(x/size)+4*Math.floor(y/size), k=4*(y*width+x);
    const u=coord(x), v=coord(y);
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const grain=seed/4294967296;
    let value=255, light=58, polish=195;
    switch(tile){
      case Finish.Enamel:
        // Lacquer specks are neutral. Livery tinting stays in the colour buffer.
        value=246+9*grain;
        light=grain>.959?157:84+grain*17;
        polish=242;
        break;
      case Finish.Glass: {
        // Dipped sun band, black frit and two broad diagonal highlights.
        const edge=Math.min(u,1-u,v,1-v);
        const band=u+.32*v+.047*Math.sin(v*Math.PI);
        value=edge<.023?62:edge<.045?121:194+25*v+
          (band>.28&&band<.414?33:band>.434&&band<.459?19:0);
        light=edge<.023?14:144+v*28;
        polish=255;
        break;
      }
      case Finish.Lens: {
        const flute=Math.cos(u*Math.PI*38);
        value=224+19*flute+12*Math.cos(v*Math.PI*10);
        light=152+55*flute;
        polish=247;
        break;
      }
      case Finish.Rubber:
        value=221+grain*32;
        light=12;
        polish=78;
        break;
      case Finish.Tread: {
        const shoulder=Math.abs(v-.5);
        const cut=(u*2+shoulder*1.86)%1;
        value=Math.abs(shoulder-.23)<.025||cut<.11?77:cut<.17?250:184+grain*27;
        light=value<100?3:18;
        polish=82;
        break;
      }
      case Finish.Alloy: {
        const brush=Math.sin(y*1.7)+Math.sin(y*.84);
        value=224+brush*9+grain*12;
        light=153+brush*28;
        polish=216;
        break;
      }
      case Finish.Leather: {
        // Fine grain and staggered perforations on the wheel and door padding.
        const dy=(v*16)%1-.5, dx=((u*16+.5*(Math.floor(v*16)%2))%1)-.5;
        value=dx*dx+dy*dy<.037?104:207+48*grain;
        light=17+grain*12;
        polish=82;
        break;
      }
    }
    diffuse[k]=diffuse[k+1]=diffuse[k+2]=value;
    diffuse[k+3]=255;
    specular[k]=specular[k+1]=specular[k+2]=light;
    specular[k+3]=polish;
  }
  return {diffuse,specular};
}

function makeAtlas(scene:Scene) {
  const {diffuse,specular}=finishPixels();
  const texture=(bytes:Uint8Array,name:string)=>{
    const t=RawTexture.CreateRGBATexture(bytes,width,height,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
    t.name="vehicle:"+name;
    return t;
  };
  return {diffuse:texture(diffuse,"surface"),specular:texture(specular,"gloss"),users:0};
}
const atlases=new WeakMap<Scene,ReturnType<typeof makeAtlas>>();

export function coat(material:StandardMaterial) {
  const scene=material.getScene();
  let atlas=atlases.get(scene);
  if(!atlas)atlases.set(scene,atlas=makeAtlas(scene));
  atlas.users++;
  material.diffuseTexture=atlas.diffuse;
  material.specularTexture=atlas.specular;
  material.useGlossinessFromSpecularMapAlpha=true;
  material.onDisposeObservable.addOnce(()=>{
    if(--atlas.users)return;
    atlas.diffuse.dispose();
    atlas.specular.dispose();
    atlases.delete(scene);
  });
}
