// The memory that one comparison may take. It is the smallest of three numbers: what the two files should need, a share
// of the device's memory where the browser reports it, and a maximum that is lower on phones and tablets. Only the CAD
// kernel is held to it for now: it is the part that can take 2 GB for a file of 2 KB. All sizes are in MB.
import { resolveOcctParams, type PrecisionMode, type PrecisionTier, type TessellationParams } from "../approx/flatten.ts";
import { ext } from "./settings.ts";

export const MB = 2 ** 20;
// What the kernel should need for one STEP file. Its faces decide, not its size: about 110 KB each. In 156 real files
// from 6 KB to 70 MB the kernel took 0.63 to 1.04 of this. It grows by a fifth at a time, so nothing can be closer.
const START = 30, FOR_FACE = 0.1, FOR_RECORD = 0.0004;
// IGES and BREP have only their size. In the 57 files that were measured, all under 5 MB, a MB took up to about this
// much. The low end is a guess, so that such a pair is seldom refused.
// Both Rhino files are read at once. In real files over 1 MB the reader took up to 6 times the size of one.
// IFC files have their own reader. In 180 of them it took 2 to 8 MB for each MB, and 33 in one with 1,500 steel parts.
const FOR_MB: Record<string, number> = { igs: 30, iges: 30, brep: 120, fcstd: 40, "3dm": 8, ifc: 8 }, LEAST_FOR_MB = 4;
// A FreeCAD file is packed, and one detailed part can fill it. In 59 real files up to 12 MB the kernel took up to 530 MB
// for 1.4 MB, and never more than 656 MB.
const FIRST_MB = 400, FIRST = 2;
// What a comparison takes from the device: the page with the kernel's code and what it keeps, then for each MB of the
// kernel, then for each MB of both files. Apple's engine, which is the only one on its phones and tablets, takes far
// more. Its Linux build took 0.75 to 1.07 of these numbers for eleven STEP pairs, ten of them real. No phone was measured.
const USUAL = [300, 1, 6], APPLE = [360, 4, 14];
// A file may take this many times what it should need. Above 100 MB no STEP file needed less than 0.77 of it, and what
// needs more than a device has at this low end is not started.
const ROOM = 1.5, LOW = 0.75;
// Half of the memory that the browser reports, which is in GB, rounded and seldom above 8. And the least that it gives.
const SHARE = 500, LEAST = 450;
// The most on a computer, and on a phone or tablet, where the system closes a page that takes too much. The second is
// a careful guess.
const COMPUTER = 3500, PHONE = 800;
// The kernel cannot use more, whatever the device has.
const READER = 2048;

export type Device = { memory?: number; touch: boolean; touches: number; apple: boolean };
// `kernel` is what the kernel should need for the file, and `low` the least that it could need.
export type Counted = { type: string; mb: number; kernel: number; low: number; faces?: number; curvedFaces?: number };
type Side = "old" | "new";

const space = (byte: number) => byte === 32 || (byte >= 9 && byte <= 13);
const FACES = ["ADVANCED_FACE", "FACE_SURFACE"].map((word) => [...word].map((letter) => letter.charCodeAt(0)));
// RECTANGULAR_TRIMMED_SURFACE is intentionally conservative: it may trim a planar or curved basis surface.
const CURVED_SURFACES = [
  "CYLINDRICAL_SURFACE",
  "CONICAL_SURFACE",
  "SPHERICAL_SURFACE",
  "TOROIDAL_SURFACE",
  "DEGENERATE_TOROIDAL_SURFACE",
  "BEZIER_SURFACE",
  "QUASI_UNIFORM_SURFACE",
  "UNIFORM_SURFACE",
  "B_SPLINE_SURFACE",
  "B_SPLINE_SURFACE_WITH_KNOTS",
  "SURFACE_OF_REVOLUTION",
  "SURFACE_OF_LINEAR_EXTRUSION",
  "SWEPT_SURFACE",
  "OFFSET_SURFACE",
  "RECTANGULAR_TRIMMED_SURFACE",
  "RATIONAL_B_SPLINE_SURFACE",
].map((word) => [...word].map((letter) => letter.charCodeAt(0)));
const matchesAt = (bytes: Uint8Array, start: number, words: number[][]) =>
  words.some((word) => {
    for (let k = 0; k < word.length; k++) if (bytes[start + k] !== word[k]) return false;
    const after = bytes[start + word.length];
    return after === undefined || after === 40 || after === 41 || space(after);
  });
