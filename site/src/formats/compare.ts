import { setCoverage } from "../lib/coverage.ts";
import { Box3, Vector3 } from "three";
import { numericNoise, type Coordinates } from "../approx/precision.ts";
import { maxParts, maxTriangles } from "./limits.ts";
import { recolored } from "./colors.ts";
import { compareHelpers, compareUnmeasured } from "./helpers.ts";
import { doubt, fittingUnit } from "./doubts.ts";
import { records, type Document } from "./records.ts";
import { belowThreshold, byName, compareCounts, comparePieces, count, notCompared, perPart, remark, type Gap } from "./remarks.ts";
import { drawingReaders, pairReaders, robotReaders } from "./entries.ts";
import { matchJoints, matchShapes, robot } from "./robot.ts";
import { drawing } from "./drawing.ts";
import { dwgVersion, inDwg, sourceText, withoutLine } from "./dwg/dwg.ts";
import { isBinary } from "./dxf/binary.ts";
import { filledBlocks, lentUnit } from "./dwg/older.ts";
import { matchDrawings } from "./placements.ts";
import { raise, raiseLeft, tolerance, type Drawing } from "./entities.ts";
import { resolveOcctParams, type PrecisionTier } from "../approx/flatten.ts";
import { toolbox } from "./apertures.ts";
import { boardRemarks, closer, platingRows } from "./gerber/boardLayers.ts";
import { drillReader } from "./gerber/drill.ts";
import { gerberReader } from "./gerber/gerber.ts";
import { cutFileRemarks, plain, sameJoins } from "./mixed.ts";
import { formatForExtension, formatOf, lacksUnit, sizeError } from "./registry.ts";
import { approximateDiff, type Parsed, type ParsedPart, type SecondLook } from "../approx/diff.ts";
import { adaptivePrecision, counted, MB } from "./budget.ts";
import { defaults, ext, finest, kind, onlySdf, scaleBracket, validate, type Settings, type Unit } from "./settings.ts";
import { changedNumbers } from "./step/partNumbers.ts";
import { sameSplit } from "./sameSplit.ts";
import { nativeSphere, sameNativeSphere } from "./step/nativeSphere.ts";
import { renamed, trueTypes } from "./trueType.ts";
import { besideFreecad, model, rhinoModels, zUpDae, type Input, type Reader } from "./model.ts";
import { changedFacts } from "./ifc/ifc.ts";
import { compareLooks } from "./look.ts";
import { join } from "./parts.ts";
import { flatGapDetails, remeshed, SLACK } from "./remeshed.ts";
import { areaOf } from "./spread.ts";
import { changedHoles } from "./step/holes.ts";
import { exactFaces, solidsOf, untouched } from "./step/solids.ts";
import { CLOSE, surfaces, type Closeness } from "./surface.ts";
import { checkText } from "./damaged.ts";
import { drawingText, kicadText, xmlText } from "./text.ts";
import { laidOut, tellSheet, type Sheet } from "./sheet.ts";
import { sameDecimals, type Fewer } from "./fewer.ts";
import { sameTriangles } from "./triangles.ts";
import { nameCounter } from "./unfold.ts";
import { Damaged, unreadable, Unsupported } from "./unsupported.ts";
import type { Change } from "../types.ts";

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
const reads = (name: string) => ext(name).replace("stp", "step").replace("igs", "iges");

const far = (v: number) => Math.abs(v) > 1e18; // in mm, far beyond the last planet: damaged bytes

export function check(parsed: Parsed, name: string) {
  if (parsed.disabledItems && !parsed.parts.length) return;
  if (!parsed.parts.some((part) => part.index.length)) throw new Error(`No surface or solid was found in this ${ext(name).toUpperCase()} file. Export the part again.`);
  if (parsed.parts.length > maxParts) throw new Error("Choose an assembly with at most 5,000 parts.");
  let total = 0;
  const countName = nameCounter();
  for (const { index, positions, path } of parsed.parts) {
    countName(path);
    total += index.length;
    if (total > maxTriangles * 3) throw new Error("Choose a model with at most four million triangles.");
    if (
      !positions.length ||
      !index.length ||
      positions.length % 3 ||
      index.length % 3 ||
      !positions.every(Number.isFinite) ||
      index.some((i) => i >= positions.length / 3 || far(positions[3 * i]) || far(positions[3 * i + 1]) || far(positions[3 * i + 2]))
    )
      throw new Error("Invalid vertices or triangles. Export the file again.");
  }
}

