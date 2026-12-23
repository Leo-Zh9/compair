import { Box3, Vector3 } from "three";
import { maxParts, maxTriangles, sizeError } from "./limits.ts";
import { records } from "./records.ts";
import { comparePieces, count, remark } from "./remarks.ts";
import { matchShapes, robot } from "./robot.ts";
import { drawing, refuseBinary } from "./drawing.ts";
import { matchDrawings } from "./placements.ts";
import { approximateDiff, type Parsed, type ParsedPart } from "../approx/diff.ts";
import { defaults, ext, kind, validate, type Settings, type Unit } from "./settings.ts";
import { model, type Input, type Reader } from "./model.ts";
import { compareLooks } from "./look.ts";
import { join } from "./parts.ts";
import { areaOf } from "./spread.ts";
import { CLOSE, surfaces, type Closeness } from "./surface.ts";
import { drawingText, xmlText } from "./text.ts";
import { sameTriangles } from "./triangles.ts";
import { Unsupported } from "./unsupported.ts";

const unitless = /\.(stl|obj|brep)$/i,
  printed = /\.(stl|3mf|obj)$/i;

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

// A file can hold vertices that no triangle uses. Nobody sees them, but they would stretch the
// bounding box and be measured.
function dropUnused(p: ParsedPart) {
  const { positions, index } = p, count = positions.length / 3;
  const place = new Uint32Array(count); // plain loops, a mesh can have millions of triangles
  for (let i = 0; i < index.length; i++) place[index[i]] = 1;
  let kept = 0;
  for (let i = 0; i < count; i++) if (place[i]) place[i] = kept++;
  if (kept === count) return;
  p.positions = new Float32Array(3 * kept);
  p.index = new Uint32Array(index.length);
  for (let i = 0; i < index.length; i++) {
    const from = 3 * index[i], to = 3 * place[index[i]];
    p.index[i] = place[index[i]];
    for (let k = 0; k < 3; k++) p.positions[to + k] = positions[from + k];
  }
}

function combine(parsed: Parsed) {
  parsed.parts = [{ ...join(parsed.parts), name: "Model", node: "Model", unnamed: true, path: ["Model"] }];
}

// What the threshold hides when no shape or placement was reported: a file without a unit may be
// drawn in metres, and a real edit is then a few thousandths of a millimetre.
function hidden(a: Parsed, b: Parsed, { report, scene }: Pick<ReturnType<typeof approximateDiff>, "report" | "scene">, tolerance: number, gaps: Map<Float32Array, number>) {
  const equal = (p: ArrayLike<number>, q: ArrayLike<number>) => p.length === q.length && Array.prototype.every.call(p, (n, i) => n === q[i]);
  if (
    report.changes.some((c) => !["metadata_changed", "hierarchy_changed", "quantity_changed"].includes(c.category)) ||
    a.parts.every((p, i) => equal(p.positions, b.parts[i].positions) && equal(p.index, b.parts[i].index))
  )
    return;
  const box = new Box3();
  for (const p of b.parts) box.union(new Box3().setFromArray(p.positions));
  // Rounding in the files is no difference. A metre is the largest unit, so a thousandth of the
  // threshold hides nothing that the threshold would show in the right unit.
  const rounding = Math.max(tolerance / 1000, 1e-5 * Math.max(box.min.length(), box.max.length()));
  // The same triangles, moved by less than the threshold, were not measured yet.
  const measure = surfaces(rounding, scene.pairs.length), shift = report.registration?.translation_mm ?? [0, 0, 0];
  const gapOf = (one: ParsedPart, two: ParsedPart) =>
    gaps.get(one.positions) ?? measure({ ...one }, { ...two }, shift, false, false)?.max_sample_mm ?? 0;
  const gap = scene.pairs.reduce((most, [i, j]) => Math.max(most, gapOf(a.parts[i], b.parts[j])), 0);
  return gap > rounding ? { gap, size: box.getSize(new Vector3()).length() } : undefined;
}

// The parts with faces that could not be drawn. A pair counts as one part, and so do its copies.
function notDrawn({ base, head, pairs }: ReturnType<typeof approximateDiff>["scene"]) {
  const old = new Map(pairs.map(([i, j]) => [j, i])), kept = new Set(old.values());
  const found = new Map<string, { name: string; base: number; head: number }>();
  for (const [b, h] of [...head.map((h, j) => [base[old.get(j)!], h]), ...base.filter((_, i) => !kept.has(i)).map((b) => [b])])
    if (b?.undrawn || h?.undrawn) found.set([b?.def, h?.def].join(), { name: (h ?? b).name, base: b?.undrawn ?? 0, head: h?.undrawn ?? 0 });
  return [...found.values()];
}

// The words of a library or of the browser say nothing to the person who chose the file.
async function readable<T>(file: Input, read: () => T) {
  try {
    return await read();
  } catch (error) {
    const { message, constructor } = error as Error,
      place = /^(\d+):(\d+): /.exec(message); // from the XML reader
    if ((error instanceof Unsupported || constructor === Error) && !place && !message.startsWith("THREE.")) throw error;
    const where = place ? ` The fault is at line ${place[1]}, character ${place[2]}.` : "";
    throw new Error(`This ${ext(file.name).toUpperCase()} file cannot be read. It may be damaged, incomplete or too large.${where} Export it again.`, { cause: error });
  }
}

