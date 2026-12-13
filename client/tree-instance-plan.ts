import type { TreePrototype } from "../shared/tree-asset-types";
import { treePhenologyBucket } from "../shared/tree-season";
import type { TreePlacement, TreeReconstruction } from "../shared/vegetation";

export function treeSeasonSeed(id: string) {
  let seed = 0;
  for (const c of id) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  return seed;
}

export function treeFamilyForPlacement(tree: TreePlacement) {
  const appearance = tree.reconstruction?.appearance;
  return appearance === "conifer" ? "evergreen-conifer" : appearance === "bare" ? "reference-bare" : "deciduous-broadleaf";
}

export type TreeFit = {
  id: string;
  radial: number;
  vertical: number;
  yaw: number;
};

// Each distance is symmetric. Penalize stretching a short, wide crown into a
// tall, narrow one as well as a large change in absolute card size.
function distance(a: TreeReconstruction, b: TreeReconstruction) {
  const width = Math.log(a.trunkRadius / b.trunkRadius);
  const height = Math.log(a.height / b.height);
  const shape = Math.log(a.crownMinorRatio / b.crownMinorRatio);
  return width ** 2 + height ** 2 + (width - height) ** 2 + shape ** 2;
}

type PrototypeFor = (id: string) => TreePrototype;

// Balance worst distortion against the cost of the actual FAR payload. In
// log space a fixed ratio of byte sizes always has the same cost difference.
function cluster(members: TreeReconstruction[], prototypeFor: PrototypeFor) {
  let source = members[0], outlier = source, best = Infinity, total = Infinity;
  for (const candidate of members) {
    let max = 0, sum = 0, farthest = candidate;
    for (const member of members) {
      const error = distance(candidate, member);
      sum += error;
      if (error > max) { max = error; farthest = member; }
    }
    const prototype = prototypeFor(candidate.id);
    const bytes = prototype.lods[2].bytes + (prototype.farCluster?.placements.bytes ?? 0);
    const score = max + Math.log(bytes);
    if (score < best || (score === best && sum < total)) {
      source = candidate; outlier = farthest; best = score; total = sum;
    }
  }
  return { members, source, outlier, total };
}

/** Split only inside a single material family and seasonal offset. This
 * preserves the exact seed-driven colour and index prefix for every draw.
 * The catalogue has already been checked for one original per location. */
export function planTreeInstances(trees: readonly TreePlacement[], prototypeFor: PrototypeFor, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30)
    throw new RangeError("Tree prototype limit must be an integer from 1 to 30");
  const buckets = new Map<string, TreeReconstruction[]>();
  for (const tree of trees) {
    const shape = tree.reconstruction;
    const prototype = prototypeFor(tree.osmId);
    if (!shape || shape.id !== tree.osmId || prototype.sourceTreeId !== tree.osmId ||
        prototype.trunkRadius !== shape.trunkRadius || prototype.nominalHeight !== shape.height ||
        prototype.nominalCrownDiameter !== shape.crownDiameter)
      throw new Error("Tree instance catalogue dimensions do not match " + tree.osmId);
    if (prototype.family !== treeFamilyForPlacement(tree))
      throw new Error("Tree instance catalogue family does not match " + tree.osmId);
    const key = prototype.family + ":" + treePhenologyBucket(treeSeasonSeed(tree.osmId));
    const members = buckets.get(key) ?? [];
    members.push(shape);
    buckets.set(key, members);
  }
  const groups = Array.from(buckets.values(), members => cluster(members, prototypeFor));
  if (groups.length > limit)
    throw new RangeError("Tree prototype limit cannot preserve all " + groups.length + " seasonal groups");
  while (groups.length && groups.length < limit) {
    const group = groups.reduce((a, b) => a.total >= b.total ? a : b);
    if (group.total === 0) break;
    const near: TreeReconstruction[] = [], far: TreeReconstruction[] = [];
    for (const tree of group.members)
      (distance(tree, group.source) <= distance(tree, group.outlier) ? near : far).push(tree);
    groups[groups.indexOf(group)] = cluster(near, prototypeFor);
    groups.push(cluster(far, prototypeFor));
  }
  const plan = new Map<string, TreeFit[]>();
  for (const { source, members } of groups) {
    plan.set(source.id, members.map(tree => ({
      id: tree.id,
      radial: tree.trunkRadius / source.trunkRadius,
      vertical: tree.height / source.height,
      // Positive Babylon Y rotations move +X towards -Z. The IPR angle is
      // measured from +X towards +Z, hence source minus target.
      yaw: source.crownAzimuth - tree.crownAzimuth,
    })));
  }
  return plan;
}