// A file can hold vertices that no triangle uses. Nobody sees them, but they would stretch the
// bounding box and be measured.
export function dropUnused(p: ParsedPart) {
  const { positions, index } = p, count = positions.length / 3;
  const place = new Uint32Array(count); // plain loops, a mesh can have millions of triangles
  for (let i = 0; i < index.length; i++) place[index[i]] = 1;
  let kept = 0;
  for (let i = 0; i < count; i++) if (place[i]) place[i] = kept++;
  if (kept === count) return;
  p.positions = positions instanceof Float64Array ? new Float64Array(3 * kept) : new Float32Array(3 * kept);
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

export const boundsOf = (parts: ParsedPart[]) => {
  const box = new Box3();
  for (const p of parts) box.union(new Box3().setFromArray(p.positions));
  return box;
};
const across = (parts: ParsedPart[]) => boundsOf(parts).getSize(new Vector3()).length();

const same = <T>(value: T) => value;
const isShape = (c: Change) => !["metadata_changed", "hierarchy_changed", "quantity_changed"].includes(c.category);

// What the threshold hides in the parts that are not listed: a file without a unit may be drawn in
// metres, and a real edit is then a few thousandths of a millimetre.
function hidden(
  { parts: old, shift }: ReturnType<typeof approximateDiff>["compared"], b: Parsed, { report, scene }: Pick<ReturnType<typeof approximateDiff>, "report" | "scene">,
  tolerance: number, gaps: Map<Coordinates, number>, explained: Set<Coordinates>,
  sureOf: (a: ParsedPart, b: ParsedPart, shift: number[], mm: number) => number, same?: ReturnType<typeof untouched>,
  cacheCopies = true,
) {
  const changed = report.changes.filter(isShape), listed = new Set(changed.flatMap((c) => c.occ.base));
  const partsOf = (side: "base" | "head") => new Set(changed.flatMap((c) => c.occ[side].map((i) => scene[side][i].partOf)));
  const [before, after] = [partsOf("base"), partsOf("head")];
  const equal = (p: ArrayLike<number>, q: ArrayLike<number>) => p.length === q.length && Array.prototype.every.call(p, (n, i) => n === q[i]);
  const box = boundsOf(b.parts);
  // Rounding in the source files is no difference. In particular, do not treat
  // a fraction of a distant world coordinate as allowable error for double buffers.
  const found: Gap[] = [], known = new Map<string, number>();
  for (const [i, j] of scene.pairs) {
    const one = old[i], two = b.parts[j];
    if (listed.has(i) || (!shift.some(Boolean) && equal(one.positions, two.positions) && equal(one.index, two.index))) continue;
    const precise = one.positions instanceof Float64Array || two.positions instanceof Float64Array;
    const rounding = Math.max(tolerance / 1000, precise ? numericNoise(one.positions, two.positions) : 1e-5 * Math.max(box.min.length(), box.max.length()));
    const measure = surfaces(rounding, scene.pairs.length, undefined, undefined, 1);
    const mm = gaps.get(one.positions) ?? measure({ ...one }, { ...two }, shift)?.max_sample_mm ?? 0;
    // Another volume or area is a difference at any size.
    if (mm <= rounding && !explained.has(one.positions)) continue;
    // Where both files give the part the same numbers at the same place, only the triangles that were made here differ.
    if (same?.(one, two, shift)) continue;
    // Whether facets explain it is slow to find out. Copies with the same edit have the same answer.
    // For native CAD comparisons, skip this cache so a flat part never suppresses uncertainty on a distinct curved part.
    const copy = [one.index.length, two.index.length, mm.toPrecision(4)].join();
    const sure = explained.has(one.positions) ? 0
      : cacheCopies ? (known.get(copy) ?? sureOf(one, two, shift, mm)) : sureOf(one, two, shift, mm);
    if (cacheCopies && !explained.has(one.positions)) known.set(copy, sure);
    // Another body of its part is listed.
    const beside = (one.partOf !== undefined && before.has(one.partOf)) || (two.partOf !== undefined && after.has(two.partOf)) ? 1 : 0;
    found.push({ name: two.unnamed ? "" : scene.head[j].name, partOf: two.partOf, beside, mm, sure });
  }
  return found;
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
    if ((error instanceof Unsupported || error instanceof Damaged || constructor === Error) && !place && !message.startsWith("THREE.")) {
      if (ext(file.name) === "dwg") (error as Error).message = inDwg(message);
      else if (isBinary(file.bytes)) (error as Error).message = withoutLine(message);
      throw error;
    }
    const where = place ? ` The fault is at line ${place[1]}, character ${place[2]}.` : "";
    throw new Error(unreadable(ext(file.name), where), { cause: error });
  }
}

export type CompareOptions = {
  preParsed?: {
    base: Parsed & { linearDeflection?: number };
    head: Parsed & { linearDeflection?: number };
  };
  precisionTier?: PrecisionTier;
  mixedDeflection?: boolean;
  doubted?: Map<number, number>; // new parts by number, and how far a coarser reading put them from the old ones, in mm
};

const LOOKS = 30e6; // bytes of both files for a second look. Not a time: every computer has to give the same answer
const finer: Partial<Record<PrecisionTier, PrecisionTier>> = { coarse: "high", standard: "high", high: "ultra" };