const hasCurvedSurface = (bytes: Uint8Array, start: number, scan: { unclosed: boolean }) => {
  if (matchesAt(bytes, start, CURVED_SURFACES)) return true;
  if (bytes[start] !== 40 || scan.unclosed) return false;
  // Complex STEP surface instance, e.g. #10 = (BOUNDED_SURFACE()B_SPLINE_SURFACE(...)...);
  let inQuote = false, tokenStart = true, parenDepth = 1;
  for (let i = start + 1; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 39) { inQuote = !inQuote; tokenStart = false; continue; }
    if (inQuote) continue;
    if (b === 59) return false;
    if (b === 40) { parenDepth++; tokenStart = true; continue; }
    if (b === 41) {
      parenDepth--;
      if (parenDepth === 0) return false;
      tokenStart = parenDepth === 1;
      continue;
    }
    if (space(b)) { tokenStart = parenDepth === 1; continue; }
    if (tokenStart && parenDepth === 1) {
      if (matchesAt(bytes, i, CURVED_SURFACES)) return true;
      tokenStart = false;
    }
  }
  scan.unclosed = true;
  return false;
};
// The records of a STEP file, its faces, and its curved surface definitions, counted in the text: "#12 = ADVANCED_FACE(".
export function stepCounts(bytes: Uint8Array) {
  let records = 0, faces = 0, curvedFaces = 0;
  const scan = { unclosed: false };
  for (let at = bytes.indexOf(61); at >= 0; at = bytes.indexOf(61, at + 1)) {
    let i = at - 1;
    while (space(bytes[i])) i--;
    const digits = i;
    while (bytes[i] >= 48 && bytes[i] <= 57) i--;
    if (i === digits || bytes[i] !== 35) continue;
    records++;
    let start = at + 1;
    while (space(bytes[start])) start++;
    if (FACES.some((word) => word.every((letter, k) => bytes[start + k] === letter))) faces++;
    else if (hasCurvedSurface(bytes, start, scan)) curvedFaces++;
  }
  return { records, faces, curvedFaces };
}

export function counted({ name, bytes }: { name: string; bytes: Uint8Array }): Counted {
  const type = ext(name), mb = bytes.length / MB;
  if (/^ste?p$/.test(type)) {
    const { records, faces, curvedFaces } = stepCounts(bytes), kernel = START + FOR_FACE * faces + FOR_RECORD * records;
    return { type, mb, faces, curvedFaces, kernel, low: Math.max(START, LOW * kernel) };
  }
  if (!(type in FOR_MB)) return { type, mb, kernel: 0, low: 0 };
  return { type, mb, kernel: START + FOR_MB[type] * mb + (type === "fcstd" ? (FIRST_MB - FOR_MB[type]) * Math.min(mb, FIRST) : 0), low: START + LEAST_FOR_MB * mb };
}

const size = (mb: number) => (mb < 1 ? `${Math.ceil(mb * 1024)} KB` : mb < 1000 ? `${Math.round(mb)} MB` : `${+(mb / 1000).toFixed(1)} GB`);
const about = (n: number) => (+n.toPrecision(2)).toLocaleString("en-US");
const faceWord = (n: number) => (n === 1 ? "1 face" : `${n.toLocaleString("en-US")} faces`);
const SPLIT = "Export the changed subassembly from both revisions";

type Plan = { refuse: string } | { refuse?: undefined; kernel: number; both: boolean; stopped: (side: Side) => string };

export function deviceBudget(device: Device) {
  // Safari and Firefox do not say how much memory there is, and an iPad says that it is a Mac.
  const small = device.touch || (device.memory === undefined && device.touches > 1);
  const [page, forKernel, forMb] = small && device.apple && device.memory === undefined ? APPLE : USUAL;
  const limit = Math.min(small ? PHONE : COMPUTER, device.memory === undefined ? Infinity : Math.max(LEAST, SHARE * device.memory));
  return { small, page, forKernel, forMb, limit };
}

export function batchMemoryMessage(device: Device) {
  return `This batch and the current review may exceed this device's estimated ${size(deviceBudget(device).limit)} comparison memory budget. Compare fewer revisions at a time or try a larger device.`;
}

