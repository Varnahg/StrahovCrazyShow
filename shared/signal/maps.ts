/** Fictional night sets, in metres. North is -Z. Yaw turns local +Z towards +X. */
export type SignalPoint = { x: number; z: number };
export type SignalMapId = 0 | 1 | 2;
export type SignalObstacle = SignalPoint & {
  kind: "truck" | "wreck" | "tree" | "container" | "barrier" | "shed" | "crate";
  /** Local width, depth and height. For trees w and d are the trunk diameter. */
  w: number; d: number; h: number; yaw: number; color: number;
};
export type SignalNote = SignalPoint & {
  /** Yaw is the outward normal of the writing, id indexes the shared bit mask. */
  id: number; y: number; yaw: number; text: string;
};
export type SignalMap = {
  id: SignalMapId; name: string; halfSize: number;
  spawns: readonly (SignalPoint & {yaw: number})[];
  collector: SignalPoint;
  obstacles: readonly SignalObstacle[];
  notes: readonly SignalNote[];
};

type Turn = 0 | 1 | 2 | 3;
const quarter = Math.PI / 2;
const grey = 0x7d898a, rust = 0xad4f32, teal = 0x277373, yellow = 0xd19232;
const ivory = 0xbeb9a3, blue = 0x426b91, red = 0x923437, moss = 0x53674b;

/** All solid footprints have cardinal axes. The renderer uses the same local box. */
export function signalFootprint(o: SignalObstacle) {
  const across = o.yaw === quarter || o.yaw === 3 * quarter;
  return { halfX: (across ? o.d : o.w) / 2, halfZ: (across ? o.w : o.d) / 2 };
}

function layout(id: SignalMapId, name: string, halfSize: number, x: number, collector: SignalPoint) {
  const obstacles: SignalObstacle[] = [], notes: SignalNote[] = [];
  function add(kind: SignalObstacle["kind"], x: number, z: number, w: number, d: number, h: number,
    turn: Turn, color: number) {
    const item = { kind, x, z, w, d, h, yaw: turn * quarter, color };
    obstacles.push(item);
    return item;
  }
  function note(o: SignalObstacle, side: "N" | "S" | "E" | "W", text: string, offset = 0) {
    const {halfX, halfZ} = signalFootprint(o);
    const x = o.x + (side === "E" ? halfX + .02 : side === "W" ? -halfX - .02 : offset);
    const z = o.z + (side === "S" ? halfZ + .02 : side === "N" ? -halfZ - .02 : offset);
    notes.push({id: notes.length, x, z, y: 1.53, yaw: { S: 0, E: quarter, N: Math.PI, W: -quarter }[side], text});
  }
  function trees(...points: [number, number, number?][]) {
    for (const [x, z, diameter = .86] of points)
      add("tree", x, z, diameter, diameter, 4.1 + (diameter - .8) * 4, 0, 0x53473b);
  }
  const map: SignalMap = {
    id, name, halfSize, collector, obstacles, notes,
    spawns: [0, -1.7, 1.7].map(dx => ({x: x + dx, z: 4.5 - halfSize, yaw: 0})),
  };
  return {
    map, note, trees,
    truck: (x: number, z: number, turn: Turn, color: number) => add("truck", x, z, 2.55, 9, 3.4, turn, color),
    wreck: (x: number, z: number, turn: Turn, color = rust) => add("wreck", x, z, 1.94, 4.8, 1.35, turn, color),
    container: (x: number, z: number, turn: Turn, color: number, length: 6 | 12 = 6) =>
      add("container", x, z, 2.5, length, 2.65, turn, color),
    shed: (x: number, z: number, w: number, d: number, h: number, color: number) =>
      add("shed", x, z, w, d, h, 0, color),
    crate: (x: number, z: number) => add("crate", x, z, 2, 2, 2, 0, 0x97683d),
    barrier: (x: number, z: number, turn: Turn, length = 6) => add("barrier", x, z, .55, length, .95, turn, grey),
  };
}