// A curve is read only to within a certain distance, so a difference of that size can come from the reading. Before it
// is reported, both files are read again more finely: then such a difference shrinks, and an edit keeps its size.
export async function compare(...[old, now, ...rest]: Parameters<typeof compareOnce>) {
  const files = trueTypes(old, now), result = await compareClosely(files[0], files[1], ...rest);
  if (files.some(({ named }) => named)) result.report.file_types = [ext(files[0].name), ext(files[1].name)];
  for (const found of renamed(files)) remark(result.report, found);
  return result;
}

async function compareClosely(...[base, head, reader, settings = defaults, progress = () => {}, second, options]: Parameters<typeof compareOnce>) {
  const first = await compareOnce(base, head, reader, settings, progress, second, options);
  const { tessellationDeflectionMm: reach, precisionTier } = first.report.error_bounds ?? {}, tier = precisionTier && finer[precisionTier];
  if (!reach || !tier || options?.preParsed || base.bytes.length + head.bytes.length > LOOKS) return first;
  const doubted = new Map<number, number>();
  for (const { category, evidence, occ } of first.report.changes) {
    const mm = Number(evidence?.max_sample_mm);
    if (category === "geometry_modified" && !evidence?.mirrored && mm <= 4 * reach) for (const i of occ.head) doubted.set(i, mm);
  }
  if (!doubted.size) return first;
  progress("Looking closely at the changed parts…");
  const { limit, rhino } = reader, again: Reader = Object.assign(() => reader(), { rhino }, limit && { limit: { bytes: limit.bytes, over: () => "The finer reading needs too much memory." } });
  try {
    const result = await compareOnce(base, head, again, { ...settings, precision: tier }, () => {}, undefined, { ...options, precisionTier: tier, doubted });
    result.timing.readMs += first.timing.readMs + first.timing.diffMs;
    return result;
  } catch (error) {
    console.warn(error);
    return first;
  }
}

// Reads both files with one reader, the old one first, and compares what it found.
export type Run = <T>(
  read: (file: Input, side: "base" | "head") => T | Promise<T>, diff: (a: T, b: T) => ReturnType<typeof records>,
) => Promise<ReturnType<typeof records> & { timing: { readMs: number; diffMs: number } }>;

type Reading = {
  drawing: Drawing; text: string;
  again: (sheet?: Sheet, placeless?: boolean, fewer?: Fewer) => Drawing;
  readIn?: (unit: Unit | number) => Reading; // a DXF or DWG in another unit
};

