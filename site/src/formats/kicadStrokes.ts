import type { ParsedPart } from "../approx/diff.ts";
import type { Point } from "./entities.ts";

const RING = 7; // the vertices around each point, see lib/lines.ts
const ring = Array.from({ length: RING }, (_, k) => [Math.cos((2 * Math.PI * k) / (RING - 1)), Math.sin((2 * Math.PI * k) / (RING - 1))]);
const radius = 0.05; // mm. The view draws lines with a width in pixels.

export const segmentsOf = (lines: Point[][]) => lines.reduce((sum, line) => sum + Math.max(0, line.length - 1), 0);

// Many lines as one part, each a tube of its own like those of strokePart. A KiCad file has far more lines than a
// drawing can have parts. In the view y goes up, and in the files of KiCad down.
export function strokes(all: Point[][], name: string, path: string[], up = false): ParsedPart {
  const lines = all.filter((line) => line.length > 1), side = up ? 1 : -1;
  const points = lines.reduce((sum, line) => sum + line.length, 0);
  const positions = new Float32Array(points * RING * 3), index = new Uint32Array(segmentsOf(lines) * (RING - 1) * 6);
  let v = 0, f = 0;
  for (const line of lines)
    line.forEach(([x, y], i) => {
      const [from, to] = [line[i - 1] ?? line[i], line[i + 1] ?? line[i]];
      const [dx, dy] = [to[0] - from[0], side * (to[1] - from[1])], size = Math.hypot(dx, dy) || 1;
      const first = v / 3;
      for (const [c, s] of ring) {
        positions[v++] = x - (radius * c * dy) / size;
        positions[v++] = side * y + (radius * c * dx) / size;
        positions[v++] = radius * s;
      }
      if (i) for (let k = 0; k < RING - 1; k++) {
        const a = first - RING + k, b = first + k;
        index.set([a, b, a + 1, b, b + 1, a + 1], f);
        f += 6;
      }
    });
  return { name, node: name, path: [...path, name], positions, index };
}
