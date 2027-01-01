// The view that an address asks for. The earlier viewer named the same things differently, and its links still open.
import { defaults, units, validate, type Settings, type Unit } from "../../formats/settings.ts";
import { PRIORITY, type Category } from "../../types.ts";
import { isOrientation, type Orientation } from "./orientation.ts";
import { localDefaults, type InstalledLocalBatch, type LocalOptions } from "./localComparison.ts";

export interface LinkView {
  layout?: "single" | "split";
  mode?: "standard" | "wipe" | "overlay";
  fade?: boolean;
  sync?: boolean;
  wipe?: number | "selection"; // on the revision that has the selection
  tab?: "parts" | "bom" | "about";
  camera?: number[]; // position and target
  orientation?: Orientation;
  variantId?: string;
  names?: Record<string, string>;
  change?: number;
  part?: string;
  also?: { change?: number; part?: string }[]; // what else is selected
  hide?: string[];
  without?: Category[]; // the groups of changes that are off
  isolate?: boolean;
  revision?: string; // of the sample that the link was made for
  earlier?: true; // made by the earlier viewer, which numbered the parts
  partNumber?: number;
  hideNumbers?: number[];
  onlyNumbers?: number[];
}

const oneOf = <T extends string>(value: string | null, ...options: T[]) => options.find(option => option === value);
const flag = (value: string | null) => (value === "1" ? true : value === "0" ? false : undefined);
const list = (value: string | null) => value?.split(",").map(item => item.trim()).filter(Boolean);
const index = (value: string | null | undefined) => (value && /^\d{1,9}$/.test(value) ? Number(value) : undefined);
const indices = (value: string | null) => list(value)?.flatMap(item => index(item) ?? []);

function camera(value: string | null) {
  const numbers = value?.split(",").slice(0, 6).map(Number) ?? [];
  const usable = numbers.length === 6 && numbers.every(Number.isFinite) && [0, 1, 2].some(i => numbers[i] !== numbers[i + 3]);
  return usable ? numbers : undefined;
}

function position(value: string | null) {
  const wipe = value ? Number(value) : NaN;
  return Number.isFinite(wipe) ? Math.min(100, Math.max(0, wipe)) : undefined;
}

function names(value: string | null) {
  if (!value) return undefined;
  try {
    const all: unknown = JSON.parse(value);
    if (!all || typeof all !== "object" || Array.isArray(all)) return undefined;
    return Object.fromEntries(Object.entries(all).flatMap(([key, name]) =>
      typeof name === "string" && name.trim() ? [[key, name.trim().slice(0, 48)]] : []));
  } catch {
    return undefined;
  }
}

function earlierView(q: URLSearchParams): LinkView {
  // A link from a pull request can name only the change.
  const view = oneOf(q.get("view"), "wipe", "split", "overlay") ?? (q.has("preview") && !q.has("view") ? "wipe" : "overlay");
  const change = index(q.get("change")), partNumber = index(q.get("part"));
  const isolate = q.has("held") && (change ?? partNumber) !== undefined;
  const picked = partNumber !== undefined && (isolate || change === undefined);
  return {
    earlier: true,
    layout: view === "split" ? "split" : "single",
    mode: view === "split" ? undefined : view,
    sync: !q.has("unlinked"),
    wipe: position(q.get("pos")) ?? "selection",
    tab: oneOf(q.get("tab"), "parts", "bom", "about"),
    camera: camera(q.get(view === "split" ? "headCam" : view + "Cam")),
    revision: q.get("rev") ?? undefined,
    ...(picked ? { partNumber } : { change }),
    isolate,
    hideNumbers: indices(q.get(isolate ? "held" : "hide")),
    onlyNumbers: isolate ? undefined : indices(q.get("only")),
  };
}

// Earlier links use row and part numbers without a report identity.
export function safeLinkedView(view: LinkView): { view: LinkView; omittedEarlierIndices: boolean } {
  const omittedEarlierIndices = !!view.earlier && (view.change !== undefined || view.partNumber !== undefined ||
    view.hideNumbers !== undefined || view.onlyNumbers !== undefined || !!view.isolate);
  if (!omittedEarlierIndices) return { view, omittedEarlierIndices };
  return { omittedEarlierIndices, view: { ...view, change: undefined, partNumber: undefined,
    hideNumbers: undefined, onlyNumbers: undefined, isolate: false,
    wipe: view.wipe === "selection" ? undefined : view.wipe } };
}

const picked = (sel: string) =>
  sel.startsWith("c:") ? { change: index(sel.slice(2)) } : sel.startsWith("p:") ? { part: sel.slice(2) } : {};

export function linkView(search: string, fragment: string): LinkView {
  const q = new URLSearchParams(search);
  new URLSearchParams(fragment.replace(/^#/, "")).forEach((value, key) => { if (!q.has(key)) q.append(key, value); });
  if (q.has("view") || q.has("change")) return earlierView(q);
  const [first, ...also] = q.getAll("sel").map(picked);
  return {
    layout: oneOf(q.get("layout"), "single", "split"),
    mode: oneOf(q.get("mode"), "standard", "wipe", "overlay"),
    fade: flag(q.get("fade")),
    sync: flag(q.get("sync")),
    wipe: position(q.get("pos")),
    tab: oneOf(q.get("tab"), "parts", "bom", "about"),
    camera: camera(q.get("cam")),
    orientation: isOrientation(q.get("turn")) ? q.get("turn")! : undefined,
    variantId: q.get("v") ?? undefined,
    names: names(q.get("names")),
    ...first,
    ...(also.length > 0 && { also }),
    hide: list(q.get("hide")),
    without: list(q.get("without"))?.flatMap(item => PRIORITY.find(cat => cat === item) ?? []),
    isolate: q.get("isolate") === "1",
  };
}

// The files of a link are not in it. Their fingerprints say which to choose, and the settings compare them as before.
export interface LinkedFiles {
  digests: string[] | null;
  base: Unit;
  heads: Unit[];
  options: LocalOptions;
}

export const pairUnits = ({ baseUnit, nameSlots, options }: InstalledLocalBatch) =>
  [baseUnit, nameSlots.map(slot => slot.unit).join("|"), options.tolerance, options.precision].join(",");

export function linkedFiles(fragment: string): LinkedFiles | null {
  const q = new URLSearchParams(fragment.replace(/^#/, ""));
  const pair = q.get("pair")?.split("-");
  const digests = pair && pair.length > 1 && pair.length <= 5 && pair.every(id => /^[a-f0-9]{64}$/.test(id)) ? pair : null;
  if (!digests && !q.has("units")) return null;
  const plain = { digests, base: defaults.base, heads: (digests ?? ["", ""]).slice(1).map(() => defaults.head), options: { ...localDefaults } };
  const [base, heads = "", tolerance, precision = "auto"] = q.get("units")?.split(",") ?? [];
  const found = heads.split("|");
  if (found.length > 4 || (digests && found.length !== digests.length - 1) || ![base, ...found].every(unit => Object.hasOwn(units, unit))) return plain;
  const settings = { base, head: found[0], tolerance: Number(tolerance), precision } as Settings;
  try {
    validate(settings);
  } catch {
    return plain;
  }
  return { digests, base: settings.base, heads: found as Unit[],
    options: { tolerance: settings.tolerance, precision: settings.precision ?? localDefaults.precision } };
}
