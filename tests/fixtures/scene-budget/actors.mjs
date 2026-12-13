import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { AvatarAnimator } from "../../../client/animation.ts";
import { loadCar } from "../../../client/assets.ts";
import { AvatarLodController, enableAvatarTriangleBudget } from "../../../client/avatar-lod.ts";
import { AVATAR_PRESETS, applyAvatarPreset } from "../../../client/avatar-presets.ts";
import { AvatarPrimitivePool, createAvatarRig } from "../../../client/avatar-renderer.ts";
import { CAR_PACK_MANIFEST } from "../../../client/car-pack.ts";
import { ContactShadows } from "../../../client/contact-shadows.ts";
import { LocalAvatarPresentation } from "../../../client/local-avatar-presentation.ts";
import { TransitRenderer } from "../../../client/transit-renderer.ts";
import { VehicleLighting } from "../../../client/vehicle-lighting.ts";
import { groundHeight, PARKING_SLOTS } from "../../../shared/terrain.ts";
import { groundRotation } from "../../../shared/terrain-entities.ts";
import { DEFAULT_AVATAR } from "../../../shared/types.ts";

// Both directions have a scheduled stop at Koleje Strahov. This is inside
// the bundled PID calendar (10–23 October 2026), not a live bus position.
export const transitView = {
  name: "koleje-transit",
  utc: Date.parse("2026-10-19T15:09:13Z"),
  eye: [-132, 6.6, 74],
  player: [-132, groundHeight(-132, 67) + 0.8, 67],
  forward: new Vector3(0.18, -0.12, -1).normalize().asArray(),
  size: [1652, 798],
  driving: false,
};

const avatarLimit = 30_000;
const rows = [4, 9, 16, 30, 54, 102];
const columns = [-5.4, -4.1, -2.8, -1.5, 1.5, 2.8, 4.1, 5.4];
const localId = "local";

/** Recreate the production mesh producers for a still. The host owns the
 * camera, loading render loop, whole-scene budget and disposal stack. */
