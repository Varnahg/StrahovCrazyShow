import { STREET_FEATURES, CROSSING_MARKINGS } from "../streets";
import manifest from "../data/assets/vehicles-manifest.json";

// All road geometry and connectivity come from the bundled OSM extract.
// Lane choices, controls and cruise speeds are game rules, not surveyed signs.
export const CAR_SIZE = {
  x: manifest.dimensions.width, y: manifest.dimensions.height, z: manifest.dimensions.length,
};
type Leg = [way: number, start: number, end: number];
const vanickova: Leg = [8111218, 20, 13];
const olympijska: Leg = [8111286, 22, 0];
const reverse = ([id, a, b]: Leg): Leg => [id, b, a];
const passage: Leg[] = [[754129155, 4, 0], [41833870, 2, 0], [1258394352, 3, 0]];
const south: Leg[] = [[1417010195, 1, 0], [8111288, 18, 0]];
const east: Leg[] = [
  vanickova, olympijska, [754129157, 1, 3], ...passage, ...south,
];
const campus: Leg[] = [
  reverse(vanickova), ...south.slice().reverse().map(reverse), ...passage.slice().reverse().map(reverse),
  [754129157, 3, 5], [754129156, 0, 1],
  [754129158, 0, 1], [754129157, 0, 1], reverse(olympijska),
];

type Priority = "main" | "yield" | "stop";
function road(way: number) {
  const f = STREET_FEATURES.find(f => f.id === String(way));
  if (!f || f.kind !== "road" || f.tags.access || f.tags.motor_vehicle || f.tags.oneway)
    throw Error("Traffic route needs review on OSM way " + way);
  return f;
}

function approach(way: number, index: number, from: -1 | 1, priority: Priority, setback: number) {
  const f = road(way), [x, z] = f.points[index];
  const [ax, az] = f.points[index + from];
  const length = Math.hypot(x - ax, z - az);
  const dx = (x - ax) / length, dz = (z - az) / length;
  const side = f.width / 2 + 0.55;
  return {
    node: f.nodeIds[index], incoming: f.nodeIds[index + from], priority, source: f.source,
    x, z, dx, dz, width: f.width, setback,
    signX: x - setback * dx - side * dz, signZ: z - setback * dz + side * dx,
  };
}

// Signs stand on the approaching driver's right. Leave the existing zebra
// on Jezdecká clear and make the stop on the westbound approach before it.
export const TRAFFIC_SIGNS = [
  approach(8111218, 13, -1, "main", 11), approach(8111218, 13, 1, "main", 11),
  approach(8111286, 22, -1, "yield", 7),
  approach(8111218, 20, -1, "main", 12), approach(8111218, 20, 1, "main", 12),
  approach(8111288, 0, 1, "stop", 13),
  approach(754129157, 3, -1, "stop", 6),
  approach(1417010195, 1, -1, "stop", 8),
  approach(754129157, 1, -1, "yield", 6), approach(754129157, 1, 1, "yield", 6),
  approach(754129155, 0, 1, "yield", 5),
];
const entrances = [road(754129157).nodeIds[3], road(1417010195).nodeIds[1]];
const junctions = new Set(TRAFFIC_SIGNS.map(s => s.node));

type Lane = {
  x: number; z: number; node: string; dx: number; dz: number;
  offset: number; speed: number;
};
function lanes(legs: Leg[]) {
  const edges: Lane[] = [];
  let previous: string | undefined;
  for (const [id, start, end] of legs) {
    const f = road(id), step = Math.sign(end - start);
    if (!step || (previous !== undefined && f.nodeIds[start] !== previous))
      throw Error("Disconnected traffic route on " + f.source);
    previous = f.nodeIds[end];
    for (let i = start; i !== end; i += step) {
      const [x, z] = f.points[i], [u, v] = f.points[i + step];
      const length = Math.hypot(u - x, v - z);
      const narrow = f.width < 5;
      edges.push({
        x, z, node: f.nodeIds[i], dx: (u - x) / length, dz: (v - z) / length,
        // Keep clear of the advisory cycle lane on Vaníčkova.
        offset: narrow ? 0.4 : f.tags["cycleway:both"] ? 1.4 : Math.min(2, f.width / 4),
        speed: narrow ? 4 : f.tags.highway === "secondary" ? 9.5 : 7.5,
      });
    }
  }
  if (previous !== edges[0].node) throw Error("Open traffic circuit");
  return edges;
}

type Point = { x: number; z: number };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
export type Control = {
  node: string; priority: Priority; turn: number; centre: number; line: number;
  sign?: (typeof TRAFFIC_SIGNS)[number];
};
type Waypoint = Point & { s: number; speed: number };
type Sample = Point & { yaw: number; speed: number };
export type Circuit = {
  name: string; length: number; step: number; path: Sample[]; controls: Control[];
  entry: Control; exit: Control;
};
export const wrap = (s: number, length: number) => s < 0 || s >= length
  ? ((s % length) + length) % length : s;
export function angleDelta(a: number, b: number) {
  const d = b - a;
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}

/** Sample uniformly spaced lane points. Positive yaw rotates +Z to +X, so
 * the right of forward (dx,dz) is (-dz,dx) in this right-handed world. */
export function poseAt(route: Circuit, distance: number) {
  const index = wrap(distance, route.length) / route.step;
  const i = Math.floor(index) % route.path.length, t = index - Math.floor(index);
  const a = route.path[i], b = route.path[(i + 1) % route.path.length];
  return {
    x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z),
    yaw: a.yaw + t * angleDelta(a.yaw, b.yaw), speed: a.speed + t * (b.speed - a.speed),
  };
}