function yard() {
  const {map, note, truck, container, shed, crate, wreck, barrier, trees} =
    layout(0, "Odstavný dvůr", 46, 0, {x: 17, z: 36});
  // The split at the red container leads to the service lane or the loading bays.
  note(container(-1, -30, 1, red, 12), "N", "Jdu pro klíče od dodávky. Kdybych se nevrátil, zůstaňte spolu.", 1);
  note(shed(-32, -31, 10, 7, 4, teal), "E", "Ve vrátnici někdo nechal zapnutou vysílačku. Slyším v ní svůj dech.");
  note(truck(-31, -8, 0, ivory), "N", "Vylezl jsem na korbu. Pod plachtou se něco hýbe.");
  note(container(-26, 22, 0, blue, 12), "E", "Ze tmy cvaká kov. Když se na něj dívám, utichne.", 2);
  note(shed(-3, 32, 9, 6, 4.6, grey), "N", "Nechal jsem tu batoh i index. Hlavně mě najděte.");
  note(truck(32, 24, 2, yellow), "S", "Petr má vybitou baterku. Hlídám mu záda už deset minut.");
  note(crate(11, 4), "W", "Obešel jsem celý dvůr. Tohle je potřetí, co vidím stejné číslo.");
  note(shed(30, -30, 8, 9, 3.6, rust), "W", "Našli jsme průchod kolem dílny. Prosím, běžte za námi.");
  truck(-16,-28,2,yellow); truck(14,-28,0,teal); truck(19,-28,2,ivory);
  wreck(-32,-20,1); wreck(-9,-16,3,grey); wreck(6,-20,1,blue);
  barrier(-22,-7,0); barrier(-19,-12,1,4); barrier(27,-15,1);
  container(-11,1,0,moss,12); container(-6,4,0,rust); crate(-14,-7);
  container(3,-9,1,blue,12); crate(11,-8); wreck(17,-4,0,ivory);
  container(31,-3,1,teal,12); container(35,3,1,yellow);
  truck(-34,13,2,red); wreck(-34,25,0); crate(-29,34);
  barrier(-14,17,1); barrier(-6,17,1); wreck(-11,26,3);
  truck(2,13,1,ivory); crate(5,19); container(15,24,0,rust,12);
  wreck(23,16,2,blue); barrier(29,9,1); crate(23,36);
  trees([-40,-36],[-41,-28,1],[-32,-40],[-24,-39],[-40,-10],[-39,1,1.1],
    [-39,36],[-21,38],[-14,37],[7,38],[12,41],[32,37],[38,31],[40,14],[39,-18],[40,-32],[22,-38]);
  return map;
}

function relay() {
  const {map, note, truck, container, shed, crate, wreck, barrier, trees} =
    layout(1, "Přenosový uzel", 48, 7, {x: -30, z: 32});
  // Four spokes around the tall broadcast hall. White vans mark the outer loop.
  note(truck(7,-29,0,ivory), "N", "Přenos z kolejí vypadl. Poslali nás sem nahodit spoj.");
  note(container(30,-29,1,teal,12), "S", "Ve sluchátkách mi někdo šeptá jména lidí z našeho patra.", -1);
  note(shed(34,2,7,10,3.8,grey), "W", "Stroj objíždí kabely. Dívejte se mu přímo do čidla.", -2);
  note(crate(26,30), "N", "Bojím se vypnout mikrofon. Přes něj ještě slyším ostatní.");
  note(container(-3,34,1,yellow,12), "S", "Nahráli jsme osm hlasů. Na směně jsme přitom jen tři.");
  note(truck(-29,19,1,ivory), "W", "Zamčení v přenosáku. Někdo právě zkouší kliku.");
  note(shed(-31,-24,8,7,4.2,blue), "E", "Zhasla i záložní světla. Pod dveřmi vidím červený proužek.");
  note(shed(-2,0,10,10,5,red), "W", "Když sundám sluchátka, slyším to klepání za sebou.", 1);
  container(-14,-30,0,moss,12); crate(-18,-31); wreck(-4,-25,0,blue);
  barrier(-6,-15,1); barrier(2,-15,1); barrier(10,-15,1); crate(14,-20);
  truck(22,-12,2,ivory); wreck(33,-14,3); crate(40,-21);
  container(13,0,0,blue,12); crate(17,7); barrier(23,5,0);
  truck(33,18,3,ivory); truck(12,26,2,ivory); wreck(34,33,0,grey);
  barrier(9,14,1); barrier(1,14,1); crate(-5,17);
  container(-16,25,0,red,12); wreck(-19,37,1); barrier(-35,29,0);
  truck(-30,12,1,ivory); container(-21,0,0,teal,12); container(-26,-3,2,yellow);
  crate(-16,-4); crate(-16,5); wreck(-37,-6,2,red); truck(-27,-13,3,ivory);
  trees([-41,-34],[-32,-37],[-20,-40,1.1],[-4,-37],[20,-37],[36,-37,1.1],
    [42,-6],[43,5],[42,23],[40,37],[22,40],[1,43],[-32,41],[-39,35],[-41,14],[-39,8,1.1]);
  return map;
}

