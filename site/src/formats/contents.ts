import { accept, solids, textOf, unitless } from "./compare.ts";
import { drawing } from "./drawing.ts";
import { bounds } from "./entities.ts";
import type { Input, Reader } from "./model.ts";
import { robot } from "./robot.ts";
import { ext, kind, units, type Unit } from "./settings.ts";

// What is in a file that has nothing to be compared with. `datum describe` writes the same for STEP.
// These are numbers only: the comment builds its words from them, and none may come from the file.
export type Contents = {
  size_mm?: number[];
  mm_per_unit?: number; // only when the file does not state its unit
  parts?: number; // as often as they are placed
  entities?: number; // a block counts with everything in it, as often as it is placed
  links?: number;
  joints?: number;
  moving_joints?: number;
};

export async function contents(file: Input, reader: Reader, unit: Unit = "mm"): Promise<Contents> {
  if (!Object.hasOwn(units, unit)) throw new Error("Choose a valid unit.");
  accept(file);
  const between = (low: number[], high: number[]) => high.map((v, k) => Number((v - low[k]).toPrecision(6))); // meshes hold 32-bit numbers
  const family = kind(file.name);
  if (family === "robot") {
    const items = [...robot(textOf(file)).items.values()], joints = items.filter(({ level }) => level === "joint");
    const moving_joints = joints.filter(({ fields }) => fields.get("type") !== "fixed").length;
    return { links: items.length - joints.length, joints: joints.length, moving_joints };
  }
  if (family === "drawing") {
    const { items, left, unitless } = drawing(textOf(file), unit);
    return {
      size_mm: between(...bounds([...items.values()].flatMap(({ box }) => box))),
      ...(unitless ? { mm_per_unit: units[unit] } : {}),
      entities: [...left.values()].reduce((sum, pieces) => sum + pieces.length, items.size),
    };
  }
  const { parts } = await solids(file, unit, reader);
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const { positions } of parts)
    for (let i = 0; i < positions.length; i++) {
      low[i % 3] = Math.min(low[i % 3], positions[i]);
      high[i % 3] = Math.max(high[i % 3], positions[i]);
    }
  return {
    size_mm: between(low, high),
    ...(unitless.test(file.name) ? { mm_per_unit: units[unit] } : {}),
    // An STL is a list of triangles and does not say which of them make a part.
    ...(ext(file.name) === "stl" ? {} : { parts: parts.length }),
  };
}