const cad = /\.(ste?p|ige?s|brep)$/i;

export async function compare(
  base: Input,
  head: Input,
  reader: Reader,
  settings: Settings = defaults,
  progress = (message: string) => {},
  aside?: (file: Input, unit: Unit) => Promise<Parsed>, // reads a CAD file somewhere else at the same time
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
    const run = async <T>(read: (bytes: Uint8Array, side: "base" | "head") => T, diff: (a: T, b: T) => ReturnType<typeof records>) => {
      const a = await readable(base, () => read(base.bytes, "base")),
        b = await readable(head, () => read(head.bytes, "head"));
      const parsed = performance.now();
      return { ...diff(a, b), timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
    };
    if (family === "robot") return run((bytes) => robot(xmlText(bytes)), (a, b) => records(a, matchShapes(a, b)));
    return run(
      (bytes, side) => {
        refuseBinary(bytes);
        return drawing(drawingText(bytes), settings[side]);
      },
      (a, b) => {
        const result = records(a, matchDrawings(a, b)),
          left = comparePieces(a.left, b.left);
        if (left) remark(result.report, left);
        result.scene.flat = true;
        return result;
      },
    );
  }
  // The CAD kernel takes nearly all the time of a STEP pair. If the other place fails, for lack of memory or for a
  // fault in the file, the file is read here.
  const early = cad.test(base.name) && cad.test(head.name) ? aside?.(head, settings.head).catch((error) => void console.warn(error)) : undefined;
  const a = await readable(base, () => model(base, settings.base, reader));
  check(a);
  a.parts.forEach(dropUnused);
  const b = (await early) ?? (await readable(head, () => model(head, settings.head, reader)));
  check(b);
  b.parts.forEach(dropUnused);
  const unchanged = [base, head].every((f) => printed.test(f.name)) && sameTriangles(a, b);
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
      part.unnamed = true;
    }
  }
  const parsed = performance.now();
  progress("Comparing revisions…");
  const look: Closeness = { apart: 0, gaps: new Map() };
  const { opened, ...result } = approximateDiff(
    a,
    b,
    undefined,
    surfaces(settings.tolerance, Math.min(a.parts.length, b.parts.length), b.parts.reduce((sum, p) => sum + areaOf(p), 0), look),
  );
  result.report.notes = [
    "Approximate mesh comparison. Surface threshold " +
      settings.tolerance +
      " mm. Shape and placement use separate tolerances.",
  ];
  if ([base, head].some((f) => unitless.test(f.name)))
    result.report.notes.push("Units for unitless geometry · old " + settings.base + " · new " + settings.head + ".");
  // STEP, IGES and BREP have exact surfaces. Their triangles are made here, and only to within 0.1 mm.
  const exact = [base, head].some((f) => cad.test(f.name));
  const found = exact ? undefined : hidden(a, b, result, settings.tolerance, look.gaps);
  if (found) {
    const mm = (n: number) => Number(n.toPrecision(2)) + " mm";
    const text =
      `The surfaces differ by up to ${mm(found.gap)}, too little to be listed as a change at the threshold of ${settings.tolerance} mm.` +
      (unitless.test(head.name) ? ` The model is ${mm(found.size)} across, read as ${settings.head}. If that is not its size, change the unit setting.` : "");
    remark(result.report, { kind: "below_threshold", text, differs: true });
  }
  // An edit does this, but so can other rounding in an export, so it is not a change of shape.
  if (opened && !exact) {
    const text = `${count(opened, "part")} ${opened === 1 ? "is no longer a closed mesh" : "are no longer closed meshes"}: faces are missing, turned inside out or do not meet.`;
    remark(result.report, { kind: "open_mesh", text, differs: true });
  }
  const undrawn = notDrawn(result.scene);
  if (undrawn.length) {
    result.report.undrawn = undrawn;
    const faces = undrawn.reduce((sum, { base, head }) => sum + Math.max(base, head), 0);
    const text = `The 3D view leaves out ${count(faces, "face")} of ${count(undrawn.length, "part")} that could not be drawn.`;
    remark(result.report, { kind: "left_out", text, differs: false });
  }
  const helpers = comparePieces(a.left ?? new Map(), b.left ?? new Map());
  if (helpers) remark(result.report, helpers);
  // Points this far apart can all lie outside a hole. The threshold hides a rim of it on both sides.
  if (look.apart > CLOSE) {
    const text = `On surfaces this large, a hole of up to ${Math.ceil(1.7 * look.apart + 2 * settings.tolerance)} mm could be missed.`;
    remark(result.report, { kind: "large_surface", text, differs: true });
  }
  const looks = compareLooks(a, b, result);
  if (looks) remark(result.report, looks);
  if (unchanged) result.report.same_triangles = true;
  if (merged) {
    result.report.notes.unshift("Combined surfaces. STL has no assembly hierarchy, so part counts are unavailable.");
    result.report.bom = [];
    result.report.geometry_bom = null;
  }
  return { ...result, timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
}
