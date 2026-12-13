import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";

export type Point = [number, number, number];

/** A flat-shaded patch with CCW winding relative to its outward direction.
 * Vehicle materials carry uniform colour or neutral paint microvariation.
 * Each panel spans its own UV square, with no external texture dependencies. */
export class Panel {
  private readonly positions: number[] = [];
  private readonly indices: number[] = [];
  private readonly uvs: number[] = [];

  face([nx, ny, nz]: Point, a: Point, b: Point, c: Point, d?: Point) {
    const [x, y, z] = a;
    const ux = b[0] - x, uy = b[1] - y, uz = b[2] - z;
    const vx = c[0] - x, vy = c[1] - y, vz = c[2] - z;
    const reverse = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny +
      (ux * vy - uy * vx) * nz < 0;
    const i = this.positions.length / 3;
    this.positions.push(...a, ...b, ...c);
    this.uvs.push(0, 0, 1, 0, 1, 1);
    if (reverse) this.indices.push(i, i + 2, i + 1);
    else this.indices.push(i, i + 1, i + 2);
    if (d) {
      this.positions.push(...d);
      this.uvs.push(0, 1);
      if (reverse) this.indices.push(i, i + 3, i + 2);
      else this.indices.push(i, i + 2, i + 3);
    }
  }

  box([x0, y0, z0]: Point, [x1, y1, z1]: Point) {
    for (const x of [x0, x1])
      this.face([x - (x0 + x1) / 2, 0, 0],
        [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]);
    for (const y of [y0, y1])
      this.face([0, y - (y0 + y1) / 2, 0],
        [x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0]);
    for (const z of [z0, z1])
      this.face([0, 0, z - (z0 + z1) / 2],
        [x0, y0, z], [x0, y1, z], [x1, y1, z], [x1, y0, z]);
  }

  geometry() {
    const data = new VertexData();
    data.positions = this.positions;
    data.indices = this.indices;
    data.uvs = this.uvs;
    data.normals = [];
    VertexData.ComputeNormals(this.positions, this.indices, data.normals, { useRightHandedSystem: true });
    return data;
  }
}
