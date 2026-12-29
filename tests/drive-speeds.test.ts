import test from "node:test";
import assert from "node:assert/strict";
import { vehicleReadings } from "../scripts/drive-speeds";
import { VEHICLES } from "../shared/vehicle-models";

test("eight actual launches, plateau, roll-off, gauge changes and signed drift readings",async()=>{
  const {results}=await vehicleReadings();
  assert.equal(results.length,8);
  assert.equal(new Set(results.map(r=>r.speeds[0])).size,8);
  const controlled=results.map(r=>r.equalForceKmh);
  assert.ok(Math.max(...controlled)-Math.min(...controlled)<0.01);
  for(const [index,row] of results.entries()){
    const m=Object.values(VEHICLES)[index];
    assert.equal(row.name,m.name);
    assert.ok(Math.abs(row.frontForce/(row.frontForce+row.rearForce)-m.frontShare)<1e-5);
    assert.ok(row.peak<row.limit && row.peak>row.limit-4);
    assert.ok(row.speeds[2]>row.speeds[1] && row.speeds[1]>row.speeds[0]);
    assert.ok(row.times[1]!==null);
    assert.equal(row.times[3]===null,row.peak<100);
    assert.equal(row.changes.length,m===VEHICLES.roadster ? 0 : 4);
    for(const shift of row.changes){
      assert.ok(shift.beforeMps2>0 && shift.afterMps2>0);
      assert.ok(Math.abs(shift.afterMps2-shift.beforeMps2)<0.05);
    }
    assert.ok(row.drift.horizontal>row.drift.signed+1);
    assert.ok(row.reverse.signed<0 && row.reverse.digital>0);
  }
});
