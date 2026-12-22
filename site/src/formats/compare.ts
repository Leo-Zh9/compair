import { maxParts, maxTriangles, sizeError } from "./limits.ts";
import { records } from "./records.ts";
import { robot } from "./robot.ts";
import { drawing } from "./drawing.ts";
import { matchEntities } from "./entities.ts";
import { approximateDiff, type Parsed } from "../approx/diff.ts";
import { defaults, ext, kind, validate, type Settings } from "./settings.ts";
import { model, type Input, type Reader } from "./model.ts";
import { surfaces } from "./surface.ts";

function check(parsed: Parsed) {
  if (!parsed.parts.length) throw new Error("No supported geometry found.");
  if (parsed.parts.length > maxParts) throw new Error("Choose an assembly with at most 5,000 parts.");
  let total = 0;
  for (const { index, positions } of parsed.parts) {
    total += index.length;
    if (total > maxTriangles * 3) throw new Error("Choose a model with at most four million triangles.");
    if (
      !positions.length ||
      !index.length ||
      positions.length % 3 ||
      index.length % 3 ||
      !positions.every(Number.isFinite) ||
      index.some((i) => i >= positions.length / 3)
    )
      throw new Error("Invalid vertices or triangles.");
  }
}

function combine(parsed: Parsed) {
  const positions = new Float32Array(parsed.parts.reduce((sum, p) => sum + p.positions.length, 0));
  const index = new Uint32Array(parsed.parts.reduce((sum, p) => sum + p.index.length, 0));
  let vertex = 0,
    face = 0;
  for (const p of parsed.parts) {
    positions.set(p.positions, vertex);
    for (const i of p.index) index[face++] = i + vertex / 3;
    vertex += p.positions.length;
  }
  parsed.parts = [{ name: "Model", node: "Model", path: ["Model"], positions, index }];
}

export async function compare(
  base: Input,
  head: Input,
  reader: Reader,
  settings: Settings = defaults,
  progress = (message: string) => {},
) {
  const start = performance.now();
  validate(settings);
  const family = kind(base.name);
  if (family !== kind(head.name)) throw new Error("Select two models, two robot descriptions or two drawings.");
  for (const file of [base, head]) {
    if (!file.bytes.length) throw new Error("Choose non-empty files.");
    const error = sizeError({ name: file.name, size: file.bytes.length });
    if (error) throw new Error(error);
    if (new TextDecoder().decode(file.bytes.subarray(0, 50)).startsWith("version https://git-lfs.github.com/"))
      throw new Error("Resolve the Git LFS pointer before comparing.");
  }
  if (family !== "model") {
    const run = <T>(read: (text: string, side: "base" | "head") => T, diff: (a: T, b: T) => ReturnType<typeof records>) => {
      const text = (file: Input) => new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
      const a = read(text(base), "base"),
        b = read(text(head), "head");
      const parsed = performance.now();
      return { ...diff(a, b), timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
    };
    if (family === "robot") return run((text) => robot(text), records);
    return run(
      (text, side) => drawing(text, settings[side]),
      (a, b) => records(a, matchEntities(a, b)),
    );
  }
  const a = await model(base, settings.base, reader);
  check(a);
  const b = await model(head, settings.head, reader);
  check(b);
  const merged = (ext(base.name) === "stl" && b.parts.length > 1) || (ext(head.name) === "stl" && a.parts.length > 1);
  if (merged) {
    if (a.parts.length > 1) combine(a);
    if (b.parts.length > 1) combine(b);
  }
  // Format conversion can replace a part name with an exporter default.
  if (
    a.parts.length === 1 &&
    b.parts.length === 1 &&
    ext(base.name) !== ext(head.name) &&
    !(["step", "stp"].includes(ext(base.name)) && ["step", "stp"].includes(ext(head.name)))
  ) {
    for (const part of [a.parts[0], b.parts[0]]) {
      part.name = part.node = "Model";
      part.path = ["Model"];
    }
  }
  const parsed = performance.now();
  progress("Comparing revisions…");
  const result = approximateDiff(
    a,
    b,
    undefined,
    surfaces(settings.tolerance, Math.min(a.parts.length, b.parts.length)),
  );
  result.report.notes = [
    "Approximate mesh comparison. Surface threshold " +
      settings.tolerance +
      " mm. Shape and placement use separate tolerances.",
  ];
  if ([base, head].some((f) => /\.(stl|obj|brep)$/i.test(f.name)))
    result.report.notes.push("Units for unitless geometry · old " + settings.base + " · new " + settings.head + ".");
  if (merged) {
    result.report.notes.unshift("Combined surfaces. STL has no assembly hierarchy, so part counts are unavailable.");
    result.report.bom = [];
    result.report.geometry_bom = null;
  }
  return { ...result, timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
}