function compile(name: string, legs: Leg[]): Circuit {
  const edges = lanes(legs);
  // Intersect consecutive offset lines. Blend near-parallel joins instead
  // of extending short sections to a distant intersection at a width change.
  const corners = edges.map((b, i) => {
    const a = edges.at(i - 1)!;
    const cross = a.dx * b.dz - a.dz * b.dx, dot = a.dx * b.dx + a.dz * b.dz;
    const along = Math.abs(cross) > 0.35
      ? (a.offset * dot - b.offset) / cross : -b.offset * cross / (1 + dot);
    return {
      x: b.x - a.dz * a.offset + along * a.dx,
      z: b.z + a.dx * a.offset + along * a.dz,
      angle: Math.atan2(cross, dot),
    };
  });

  const knots: Waypoint[] = [];
  const append = (x: number, z: number, speed: number) => {
    const last = knots.at(-1), s = last ? last.s + distance(last, { x, z }) : 0;
    knots.push({ x, z, speed, s });
  };
  const controls: Control[] = [];
  for (const [i, corner] of corners.entries()) {
    const before = corners.at(i - 1)!, after = corners[(i + 1) % corners.length];
    const a = edges.at(i - 1)!, b = edges[i];
    const incoming = distance(before, corner), outgoing = distance(corner, after);
    const bend = Math.abs(corner.angle);
    const narrow = Math.min(a.speed, b.speed) === 4;
    // Share each tangent between its two fillets, including the tight
    // reverse bend where the paving joins Chaloupeckého.
    const share = (other: number) => other > 2 ? 0.19 : bend > 2 ? 0.8 : 0.49;
    const reach = Math.min(incoming * share(Math.abs(before.angle)), outgoing * share(Math.abs(after.angle)),
      bend > 2 ? 5 : corner.angle > 1.7 ? 3.15 : corner.angle > 1 ? 3.35 : narrow ? 3.8 : 4.7);
    const parts = 2 * Math.max(1, Math.ceil(bend * 5));
    const weight = Math.cos(bend / 2);
    const radius = reach / Math.max(0.001, Math.tan(bend / 2));
    const speed = Math.min(a.speed, b.speed, Math.max(1.7, Math.sqrt(3.2 * radius)));
    // Circular fillet (rational quadratic) keeps curvature constant in a turn.
    for (let j = 0; j <= parts; j++) {
      const t = j / parts, scale = reach / (1 + 2 * t * (1 - t) * (weight - 1));
      const u = (1 - t) ** 2 * scale / incoming, v = t ** 2 * scale / outgoing;
      append(corner.x + (before.x - corner.x) * u + (after.x - corner.x) * v,
        corner.z + (before.z - corner.z) * u + (after.z - corner.z) * v,
        j === parts ? b.speed : speed);
      if (j !== parts / 2) continue;
      const sign = TRAFFIC_SIGNS.find(s => s.node === b.node && s.incoming === a.node);
      if (junctions.has(b.node)) {
        const centre = knots.at(-1)!.s;
        controls.push({
          node: b.node, priority: sign?.priority ?? "main", sign,
          turn: bend < 0.5 ? 0 : Math.sign(corner.angle),
          centre, line: centre - (sign && sign.priority !== "main" ? sign.setback : 6) - CAR_SIZE.z / 2,
        });
      }
    }
  }
  append(knots[0].x, knots[0].z, knots[0].speed);
  const length = knots.at(-1)!.s, count = Math.ceil(length * 2), step = length / count;
  const path: Sample[] = [];
  let segment = 1;
  for (let i = 0; i < count; i++) {
    const s = i * step;
    while (knots[segment].s < s) segment++;
    const a = knots[segment - 1], b = knots[segment], t = (s - a.s) / (b.s - a.s);
    const x = a.x + t * (b.x - a.x), z = a.z + t * (b.z - a.z);
    const crossing = CROSSING_MARKINGS.some(c => (x - c.x) ** 2 + (z - c.z) ** 2 < 36);
    path.push({ x, z, yaw: 0, speed: crossing ? Math.min(a.speed, 5) : a.speed });
  }
  // Brake into bends and crossings before reaching the reduced speed.
  for (let i = count * 2 - 1; i >= 0; i--) {
    const p = path[i % count], q = path[(i + 1) % count], r = path[(i + count - 1) % count];
    p.yaw = Math.atan2(q.x - r.x, q.z - r.z);
    p.speed = Math.min(p.speed, Math.sqrt(q.speed ** 2 + 2 * 3 * step));
  }
  const [entry, exit] = controls.filter(c => entrances.includes(c.node));
  if (!entry || !exit || entry.priority !== "stop") throw Error("Missing narrow-road control");
  const route = { name, length, step, path, controls, entry, exit };
  for (const c of controls) {
    // Align the bumper to the stop line, not to the fillet's midpoint.
    const sign = c.sign;
    if (sign && sign.priority !== "main") {
      const p = poseAt(route, c.line);
      c.line -= (p.x - sign.x) * sign.dx + (p.z - sign.z) * sign.dz + sign.setback + CAR_SIZE.z / 2 + 0.35;
    }
    c.line = wrap(c.line, length);
  }
  return route;
}
export const CIRCUITS = [compile("Chaloupeckého", east), compile("Parkoviště", campus)];
