import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { signalMessage,isSignalThreat } from "../shared/signal/messages";
import { createSignalPage,handwriting } from "../client/signal/handwriting";

test("24 original Czech texts fit their paper, retain every mark and reserve red for three threats",()=>{
  const texts=new Set<string>();
  const colors=new Set<string>();
  for(let map=0;map<3;map++){
    let threats=0;
    for(let id=0;id<8;id++){
      const text=signalMessage(map,id),sheet=handwriting({id,text});
      texts.add(text);
      assert.equal(text,text.normalize("NFC"));
      assert.match(text,/[áéíěščřžýúůďťň]/i);
      assert.doesNotMatch(text,/antén|frekvenc|stroj|sběrač/i);
      assert.equal(sheet.rows.map(r=>r.text).join(" "),text);
      assert.equal(sheet.threat,isSignalThreat(text));
      assert.equal(sheet.threat,sheet.pen.ink==="#741b1e");
      if(sheet.threat)threats++;
      else colors.add(sheet.pen.ink);
      assert.ok(sheet.rows.length>=3&&sheet.rows.length<=6);
      const bottoms=new Float64Array(512);
      for(const row of sheet.rows){
        const line=new Float64Array(512);
        for(const pt of row.paths.flat()){
          const {x,y,radius}=pt;
          assert.ok(radius>.25&&radius<4);
          assert.ok(x-radius>32&&x+radius<486&&y-radius>95&&y+radius<649,
            "body outside writing area on "+map+"/"+id);
          const gap=y-radius-bottoms[Math.floor(x)];
          assert.ok(gap>=5,"touching descender on "+map+"/"+id+" at "+x);
          for(let k=Math.floor(x-radius)-2;k<=Math.ceil(x+radius)+2;k++)
            line[k]=Math.max(line[k],y+radius);
        }
        bottoms.set(line);
      }
    }
    assert.equal(threats,1);
  }
  assert.equal(texts.size,24);
  assert.ok(colors.size>=3);
  for(const [a,b] of [[-1,2],[0,-1],[0,8],[3,0],[.5,0],[1,NaN]])assert.throws(()=>signalMessage(a,b),RangeError);
});

test("hand-drawn joins, accents, pressure and tremor are stable without relying on fonts",()=>{
  const note={id:0,text:"anna anna"};
  const a=handwriting(note),b=handwriting(note);
  assert.deepEqual(a,b);
  const runs=a.rows.flatMap(row=>row.paths);
  assert.equal(runs.length,2,"each word is written in one movement");
  const widths=runs.flatMap(path=>path.map(p=>p.radius));
  assert.ok(Math.max(...widths)>2*Math.min(...widths));
  assert.notDeepEqual(runs[0].map(p=>p.y),runs[1].map(p=>p.y));
  for(const ch of "áčďéěíňóřšťúůýž"){
    const paths=handwriting({id:0,text:ch}).rows[0].paths;
    assert.ok(paths.length>=2,ch+" needs a pen lift");
    const accent=paths.at(-1)!;
    assert.ok(Math.min(...accent.map(pt=>pt.y))<Math.min(...paths[0].map(pt=>pt.y)),ch);
  }
  const src=readFileSync(new URL("../client/signal/handwriting.ts",import.meta.url),"utf8");
  assert.doesNotMatch(src,/\.(?:fillText|measureText|strokeText)\(|\.font\s*=/);
});

test("the scene owns each sheet and preserves the previous reflective response",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>engine.dispose());
  const material=createSignalPage(scene,{id:5,text:signalMessage(2,5)});
  assert.equal(material.emissiveColor.r,.72);
  assert.equal(material.disableLighting,false);
  assert.equal(material.alpha,1);
  assert.ok(scene.materials.includes(material));
  scene.dispose();
  assert.equal(engine.scenes.length,0);
});