async function compareOnce(
  base: Input,
  head: Input,
  reader: Reader,
  settings: Settings = defaults,
  progress = (message: string) => {},
  second?: (spent: number) => Promise<Parsed>, // the new file, if another reader has it. How long the old one took, in ms
  options?: CompareOptions,
) {
  const start = performance.now();
  validate(settings);
  const family = kind(base.name);
  if (family !== kind(head.name) && /schematic$/.test(family) && /schematic$/.test(kind(head.name)))
    throw new Unsupported("One schematic is from KiCad and the other one from Eagle. Choose two from the same program.");
  if (family !== kind(head.name)) throw new Error("Select two models, two robot descriptions, two drawings, two GDSII layouts, or two boards or two schematics from the same program.");
  if (onlySdf(base.name, head.name)) throw new Unsupported(onlySdf(base.name, head.name));
  for (const file of [base, head]) {
    if (!file.bytes.length) throw new Error("Choose non-empty files.");
    const error = sizeError({ name: file.name, size: file.bytes.length });
    if (error) throw new Error(error);
    if (new TextDecoder().decode(file.bytes.subarray(0, 50)).startsWith("version https://git-lfs.github.com/"))
      throw new Error("Resolve the Git LFS pointer before comparing.");
  }
  if (family !== "model") {
    const run: Run = async (read, diff) => {
      const a = await readable(base, () => read(base, "base")),
        b = await readable(head, () => read(head, "head"));
      const parsed = performance.now();
      const result = diff(a, b);
      setCoverage(result.report, family === "robot" ? "robot" : "drawing");
      return { ...result, timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
    };
    if (family === "robot") {
      const [old, now] = [base, head].map(({ name }) => robotReaders[ext(name)]);
      const match = (old ?? now)?.match ?? ((a: Document, b: Document) => matchShapes(a, matchJoints(a, b)));
      return run(({ bytes }, side) => ((side === "base" ? old : now)?.read ?? robot)(xmlText(bytes)), (a, b) => {
        const result = records(a, match(a, b)), other = compareUnmeasured(a.unmeasured, b.unmeasured);
        if (other) remark(result.report, other);
        const unopened = a.unopened ?? b.unopened;
        if (unopened) remark(result.report, { kind: "not_compared", text: unopened, differs: false });
        return result;
      });
    }
    if (pairReaders[family]) return pairReaders[family](run);
    const layers = new Map<string, string>(); // the old file is read first, so its spelling is shown
    const [before, after] = [base, head].map((file) => formatForExtension(ext(file.name))!.name), mixed = before !== after || dwgVersion(base.bytes) !== dwgVersion(head.bytes) && before === "AutoCAD DWG";
    const readers = { base: drawingReaders[ext(base.name)], head: drawingReaders[ext(head.name)] };
    const cut = before !== after && !!(readers.base ?? readers.head); // those sort lines in their own way
    const layer = [before, after].some((name) => name === "Gerber" || name === "Excellon drill"), toolOf = toolbox(), drilled = before === "Excellon drill"; // of a circuit board
    if (mixed && layer) throw new Error("Compare a Gerber file with another Gerber file, and a drill file with another drill file.");
    let page: number | undefined; // two SVGs count from the page of the old one
    return run(
      async (file, side): Promise<Reading> => {
        const type = side === "base" ? before : after;
        if (layer) {
          const again = (type === "Gerber" ? gerberReader : drillReader)(checkText(drawingText(file.bytes), type), toolOf);
          return { drawing: again(), text: "", again };
        }
        if (readers[side]) {
          const read = readers[side](file.bytes), counted = page;
          const again = (sheet?: Sheet, placeless?: boolean) => (cut ? plain : same)(read(sheet, placeless, counted));
          const drawing = again();
          page = drawing.page;
          return { drawing, text: "", again };
        }
        const text = await sourceText(file, reader);
        const readIn = (unit: Unit | number): Reading => {
          const again = (sheet?: Sheet, placeless?: boolean, fewer?: Fewer) =>
            (cut ? plain : same)(drawing(text, unit, sheet, placeless, fewer, layers));
          return { drawing: again(), text, again, readIn };
        };
        return readIn(settings[side]);
      },
      (old, now) => {
        const bytes: [Uint8Array, Uint8Array] = [base.bytes, head.bytes], lent = lentUnit([old.drawing, now.drawing], bytes, settings);
        if (lent?.mm) {
          try {
            if (lent.side) now = now.readIn!(lent.mm);
            else old = old.readIn!(lent.mm);
          } catch (error) {
            (error as Error).message = inDwg((error as Error).message);
            throw error;
          }
        }
        let rounding: ReturnType<typeof closer> | undefined;
        if (layer) {
          const { again } = old, near = (drawing: Drawing, moved: boolean) => (rounding = closer(drawing, now.drawing, moved)).drawing;
          old = { ...old, drawing: near(old.drawing, false), again: (sheet) => near(again(sheet), !!sheet) };
        }
        const rounded = sameDecimals(old, now), laid = rounded ? { ...rounded, found: undefined } : laidOut(old, now), { found } = laid;
        const [a, b] = cut ? sameJoins(laid.a, laid.b) : [laid.a, laid.b];
        // With one height in each, both are flat. Otherwise the heights count, unless the other type has none.
        const several = [old, now].some(({ drawing }) => drawing.several), heights = [old, now].map(({ drawing }) => +(drawing.height ?? 0).toFixed(3));
        if (several && !cut) raise([a, b, old.drawing, now.drawing]);
        if (!cut && (several || heights[0] === heights[1])) raiseLeft([a, b]);
        const paired = matchDrawings(a, b), from = rounded ? old.drawing : a;
        const result = records(from, drilled ? platingRows(from, b, paired) : paired),
          left = mixed ? undefined : comparePieces(a.left, b.left, !found?.turn && !found?.mirrored);
        result.report.threshold_mm = tolerance;
        for (const text of [lent?.text, filledBlocks(bytes, result.report.changes)]) if (text) remark(result.report, { kind: "not_compared", text, differs: false });
        if (found) tellSheet(result, found);
        if (rounding?.count) {
          const { count: n, most } = rounding, one = n === 1;
          const text = `${count(n, "shape")} ${one ? "differs" : "differ"} only by the rounding of the files, by ${+most.toPrecision(2)} mm or less, and ${one ? "is" : "are"} not listed. An edit as small as this would not show.`;
          remark(result.report, { kind: "fewer_decimals", text, differs: true });
        }
        if (rounded) {
          const { side, count: n, most } = rounded;
          const text = `The ${side} file has fewer decimals. ${count(n, "shape")} ${n === 1 ? "differs" : "differ"} only by that, up to ${+most.toPrecision(2)} mm, and ${n === 1 ? "is" : "are"} not listed. An edit as small as this would not show.`;
          remark(result.report, { kind: "fewer_decimals", text, differs: true });
        }
        if (left) remark(result.report, left);
        // Two file types or versions of DWG write the same text in their own way, so then it is only counted.
        const [was, is] = [old, now].map(({ drawing: { skipped, left } }) =>
          (mixed ? new Map([...skipped, ...[...left].map(([noun, list]) => [noun, list.length] as const)]) : skipped));
        const skipped = notCompared(was, is);
        if (skipped) remark(result.report, skipped);
        if (several && cut) remark(result.report, {
          kind: "not_compared", text: "There are shapes at several heights. They are compared as flat.", differs: false,
        });
        if (!several && heights[0] !== heights[1]) remark(result.report, {
          kind: "not_compared", text: `The old drawing lies at a height of ${heights[0]} mm and the new one at ${heights[1]} mm. They are compared as flat.`, differs: true,
        });
        for (const said of cutFileRemarks(old.drawing, now.drawing, cut)) remark(result.report, said);
        if (layer) for (const said of boardRemarks(a, b, [base.name, head.name])) remark(result.report, said);
        if ([base, head].every(({ name }) => ext(name) === "dwg")) result.report.notes = result.report.notes?.map(inDwg);
        result.scene.flat = true;
        return result;
      },
    );
  }
  const reading = (side: string, file: Input) =>
    progress(`Reading the ${side} revision…` + (file.bytes.length > 8e6 && formatOf(file.name)?.group === "cad" ? " A file of this size can take some minutes." : ""));
  // Two readers at the same time can run out of memory where one does not. What they could not read is read here
  // when they are done.
  const beside = async (read: () => Promise<Parsed>) => {
    const parsed = await read().catch((error) => void console.warn(error));
    return parsed && (parsed.parts.length || parsed.disabledItems) && !parsed.short ? parsed : undefined;
  };
  const mode = settings.precision ?? "standard";
  const precision = mode === "auto"
    ? adaptivePrecision(counted(base), counted(head), undefined, {
      mode,
      ...(reader.limit && { maxMemoryMb: reader.limit.bytes / MB }),
    })
    : { tier: mode, params: resolveOcctParams(mode), reason: `Explicit ${mode} precision requested.` };
  let a: Parsed & { linearDeflection?: number };
  let b: Parsed & { linearDeflection?: number };
  const rhino = [base, head].every((f) => ext(f.name) === "3dm");
  if (rhino) reading("old", base);
  const both = rhino ? await readable(base, () => rhinoModels([base, head], reader)) : undefined; // equal objects get the same mesh
  const ready = both ? { base: both[0], head: both[1] } : options?.preParsed;
  if (ready) {
    a = ready.base;
    check(a, base.name);
    a.parts.forEach(dropUnused);
    b = ready.head;
    check(b, head.name);
    b.parts.forEach(dropUnused);
  } else {
    reading("old", base);
    // A Z-up DAE beside a file that is Z-up as written keeps its own coordinates. Beside any other it stands
    // upright, as such files do.
    const asWritten = (file: Input, other: Input) => ext(file.name) === "dae" &&
      (ext(other.name) === "dae" ? zUpDae(other.bytes) : !!formatOf(other.name)?.zUp);
    const both = besideFreecad(base, head);
    const readOld = () => model(base, settings.base, reader, precision.params, asWritten(base, head), both?.[0]);
    const old = second && (await beside(readOld)), spent = performance.now() - start;
    if (second) reading("new", head);
    const now = second && (await beside(() => second(spent)));
    a = old ?? (await readable(base, readOld));
    check(a, base.name);
    a.parts.forEach(dropUnused);
    if (!second) reading("new", head);
    b = now ?? (await readable(head, () => model(head, settings.head, reader, precision.params, asWritten(head, base), both?.[1])));
    check(b, head.name);
    b.parts.forEach(dropUnused);
  }
  const unchanged = [base, head].every((f) => formatOf(f.name)?.printed) && sameTriangles(a, b);
  const merged = (formatOf(base.name)?.single && b.parts.length > 1) || (formatOf(head.name)?.single && a.parts.length > 1);
  if (merged) {
    if (a.parts.length > 1) combine(a);
    if (b.parts.length > 1) combine(b);
  }
  const heaps = [a, b].filter((file) => file.loose === "apart");
  if ([a, b].every((file) => file.loose)) {
    // Where all surfaces of one file are one part, those of the other one are no parts either.
    if (heaps.some((file) => file.parts.length === 1)) [a, b].forEach(combine);
    [a.parts, b.parts] = sameSplit([a.parts, b.parts]);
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
  const hint = doubt(a, b);
  const look: Closeness = { apart: 0, gaps: new Map() };
  const pairs = Math.min(a.parts.length, b.parts.length), area = b.parts.reduce((sum, p) => sum + areaOf(p), 0);
  // Whether facets explain a difference takes long to find out, so there is a limit for the whole model.
  const points = Math.max(2000, Math.min(20000, Math.floor(500000 / pairs))), explained = new Set<Coordinates>();
  // The triangles of STEP, IGES and BREP files are made here. They follow flat faces exactly. At a curve, most
  // of all a free-form one, they can be off by any small amount, so they leave a doubt there.
  const ours = [base, head].filter((f) => formatOf(f.name)?.group === "cad").length, exact = ours > 0;
  const defA = (a as { linearDeflection?: number }).linearDeflection;
  const defB = (b as { linearDeflection?: number }).linearDeflection;
  const bothCadKnown = ours === 2 && defA !== undefined && defB !== undefined;
  const deflectionsAgree = bothCadKnown && defA === defB;
  const usedDeflection = bothCadKnown ? Math.max(defA, defB) : undefined;
  const doubted = new Map(Array.from(options?.doubted ?? [], ([i, mm]) => [b.parts[i]?.positions, mm]));
  let left = 1000000; // triangles
  const facets = (one: ParsedPart, two: ParsedPart, shift: number[], distance: boolean, slack = 0) => {
    left -= (one.index.length + two.index.length) / 3;
    return left < 0 ? undefined : remeshed(one, two, shift, points, distance, slack, usedDeflection);
  };
  const lookAtFacets = (...[one, two, shift, sampled, meanGap, moved]: Parameters<SecondLook>) => {
    // A deviation witnessed between two coplanar polygon meshes is a change
    // in the uploaded surfaces, even if area sampling missed it. Do not
    // reinterpret a planar polygon opening as a curved tessellation artifact.
    if (sampled?.surface_planar === 1 && Number(sampled.surface_lower_mm) > settings.tolerance &&
      [base, head].every((f) => formatOf(f.name)?.triangles)) return sampled as Record<string, number>;
    const found = facets(one, two, shift, !sampled, moved ? SLACK : 0);
    if (!found || found.gap < meanGap || (sampled && !found.explained)) return;
    const before = usedDeflection && doubted.get(two.positions);
    if (!sampled && before && found.gap <= 2 * usedDeflection && found.gap < 0.6 * before) {
      explained.add(one.positions);
      return "same";
    }
    if (!found.explained) return { max_sample_mm: found.gap, threshold_mm: settings.tolerance, samples: found.samples };
    // The threshold says nothing about a part that is hardly larger than it.
    if (sampled || found.gap > Math.min(settings.tolerance, across([one]) / 20)) return "unclear";
    explained.add(one.positions);
    return "same";
  };
  // The triangles of a STEP file are made here. Before they call a part changed, the exact faces in both files count.
  const solids = [base, head].every((f) => /\.ste?p$/i.test(f.name)) ? solidsOf(base.bytes, head.bytes) : undefined;
  const faces = solids && exactFaces(solids), edited = new Map<Coordinates, [ParsedPart, ParsedPart, number[]]>();
  // A verified standalone analytic sphere has no observable pole direction.
  // Restrict this exact proof to the original world-space occurrences; a
  // different radius, translated center, assembly or unverified surface takes
  // the ordinary path.
  const equalSphere = sameNativeSphere(nativeSphere(base, a, settings.base), nativeSphere(head, b, settings.head));
  const exactSphere = (one: ParsedPart, two: ParsedPart, shift: number[]) =>
    equalSphere && one.positions === a.parts[0]?.positions && two.positions === b.parts[0]?.positions && !shift.some(Boolean);
  const lookAgain: SecondLook = (one, two, shift, ...rest) => {
    if (exactSphere(one, two, shift)) {
      look.gaps.set(one.positions, 0);
      return { exact: "here" };
    }
    if (equalSphere) return;
    const seen = lookAtFacets(one, two, shift, ...rest), exact = seen === "same" ? undefined : faces?.(one, two, shift);
    if (exact === undefined) {
      edited.set(two.positions, [one, two, shift]);
      return seen;
    }
    look.gaps.set(one.positions, 0);
    return { exact };
  };
  const surface = surfaces(settings.tolerance, pairs, area, look);
  const { opened, compared, ...result } = approximateDiff(a, b, undefined, (one, two, shift, quick) => {
    if (exactSphere(one, two, shift)) {
      look.gaps.set(one.positions, 0);
      two.gap = 0;
      return;
    }
    if (equalSphere) {
      two.gap = Infinity;
      return { max_sample_mm: Infinity, threshold_mm: settings.tolerance, samples: 0 };
    }
    return surface(one, two, shift, quick);
  }, lookAgain, exactSphere);
  for (const change of result.report.changes) {
    const pair = change.category === "geometry_modified" && !change.evidence?.mirrored && edited.get(b.parts[change.occ.head[0]]?.positions);
    const { meshes, base: before, head: after } = result.scene, mm = Number(change.evidence?.max_sample_mm);
    // Nothing of a tiny part may reach the threshold. Without marks all of it would look changed.
    const bare = pair && mm <= settings.tolerance && [before[change.occ.base[0]], after[change.occ.head[0]]].map(({ g }) => meshes[g]);
    if (bare && bare.every((mesh) => !mesh.changedFaces)) {
      const [one, two] = [{ ...pair[0] }, { ...pair[1] }];
      surfaces(mm / 4, 1)(one, two, pair[2]);
      [one, two].forEach(({ changedFaces, outline }, i) => Object.assign(bare[i], { changedFaces, outline }));
    }
    const said = pair && solids && changedHoles(solids)(...pair);
    if (said) change.evidence = { ...change.evidence, round_faces: said.faces, ...(said.others && { other_changes: true }) };
  }
  result.report.threshold_mm = settings.tolerance;
  const extentMm = Math.max(across(a.parts), across(b.parts));
  const bracket = scaleBracket(extentMm);
  let sourcePrecisionMm = 0;
  let numericalErrorMm = 0;
  for (const p of [...a.parts, ...b.parts]) {
    let reach = 0;
    for (const v of p.positions) reach = Math.max(reach, Math.abs(v));
    const isF64 = p.positions instanceof Float64Array;
    sourcePrecisionMm = Math.max(sourcePrecisionMm, reach * (isF64 ? 0.5 * Number.EPSILON : 2 ** -24));
    numericalErrorMm = Math.max(numericalErrorMm, reach * (isF64 ? 8 * Number.EPSILON : 2 ** -23));
  }
  const effectiveTier = options?.precisionTier ?? precision.tier;
  const effectiveTierDeflection = resolveOcctParams(effectiveTier).linearDeflection;
  result.report.error_bounds = {
    sourcePrecisionMm,
    numericalErrorMm,
    significanceThresholdMm: settings.tolerance,
    scaleBracket: bracket.name,
    ...(usedDeflection !== undefined && {
      tessellationDeflectionMm: usedDeflection,
      ...(deflectionsAgree && usedDeflection === effectiveTierDeflection && !options?.mixedDeflection && {
        precisionTier: effectiveTier,
      }),
    }),
  };
  result.report.notes = [
    "Approximate mesh comparison. Surface threshold " +
      settings.tolerance +
      " mm. Shape and placement use separate tolerances.",
  ];
  if ([base, head].some((f) => lacksUnit(f.name)))
    result.report.notes.push("Units for unitless geometry · old " + settings.base + " · new " + settings.head + ".");
  if (hint) remark(result.report, { kind: "check_files", text: hint.text, differs: false });
  const fits = hint?.larger && fittingUnit(hint.larger, hint.times!, settings, { base: lacksUnit(base.name), head: lacksUnit(head.name) });
  const others = result.report.changes.some(isShape);
  const sureOf = (one: ParsedPart, two: ParsedPart, shift: number[], mm: number) => {
    if (!exact) return facets(one, two, shift, false)?.explained === false ? mm : 0;
    if (!bothCadKnown) return 0;
    const { gap, allFlat } = flatGapDetails(one, two, shift, usedDeflection);
    return allFlat && gap >= 2 * finest && gap + Math.max(1e-5, 1e-4 * mm) >= mm ? gap : 0;
  };
  const observedGaps = hidden(compared, b, result, settings.tolerance, look.gaps, explained, sureOf, solids && untouched(solids), !exact);
  const cadUnverified = exact && observedGaps.some((gap) => !gap.sure);
  const gaps = perPart(observedGaps);
  if (gaps.length) {
    const model = lacksUnit(head.name) && !others ? { size: across(b.parts), unit: settings.head } : undefined;
    // A CAD surface sampled from its tessellation can be farther away than the
    // observed gap. Where the mesh difference is itself uncertain, do not assert
    // that the native revision is below the selected threshold (#357).
    const source = ours === 2 ? "source CAD" : "source geometry";
    const text = belowThreshold(gaps, settings.tolerance, others, exact || look.apart <= CLOSE, model, cadUnverified, source);
    const parts = pairs > 1 && gaps.some((gap) => gap.name) && { parts: byName(gaps) };
    remark(result.report, { kind: cadUnverified ? "cad_threshold_unverified" : "below_threshold", text, differs: true, ...parts });
  }
  const listed = new Set(result.report.changes.filter(isShape).flatMap((c) => c.occ.head));
  const data = result.scene.pairs.filter(([i, j]) => a.parts[i].data !== undefined && b.parts[j].data !== undefined && a.parts[i].data !== b.parts[j].data && !listed.has(j)).length;
  if (data && !result.report.registration) {
    const text = `The surface data of ${count(data, "object")} ${data === 1 ? "differs" : "differ"}, but the saved meshes show no change above the threshold.`;
    remark(result.report, { kind: "not_compared", text, differs: true });
  }
  // An edit does this, but so can other rounding in an export, so it is not a change of shape.
  if (opened && !exact) {
    const text = `${count(opened, "part")} ${opened === 1 ? "is no longer a closed mesh" : "are no longer closed meshes"}: faces are missing, turned inside out or do not meet.`;
    remark(result.report, { kind: "open_mesh", text, differs: true });
  }
  const alike = reads(base.name) === reads(head.name); // another format often has other colors for the same model
  const numbers = alike && reads(head.name) === "step" && changedNumbers(base.bytes, head.bytes);
  const colors = alike ? recolored(a, b, result.scene, result.report.changes, compared.laid, settings.tolerance) : { found: [], open: 0 };
  const facts = changedFacts(a, b, result.scene);
  const details = [
    ...[...colors.found, ...facts.found].map((change) => ({ level: "part", ...change })),
    ...(numbers ? [{ level: "file", ...numbers }] : []),
  ];
  if (details.length) {
    result.report.changes.push(...details);
    for (const { category } of details) result.report.counts[category] = (result.report.counts[category] ?? 0) + 1;
  }
  if (facts.left) remark(result.report, facts.left);
  if (colors.open) {
    const text = `Whether the same colors are on other faces of ${count(colors.open, "part")} was not compared.`;
    // Most of these parts are listed as reshaped or turned. Beside a list this is a detail for the Report tab.
    if (result.report.changes.length) result.report.notes.push(text);
    else remark(result.report, { kind: "left_out", text, differs: false });
  }
  const heap = a.parts.length === 1 && b.parts.length === 1;
  if (heaps.some(({ parts }) => heap || parts.some((p) => p.painted?.length === 1))) {
    const which = heaps.length === 2 ? "Both files hold" : `The ${heaps[0] === a ? "old" : "new"} file holds`;
    const text = `${which} loose surfaces that do not meet, so ${heap ? "all parts read as one" : "some surfaces read as parts of their own"}.`;
    remark(result.report, { kind: "loose_surfaces", text, differs: false });
  }
  const moved = Math.max(...[a, b].map((file) => file.places?.filter(Boolean).length ?? 0));
  if (moved) {
    const text = `${count(moved, "solid")} in an IGES file ${moved === 1 ? "has" : "have"} a place of ${moved === 1 ? "its" : "their"} own that was not read, so ${moved === 1 ? "it" : "they"} can be drawn in the wrong place and moves can be missed.`;
    remark(result.report, { kind: "not_compared", text, differs: a.places?.join() !== b.places?.join() });
  }
  const undrawn = notDrawn(result.scene);
  if (undrawn.length) {
    result.report.undrawn = undrawn;
    const faces = undrawn.reduce((sum, { base, head }) => sum + Math.max(base, head), 0);
    const text = `The 3D view leaves out ${count(faces, "face")} of ${count(undrawn.length, "part")} that could not be drawn.`;
    remark(result.report, { kind: "left_out", text, differs: false });
  }
  const disabledBefore = a.disabledItems ?? 0, disabledAfter = b.disabledItems ?? 0;
  if (disabledBefore || disabledAfter) {
    remark(result.report, { kind: "printable_items", differs: disabledBefore !== disabledAfter,
      text: `Build items disabled for printing: ${disabledBefore} before, ${disabledAfter} after.` });
  }
  const helpers = compareHelpers(a.helpers, b.helpers);
  if (helpers) remark(result.report, helpers);
  const unmeasured = compareUnmeasured(a.unmeasured, b.unmeasured);
  if (unmeasured) remark(result.report, unmeasured);
  const half = Math.max(a.hidden ?? 0, b.hidden ?? 0);
  if (half) {
    const text = `${count(half, "object")} ${half === 1 ? "is" : "are"} hidden in one of the files and ${half === 1 ? "was" : "were"} compared as well.`;
    remark(result.report, { kind: "left_out", text, differs: false });
  }
  for (const text of new Set([a.warning, b.warning])) if (text) remark(result.report, { kind: "left_out", text, differs: false });
  if (a.gltfScenes || b.gltfScenes) {
    const selections = [a, b].flatMap((p, i) => p.gltfScenes ?
      [`Only scene ${p.gltfScenes.selected + 1} of ${p.gltfScenes.total} in the ${i ? "new" : "old"} file was compared.`] : []);
    remark(result.report, { kind: "not_compared", differs: true,
      text: selections.join(" ") + " Other glTF scenes were not compared, so changes in them cannot be ruled out." });
  }
  // Bounded verification can leave a candidate surface fit unsettled, either
  // by hitting its work limit or due to ambiguous multiplicity. Never present
  // that as no difference.
  if (look.unverified?.size) {
    const text = "Some triangle regions could not be verified at the selected surface threshold.";
    remark(result.report, { kind: "large_surface", text, differs: true });
  }
  // Points this far apart can all lie outside a hole. The threshold hides a rim of it on both sides.
  if (look.apart > CLOSE) {
    const text = `On surfaces this large, a hole of up to ${Math.ceil(1.7 * look.apart + 2 * settings.tolerance)} mm could be missed.`;
    remark(result.report, { kind: "large_surface", text, differs: true });
  }
  const looks = compareLooks(a, b, result);
  if (looks) remark(result.report, looks);
  // Where colors are not read, nobody may think that they are the same.
  const colored = !alike && [a, b].every(({ parts }) => parts.some((p) => p.painted?.some(({ color }) => color)));
  const unread = a.unread ?? b.unread, equal = unread && (sameBytes(base.bytes, head.bytes) || (unread.text !== null && a.unread?.text === b.unread?.text));
  if (!result.report.changes.length && !result.report.remarks?.some((r) => r.differs) && (colored || (unread && !equal)))
    remark(result.report, { kind: "left_out", text: (unread?.what ?? "Colors") + " were not compared.", differs: false });
  if (unchanged) result.report.same_triangles = true;
  if (merged) {
    result.report.notes.unshift("Combined surfaces. STL and PLY have no assembly hierarchy, so part counts are unavailable.");
    result.report.bom = [];
    result.report.geometry_bom = null;
  }
  setCoverage(result.report, "mesh");
  return { ...result, fits, timing: { readMs: parsed - start, diffMs: performance.now() - parsed } };
}
