/** Run against the coordinator's isolated production room. No server, browser,
 * test teleport or simulated driving input is started by this script. */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, type Room } from "@colyseus/sdk";
import { PROTOCOL_VERSION } from "../shared/netcode";
import { DEFAULT_PROFILE } from "../shared/types";
import { RoadTraffic, TRAFFIC_COUNT, validTrafficPacket } from "../shared/traffic/controller";
import { transitObstacles } from "../shared/transit";

const endpoint = process.env.STRAHOV_TEST_URL;
assert.equal(endpoint, "http://127.0.0.1:2568");
const clients: Room[] = [];
const errors: string[] = [];
const presence = async () => (await fetch(endpoint + "/api/presence")).json();

async function join(nickname: string) {
  const request = await fetch(endpoint + "/api/session", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "multiplayer", profile: { ...DEFAULT_PROFILE, nickname } }),
  });
  assert.equal(request.status, 200);
  const { worldId, token } = await request.json() as { worldId: string; token: string };
  const room = await new Client(endpoint!).joinById(worldId, { token, protocol: PROTOCOL_VERSION });
  clients.push(room);
  const packets = new Map<number, number[]>();
  const traffic = new RoadTraffic();
  traffic.setRemote(true);
  room.onMessage("*", () => {});
  room.onError(code => errors.push("Room error " + code));
  room.onMessage("traffic", (wire: unknown) => {
    if (!validTrafficPacket(wire) || !traffic.receive(wire)) {
      errors.push("Invalid or reordered traffic packet");
      return;
    }
    packets.set(wire[0], wire);
  });
  return { room, traffic, packets };
}

try {
  assert.deepEqual(await presence(), { online: 0 });
  const a = await join("Road North"), b = await join("Road South");
  assert.equal(a.room.roomId, b.room.roomId);
  assert.notEqual(a.room.sessionId, b.room.sessionId);
  const common = () => [...b.packets.keys()].filter(time => a.packets.has(time));
  for (let i = 0; i < 160 && !errors.length && common().length < 12; i++) await sleep(25);
  assert.deepEqual(errors, []);
  const stamps = common();
  assert.ok(stamps.length >= 12, "Both peers must receive an uninterrupted traffic stream");
  assert.deepEqual(await presence(), { online: 2 });
  const guest = new RoadTraffic();
  let moving = 0;
  let previous: number | undefined;
  for (const t of stamps) {
    const packet = a.packets.get(t)!;
    assert.deepEqual(packet, b.packets.get(t));
    assert.equal(packet.length, 1 + 2 * TRAFFIC_COUNT);
    assert.ok(packet.every(Number.isSafeInteger));
    assert.equal(guest.receive(packet), false);
    const cars = a.traffic.sample(t);
    assert.equal(cars.length, TRAFFIC_COUNT);
    assert.deepEqual(cars, b.traffic.sample(t));
    assert.deepEqual(transitObstacles({ buses: [], traffic: a.traffic.sample(t + 50) }),
      transitObstacles({ buses: [], traffic: b.traffic.sample(t + 50) }));
    if (previous !== undefined) {
      assert.equal(t - previous, 100, "Missing decision or wrong cadence");
      const before = a.traffic.sample(previous);
      for (const [i, car] of cars.entries()) {
        const old = before[i];
        assert.equal(old.id, car.id);
        const travel = Math.hypot(car.position.x - old.position.x, car.position.z - old.position.z);
        assert.ok(Math.abs(travel - old.speed * 0.1) < 0.04, "Road displacement must match velocity");
        if (travel > 0.15) moving++;
      }
    }
    previous = t;
  }
  assert.ok(moving >= stamps.length - 1, "The same stationary payload cannot pass");
  assert.deepEqual(guest.sample(stamps.at(-1)!), []);
  assert.deepEqual(errors, []);
  console.log({ clients: 2, commonPackets: stamps.length, cars: TRAFFIC_COUNT, moving, cadenceMs: 100 });
} finally {
  await Promise.all(clients.map(room => room.leave()));
}
assert.deepEqual(await presence(), { online: 0 });
