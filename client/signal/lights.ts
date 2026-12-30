import { Scene } from "@babylonjs/core/scene";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Light } from "@babylonjs/core/Lights/light";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Parts, bitmap, noise, paint, random, tau, type P } from "./materials";

function sky(scene:Scene,map:number) {
  const mat=paint(scene,"storm front",1);
  const rnd=random(1034+map);
  const moonYaw=[-.36,.49,-.52][map], elevation=[.245,.32,.28][map];
  const glow=[1,.72,.95][map];
  const t=mat.diffuseTexture=bitmap(scene,1536,384,(u,v)=>{
    const angle=u*tau,pitch=1.69*v-.105;
    const distance=Math.hypot(Math.sin((angle-moonYaw)/2)*2,pitch-elevation);
    const clouds=noise(u,v,9,7)*.44+noise(u,v,23,19)*.27+noise(u,v,57,38)*.17+
      noise(u,v,121,96)*.08+noise(u,v,224,201)*.04;
    const rim=Math.max(0,1-pitch*2.7)**2;
    const light=Math.max(0,.63-clouds);
    const haze=glow*(.35+light*2.5);
    const corona=haze*(55*Math.exp(-distance*4.8)+94*Math.exp(-distance*13));
    const lunar=fullMoon(angle,pitch,moonYaw,elevation,clouds);
    const star=rnd()>.998&&pitch>.21&&light>.07?50:0;
    const deep=3+light*16;
    return [deep+rim*35+corona*.58+lunar*.84+star,deep*1.65+rim*58+corona*.82+lunar*.95+star,
      deep*2.4+rim*69+corona+lunar+star];
  });
  t.wrapU=Texture.WRAP_ADDRESSMODE;
  t.wrapV=Texture.CLAMP_ADDRESSMODE;
  const dome=new Parts();
  const vertex=(x:number,y:number):P=>{
    const a=tau*x,pitch=1.69*y-.105;
    return [205*Math.cos(pitch)*Math.sin(a),205*Math.sin(pitch),205*Math.cos(pitch)*Math.cos(a)];
  };
  for(let i=0;i<80;i++)for(let j=0;j<20;j++){
    const u=i/80,U=(i+1)/80,v=j/20,V=(j+1)/20;
    dome.face([vertex(u,v),vertex(U,v),vertex(U,V),vertex(u,V)],0xffffff,[0,1,0],0xffffff,
      [[u,v],[U,v],[U,V],[u,V]]);
  }
  const mesh=dome.mesh(scene,"sky",mat);
  mesh.unfreezeWorldMatrix();
  mesh.infiniteDistance=true;
  mesh.applyFog=false;
}

function fullMoon(yaw:number,pitch:number,angle:number,elevation:number,clouds:number) {
  const u=Math.sin((yaw-angle)*.5)*2/.049,v=(pitch-elevation)/.049,d=u*u+v*v;
  if(d>=1)return 0;
  const relief=.34*noise(u+1,v+1,4,6)+.66*noise(u+1,v+1,12,10);
  const shade=Math.max(.07,Math.sqrt(1-d)*.76-u*.31);
  return Math.min(1,(1-d)*8)*(119+shade*117-51*relief)*Math.max(.15,1.58-clouds*1.7);
}

/** One shadowed local beam. Geometry, rather than a screen-space overlay,
 * occludes the light. Only the apparition carries a moving point light. */
export function lighting(scene:Scene,map:number){
  scene.fogMode=Scene.FOGMODE_EXP2;
  scene.fogColor.set(.087,.148,.181);
  scene.fogDensity=[.016,.0145,.018][map];
  scene.clearColor.set(scene.fogColor.r,scene.fogColor.g,scene.fogColor.b,1);
  sky(scene,map);
  const fill=new HemisphericLight("signal:sky fill",Vector3.Up(),scene);
  fill.diffuse.set(.34,.52,.67);
  fill.groundColor.set(.1,.14,.18);
  fill.specular.setAll(0);
  fill.intensity=.46;
  const rim=new DirectionalLight("signal:moon",new Vector3(.43,-.65,-.77),scene);
  rim.diffuse.set(.58,.8,1);
  rim.specular.set(.55,.74,1);
  rim.intensity=.52;
  const lens=new PointLight("signal:collector lens",new Vector3(0,1.65,0),scene);
  lens.range=5;
  lens.falloffType=Light.FALLOFF_STANDARD;
  lens.diffuse.set(1,.32,.052);
  lens.specular.set(1,.3,.042);
  lens.intensity=.82;

  const beam=new SpotLight("signal:torch",Vector3.Zero(),new Vector3(0,0,1),1.01,28,scene);
  beam.range=74;
  beam.diffuse.set(1,.93,.8);
  beam.specular.set(.71,.64,.56);
  beam.intensity=2.25;
  beam.falloffType=Light.FALLOFF_STANDARD;
  beam.shadowMinZ=.12;
  beam.shadowMaxZ=74;
  const shadow=new ShadowGenerator(1024,beam);
  shadow.usePercentageCloserFiltering=true;
  shadow.filteringQuality=ShadowGenerator.QUALITY_LOW;
  shadow.bias=.0003;
  shadow.normalBias=.012;
  shadow.setDarkness(.025);
  return {
    lens,beam,
    selectCasters() {
      const map=shadow.getShadowMap();
      if(map)map.renderList=scene.meshes.filter(mesh=>mesh.receiveShadows&&mesh.metadata?.shadowCaster!==false);
    },
    aim(eye:Vector3,dir:Vector3,on:boolean) {
      beam.position.set(eye.x,eye.y-.115,eye.z);
      beam.direction.copyFrom(dir);
      // Keep the material layout invariant across a switch.
      beam.intensity=on?2.25:0;
      const map=shadow.getShadowMap();
      if(map&&map.refreshRate!==(on?1:0))map.refreshRate=on?1:0;
    },
  };
}
