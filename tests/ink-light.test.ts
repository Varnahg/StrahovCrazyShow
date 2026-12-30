import test from "node:test";
import assert from "node:assert/strict";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";

const { survey } = await import(new URL("../scripts/ink-light.mjs", import.meta.url).href);
const report = survey();

test("the added walking light keeps all original lamp geometry, optics and UVs", () => {
  const { mesh } = report;
  assert.equal(report.copies, DORM_COPIES_ENABLED);
  assert.deepEqual([report.sources, report.municipal], [313, 275]);
  // Recorded using the 8be315f3 factory, before street partitioning.
  assert.equal(mesh.directDigest, DORM_COPIES_ENABLED
    ? "5a308faf54a96477d3a2179e325f645bcbfcb6e02dacb8d95fac232a0d6a865b"
    : "a6b4fbb803c14ccf36ab239acfce65aa82600044ed49305a27b1bd67d04c1619");
  assert.equal(mesh.atlas, "90772d85621f0ed9dd9b61e103fb8fe5b93cf93ea06d7cc4776dfbff3d992481");
  assert(mesh.peak < .12 && mesh.peak > .05);
  assert(mesh.directVertices + mesh.addedVertices < 65536);
});

test("reflected light follows the terrain without entering OSM or CAD footprints", () => {
  const { surface, footprintOverlap, maxError, reflected } = report.mesh;
  assert(surface > 0 && reflected > 0);
  assert(footprintOverlap < 1e-5, "positive overlap " + footprintOverlap);
  assert(maxError < .00005, "incorrect height " + maxError);
});

test("blind spots decrease on mapped footways and on the two stop approaches per dorm", () => {
  const { all, dorms, B3, B6, B9, passenger } = report.summary;
  assert.equal(report.threshold, .025);
  assert(all.samples > 15000 && dorms.samples > 3600 && passenger.samples > 4000);
  assert(dorms.after < .5 * dorms.before && dorms.indirectOnly > 1000);
  assert(passenger.after < passenger.before);
  for (const section of [all, dorms, B3, B6, B9, passenger]) {
    assert.equal(section.worsened, 0);
    assert(section.after < section.before);
    assert(section.worstAfterMetres < section.worstBeforeMetres);
    assert(section.below05After < section.below05Before);
  }
  for (const region of [B3, B6, B9]) assert(region.after < .1 * region.samples);
});