function depot() {
  const {map, note, truck, container, shed, crate, wreck, barrier, trees} =
    layout(2, "Lesní depo", 45, -12, {x: 26, z: 30});
  // A fork in the trees, two crooked clearings and a long open eastern lane.
  note(crate(-12,-30), "N", "Po cvičení jsme šli zkratkou. Ta pěšina tady včera nebyla.");
  note(container(-33,-17,0,moss,12), "E", "Mezi kmeny se rozsvítilo jedno červené oko. Ani nemrká.", -1);
  note(shed(-29,13,8,7,3.6,moss), "N", "Volala jsem o pomoc. Z lesa se ozval můj vlastní hlas.");
  note(truck(-15,30,3,rust), "E", "Běželi jsme ke kolejím. Pořád jsme u stejného náklaďáku.");
  note(crate(7,18), "S", "Pod botou mi praskla větev. Od té chvíle je ticho.");
  note(container(31,12,0,red,12), "W", "Zůstala mi poslední sirka. Vidím stíny i se zavřenýma očima.");
  note(shed(24,-28,9,7,4.4,teal), "S", "Čekám u staré boudy. Jestli to čteš, asi už jsem utekl.");
  note(container(2,-5,1,blue), "N", "Když na něj svítím z boku, jede dál. Musím se otočit čelem.");
  truck(-23,-26,2,teal); wreck(-32,-32,1); barrier(-12,-19,1);
  truck(5,-26,1,yellow); crate(12,-26); container(13,-15,0,moss);
  wreck(31,-13,2,grey); wreck(35,-15,0); barrier(30,-4,1);
  shed(12,6,6,8,3.8,rust); wreck(21,17,1); barrier(33,26,1);
  truck(10,32,1,teal); container(-2,25,2,yellow); crate(-29,29);
  wreck(-13,10,2,ivory); container(-20,1,1,grey); crate(-7,-5);
  trees([-38,-37],[-26,-37],[-5,-38],[1,-35,1.1],[12,-37],[32,-34],[38,-37],
    [-39,-20],[-38,-10],[-35,-3,1.1],[-31,1],[-25,-8],[-22,-15,1.2],[-16,-12],[-12,-8],
    [-4,-20],[-2,-16,1.1],[5,-14],[17,-20],[21,-16],[25,-9,1.2],[17,-5],[38,-2],
    [-40,6],[-37,18,1.2],[-40,24],[-35,35],[-26,37],[-5,37],[2,34],
    [-24,21],[-20,17,1.1],[-15,22],[-7,13],[-4,7,1.2],[-2,1],[2,6],[1,14],[8,24],
    [20,1],[23,7,1.2],[37,9],[39,17],[35,34],[28,37],[22,33],[16,23]);
  return map;
}

export const SIGNAL_MAPS: readonly SignalMap[] = [yard(), relay(), depot()];
export function signalMap(mapIndex: number): SignalMap {
  if (!Number.isInteger(mapIndex) || mapIndex < 0 || mapIndex >= SIGNAL_MAPS.length)
    throw new RangeError("Neznámá mapa Mrtvé frekvence.");
  return SIGNAL_MAPS[mapIndex];
}
