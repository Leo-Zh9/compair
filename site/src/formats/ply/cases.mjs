import { box, oneMesh } from "../../../scripts/shared-cases.mjs";

const ply = (parts, again) => {
  const all = parts.map((part) => box(part, again)), points = all.flatMap((one) => one.points), triangles = all.flatMap((one, n) => one.triangles.map((t) => t.map((i) => i + 8 * n)));
  return `ply\nformat ascii 1.0\nelement vertex ${points.length}\nproperty float x\nproperty float y\nproperty float z\nelement face ${triangles.length}\nproperty list uchar int vertex_indices\nend_header\n`
    + [...points, ...triangles.map((t) => [3, ...t])].map((row) => row.join(" ") + "\n").join("");
};

export const cases = {
  ply: [ply, oneMesh, /PLY/],
};
