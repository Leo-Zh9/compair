import { Color, type Material, type Mesh } from "three";
import type { Parsed, ParsedPart } from "../approx/diff.ts";
import type { Change, Scene } from "../types.ts";

// What the surface of a part shows, in the order of its triangles: a color such as "#ff8800", or "" where the
// file gives none.
export type Painted = { color: string; indices: number }[];

// The colors in a STEP or IGES file as numbers from 0 to 1 that grow with the light, not with what the eye sees.
export const linear = (rgb: number[] | null | undefined) => (rgb?.length ? "#" + new Color(...(rgb as [number, number, number])).getHexString() : "");

// A mesh can use one material for all of it, or one for each group of its triangles.
export function materials({ material, geometry }: Mesh): Painted {
  const color = (m: Material | undefined) => {
    const { color, opacity = 1 } = (m ?? {}) as { color?: Color; opacity?: number };
    return color ? "#" + color.getHexString() + (opacity < 1 ? ` ${Math.round(100 * opacity)}%` : "") : "";
  };
  if (!Array.isArray(material)) return [{ color: color(material), indices: geometry.index?.count ?? geometry.attributes.position.count }];
  return geometry.groups.map(({ materialIndex = 0, count }) => ({ color: color(material[materialIndex]), indices: count }));
}

// For each color its share of the surface, and its centre in the size of the part.
function spread({ positions, index, painted = [] }: ParsedPart) {
  const sums = new Map<string, number[]>(), all = [0, 0, 0, 0];
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const p = new Float64Array(9);
  let at = 0;
  for (const { color, indices } of painted) {
    const sum = sums.get(color) ?? [0, 0, 0, 0];
    sums.set(color, sum);
    for (const end = at + indices; at < end; at += 3) {
      for (let i = 0; i < 9; i++) {
        p[i] = positions[3 * index[at + Math.floor(i / 3)] + (i % 3)];
        low[i % 3] = Math.min(low[i % 3], p[i]);
        high[i % 3] = Math.max(high[i % 3], p[i]);
      }
      const [ux, uy, uz, vx, vy, vz] = [p[3] - p[0], p[4] - p[1], p[5] - p[2], p[6] - p[0], p[7] - p[1], p[8] - p[2]];
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      for (const total of [sum, all]) {
        total[0] += area;
        for (let i = 0; i < 3; i++) total[1 + i] += (area * (p[i] + p[3 + i] + p[6 + i])) / 3;
      }
    }
  }
  const size = Math.hypot(...high.map((v, i) => v - low[i])) || 1, whole = all[0] || 1;
  return new Map([...sums].map(([color, sum]) =>
    [color, { share: sum[0] / whole, centre: [1, 2, 3].map((i) => (sum[i] / (sum[0] || 1) - all[i] / whole) / size) }]));
}

// Another program can round a color to the next step of 255. That is no other color. So shades that lie one step
// apart count as one, and all in a chain of such steps, or the result would depend on the order in the file.
function families(colors: Iterable<string>) {
  const left = new Set(colors), family = new Map<string, string>();
  const steps = [-1, 0, 1], channel = (v: number) => v.toString(16).padStart(2, "0");
  for (const first of [...left].sort()) {
    if (!left.delete(first)) continue;
    for (const queue = [first]; queue.length;) {
      const color = queue.pop()!;
      family.set(color, first);
      if (!color) continue;
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
      for (const x of steps) for (const y of steps) for (const z of steps) {
        const next = "#" + channel(r + x) + channel(g + y) + channel(b + z) + color.slice(7);
        if (left.delete(next)) queue.push(next);
      }
    }
  }
  return family;
}

const written = (colors: Iterable<string>) => {
  const list = [...colors].map((c) => c || "none");
  return list.length > 4 ? `${list.length} colors` : list.join(", ");
};

// The parts that have other colors now. Where the shape changed, its colors cover other shares, and a turned part
// has them in another direction, so less is compared there.
export function recolored(a: Parsed, b: Parsed, scene: Scene, changes: Change[]) {
  const listed = (category: string) => new Set(changes.filter((c) => c.category === category).flatMap((c) => c.occ.head));
  const reshaped = listed("geometry_modified"), unclear = listed("geometry_inconclusive"), moved = listed("position_modified");
  const found: Omit<Change, "level">[] = [];
  for (const [i, j] of scene.pairs) {
    const [old, now] = [a.parts[i], b.parts[j]];
    if (!old.painted || !now.painted) continue;
    const family = families([...old.painted, ...now.painted].map((p) => p.color));
    const [was, is] = [old, now].map((part) => spread({ ...part, painted: part.painted!.map((p) => ({ ...p, color: family.get(p.color)! })) }));
    const other = was.size !== is.size || [...was.keys()].some((color) => !is.has(color));
    const elsewhere = !other && was.size > 1 && !reshaped.has(j) && !unclear.has(j) && [...was].some(([color, { share, centre }]) =>
      Math.abs(share - is.get(color)!.share) > 0.01 || (!moved.has(j) && centre.some((v, n) => Math.abs(v - is.get(color)!.centre[n]) > 0.01)));
    if (!other && !elsewhere) continue;
    const by = (sides: typeof was, { painted = [] }: ParsedPart) => {
      const own = new Map(painted.map((p) => p.color).sort().reverse().map((color) => [family.get(color)!, color])); // as this file has it
      return written([...sides].sort(([, x], [, y]) => y.share - x.share).map(([color]) => own.get(color)!));
    };
    found.push({
      category: "metadata_changed", name: scene.head[j].name, field: "color", occ: { base: [i], head: [j] },
      before: by(was, old), after: by(is, now) + (elsewhere ? " on other faces" : ""),
    });
  }
  return found;
}