// The batch reader can refuse a pair even before inspecting its CAD records
// when the existing budget cannot fit the files and the minimum possible reader.
// Do not estimate STEP face counts from file size or change the later budget.
export function assertCadBatchInputMemory(base: { name: string; size: number }, head: { name: string; size: number },
    device: Device, residentBytes: number) {
  if (![base.size, head.size].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isFinite(residentBytes) || residentBytes < 0) return;
  const low = (file: { name: string; size: number }) => {
    const type = ext(file.name);
    if (/^ste?p$/.test(type)) return START;
    return Object.hasOwn(FOR_MB, type) ? START + LEAST_FOR_MB * (file.size / MB) : 0;
  };
  const least = Math.max(low(base), low(head));
  if (!least) return;
  const { page, forKernel, forMb, limit } = deviceBudget(device);
  if (!Number.isFinite(limit)) return;
  const mb = base.size / MB + head.size / MB;
  const available = (limit - page - forMb * mb - residentBytes / MB) / forKernel;
  if (page + forKernel * least + forMb * mb > limit || (residentBytes > 0 && available < least))
    throw new Error(batchMemoryMessage(device));
}

// Reserve known resident payloads outside the one-pair reader's existing page/file allowance.
// The caller chooses the original precision first; this only limits reader memory/concurrency.
export function reserveCadBudget(old: Counted, now: Counted, device: Device, plan: Plan | undefined, bytes: number): Plan | undefined {
  if (!plan || plan.refuse !== undefined || bytes === 0) return plan;
  const { page, forKernel, forMb, limit } = deviceBudget(device);
  const available = (limit - page - forMb * (old.mb + now.mb) - bytes / MB) / forKernel;
  const message = batchMemoryMessage(device);
  if (!Number.isFinite(available) || available < Math.max(old.low, now.low)) return { refuse: message };
  const kernel = Math.min(plan.kernel, available), both = plan.both && 2 * kernel <= available;
  if (kernel === plan.kernel && both === plan.both) return plan;
  return { kernel, both, stopped: kernel < plan.kernel ? () => message : plan.stopped };
}

// Nothing for a pair that needs no kernel. `refuse` is said instead of starting. Otherwise each kernel may grow to
// `kernel`, `stopped` is said when one asks for more, and `both` tells whether the device has room for two at once.
export function budget(old: Counted, now: Counted, device: Device): Plan | undefined {
  const files: [Side, Counted][] = [["old", old], ["new", now]], mb = old.mb + now.mb;
  const most = Math.max(old.kernel, now.kernel), least = Math.max(old.low, now.low);
  if (!most) return undefined;
  const { small, page, forKernel, forMb, limit } = deviceBudget(device);
  // What a kernel of this size takes from the device, and the kernel that a part of the device can hold.
  const need = (kernel: number) => page + forKernel * kernel + forMb * mb, held = (total: number) => (total - page - forMb * mb) / forKernel;
  // The Action reads IGES and BREP with the same kernel, so it is no way out for them.
  const action = files.some(([, file]) => file.kernel && file.faces === undefined) ? "" : ", or try the GitHub Action";
  const advice = `${SPLIT}${small && USUAL[0] + least + USUAL[2] * mb <= COMPUTER ? ", or use a computer" : action}.`;
  for (const [side, file] of files)
    if (file.low > READER)
      return { refuse: `The ${side} file has about ${about(file.faces ?? 0)} faces and needs about ${size(file.kernel)} of memory. The reader in the browser handles ${size(READER)}. ${SPLIT}${action}.` };
  if (need(least) > limit)
    return { refuse: `These files need about ${size(need(most))} of memory to compare, and a comparison on this device may use ${size(limit)}. Nothing was started. ${advice}` };
  const fair = ROOM * need(most), kernel = held(Math.min(fair, limit));
  const stopped = (side: Side) => {
    if (fair > limit) return `Stopped: with the ${side} file this comparison needs more than the ${size(limit)} of memory that it may use on this device. Nothing was compared. ${advice}`;
    const file = side === "old" ? old : now, usual = file.faces === undefined ? `of ${size(file.mb)}` : `with ${faceWord(file.faces)}`;
    return `Stopped: reading the ${side} file took more than ${size(kernel)} of memory, far more than a file ${usual} should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again${action}.`;
  };
  return { kernel, stopped, both: need(2 * kernel) <= limit };
}