export async function createBudgetActors(scene, camera, own) {
  enableAvatarTriangleBudget(scene, avatarLimit);
  const contacts = new ContactShadows(scene);
  own(contacts);
  const transit = new TransitRenderer(scene, groundHeight, true);
  own(transit);
  const car = await loadCar(scene, { parkingLod: "budget", playerLod: "far" });
  own(car);
  await transit.ready;
  if (transit.error) throw new Error("Transit assets unavailable: " + transit.error);
  if (car.parkingRoots.size !== PARKING_SLOTS.length) throw new Error("Incomplete parking population");
  const beam = new VehicleLighting(scene, "vehicle", true);
  own(beam);

  const pool = new AvatarPrimitivePool(scene);
  const avatars = [];
  const byRoot = new Map();
  own({
    dispose() {
      for (const avatar of avatars) avatar.root.dispose(false, false);
      pool.dispose();
      byRoot.clear();
      avatars.length = 0;
    },
  });
  const local = new LocalAvatarPresentation();
  for (let index = 0; index < rows.length * columns.length; index++) {
    const id = index === 0 ? localId : "fixture-" + index;
    const config = applyAvatarPreset(index % AVATAR_PRESETS.length, DEFAULT_AVATAR);
    const rig = createAvatarRig(scene, config, pool, "avatar " + id);
    const avatar = {
      ...rig,
      target: { id, avatar: config, vehicle: false },
      lod: new AvatarLodController(scene, pool, rig, config),
      animation: new AvatarAnimator(rig),
    };
    avatars.push(avatar);
    byRoot.set(rig.root, avatar);
  }

  function update(view, utc, quality, night) {
    const player = Vector3.FromArray(view.player);
    const yaw = Math.atan2(view.forward[0], view.forward[2]);
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const driving = Boolean(view.driving);
    const dt = 1 / 30;
    car.setQuality(quality);
    car.car.setEnabled(driving);
    car.parked.setEnabled(!driving);
    if (driving) {
      car.car.position.set(player.x, groundHeight(player.x, player.z) + CAR_PACK_MANIFEST.groundOriginOffset, player.z);
      const rotation = groundRotation(player.x, player.z, yaw);
      car.car.rotationQuaternion.copyFromFloats(rotation.x, rotation.y, rotation.z, rotation.w);
    }
    const activeCar = driving ? car.car : car.parked;
    const { x, y, z } = activeCar.position;
    contacts.set("car", { x, y: y + 0.035, z }, 2.3, 3.8, driving ? yaw : 0);

    // Publish the requested passenger population before allocating the still.
    // Passenger removals invalidate the budget until another avatar update.
    transit.update({ now: utc, player, quality, dt });
    // The local model follows the recorded player pose. The additional actors
    // are a fixed camera-relative stress layout, independent of any room.
    for (const [index, avatar] of avatars.entries()) {
      const self = index === 0;
      const distanceFromPlayer = rows[Math.floor(index / columns.length)];
      const offset = columns[index % columns.length];
      const px = player.x + sin * distanceFromPlayer + cos * offset;
      const pz = player.z + cos * distanceFromPlayer - sin * offset;
      const position = self ? new Vector3(player.x, player.y - 0.8, player.z)
        : new Vector3(px, groundHeight(px, pz), pz);
      const facing = self ? yaw : yaw + Math.PI;
      avatar.target.vehicle = self && driving;
      const presentation = self ? local.update({
        camera: camera.position, feet: position, bodyHeight: avatar.bodyHeight,
        bodyWidthScale: avatar.measurements.legSpacing / 0.105, nearPlane: camera.minZ,
        firstPerson: false, vehicle: driving,
      }) : undefined;
      const distance = Vector3.Distance(camera.position, position);
      const lod = avatar.lod.update({
        position, distance, yaw: facing, quality, visible: presentation?.visible ?? true, forceNear: self,
      });
      if (lod.resetAnimation || presentation?.resetAnimation) avatar.animation.reset();
      const elapsed = avatar.lod.animationDelta(dt);
      if (elapsed > 0) avatar.animation.update({
        position, yaw: facing, grounded: true, vehicle: avatar.target.vehicle,
        groundHeight: self ? groundHeight : undefined,
      }, elapsed);
      contacts.set(avatar.target.id, position, 0.95, 0.65, facing, lod.visible && distance < 45);
    }
    car.updateLighting(night);
    beam.update(car.car, night, driving, quality);
  }

  function stats() {
    const activePlayers = new Set(), activePassengers = new Set(), parking = new Set();
    const passengerIds = new Set(transit.lastFrame?.passengers.map(p => p.id));
    const playerLods = { near: 0, medium: 0, far: 0, budget: 0 };
    let avatarTriangles = 0, vehicleTriangles = 0, contactTriangles = 0;
    let playerCarLod = null;
    // Inspect actually attached camera geometry before frustum tests. Inactive
    // avatar descendants can still exist in the rig after scene.removeMesh().
    for (const mesh of scene.meshes) {
      if (!mesh.isVisible || !mesh.isEnabled() || mesh.visibility <= 0 || !(mesh.layerMask & camera.layerMask)) continue;
      let root = mesh;
      while (root.parent) root = root.parent;
      const triangles = mesh.getTotalIndices() / 3;
      const player = byRoot.get(root);
      if (player) {
        activePlayers.add(player);
        avatarTriangles += triangles;
      } else if (passengerIds.has(root.name)) {
        activePassengers.add(root);
        avatarTriangles += triangles;
      } else if (mesh.metadata?.assetId === CAR_PACK_MANIFEST.assetId || mesh.metadata?.assetId === "strahov-city-bus") {
        vehicleTriangles += triangles;
        if (root.metadata?.representation === "parking-bay") parking.add(root);
        if (root === car.car || root === car.parked) playerCarLod = mesh.sourceMesh.metadata.lod;
      } else if (mesh.sourceMesh?.name === "contact source") contactTriangles += triangles;
    }
    for (const actor of activePlayers) playerLods[actor.lod.level]++;
    return {
      players: avatars.length, activePlayers: activePlayers.size,
      presets: new Set(avatars.map(avatar => avatar.target.avatar.preset)).size,
      playerLods, avatarTriangles, avatarLimit, activePassengers: activePassengers.size,
      parking: parking.size, driving: car.car.isEnabled(), parked: car.parked.isEnabled(),
      playerCarLod, vehicleTriangles, contactTriangles,
      beam: beam.light.isEnabled(), beamShadows: beam.light.isEnabled() && beam.light.shadowEnabled,
      ...transit.counts,
    };
  }

  return { avatars, update, stats };
}
