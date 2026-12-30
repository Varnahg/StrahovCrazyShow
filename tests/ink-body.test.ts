import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Ray } from "@babylonjs/core/Culling/ray";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { coachwork, lampPatches, paintMaterial, shell, tyre, Panels } from "../client/vehicle-body";
import { Finish } from "../client/vehicle-finish";
import { VEHICLES } from "../shared/vehicle-models";

// Original near emitters and indexed budgets at c8139c1d. Round the lamp
// coordinates to micrometres to ignore final-bit differences in trig functions.
const reference = {
  yaris: [10908, "f34332de5304a189a581db5126891d5247f6670a95f0b9d23c12631466433ef3"],
  golf: [11408, "aa07113333ed877fde37df1b4e297fc5971686b39b79ecbc94b56dcbd29c3f3d"],
  felicia: [10500, "3f8b271fe4bc5b365c31e87c5b12b17d7e3cad560cf1e96d56f20a89dc976586"],
  scenic: [13446, "6fd9314812d248b4a471ea51241bf1ea83a6f3fec1efc9203c047a6eab65519c"],
  roadster: [12276, "ca84fbb4bbacf2ccb1144263bae8271ea4e49ad421e8620a5653002d33a929ab"],
} as const;

for (const id of ["yaris","golf","felicia","scenic","roadster"] as const) {
  test(id + " keeps the lamp patches, continuous side profile and its own fascia", t => {
    const engine = new NullEngine(), scene = new Scene(engine);
    t.after(() => { scene.dispose(); engine.dispose(); });
    const model = VEHICLES[id], k = coachwork(model);
    const material = paintMaterial(scene, "ink-test");
    const body = shell(model, false).mesh(scene, "hatch", material);
    body.computeWorldMatrix(true);
    const wheel = new Panels();
    tyre(wheel, model);
    const rim = wheel.mesh(scene, "tyre", material);
    const [budget, hash] = reference[id];
    assert((body.getTotalIndices() + 4 * rim.getTotalIndices()) / 3 <= budget);
    const lamps = JSON.stringify(lampPatches(model), (_key, value) =>
      typeof value === "number" ? Math.round(value * 1e6) : value);
    assert.equal(createHash("sha256").update(lamps).digest("hex"), hash);
    function finish(origin: Vector3, direction: Vector3, side = 0) {
      const hit = new Ray(origin, direction).intersectsMesh(body);
      const uv = hit.getTextureCoordinates();
      assert(uv && hit.pickedPoint, "Missing panel from " + origin);
      if (side) assert(hit.pickedPoint.x * side > model.width * .31, "Daylight gap from " + origin);
      return Math.floor(uv.x * 4) + 4 * Math.floor(uv.y * 2);
    }
    for (const sign of [-1,1]) {
      const side = (y:number,z:number) => finish(new Vector3(3*sign,y,z),new Vector3(-sign,0,0),sign);
      const post = k.post * model.length / 2;
      const shoulder = model.height * k.belt + k.post * k.slope;
      const mid = (shoulder + model.height - .071) / 2;
      for (let i=-16; i<=16; i++) {
        for (const h of [.21,.51,.73]) side(shoulder+h*(model.height-.10-shoulder),post+i*.015);
      }
      assert.equal(side(mid,post-.26), Finish.Glass, "rear pane");
      assert.equal(side(mid,post+.26), Finish.Glass, "front pane");
      assert.equal(side(mid,post), id==="felicia"?Finish.Enamel:id==="roadster"?Finish.Glass:Finish.Trim,
        "central post or uninterrupted canopy");
      const bumper = (x:number,v:number,dir=1) => {
        const top = model.height*k.belt+k.slope*(dir===1?k.screen:k.rear)-(dir===1?k.nose:k.tail);
        const y = model.clearance + v*(top-model.clearance);
        return finish(new Vector3(sign*x*model.width/2,y,4*dir),new Vector3(0,0,-dir));
      };
      if (id==="yaris") {
        assert.equal(bumper(.793,.296), Finish.Lens);
        assert.equal(bumper(.178,.782,-1), Finish.Trim, "dark rear bridge");
        assert.equal(side(1.015,-1.035), Finish.Enamel, "rising sill of the rear quarter");
        assert.equal(side(1.14,-1.035), Finish.Glass, "tinted quarter");
      } else if (id==="golf") {
        assert.equal(bumper(.201,.732), Finish.Alloy, "continuous bright grille bar");
        assert.equal(bumper(.732,.315), Finish.Lens);
        assert.equal(side(1.03,-1.39), Finish.Glass, "foot of the swept C-post");
        assert.equal(side(1.283,-1.39), Finish.Enamel, "wide crown of the C-post");
      } else if (id==="felicia") {
        assert.equal(bumper(.67,.215), Finish.Lens, "rectangular fog lamp");
        assert.equal(bumper(.39,.363), Finish.Rubber, "front bumper rail");
        assert.equal(side(1.094,-1.07), Finish.Trim, "fixed rear quarter");
        assert.equal(side(model.clearance+.225,.05), Finish.Rubber, "side rubbing rail");
      } else if (id==="scenic") {
        assert.equal(bumper(.759,.315), Finish.Lens, "recessed outboard fog lamp");
        assert.equal(bumper(.035,.798), Finish.Enamel, "body coloured divider");
        assert.equal(side(1.09,1.05), Finish.Glass, "front quarter window");
        assert.equal(side(model.clearance+.235,.04), Finish.Enamel, "raised rubbing strip");
      } else {
        assert.equal(bumper(.23,.89), Finish.Enamel, "smooth closed nose");
        assert.equal(bumper(.19,.178,-1), Finish.Trim, "rear diffuser");
        // The rim cut is in front of every new panel. Check both pairs on
        // the bumper and the four down-facing lift rings below the sill.
        for (const end of [-1,1]) {
          const endRay = new Ray(new Vector3(sign*.552,.435,4*end),new Vector3(0,0,-end));
          const face = endRay.intersectsMesh(body).pickedPoint;
          assert(face && Math.abs(end*face.z-(model.length/2-.006))<1e-5, "jet mouth blocked");
          const liftRay = new Ray(new Vector3(sign*(.655+.071),-1,end*.78),new Vector3(0,1,0));
          const lip = liftRay.intersectsMesh(body).pickedPoint;
          assert(lip && lip.y >= model.clearance-1e-6 && lip.y < model.clearance+.003, "lift port rim blocked");
        }
      }
    }
  });
}