// Conservative adaptive tessellation tier selection grounded in the be21b8c benchmark,
// where tightening 0.10 -> 0.02 -> 0.01 mm kept HEAP8.length flat at 28.6 MiB with
// 0.97x-1.53x warm latency overhead on small/medium curved parts.
export function adaptivePrecision(
  oldCounted: Counted,
  nowCounted: Counted,
  plan?: ReturnType<typeof budget>,
  options?: { mode?: PrecisionMode; maxMemoryMb?: number },
): { tier: PrecisionTier; params: TessellationParams; reason: string } {
  const pick = (tier: PrecisionTier, reason: string) => ({ tier, params: resolveOcctParams(tier), reason });
  const mode = options?.mode;
  if (mode && mode !== "auto") return pick(mode, `Explicit ${mode} precision requested.`);
  if (plan?.refuse) return pick("coarse", "Memory budget refused comparison; falling back to coarse precision.");

  const maxKernel = Math.max(oldCounted.kernel, nowCounted.kernel);
  if (!Number.isFinite(maxKernel)) return pick("coarse", "Non-finite estimated kernel memory; falling back to coarse precision.");
  if (!maxKernel) return pick("standard", "No CAD kernel tessellation required for these formats.");

  const rawPlanKernel = plan && plan.refuse === undefined ? plan.kernel : undefined;
  const rawMaxMemoryMb = options?.maxMemoryMb;
  if (
    (rawPlanKernel !== undefined && !Number.isFinite(rawPlanKernel)) ||
    (rawMaxMemoryMb !== undefined && !Number.isFinite(rawMaxMemoryMb))
  ) {
    return pick("coarse", "Non-finite memory budget limit; falling back to coarse precision.");
  }

  const maxFaces = Math.max(oldCounted.faces ?? 0, nowCounted.faces ?? 0);
  const maxCurved = Math.max(oldCounted.curvedFaces ?? 0, nowCounted.curvedFaces ?? 0);
  const maxMb = Math.max(oldCounted.mb, nowCounted.mb);
  const missingFaces =
    (oldCounted.kernel > 0 && (oldCounted.faces === undefined || oldCounted.curvedFaces === undefined)) ||
    (nowCounted.kernel > 0 && (nowCounted.faces === undefined || nowCounted.curvedFaces === undefined));
  const memLimit = Math.min(rawPlanKernel ?? Infinity, rawMaxMemoryMb ?? Infinity);
  const hasHeadroom = Number.isFinite(memLimit);
  const headroomRatio = hasHeadroom ? memLimit / Math.max(1, maxKernel) : Infinity;

  if (hasHeadroom && headroomRatio < 1.25) {
    return pick("coarse", `Tight memory headroom (${headroomRatio.toFixed(2)}x estimated kernel need); using coarse precision.`);
  }
  if (missingFaces) {
    const tier = maxMb <= 60 ? "standard" : "coarse";
    return pick(tier, `Face/curved-surface count unavailable for at least one CAD file (${maxMb.toFixed(2)} MB); using ${tier} precision conservatively.`);
  }
  const countsNote = `${maxFaces} faces, ${maxCurved} curved surfaces, ${maxMb.toFixed(2)} MB`;
  if (maxFaces <= 200 && maxCurved <= 80 && maxMb <= 5 && headroomRatio >= 1.5) {
    return pick("ultra", `Small CAD input (${countsNote}); using ultra precision (0.01 mm).`);
  }
  if (maxFaces <= 1000 && maxCurved <= 400 && maxMb <= 20 && headroomRatio >= 1.35) {
    return pick("high", `Medium CAD input (${countsNote}); using high precision (0.02 mm).`);
  }
  // Many faces take no more time to read finely, only more memory. Coarse triangles are farther off than the changes looked for.
  if ((maxFaces <= 4000 || (maxFaces <= 16000 && headroomRatio >= 1.35)) && maxMb <= 60) {
    return pick("standard", `Large CAD input (${countsNote}); using standard precision (0.1 mm).`);
  }
  return pick("coarse", `Heavy CAD input (${countsNote}); using coarse precision (0.25 mm).`);
}
