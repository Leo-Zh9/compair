"use client";

import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, type CSSProperties, type ReactNode, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Box3,
  Box3Helper,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MOUSE,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  Sphere,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import { OrbitControls as ThreeOrbitControls } from "three-stdlib";
import { drawnDepth, isRenderedHit, pickHit, shownMeshes } from "./pickVisibility";
import { splitArrangement, type SplitArrangement } from "./splitLayout";
import { cameraDepthRange } from "./cameraDepth";
import { addsToSelection } from "./studioActions";
import { currentGuidedRequest, guidedDistance, narrowness, type GuidedRequest } from "./guidedReview";
import { assemblyBounds, registrationInverse } from "./assemblyBounds";
import { buildOccurrenceKeys, type OccurrenceKeys } from "./occurrenceIdentity";
import { occurrenceChangeIndex, prepareChangeIndex } from "./changeIndex";
import { markedGeometry } from "@/lib/marks";
import { occurrenceChanges, paintedChanges } from "@/lib/partChanges";
import type { Settings } from "@/formats/settings";
import type { UnitFit } from "./localComparison";
import { partName } from "@/lib/review";
import type { Spot } from "@/lib/regions";
import { changeRows } from "@/lib/rows";
import { LABEL, PRIORITY, type Category, type Occurrence, type Report, type Scene, type Side } from "@/types";

export type StudioTheme = "light" | "dark";
export type StudioLayout = "single" | "split";
export type SingleMode = "standard" | "wipe" | "overlay";
export type OverlayFocus = "new" | "old";
export type DragMode = "orbit" | "pan";

export interface VariantRevision {
  id: string;
  label: string;
  subtitle: string;
  fileName?: string;
  scene: Scene;
  report: Report;
  isDerivedPreview?: boolean;
  reviewSettings?: Settings;
  unitFit?: UnitFit;
}

export type SelectedTarget =
  | { kind: "change"; changeIndex: number; variantId: string }
  | {
      kind: "part";
      side: Side;
      occIndex: number;
      variantId: string;
      name: string;
      path: string;
      dimsMm: [number, number, number];
      statusLabel: string;
      category?: Category;
      partKey: string;
    };

export const sameTarget = (a: SelectedTarget, b: SelectedTarget) => a.variantId === b.variantId &&
  (a.kind === "change" ? b.kind === "change" && a.changeIndex === b.changeIndex : b.kind === "part" && a.partKey === b.partKey);

export interface HoverInfo {
  name: string;
  statusLabel: string;
  x: number;
  y: number;
  bounds?: { left: number; top: number; right: number; bottom: number };
}

export interface StudioPalette {
  neutral: string;
  edge: string;
  edgeFaint: string;
  ghost: string;
  added: string;
  removed: string;
  geometry_modified: string;
  geometry_inconclusive: string;
  position_modified: string;
  unresolved_identity: string;
  hierarchy_changed: string;
  quantity_changed: string;
  property_changed: string;
  metadata_changed: string;
  cutFrame: string;
}

export const STUDIO_PALETTES: Record<StudioTheme, StudioPalette> = {
  light: {
    neutral: "#D6D5CE",
    edge: "#9C9A91",
    edgeFaint: "#B5B3AB",
    ghost: "#C9C8C0",
    added: "#0D7A57",
    removed: "#C43B35",
    geometry_modified: "#B85E00",
    geometry_inconclusive: "#6F53A8",
    position_modified: "#1B63C2",
    unresolved_identity: "#6F53A8",
    hierarchy_changed: "#545862",
    quantity_changed: "#545862",
    property_changed: "#B85E00",
    metadata_changed: "#545862",
    cutFrame: "#16181C",
  },
  dark: {
    neutral: "#949DAE",
    edge: "#B0B8C9",
    edgeFaint: "#8790A2",
    ghost: "#7E8696",
    added: "#4CC39B",
    removed: "#F0716B",
    geometry_modified: "#ECA95B",
    geometry_inconclusive: "#B29CE6",
    position_modified: "#6EA9F5",
    unresolved_identity: "#B29CE6",
    hierarchy_changed: "#969DAB",
    quantity_changed: "#969DAB",
    property_changed: "#ECA95B",
    metadata_changed: "#969DAB",
    cutFrame: "#F2F4F8",
  },
};

const PRESERVED_ACRONYMS = new Set([
  "BMG", "CW1", "CW2", "M2", "M3", "M4", "M5", "M6", "M8",
  "E3D", "V6", "CAD", "STL", "STEP", "PCB", "LED", "CNC",
  "BOM", "PETG", "ABS", "PLA", "TPU", "ASA", "ID", "OD",
  "PTFE", "NEMA", "SSR", "USB", "PSU", "X", "Y", "Z",
  "R1", "R2", "R6", "R8", "XY", "XZ", "YZ",
]);

export function cleanDisplayName(raw: string): string {
  if (!raw) return "Unnamed part";
  let s = raw.trim();
  s = s.replace(/\.(step|stp|iges|igs|stl)$/i, "");
  s = s.replace(/^(.+):(\d+)\s*\(\1\)$/, "$1:$2");
  s = s.replaceAll("_", " ").replace(/\s+/g, " ").trim();
  // Strip redundant CAD auto-numbering suffixes (e.g. "Cable guide001" -> "Cable guide"),
  // including when followed by a parenthetical label like "Cable guide001 (cable guide)".
  s = s.replace(/([a-zA-Z])\s*0\d{2}(?=\s|$|\()/g, "$1").trim();
  // Drop redundant trailing parenthetical copy when it duplicates the base name (case-insensitive).
  const dupMatch = s.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (dupMatch && dupMatch[1].trim().toLowerCase() === dupMatch[2].trim().toLowerCase()) {
    s = dupMatch[1].trim();
  }
  if (!s) return "Unnamed part";
  const isAllLower = s === s.toLowerCase() && /[a-z]/.test(s);
  if (isAllLower) {
    s = s
      .split(" ")
      .map((w, idx) => {
        const upper = w.toUpperCase();
        if (PRESERVED_ACRONYMS.has(upper)) return upper;
        if (idx === 0 && /[a-z]/.test(w[0])) return w[0].toUpperCase() + w.slice(1);
        return w;
      })
      .join(" ");
  } else if (/^[a-z]/.test(s)) {
    s = s[0].toUpperCase() + s.slice(1);
  }
  return s;
}

export function cleanAssemblyPath(raw: string): string {
  if (!raw) return "";
  const segments = raw
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && !/^NAUO\d+$/i.test(seg))
    .map((seg) => cleanDisplayName(seg))
    .filter((seg) => seg.length > 0 && seg !== "Unnamed part");
  const deduped: string[] = [];
  for (const seg of segments) {
    if (deduped[deduped.length - 1] !== seg) deduped.push(seg);
  }
  return deduped.join(" / ");
}

export function studioColorFor(cat: Category | undefined, theme: StudioTheme): string {
  const p = STUDIO_PALETTES[theme];
  if (!cat) return p.neutral;
  return p[cat] ?? p.neutral;
}

export function statusLabelFor(cat: Category | undefined): string {
  if (!cat) return "Unchanged";
  const raw = LABEL[cat];
  return raw ? raw[0].toUpperCase() + raw.slice(1) : "Changed";
}

export const partStatus = (v: VariantRevision, side: Side, occIndex: number) =>
  occurrenceChanges(v.scene, v.report)[side][occIndex].map(statusLabelFor).join(" · ") || statusLabelFor(undefined);

export function mostSpecificChangeIndex(v: VariantRevision, side: Side, occIndex: number, category?: Category): number {
  return occurrenceChangeIndex(v, side, occIndex, category);
}

// What a click on an occurrence selects: its own change, or else the part.
export function targetAt(v: VariantRevision, side: Side, occIndex: number, partKey: string, category?: Category): SelectedTarget {
  const changeIndex = mostSpecificChangeIndex(v, side, occIndex, category);
  return changeIndex >= 0 ? { kind: "change", changeIndex, variantId: v.id } : partAt(v, side, occIndex, partKey);
}

export function partAt(v: VariantRevision, side: Side, occIndex: number, partKey: string): SelectedTarget {
  const occ = v.scene[side][occIndex];
  return {
    kind: "part", side, occIndex, variantId: v.id, partKey,
    name: occ.name || "Unnamed part", path: occ.path || occ.name || "",
    dimsMm: computeOccurrenceDims(v.scene, occ), statusLabel: partStatus(v, side, occIndex), category: occ.s,
  };
}

export function computeOccurrenceDims(scene: Scene, occ: Occurrence): [number, number, number] {
  if (occ.g < 0 || !scene.meshes[occ.g]) return [0, 0, 0];
  const pos = scene.meshes[occ.g].positions;
  if (pos.length < 3) return [0, 0, 0];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const r = occ.m;
  for (let i = 0; i < pos.length; i += 3) {
    const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
    const x = r[0] * px + r[1] * py + r[2] * pz + r[3];
    const y = r[4] * px + r[5] * py + r[6] * pz + r[7];
    const z = r[8] * px + r[9] * py + r[10] * pz + r[11];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return [
    Math.max(0, +(maxX - minX).toFixed(1)),
    Math.max(0, +(maxY - minY).toFixed(1)),
    Math.max(0, +(maxZ - minZ).toFixed(1)),
  ];
}

// ------------------------------------------------------------------ error guard

class CanvasErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; resetKey: string },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }
  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

// ------------------------------------------------------------------ geometry & material helpers

// Where surfaces share a plane, the lower rank is drawn in front, without moving the geometry. There is one rank for
// each colour. Two triangulations of a plane differ in depth by a fraction of its slope per pixel, so the offset follows
// the slope. The constant part is only for rounding: zoomed in, one unit is far more than it is from a distance. Both
// stay small, or a hidden surface would show through a thin wall.
const RANKS = [...new Set([...PRIORITY.map((category) => STUDIO_PALETTES.light[category]), STUDIO_PALETTES.light.neutral])];
const depthRank = (category?: Category) => 1 + RANKS.indexOf(studioColorFor(category, "light"));

function setDepthRank(material: MeshStandardMaterial, rank: number) {
  material.polygonOffset = true;
  material.polygonOffsetFactor = rank / 8;
  material.polygonOffsetUnits = rank * 5;
}

function makeStandardMat(
  hex: string,
  opts: {
    theme: StudioTheme;
    opacity?: number;
    rank: number;
    clippingPlanes?: Plane[];
    semantic?: boolean;
  },
) {
  const opacity = opts.opacity ?? 1;
  const isLight = opts.theme === "light";
  const material = new MeshStandardMaterial({
    color: new Color(hex),
    roughness: opts.semantic ? (isLight ? 0.46 : 0.40) : isLight ? 0.58 : 0.48,
    metalness: opts.semantic ? (isLight ? 0.10 : 0.14) : isLight ? 0.14 : 0.16,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    clippingPlanes: opts.clippingPlanes ?? [],
    clipShadows: false,
  });
  setDepthRank(material, opts.rank);
  return material;
}

function makeLineMat(hex: string, opacity: number, clippingPlanes?: Plane[]) {
  return new LineBasicMaterial({
    color: new Color(hex),
    transparent: opacity < 1,
    opacity,
    depthWrite: false,
    clippingPlanes: clippingPlanes ?? [],
  });
}

interface BuiltGeometry {
  mesh: BufferGeometry;
  edges: EdgesGeometry;
  marked: boolean;
}

function buildGeometries(scene: Scene): BuiltGeometry[] {
  return scene.meshes.map((m) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(m.positions, 3));
    const sequential =
      m.positions.length === m.index.length * 3 &&
      m.index.every((v, idx) => v === idx);
    if (!sequential) g.setIndex(new BufferAttribute(m.index, 1));
    g.computeVertexNormals();

    let finalGeo: BufferGeometry = g;
    let edgeSource: BufferGeometry = g;

    const marked = !!m.changedFaces?.some((v) => v === 1);
    if (marked) {
      const { geometry, hot } = markedGeometry(g, m);
      finalGeo = geometry;
      // Unchanged faces first, then the changed ones, so that each kind has its own material.
      const order = new Uint32Array(hot.length * 3);
      let n = 0;
      for (const changed of [false, true]) {
        const start = n;
        hot.forEach((h, i) => {
          if (!!h === changed) for (let k = 0; k < 3; k++) order[n++] = 3 * i + k;
        });
        geometry.addGroup(start, n - start, Number(changed));
      }
      geometry.setIndex(new BufferAttribute(order, 1));
      if (m.changedCuts) edgeSource = g;
      else {
        g.dispose();
        edgeSource = finalGeo;
      }
    }

    finalGeo.computeBoundingSphere();
    finalGeo.computeBoundingBox();
    const edges = new EdgesGeometry(edgeSource, 34);
    if (edgeSource !== finalGeo) edgeSource.dispose();

    return { mesh: finalGeo, edges, marked };
  });
}

interface MaterialBank {
  neutral: MeshStandardMaterial;
  ghost: MeshStandardMaterial;
  overlayGhost: MeshStandardMaterial;
  reshaped: MeshStandardMaterial[]; // what stayed the same, then what changed
  reshapedMoved: MeshStandardMaterial[];
  byCat: Map<Category, MeshStandardMaterial>;
  edgeSolid: LineBasicMaterial;
  edgeFaint: LineBasicMaterial;
  edgeSemantic: LineBasicMaterial;
  edgeSelected: LineBasicMaterial;
  edgeReshaped: LineBasicMaterial; // small changes are easy to miss without it
  setPlanes: (planes: Plane[]) => void;
  setFront: (front: boolean) => void; // in front of the other version and its outlines, whatever the change
  dispose: () => void;
}

function makeMaterialBank(theme: StudioTheme): MaterialBank {
  const p = STUDIO_PALETTES[theme];
  const byCat = new Map<Category, MeshStandardMaterial>();
  for (const cat of PRIORITY) {
    byCat.set(cat, makeStandardMat(p[cat], { theme, rank: depthRank(cat), semantic: true }));
  }
  const neutral = makeStandardMat(p.neutral, { theme, rank: depthRank() });
  const ghost = makeStandardMat(p.ghost, { theme, opacity: 0.14, rank: RANKS.length + 1 });
  const overlayGhost = makeStandardMat(p.ghost, { theme, opacity: 0.22, rank: RANKS.length + 1 });
  const [changed, moved] = [byCat.get("geometry_modified")!, byCat.get("position_modified")!];
  const reshaped = [neutral, changed], reshapedMoved = [moved, changed];
  const edgeSolid = makeLineMat(p.edge, theme === "light" ? 0.38 : 0.34);
  const edgeFaint = makeLineMat(p.edgeFaint, 0.15);
  const edgeSemantic = makeLineMat(
    theme === "light" ? "#16181C" : "#F2F4F8",
    theme === "light" ? 0.18 : 0.20,
  );
  const edgeSelected = makeLineMat(
    theme === "light" ? "#2A2D34" : "#ECEFF5",
    theme === "light" ? 0.38 : 0.50,
  );
  const edgeReshaped = makeLineMat(p.geometry_modified, 1), pull = { value: 1 };
  // Lines have no polygon offset. Without this, the outline sinks into the surfaces that setFront brings forward, and flickers.
  edgeReshaped.onBeforeCompile = (shader) => {
    shader.uniforms.pull = pull;
    shader.vertexShader = "uniform float pull;\n" + shader.vertexShader.replace("#include <project_vertex>",
      "#include <project_vertex>\n  gl_Position = projectionMatrix * vec4(mvPosition.xyz * pull, 1.0);");
  };
  const all = [neutral, ghost, overlayGhost, ...byCat.values(), edgeSolid, edgeFaint, edgeSemantic, edgeSelected, edgeReshaped];
  return {
    neutral,
    ghost,
    overlayGhost,
    reshaped,
    reshapedMoved,
    byCat,
    edgeSolid,
    edgeFaint,
    edgeSemantic,
    edgeSelected,
    edgeReshaped,
    setPlanes(planes: Plane[]) {
      for (const m of all) m.clippingPlanes = planes;
    },
    setFront(front: boolean) {
      const shift = front ? -RANKS.length - 1 : 0;
      setDepthRank(neutral, shift + depthRank());
      pull.value = front ? 0.9997 : 1;
      byCat.forEach((m, cat) => setDepthRank(m, shift + depthRank(cat)));
    },
    dispose() {
      for (const m of all) m.dispose();
    },
  };
}

interface AxisPlan {
  axis: "x" | "y";
  sign: 1 | -1;
  dir: Vector3;
  minC: number;
  maxC: number;
  center: Vector3;
  size: Vector3;
  bounds: Box3;
  radius: number;
}

function computeAxisPlan(variants: VariantRevision[], angle: [number, number, number]): AxisPlan {
  const bounds = assemblyBounds(variants.map(v => v.scene));

  const size = bounds.getSize(new Vector3());
  const center = bounds.getCenter(new Vector3());
  const radius = Math.max(bounds.getBoundingSphere(new Sphere()).radius, 1);

  const axis: "x" | "y" = size.x >= size.y ? "x" : "y";
  const axisVec = axis === "x" ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);

  const camDir = new Vector3(angle[0], angle[1], angle[2]).normalize();
  const forward = camDir.clone().negate();
  const up = new Vector3(0, 0, 1);
  const right = new Vector3().crossVectors(forward, up).normalize();
  const sign: 1 | -1 = axisVec.dot(right) >= 0 ? 1 : -1;
  const dir = axisVec.clone().multiplyScalar(sign);

  const aMin = axis === "x" ? bounds.min.x : bounds.min.y;
  const aMax = axis === "x" ? bounds.max.x : bounds.max.y;
  const minC = sign > 0 ? aMin : -aMax;
  const maxC = sign > 0 ? aMax : -aMin;

  return { axis, sign, dir, minC, maxC, center, size, bounds, radius };
}

interface BuiltPaneData {
  key: string;
  variantId: string;
  side: Side;
  scene: Scene;
  occs: Occurrence[];
  group: Group;
  meshes: Mesh[];
  edges: LineSegments[];
}

interface PickMeta {
  variantId: string;
  side: Side;
  occIndex: number;
  name: string;
  changes: Category[]; // the most important first
  surface?: "changed" | "same"; // of a reshaped part, where the pointer is
  partKey: string;
  isGhost: boolean;
}

function buildGroupForSide(
  variantId: string,
  side: Side,
  scene: Scene,
  report: Report,
  geoms: BuiltGeometry[],
  bank: MaterialBank,
  applyRegInv: boolean,
  identities: OccurrenceKeys,
): BuiltPaneData {
  const group = new Group();
  if (applyRegInv) {
    group.matrixAutoUpdate = false;
    group.matrix.copy(registrationInverse(scene.registration));
  }
  const occs = scene[side], changes = occurrenceChanges(scene, report)[side];
  const meshes: Mesh[] = [];
  const edges: LineSegments[] = [];

  occs.forEach((occ, occIndex) => {
    if (occ.g < 0 || !geoms[occ.g]) return;
    const bg = geoms[occ.g];
    const partGrp = new Group();
    const m = occ.m;
    partGrp.matrixAutoUpdate = false;
    partGrp.matrix.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);

    const mesh = new Mesh(bg.mesh, bank.neutral);
    const meta: PickMeta = {
      variantId,
      side,
      occIndex,
      name: occ.name || "Unnamed part",
      changes: changes[occIndex],
      partKey: identities.key(variantId, side, occIndex),
      isGhost: false,
    };
    mesh.userData.pick = meta;
    partGrp.add(mesh);

    const seg = new LineSegments(bg.edges, bank.edgeSolid);
    seg.raycast = () => {};
    partGrp.add(seg);

    group.add(partGrp);
    meshes.push(mesh);
    edges.push(seg);
  });

  group.updateMatrixWorld(true);
  return {
    key: `${variantId}:${side}`,
    variantId,
    side,
    scene,
    occs,
    group,
    meshes,
    edges,
  };
}

function pickPart(raycaster: Raycaster, targets: Group[], camera: PerspectiveCamera, gl: WebGLRenderer, height: number): PickMeta | null {
  const metaOf = (mesh: Mesh) => mesh.userData.pick as PickMeta | undefined;
  const hits = raycaster.intersectObjects<Mesh>(shownMeshes(targets), false)
    .filter((h) => metaOf(h.object) && isRenderedHit(h, camera, gl.localClippingEnabled))
    .map((h) => ({ object: h.object, group: h.face!.materialIndex, depth: drawnDepth(h, camera, height * gl.getPixelRatio()) }))
    .sort((a, b) => a.depth - b.depth);
  const hit = pickHit(hits, (mesh) => metaOf(mesh)!.isGhost);
  if (!hit) return null;
  const meta = metaOf(hit.object)!, marked = hit.object.geometry.groups.length > 0;
  return marked && meta.changes[0] === "geometry_modified" ? { ...meta, surface: hit.group ? "changed" : "same" } : meta;
}

// The change that the color under the pointer stands for.
const shownChange = ({ changes, surface }: PickMeta, hidden: ReadonlySet<Category>) => {
  const [first, rest] = paintedChanges(changes, hidden);
  return surface === "same" ? rest ?? first : first;
};

function pointerStatus({ changes, surface }: PickMeta) {
  const labels = changes.map(statusLabelFor);
  if (changes[0] !== "geometry_modified" || surface === "changed") return labels.join(" · ");
  if (!surface) return [...labels, "exact place unknown"].join(" · ");
  const [reshaped, ...others] = labels;
  return [...(others.length ? others : ["Unchanged here"]), `${reshaped} elsewhere`].join(" · ");
}

// ------------------------------------------------------------------ props

export interface StudioViewportProps {
  variants: VariantRevision[];
  activeVariantId: string;
  theme: StudioTheme;
  layout: StudioLayout;
  singleMode: SingleMode;
  overlayFocus: OverlayFocus;
  fadeUnchanged: boolean;
  wipe: number;
  scrubbing: boolean;
  angle: [number, number, number];
  selection: SelectedTarget[]; // the last one is the one in the panel
  isolated: boolean;
  hiddenKeys: Set<string>;
  hiddenCats: Set<Category>;
  synced: boolean;
  dragMode?: DragMode;
  fitKey: number;
  focusKey: number;
  focusSpot?: { key: number; spot: Spot } | null; // what to frame at this focusKey, instead of the whole selection
  guidedRequest?: GuidedRequest | null;
  guidedActive?: boolean;
  onGuidedUnavailable?: () => void;
  onViewportReady?: (ready: boolean) => void;
  startCamera?: number[] | null; // where new revisions open, instead of on the whole model
  cameraRef?: React.Ref<() => number[] | null>; // reads where the camera is now, or null while it shows the whole model
  onSelectVariant?: (variantId: string) => void;
  onPickTarget: (target: SelectedTarget | null, add: boolean) => void;
  onHover: (info: HoverInfo | null) => void;
  baseName?: string;
  variantLabels?: Record<string, string>;
  onRenameBase?: (name: string) => void;
  onRenameVariant?: (variantId: string, name: string) => void;
}

// ------------------------------------------------------------------ scene engine

interface EngineProps extends StudioViewportProps {
  paneElementsRef: React.MutableRefObject<(HTMLDivElement | null)[]>;
  splitMountSeq: number;
  arrangement: SplitArrangement;
  resetPaneKey: { pane: number; seq: number } | null;
  axisPlan: AxisPlan;
  onContextLost: () => void;
  onContextRestored: () => void;
}

function StudioEngine({
  variants,
  activeVariantId,
  theme,
  layout,
  singleMode,
  overlayFocus,
  fadeUnchanged,
  wipe,
  scrubbing,
  angle,
  axisPlan,
  selection,
  isolated,
  hiddenKeys,
  hiddenCats,
  synced,
  dragMode = "orbit",
  fitKey,
  focusKey,
  focusSpot,
  guidedRequest,
  guidedActive,
  onGuidedUnavailable,
  onViewportReady,
  startCamera,
  cameraRef,
  resetPaneKey,
  paneElementsRef,
  splitMountSeq,
  arrangement,
  onPickTarget,
  onHover,
  onContextLost,
  onContextRestored,
}: EngineProps) {
  const selected = selection.at(-1) ?? null;
  const { camera, gl, scene: threeScene, size, invalidate } = useThree();
  const depthScratch = useMemo(() => new Vector3(), []);
  const singleControlsRef = useRef<ThreeOrbitControls | null>(null);
  const cutPlaneGroupRef = useRef<Group | null>(null);

  const activeVariant = useMemo(
    () => variants.find((v) => v.id === activeVariantId) ?? variants[0],
    [variants, activeVariantId],
  );

  // Context loss/restore guard tied to actual connected canvas
  useEffect(() => {
    const canvas = gl.domElement;
    gl.setClearColor(0x000000, 0);
    const onLost = (e: Event) => {
      e.preventDefault();
      if (canvas.isConnected) onContextLost();
    };
    const onRestored = () => {
      if (canvas.isConnected) onContextRestored();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    };
  }, [gl, onContextLost, onContextRestored]);

  // Compiled geometry cache keyed by Scene (disposed on cleanup/variants change)
  const geomCache = useMemo(() => {
    const map = new Map<Scene, BuiltGeometry[]>();
    for (const v of variants) {
      if (!map.has(v.scene)) map.set(v.scene, buildGeometries(v.scene));
    }
    return map;
  }, [variants]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return () => {
      for (const geoms of geomCache.values()) {
        for (const bg of geoms) {
          bg.mesh.dispose();
          bg.edges.dispose();
        }
      }
    };
  }, [geomCache]);

  // Dedicated material banks (base & head get independent clipping planes in Wipe and overlay roles)
  const baseBank = useMemo(() => makeMaterialBank(theme), [theme]);
  const headBank = useMemo(() => makeMaterialBank(theme), [theme]);
  useEffect(() => {
    return () => {
      baseBank.dispose();
      headBank.dispose();
    };
  }, [baseBank, headBank]);

  const basePlane = useMemo(() => new Plane(new Vector3(-1, 0, 0), 0), []);
  const headPlane = useMemo(() => new Plane(new Vector3(1, 0, 0), 0), []);

  const identities = useMemo(() => buildOccurrenceKeys(variants), [variants]);
  // Build Three.js groups for Base + every variant head (shared across all layouts & modes)
  const sceneGroups = useMemo(() => {
    const baseVariant = variants[0];
    const baseData = buildGroupForSide(
      baseVariant.id,
      "base",
      baseVariant.scene,
      baseVariant.report,
      geomCache.get(baseVariant.scene)!,
      baseBank,
      false,
      identities,
    );
    const heads = new Map<string, BuiltPaneData>();
    const activeBases = new Map<string, BuiltPaneData>();
    for (const v of variants) {
      const geoms = geomCache.get(v.scene)!;
      heads.set(v.id, buildGroupForSide(v.id, "head", v.scene, v.report, geoms, headBank, true, identities));
      activeBases.set(
        v.id,
        v === baseVariant
          ? baseData
          : buildGroupForSide(v.id, "base", v.scene, v.report, geoms, baseBank, false, identities),
      );
    }
    return { baseData, heads, activeBases };
  }, [variants, geomCache, baseBank, headBank, identities]);

  // Mount/unmount groups into scene graph cleanly
  const mountedRootRef = useRef<Group | null>(null);
  useEffect(() => {
    const root = mountedRootRef.current;
    if (!root) return;
    while (root.children.length) root.remove(root.children[0]);
    const added = new Set<Group>();
    const addOnce = (g: Group) => {
      if (!added.has(g)) {
        added.add(g);
        g.visible = false;
        root.add(g);
      }
    };
    addOnce(sceneGroups.baseData.group);
    sceneGroups.activeBases.forEach((d) => addOnce(d.group));
    sceneGroups.heads.forEach((d) => addOnce(d.group));
    invalidate();
  }, [sceneGroups, invalidate]);

  // Optical cut plane reticle for Wipe
  const cutPlaneGeom = useMemo(() => {
    const pad = axisPlan.radius * 0.12;
    const h = axisPlan.size.z + pad * 2;
    const w = (axisPlan.axis === "x" ? axisPlan.size.y : axisPlan.size.x) + pad * 2;
    const planeGeo = new PlaneGeometry(w, h);
    const frameEdges = new EdgesGeometry(planeGeo);
    return { planeGeo, frameEdges };
  }, [axisPlan]);

  useEffect(() => {
    return () => {
      cutPlaneGeom.planeGeo.dispose();
      cutPlaneGeom.frameEdges.dispose();
    };
  }, [cutPlaneGeom]);

  const cutFillMat = useMemo(
    () =>
      new MeshBasicMaterial({
        color: new Color(STUDIO_PALETTES[theme].cutFrame),
        transparent: true,
        opacity: 0.02,
        depthWrite: false,
        side: DoubleSide,
      }),
    [theme],
  );
  const cutLineMat = useMemo(
    () =>
      new LineBasicMaterial({
        color: new Color(STUDIO_PALETTES[theme].cutFrame),
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    [theme],
  );
  useEffect(() => {
    return () => {
      cutFillMat.dispose();
      cutLineMat.dispose();
    };
  }, [cutFillMat, cutLineMat]);

  // Selection match helper (matches consistently across ALL panes/revisions)
  const selectedMatches = useMemo(() => selection.map((target) => {
    const v = variants.find((x) => x.id === target.variantId) ?? activeVariant;
    const ch = target.kind === "change" ? v.report.changes[target.changeIndex] : undefined;
    const base = ch?.occ.base ?? [], head = ch?.occ.head ?? [];
    return {
      variantId: target.kind === "change" ? target.variantId : null,
      moved: ch?.category === "position_modified",
      base: new Set(base),
      head: new Set(head),
      keys: new Set(target.kind === "part" ? [target.partKey] : [
        ...base.filter((i) => v.scene.base[i]).map((i) => identities.key(v.id, "base", i)),
        ...head.filter((i) => v.scene.head[i]).map((i) => identities.key(v.id, "head", i)),
      ]),
    };
  }), [selection, variants, activeVariant, identities]);

  // Precompute clean display labels matching the Changes panel for hover tooltips
  const changeLabelCache = useMemo(() => {
    const map = new Map<string, Map<number, string>>();
    for (const v of variants) {
      prepareChangeIndex(v);
      const inner = new Map<number, string>();
      for (const row of changeRows(v.report, v.scene, v.fileName)) {
        inner.set(row.i, cleanDisplayName(partName(row)));
      }
      map.set(v.id, inner);
    }
    return map;
  }, [variants]);

  const hasSelection = selected !== null;

  // Apply materials, fadeUnchanged, overlay z-fighting separation, isolate, and hidden keys
  useEffect(() => {
    const isOverlay = layout === "single" && singleMode === "overlay";
    const isStandard = layout === "single" && singleMode === "standard";
    const isSplit = layout === "split";

    baseBank.setFront(isOverlay && overlayFocus === "old");
    headBank.setFront(isOverlay && overlayFocus === "new");

    const applyToPane = (pane: BuiltPaneData, isReferencePane: boolean) => {
      const bank = pane.side === "base" ? baseBank : headBank;
      const geoms = geomCache.get(pane.scene)!;
      const isOverlayBg =
        isOverlay &&
        ((overlayFocus === "new" && pane.side === "base") ||
          (overlayFocus === "old" && pane.side === "head"));
      const isOverlayFg = isOverlay && !isOverlayBg;

      pane.meshes.forEach((mesh, idx) => {
        const meta = mesh.userData.pick as PickMeta;
        const occ = pane.occs[meta.occIndex];
        const isHidden = hiddenKeys.has(meta.partKey);
        if (isHidden) {
          mesh.visible = false;
          pane.edges[idx].visible = false;
          return;
        }

        const isSel = selectedMatches.some((match) =>
          match.variantId === pane.variantId ? match[pane.side].has(meta.occIndex) : match.keys.has(meta.partKey));

        // A part goes with the groups of its colors, and shows while it is selected.
        const shownChanges = paintedChanges(meta.changes, isSel ? undefined : hiddenCats);
        if (!isSel && ((isolated && hasSelection) || (!shownChanges.length && paintedChanges(meta.changes).length > 0))) {
          mesh.visible = false;
          pane.edges[idx].visible = false;
          return;
        }

        const isSelectedMovedBase =
          isStandard &&
          pane.side === "base" &&
          selectedMatches.some((match) => match.moved && match.variantId === pane.variantId && match.base.has(meta.occIndex));

        // In Standard single mode, show base ONLY for removed parts (red) and selected Moved change (ghost)
        if (isStandard && pane.side === "base" && occ.s !== "removed" && !isSelectedMovedBase) {
          mesh.visible = false;
          pane.edges[idx].visible = false;
          return;
        }

        // Determine if this mesh should render as ghost
        let isGhost = false;
        let isOverlayGhostMat = false;

        if (isSelectedMovedBase) {
          isGhost = true;
          isOverlayGhostMat = true;
        } else if (isOverlayBg) {
          const keepSolidAccent =
            (overlayFocus === "new" && occ.s === "removed") ||
            (overlayFocus === "old" && occ.s === "added");
          if (hasSelection && !isSel) {
            isGhost = true;
          } else if (!keepSolidAccent) {
            isGhost = true;
            isOverlayGhostMat = true;
          }
        } else if (hasSelection && !isSel) {
          isGhost = true;
        } else if (!hasSelection) {
          if (isReferencePane) {
            // Pane 0 in Side-by-Side: fade ONLY genuinely unchanged parts; keep changed parts solid
            if (fadeUnchanged && !occ.s) isGhost = true;
          } else if (fadeUnchanged && !occ.s) {
            isGhost = true;
          }
        }

        const bg = geoms[occ.g];
        let mat: MeshStandardMaterial | MeshStandardMaterial[];
        let edgeMat: LineBasicMaterial;

        if (isGhost) {
          mat = isOverlayGhostMat ? bank.overlayGhost : bank.ghost;
          edgeMat = bank.edgeFaint;
        } else if (isReferencePane) {
          // Reference pane NEVER shows stale v1 orange/blue diff colors — ONLY removed parts in red
          if (occ.s === "removed" && bank.byCat.has("removed")) {
            mat = bank.byCat.get("removed")!;
            edgeMat = isSel ? bank.edgeSelected : bank.edgeSemantic;
          } else {
            mat = bank.neutral;
            edgeMat = isSel ? bank.edgeSelected : bank.edgeSolid;
          }
        } else {
          const [painted, rest] = shownChanges;
          if (painted === "geometry_modified") {
            mat = !bg.marked ? bank.byCat.get(painted)! : rest ? bank.reshapedMoved : bank.reshaped;
            edgeMat = isSel ? bank.edgeSelected : bank.edgeReshaped;
          } else if (painted) {
            mat = bank.byCat.get(painted)!;
            edgeMat = isSel ? bank.edgeSelected : bank.edgeSemantic;
          } else {
            mat = bank.neutral;
            edgeMat = isSel ? bank.edgeSelected : bank.edgeSolid;
          }
        }

        meta.isGhost = isGhost;
        mesh.material = mat;
        mesh.visible = true;
        mesh.renderOrder = isSelectedMovedBase ? 1 : isOverlayBg ? (isGhost ? 1 : 2) : isOverlayFg ? 3 : 0;
        pane.edges[idx].material = edgeMat;
        pane.edges[idx].visible = true;
        pane.edges[idx].renderOrder = mesh.renderOrder;
      });
    };

    const activeRefBase = sceneGroups.activeBases.get(activeVariant.id) ?? sceneGroups.baseData;
    applyToPane(sceneGroups.baseData, isSplit && sceneGroups.baseData === activeRefBase);
    sceneGroups.activeBases.forEach((d) => {
      if (d !== sceneGroups.baseData) applyToPane(d, isSplit && d === activeRefBase);
    });
    sceneGroups.heads.forEach((d) => applyToPane(d, false));
    invalidate();
  }, [
    sceneGroups,
    activeVariant.id,
    baseBank,
    headBank,
    geomCache,
    layout,
    singleMode,
    overlayFocus,
    fadeUnchanged,
    selectedMatches,
    hasSelection,
    isolated,
    hiddenKeys,
    hiddenCats,
    invalidate,
  ]);

  // Clipping plane math for Wipe
  const isWipe = layout === "single" && singleMode === "wipe";
  const pureOld = isWipe && wipe <= 0.05;
  const pureNew = isWipe && wipe >= 99.95;
  const showCutPlane = isWipe && !pureOld && !pureNew && selected === null;
  const span = Math.max(axisPlan.maxC - axisPlan.minC, 1e-3);
  const cutCoord = axisPlan.maxC - (wipe / 100) * span;

  useEffect(() => {
    if (isWipe && !pureOld && !pureNew) {
      basePlane.normal.copy(axisPlan.dir).negate();
      basePlane.constant = cutCoord;
      headPlane.normal.copy(axisPlan.dir);
      headPlane.constant = -cutCoord;
      baseBank.setPlanes([basePlane]);
      headBank.setPlanes([headPlane]);
      cutFillMat.opacity = scrubbing ? 0.06 : 0.02;
      cutLineMat.opacity = scrubbing ? 0.42 : 0.16;
    } else {
      baseBank.setPlanes([]);
      headBank.setPlanes([]);
    }
    invalidate();
  }, [isWipe, pureOld, pureNew, cutCoord, axisPlan, basePlane, headPlane, baseBank, headBank, scrubbing, cutFillMat, cutLineMat, invalidate]);

  // Refit only the depth interval for the actual current camera pose. A fixed
  // tiny near plane makes polygon offset represent millimetres at far zoom,
  // allowing a changed surface to appear in front of unrelated solid parts.
  const fitCameraDepth = (cam: PerspectiveCamera) => {
    cam.updateMatrixWorld();
    const centerDepth = -depthScratch.copy(axisPlan.center).applyMatrix4(cam.matrixWorldInverse).z;
    const { near, far } = cameraDepthRange(centerDepth, axisPlan.radius);
    cam.near = near;
    cam.far = far;
    cam.updateProjectionMatrix();
  };

  // Clean perspective projection (no setViewOffset hack)
  useEffect(() => {
    const pCam = camera as PerspectiveCamera;
    pCam.clearViewOffset();
    pCam.aspect = Math.max(size.width, 1) / Math.max(size.height, 1);
    pCam.updateProjectionMatrix();
    invalidate();
  }, [camera, size.width, size.height, layout, invalidate]);

  // Compute whole-model camera pose using actual pane aspect ratio
  const wholePose = useCallback(
    (paneAspectOverride?: number) => {
      const dir = new Vector3(angle[0], angle[1], angle[2]).normalize();
      const vFov = (35 * Math.PI) / 180;
      let paneAspect: number;
      if (paneAspectOverride && paneAspectOverride > 0) {
        paneAspect = paneAspectOverride;
      } else if (layout === "split") {
        const el = paneElementsRef.current[0];
        if (el && el.clientWidth > 0 && el.clientHeight > 0) {
          paneAspect = el.clientWidth / el.clientHeight;
        } else {
          const nPanes = Math.max(1 + variants.length, 1);
          paneAspect = Math.max(size.width / nPanes, 1) / Math.max(size.height - 34, 1);
        }
      } else {
        paneAspect = Math.max(size.width, 1) / Math.max(size.height, 1);
      }
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * paneAspect);
      const limitingFov = Math.min(vFov, hFov);
      const fitDist =
        (axisPlan.radius / Math.sin(Math.max(limitingFov, 0.2) / 2)) *
        (layout === "split" ? 1.12 : 1.05);
      const dist = Math.max(fitDist, axisPlan.radius * 3.0, 10);
      return {
        target: axisPlan.center.clone(),
        pos: axisPlan.center.clone().addScaledVector(dir, dist),
      };
    },
    [angle, axisPlan, layout, variants.length, size.height, size.width, paneElementsRef],
  );

  // Compute selected target bounding box in world frame
  const computeSelectionBox = useCallback((): Box3 | null => {
    const box = new Box3();
    const tmp = new Box3();
    const m4 = new Matrix4();
    const world = new Matrix4();

    const expandOcc = (scene: Scene, side: Side, occIdx: number) => {
      const occ = scene[side][occIdx];
      if (!occ || occ.g < 0) return;
      const geoms = geomCache.get(scene);
      const bb = geoms?.[occ.g]?.mesh.boundingBox;
      if (!bb) return;
      tmp.copy(bb);
      const r = occ.m;
      m4.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1);
      if (side === "head") world.multiplyMatrices(registrationInverse(scene.registration), m4);
      else world.copy(m4);
      tmp.applyMatrix4(world);
      box.union(tmp);
    };

    for (const target of selection) {
      const v = variants.find((x) => x.id === target.variantId) ?? activeVariant;
      if (target.kind === "part") {
        expandOcc(v.scene, target.side, target.occIndex);
        continue;
      }
      const ch = v.report.changes[target.changeIndex];
      ch?.occ.base.forEach((bi) => expandOcc(v.scene, "base", bi));
      ch?.occ.head.forEach((hi) => expandOcc(v.scene, "head", hi));
    }
    return box.isEmpty() ? null : box;
  }, [selection, variants, activeVariant, geomCache]);

  // ── Shared camera pose across Single view ↔ Side-by-Side
  const sharedPoseRef = useRef<{ pos: Vector3; target: Vector3 } | null>(null);
  const prevVariantsRef = useRef<VariantRevision[]>(variants);
  const prevLayoutRef = useRef<StudioLayout>(layout);
  const goalRef = useRef<{ pos: Vector3; target: Vector3 } | null>(null);
  // A resized single viewport can refit an untouched whole-assembly pose.
  // A different camera position, target or zoom belongs to the reviewer.
  const wholeFitRef = useRef<{ pos: Vector3; target: Vector3; zoom: number } | null>(null);
  const previousAspectRef = useRef<number | null>(null);
  const initializedRef = useRef(false);
  const userZoomedRef = useRef(false);
  const hadSelectionRef = useRef(false);
  const lastCamDistRef = useRef<number | null>(null);
  const dragModeRef = useRef<DragMode>(dragMode);
  dragModeRef.current = dragMode;

  const snapSingleWholeFit = (pose: { pos: Vector3; target: Vector3 }) => {
    const ctrl = singleControlsRef.current;
    if (!ctrl) {
      camera.position.copy(pose.pos);
      camera.lookAt(pose.target);
      return;
    }
    // A snap to a whole-model fit replaces the old gesture, including its
    // residual damping. Otherwise a tiny old pan can move the fitted camera
    // on the next frame and make it look like a manually changed pose.
    const damping = ctrl.enableDamping;
    ctrl.enableDamping = false;
    ctrl.update();
    lastCamDistRef.current = null;
    camera.position.copy(pose.pos);
    ctrl.target.copy(pose.target);
    ctrl.update();
    ctrl.enableDamping = damping;
    wholeFitRef.current = { pos: camera.position.clone(), target: ctrl.target.clone(), zoom: (camera as PerspectiveCamera).zoom };
  };
  // The resize effect is driven by viewport changes, not by a new angle
  // array from an unrelated local/PR hover render.
  const resizeFitRef = useRef({ camera: camera as PerspectiveCamera, radius: axisPlan.radius, wholePose, snapSingleWholeFit });
  resizeFitRef.current = { camera: camera as PerspectiveCamera, radius: axisPlan.radius, wholePose, snapSingleWholeFit };

  // ── Per-Pane Cameras & Independent/Synced OrbitControls for N-Up Side-by-Side
  const paneCount = 1 + variants.length;
  const paneCamerasRef = useRef<PerspectiveCamera[]>([]);
  const paneControlsRef = useRef<ThreeOrbitControls[]>([]);
  const syncingRef = useRef(false);
  const lastInteractedPaneRef = useRef(0);
  const syncedRef = useRef(synced);
  syncedRef.current = synced;

  useEffect(() => {
    if (layout !== "split") {
      for (const c of paneControlsRef.current) c.dispose();
      paneControlsRef.current = [];
      paneCamerasRef.current = [];
      return;
    }

    const cams: PerspectiveCamera[] = [];
    const ctrls: ThreeOrbitControls[] = [];
    const saved = sharedPoseRef.current;
    let isReady = false;

    for (let i = 0; i < paneCount; i++) {
      const el = paneElementsRef.current[i];
      if (!el) continue;
      const basePane = paneElementsRef.current[0];
      const aspect = el.clientWidth > 0 && el.clientHeight > 0 ? el.clientWidth / el.clientHeight
        : basePane && basePane.clientWidth > 0 && basePane.clientHeight > 0 ? basePane.clientWidth / basePane.clientHeight : 1;
      const pose = wholePose(aspect);
      const pCam = new PerspectiveCamera(
        35,
        aspect,
        Math.max(axisPlan.radius * 0.002, 0.05),
        Math.max(axisPlan.radius * 120, 1e5),
      );
      pCam.up.set(0, 0, 1);
      pCam.position.copy(saved ? saved.pos : pose.pos);

      const ctrl = new ThreeOrbitControls(pCam, el);
      ctrl.target.copy(saved ? saved.target : pose.target);
      ctrl.enableDamping = true;
      ctrl.dampingFactor = 0.085;
      ctrl.enablePan = true;
      ctrl.screenSpacePanning = true;
      ctrl.panSpeed = 0.9;
      ctrl.mouseButtons =
        dragModeRef.current === "pan"
          ? { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
          : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
      ctrl.minDistance = Math.max(axisPlan.radius * 0.2, 1);
      ctrl.maxDistance = Math.max(axisPlan.radius * 16, 100);
      ctrl.update();

      ctrl.addEventListener("start", () => {
        lastInteractedPaneRef.current = i;
        goalRef.current = null;
        lastCamDistRef.current = pCam.position.distanceTo(ctrl.target);
      });
      ctrl.addEventListener("change", () => {
        if (isReady && !syncingRef.current && !goalRef.current) {
          const d = pCam.position.distanceTo(ctrl.target);
          if (lastCamDistRef.current !== null && Math.abs(d - lastCamDistRef.current) / Math.max(lastCamDistRef.current, 1e-3) > 0.01) {
            userZoomedRef.current = true;
          }
          lastCamDistRef.current = d;
        }
        if (isReady && !syncingRef.current && (i === lastInteractedPaneRef.current || syncedRef.current)) {
          sharedPoseRef.current = {
            pos: pCam.position.clone(),
            target: ctrl.target.clone(),
          };
        }
        if (syncedRef.current && !syncingRef.current) {
          syncingRef.current = true;
          for (let j = 0; j < ctrls.length; j++) {
            if (j === i) continue;
            cams[j].position.copy(pCam.position);
            cams[j].zoom = pCam.zoom;
            cams[j].updateProjectionMatrix();
            ctrls[j].target.copy(ctrl.target);
            ctrls[j].update();
          }
          syncingRef.current = false;
        }
        invalidate();
      });

      cams.push(pCam);
      ctrls.push(ctrl);
    }

    isReady = true;
    paneCamerasRef.current = cams;
    paneControlsRef.current = ctrls;
    lastInteractedPaneRef.current = 0;
    invalidate();

    return () => {
      for (const c of ctrls) c.dispose();
      paneControlsRef.current = [];
      paneCamerasRef.current = [];
    };
  }, [layout, paneCount, variants, axisPlan, paneElementsRef, splitMountSeq, invalidate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-invalidate on viewport size changes (e.g. toggling docked right panel).
  useEffect(() => {
    const aspect = size.width > 0 && size.height > 0 ? size.width / size.height : null;
    const previousAspect = previousAspectRef.current;
    previousAspectRef.current = aspect;
    if (layout === "split") {
      paneCamerasRef.current.forEach((cam, idx) => {
        const el = paneElementsRef.current[idx];
        if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
        cam.aspect = el.clientWidth / el.clientHeight;
        cam.updateProjectionMatrix();
      });
    } else if (aspect !== null && aspect !== previousAspect && initializedRef.current) {
      const fit = wholeFitRef.current;
      const ctrl = singleControlsRef.current;
      const { camera: pCam, radius, wholePose: fitPose, snapSingleWholeFit: snap } = resizeFitRef.current;
      const epsilon = Math.max(radius * 1e-6, 1e-7);
      // OrbitControls can round-trip an identical pose through spherical coordinates.
      // Only refit that same pose, or an explicit whole-fit animation still in progress.
      if (fit && ctrl && pCam.zoom === fit.zoom && (goalRef.current === fit || (!goalRef.current &&
          pCam.position.distanceTo(fit.pos) <= epsilon && ctrl.target.distanceTo(fit.target) <= epsilon))) {
        snap(fitPose(aspect));
        goalRef.current = null;
        sharedPoseRef.current = { pos: pCam.position.clone(), target: ctrl.target.clone() };
      }
    }
    invalidate();
  }, [size.width, size.height, layout, arrangement, activeVariantId, paneElementsRef, invalidate]);

  // Snap all panes to last-interacted pane when toggling Independent -> Synced
  useEffect(() => {
    if (layout !== "split" || !synced) return;
    const cams = paneCamerasRef.current;
    const ctrls = paneControlsRef.current;
    const srcIdx = Math.min(lastInteractedPaneRef.current, Math.max(ctrls.length - 1, 0));
    if (!cams[srcIdx] || !ctrls[srcIdx]) return;
    syncingRef.current = true;
    for (let j = 0; j < ctrls.length; j++) {
      if (j === srcIdx) continue;
      cams[j].position.copy(cams[srcIdx].position);
      cams[j].zoom = cams[srcIdx].zoom;
      cams[j].updateProjectionMatrix();
      ctrls[j].target.copy(ctrls[srcIdx].target);
      ctrls[j].update();
    }
    syncingRef.current = false;
    invalidate();
  }, [synced, layout, invalidate]);

  // Per-pane reset button handler
  useEffect(() => {
    if (!resetPaneKey || layout !== "split") return;
    const idx = resetPaneKey.pane;
    const el = paneElementsRef.current[idx];
    const cam = paneCamerasRef.current[idx];
    const ctrl = paneControlsRef.current[idx];
    if (!cam || !ctrl) return;
    const aspect = el && el.clientWidth > 0 && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : undefined;
    const pose = wholePose(aspect);
    cam.position.copy(pose.pos);
    ctrl.target.copy(pose.target);
    ctrl.update();
    invalidate();
  }, [resetPaneKey, layout, paneElementsRef, wholePose, invalidate]);

  // Restore shared pose when switching Side-by-Side -> Single view
  useEffect(() => {
    const prevLayout = prevLayoutRef.current;
    prevLayoutRef.current = layout;
    if (prevLayout === "split" && layout === "single" && sharedPoseRef.current) {
      const saved = sharedPoseRef.current;
      camera.position.copy(saved.pos);
      if (singleControlsRef.current) {
        singleControlsRef.current.target.copy(saved.target);
        singleControlsRef.current.update();
      } else {
        camera.lookAt(saved.target);
      }
      goalRef.current = null;
      invalidate();
    }
  }, [layout, camera, invalidate]);

  // Fit immediately on assembly switch (variants change) & smooth lerp on explicit Fit (fitKey)
  useEffect(() => {
    const variantsChanged = prevVariantsRef.current !== variants;
    userZoomedRef.current = false;
    lastCamDistRef.current = null;
    if (variantsChanged) {
      prevVariantsRef.current = variants;
      sharedPoseRef.current = null;
      initializedRef.current = false;
      hadSelectionRef.current = false;
    }

    const opening = !initializedRef.current || variantsChanged;
    const start = opening && startCamera
      ? { pos: new Vector3().fromArray(startCamera), target: new Vector3().fromArray(startCamera, 3) } : null;
    const pose = { ...(start ?? wholePose()), zoom: (camera as PerspectiveCamera).zoom };
    wholeFitRef.current = pose;
    if (opening) {
      initializedRef.current = true;
      if (layout === "single") snapSingleWholeFit(pose);
      else {
        camera.position.copy(pose.pos);
        if (singleControlsRef.current) {
          singleControlsRef.current.target.copy(pose.target);
          singleControlsRef.current.update();
        } else camera.lookAt(pose.target);
      }
      paneCamerasRef.current.forEach((c, i) => {
        const el = paneElementsRef.current[i];
        const aspect = el && el.clientWidth > 0 && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : undefined;
        const pPose = start ?? wholePose(aspect);
        c.position.copy(pPose.pos);
        paneControlsRef.current[i]?.target.copy(pPose.target);
        paneControlsRef.current[i]?.update();
      });
      sharedPoseRef.current = { pos: pose.pos.clone(), target: pose.target.clone() };
      if (start) wholeFitRef.current = null;
      goalRef.current = null;
      invalidate();
      return;
    }
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      if (layout === "single") snapSingleWholeFit(pose);
      else {
        camera.position.copy(pose.pos);
        if (singleControlsRef.current) {
          singleControlsRef.current.target.copy(pose.target);
          singleControlsRef.current.update();
        }
      }
      paneCamerasRef.current.forEach((c, i) => {
        const el = paneElementsRef.current[i];
        const aspect = el && el.clientWidth > 0 && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : undefined;
        const pPose = wholePose(aspect);
        c.position.copy(pPose.pos);
        paneControlsRef.current[i]?.target.copy(pPose.target);
        paneControlsRef.current[i]?.update();
      });
      sharedPoseRef.current = { pos: pose.pos.clone(), target: pose.target.clone() };
      goalRef.current = null;
    } else {
      goalRef.current = pose;
    }
    invalidate();
  }, [variants, fitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const buttons =
      dragMode === "pan"
        ? { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
        : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
    if (singleControlsRef.current) {
      singleControlsRef.current.enablePan = true;
      singleControlsRef.current.screenSpacePanning = true;
      singleControlsRef.current.panSpeed = 0.9;
      singleControlsRef.current.mouseButtons = buttons;
    }
    for (const c of paneControlsRef.current) {
      c.enablePan = true;
      c.screenSpacePanning = true;
      c.panSpeed = 0.9;
      c.mouseButtons = buttons;
    }
  }, [dragMode, layout, splitMountSeq]);

  useImperativeHandle(cameraRef, () => () => {
    const pane = layout === "split" ? lastInteractedPaneRef.current : -1;
    const cam = paneCamerasRef.current[pane] ?? camera, target = (paneControlsRef.current[pane] ?? singleControlsRef.current)?.target;
    if (!target) return null;
    const whole = pane < 0 ? wholeFitRef.current : wholePose(cam.aspect), near = axisPlan.radius * 1e-3;
    if (whole && cam.position.distanceTo(whole.pos) < near && target.distanceTo(whole.target) < near) return null;
    return [...cam.position.toArray(), ...target.toArray()];
  });

  useEffect(() => {
    onViewportReady?.(true);
    return () => onViewportReady?.(false);
  }, [onViewportReady]);

  // Drawn over everything, as a spot can be inside a part or behind another.
  const spotOutline = useMemo(() => {
    if (!selected || !focusSpot || focusSpot.key !== focusKey) return null;
    const box = new Box3(new Vector3(...focusSpot.spot.min), new Vector3(...focusSpot.spot.max));
    const outline = new Box3Helper(box.expandByScalar(box.getSize(new Vector3()).length() * 0.04), theme === "dark" ? 0xffffff : 0x111111);
    (outline.material as LineBasicMaterial).depthTest = false;
    outline.renderOrder = 1000;
    return outline;
  }, [selected, focusSpot, focusKey, theme]);
  useEffect(() => {
    invalidate();
    return () => spotOutline?.dispose();
  }, [spotOutline, invalidate]);

  const previousFocusKey = useRef(0);
  const framedCount = useRef(0);
  const previousGuidedRequest = useRef(guidedRequest);
  const guidedGoal = useRef<typeof goalRef.current>(null);
  useEffect(() => {
    if (guidedGoal.current && guidedGoal.current === goalRef.current &&
        (!guidedActive || !guidedRequest || !currentGuidedRequest(guidedRequest, variants, activeVariantId, selected))) {
      goalRef.current = null;
      invalidate();
    }
    if (guidedGoal.current !== goalRef.current) guidedGoal.current = null;
  }, [guidedActive, guidedRequest, variants, activeVariantId, selected, invalidate]);
  useEffect(() => {
    const ordinary = previousFocusKey.current !== focusKey && focusKey !== 0;
    const guided = previousGuidedRequest.current !== guidedRequest && guidedRequest != null;
    previousFocusKey.current = focusKey;
    previousGuidedRequest.current = guidedRequest;
    if (!ordinary && !guided) return;
    if (guided && (!guidedActive || layout !== "single" || !currentGuidedRequest(guidedRequest, variants, activeVariantId, selected))) return;
    const part = computeSelectionBox();
    if (!part) {
      if (guided) onGuidedUnavailable?.();
      return;
    }
    const spot = !guided && focusSpot?.key === focusKey ? focusSpot.spot : null;
    const bb = spot ? new Box3(new Vector3(...spot.min), new Vector3(...spot.max)) : part;
    const target = bb.getCenter(new Vector3());
    const boxRadius = bb.getBoundingSphere(new Sphere()).radius;
    const radius = Math.max(boxRadius, axisPlan.radius * 0.12);
    const refCam =
      layout === "split" && paneCamerasRef.current[0] ? paneCamerasRef.current[0] : camera;
    const refTgt =
      layout === "split" && paneControlsRef.current[0]
        ? paneControlsRef.current[0].target
        : singleControlsRef.current?.target ?? axisPlan.center;
    const currentDist = refCam.position.distanceTo(refTgt);
    const dir = refCam.position.clone().sub(refTgt);
    if (dir.lengthSq() < 1e-4) dir.set(angle[0], angle[1], angle[2]);
    dir.normalize();
    if (spot) {
      // Look at its marks from where they face, or else from the side of the part that it is on.
      const out = new Vector3(...spot.facing);
      if (!out.lengthSq()) out.subVectors(target, part.getCenter(new Vector3()));
      out.normalize();
      const along = dir.dot(out);
      if (along < 0.5) dir.addScaledVector(out, 1 - along).normalize();
    }
    const perspective = camera as PerspectiveCamera;
    const { aspect } = refCam as PerspectiveCamera;
    const autoDist = Math.max(radius * 3.6 * narrowness(aspect), axisPlan.radius * 0.52);
    const guidedFit = guided ? guidedDistance(boxRadius, perspective.getEffectiveFOV() * Math.PI / 180,
      size.width / size.height, Math.max(axisPlan.radius * 0.2, 1), Math.max(axisPlan.radius * 16, 100), perspective.near) : null;
    if (guided && (guidedFit === null || !singleControlsRef.current)) {
      onGuidedUnavailable?.();
      return;
    }
    // Several parts are framed again as each one comes or goes. A single part keeps the distance from before.
    const several = selection.length > 1 || framedCount.current > 1;
    framedCount.current = selection.length;
    // A tall view shows little across, so a distance kept from before must still fit the whole selection.
    const dist = guidedFit ?? (spot ? Math.max(boxRadius * 8 * narrowness(aspect), axisPlan.radius * 0.2, 1) : !several && (userZoomedRef.current || hadSelectionRef.current)
      ? Math.max(currentDist, aspect < 1 ? autoDist : radius * 1.4) : autoDist);
    wholeFitRef.current = null; // a selected-part view is not a whole-assembly fit
    hadSelectionRef.current = true;
    const pos = target.clone().addScaledVector(dir, dist);
    lastCamDistRef.current = dist;

    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      camera.position.copy(pos);
      singleControlsRef.current?.target.copy(target);
      singleControlsRef.current?.update();
      paneCamerasRef.current.forEach((c, i) => {
        c.position.copy(pos);
        paneControlsRef.current[i]?.target.copy(target);
        paneControlsRef.current[i]?.update();
      });
      goalRef.current = null;
    } else {
      goalRef.current = { pos, target };
      if (guided) guidedGoal.current = goalRef.current;
    }
    invalidate();
  }, [focusKey, guidedRequest]); // explicit focus requests, not selection or camera changes

  // Unified pointer picking & hover (handles BOTH single-pane AND N-up Side-by-Side panes)
  useEffect(() => {
    const raycaster = new Raycaster();
    const ndc = new Vector2();

    const activeSingleTargets = (): Group[] => {
      const baseD = sceneGroups.activeBases.get(activeVariant.id) ?? sceneGroups.baseData;
      const headD = sceneGroups.heads.get(activeVariant.id)!;
      if (isWipe) {
        if (pureOld) return [baseD.group];
        if (pureNew) return [headD.group];
        return [headD.group, baseD.group];
      }
      if (singleMode === "overlay" && overlayFocus === "old") {
        return [baseD.group, headD.group];
      }
      return [headD.group, baseD.group];
    };

    const metaToTarget = (hit: PickMeta) =>
      targetAt(variants.find((x) => x.id === hit.variantId) ?? activeVariant, hit.side, hit.occIndex, hit.partKey, shownChange(hit, hiddenCats));

    const pickAt = (clientX: number, clientY: number, paneIdx: number | null): PickMeta | null => {
      if (layout === "split" && paneIdx !== null) {
        const el = paneElementsRef.current[paneIdx];
        const cam = paneCamerasRef.current[paneIdx];
        if (!el || !cam) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        ndc.set(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1,
        );
        const grp =
          paneIdx === 0
            ? (sceneGroups.activeBases.get(activeVariant.id) ?? sceneGroups.baseData).group
            : sceneGroups.heads.get(variants[paneIdx - 1]?.id ?? "")?.group;
        if (!grp) return null;
        const prev = grp.visible;
        grp.visible = true;
        raycaster.setFromCamera(ndc, cam);
        const hit = pickPart(raycaster, [grp], cam, gl, rect.height);
        grp.visible = prev;
        return hit;
      }

      const canvas = gl.domElement;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const targets = activeSingleTargets();
      return pickPart(raycaster, targets, camera as PerspectiveCamera, gl, rect.height);
    };

    let downX = 0;
    let downY = 0;
    let activePaneIdx: number | null = null;
    let hoverFrame = 0;
    let pendingHover: { el: HTMLElement; paneIdx: number | null; x: number; y: number } | null = null;
    const cleanups: (() => void)[] = [];
    const clearHover = () => {
      if (hoverFrame) cancelAnimationFrame(hoverFrame);
      hoverFrame = 0;
      pendingHover = null;
      onHover(null);
    };
    const updateHover = () => {
      hoverFrame = 0;
      const move = pendingHover;
      pendingHover = null;
      if (!move || !move.el.isConnected) return;
      const { el, paneIdx, x, y } = move;
      const hit = pickAt(x, y, paneIdx);
      el.style.cursor = hit ? "pointer" : dragModeRef.current === "pan" ? "move" : "grab";
      if (!hit) { onHover(null); return; }
      const v = variants.find((variant) => variant.id === hit.variantId) ?? activeVariant;
      const chIdx = mostSpecificChangeIndex(v, hit.side, hit.occIndex, shownChange(hit, hiddenCats));
      const resolvedName = chIdx >= 0
        ? (changeLabelCache.get(v.id)?.get(chIdx) ?? cleanDisplayName(hit.name))
        : cleanDisplayName(hit.name);
      const resolvedStatus = pointerStatus(hit) || statusLabelFor(v.report.changes[chIdx]?.category);
      const r = el.getBoundingClientRect();
      onHover({ name: resolvedName, statusLabel: resolvedStatus, x, y,
        bounds: layout === "split" && paneIdx !== null ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : undefined });
    };

    const attach = (el: HTMLElement, paneIdx: number | null) => {
      const onDown = (e: PointerEvent) => {
        clearHover();
        downX = e.clientX;
        downY = e.clientY;
        activePaneIdx = paneIdx;
      };
      const onUp = (e: PointerEvent) => {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
        if (activePaneIdx !== paneIdx) return;
        const hit = pickAt(e.clientX, e.clientY, paneIdx);
        onPickTarget(hit ? metaToTarget(hit) : null, addsToSelection(e));
      };
      const onMove = (e: PointerEvent) => {
        if (e.buttons !== 0) { clearHover(); return; }
        pendingHover = { el, paneIdx, x: e.clientX, y: e.clientY };
        if (!hoverFrame) hoverFrame = requestAnimationFrame(updateHover);
      };
      const onLeave = () => clearHover();

      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerleave", onLeave);
      el.addEventListener("pointercancel", onLeave);
      cleanups.push(() => {
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerleave", onLeave);
        el.removeEventListener("pointercancel", onLeave);
      });
    };

    if (layout === "split") {
      for (let i = 0; i < paneCount; i++) {
        const el = paneElementsRef.current[i];
        if (el) attach(el, i);
      }
    } else {
      attach(gl.domElement, null);
    }

    return () => {
      cleanups.forEach((fn) => fn());
      clearHover();
    };
  }, [
    layout,
    singleMode,
    overlayFocus,
    isWipe,
    paneCount,
    variants,
    activeVariant,
    sceneGroups,
    gl,
    camera,
    pureOld,
    pureNew,
    paneElementsRef,
    splitMountSeq,
    changeLabelCache,
    onPickTarget,
    onHover,
  ]);

  // Unified priority-1 renderer (ONE persistent WebGL context)
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05);
    const goal = goalRef.current;

    if (goal) {
      const t = 1 - Math.exp(-8.5 * dt);
      if (layout === "split") {
        let moving = false;
        paneCamerasRef.current.forEach((c, i) => {
          const ctrl = paneControlsRef.current[i];
          if (!ctrl) return;
          c.position.lerp(goal.pos, t);
          ctrl.target.lerp(goal.target, t);
          ctrl.update();
          if (c.position.distanceTo(goal.pos) >= axisPlan.radius * 0.004) moving = true;
        });
        if (!moving) goalRef.current = null;
        else invalidate();
      } else if (singleControlsRef.current) {
        camera.position.lerp(goal.pos, t);
        singleControlsRef.current.target.lerp(goal.target, t);
        singleControlsRef.current.update();
        if (
          camera.position.distanceTo(goal.pos) < axisPlan.radius * 0.004 &&
          singleControlsRef.current.target.distanceTo(goal.target) < axisPlan.radius * 0.004
        ) {
          if (goal === wholeFitRef.current) snapSingleWholeFit(goal);
          else {
            camera.position.copy(goal.pos);
            singleControlsRef.current.target.copy(goal.target);
            singleControlsRef.current.update();
          }
          goalRef.current = null;
        } else {
          invalidate();
        }
      }
    }

    const cutGrp = cutPlaneGroupRef.current;
    const allGroups: Group[] = [sceneGroups.baseData.group];
    sceneGroups.activeBases.forEach((d) => allGroups.push(d.group));
    sceneGroups.heads.forEach((d) => allGroups.push(d.group));
    const hideAll = () => allGroups.forEach((g) => { g.visible = false; });

    if (layout === "split") {
      const canvasRect = gl.domElement.getBoundingClientRect();
      const prevAutoClear = gl.autoClear;
      gl.autoClear = false;
      gl.setScissorTest(true);
      if (cutGrp) cutGrp.visible = false;

      // Clear full canvas once before scissored pane draws
      gl.setViewport(0, 0, Math.max(size.width, 1), Math.max(size.height, 1));
      gl.setScissor(0, 0, Math.max(size.width, 1), Math.max(size.height, 1));
      gl.clear();

      for (let i = 0; i < paneCount; i++) {
        const el = paneElementsRef.current[i];
        const pCam = paneCamerasRef.current[i];
        const pCtrl = paneControlsRef.current[i];
        if (!el || !pCam || !pCtrl) continue;

        const paneRect = el.getBoundingClientRect();
        if (paneRect.width <= 0 || paneRect.height <= 0) continue;

        pCtrl.update();

        const x = paneRect.left - canvasRect.left;
        const y = canvasRect.bottom - paneRect.bottom;
        const w = paneRect.width;
        const h = paneRect.height;

        pCam.aspect = w / h;
        fitCameraDepth(pCam);

        hideAll();
        if (i === 0) {
          const refBase = sceneGroups.activeBases.get(activeVariant.id) ?? sceneGroups.baseData;
          refBase.group.visible = true;
        } else {
          const v = variants[i - 1];
          const headD = v ? sceneGroups.heads.get(v.id) : undefined;
          if (headD) headD.group.visible = true;
        }

        gl.setViewport(x, y, w, h);
        gl.setScissor(x, y, w, h);
        gl.render(threeScene, pCam);
      }

      gl.setScissorTest(false);
      gl.setViewport(0, 0, size.width, size.height);
      gl.autoClear = prevAutoClear;
      hideAll();
      return;
    }

    // Single-pane draw (Standard, Wipe, Overlay)
    hideAll();
    const activeBase = sceneGroups.activeBases.get(activeVariant.id) ?? sceneGroups.baseData;
    const activeHead = sceneGroups.heads.get(activeVariant.id)!;

    if (singleMode === "wipe") {
      activeBase.group.visible = !pureNew;
      activeHead.group.visible = !pureOld;
      if (cutGrp) cutGrp.visible = showCutPlane;
    } else if (singleMode === "overlay") {
      activeBase.group.visible = true;
      activeHead.group.visible = true;
      if (cutGrp) cutGrp.visible = false;
    } else {
      // standard: solid head + removed base parts
      activeBase.group.visible = true;
      activeHead.group.visible = true;
      if (cutGrp) cutGrp.visible = false;
    }

    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
    fitCameraDepth(camera as PerspectiveCamera);
    gl.render(threeScene, camera);
  }, 1);

  const r = axisPlan.radius;
  const cx = axisPlan.center.x;
  const cy = axisPlan.center.y;
  const cz = axisPlan.center.z;
  const isLight = theme === "light";

  const cutSignedPos = cutCoord * axisPlan.sign;
  const cutPos: [number, number, number] =
    axisPlan.axis === "x" ? [cutSignedPos, cy, cz] : [cx, cutSignedPos, cz];
  const cutRot: [number, number, number] =
    axisPlan.axis === "x" ? [Math.PI / 2, Math.PI / 2, 0] : [Math.PI / 2, 0, 0];

  return (
    <>
      <hemisphereLight
        args={[
          isLight ? "#FFFFFF" : "#E8EEF8",
          isLight ? "#D8D3C8" : "#4A5263",
          isLight ? 1.15 : 1.45,
        ]}
      />
      <directionalLight
        position={[cx + r * 2.2, cy - r * 1.9, cz + r * 2.8]}
        intensity={isLight ? 1.55 : 1.85}
        color={isLight ? "#FFF9F0" : "#FFF8EE"}
      />
      <directionalLight
        position={[cx - r * 2.4, cy + r * 1.4, cz + r * 1.2]}
        intensity={isLight ? 0.65 : 1.05}
        color={isLight ? "#E4ECF7" : "#C4D6F0"}
      />
      <directionalLight
        position={[cx - r * 0.6, cy + r * 2.4, cz - r * 1.2]}
        intensity={isLight ? 0.4 : 0.78}
        color={isLight ? "#FFFFFF" : "#AFC2DC"}
      />

      <group ref={mountedRootRef} />

      <group ref={cutPlaneGroupRef} position={cutPos} rotation={cutRot} visible={false} renderOrder={20}>
        <mesh geometry={cutPlaneGeom.planeGeo} material={cutFillMat} raycast={() => {}} />
        <lineSegments geometry={cutPlaneGeom.frameEdges} material={cutLineMat} raycast={() => {}} />
      </group>

      {spotOutline && <primitive object={spotOutline} raycast={() => {}} />}

      <OrbitControls
        ref={singleControlsRef}
        makeDefault
        enabled={layout !== "split"}
        enableDamping
        dampingFactor={0.085}
        enablePan
        screenSpacePanning
        panSpeed={0.9}
        mouseButtons={
          dragMode === "pan"
            ? { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
            : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN }
        }
        minDistance={Math.max(r * 0.2, 1)}
        maxDistance={Math.max(r * 16, 100)}
        onStart={() => {
          goalRef.current = null;
          if (singleControlsRef.current) {
            lastCamDistRef.current = camera.position.distanceTo(singleControlsRef.current.target);
          }
        }}
        onChange={() => {
          if (layout === "single" && singleControlsRef.current && !goalRef.current) {
            const d = camera.position.distanceTo(singleControlsRef.current.target);
            if (lastCamDistRef.current !== null && Math.abs(d - lastCamDistRef.current) / Math.max(lastCamDistRef.current, 1e-3) > 0.01) {
              userZoomedRef.current = true;
            }
            lastCamDistRef.current = d;
            sharedPoseRef.current = {
              pos: camera.position.clone(),
              target: singleControlsRef.current.target.clone(),
            };
          }
          invalidate();
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------ exported component

export function StudioViewport(props: StudioViewportProps) {
  const {
    variants,
    activeVariantId,
    theme,
    layout,
    angle,
    synced,
    baseName,
    variantLabels,
    onSelectVariant,
    onRenameBase,
    onRenameVariant,
  } = props;
  const [contextLost, setContextLost] = useState(false);
  const paneElementsRef = useRef<(HTMLDivElement | null)[]>([]);
  // The same functions in every render. Others would empty the list while the model starts within the same commit.
  const paneRefs = useMemo(() => Array.from({ length: variants.length + 1 }, (_, i) => (el: HTMLDivElement | null) => {
    paneElementsRef.current[i] = el;
  }), [variants.length]);
  const [splitMountSeq, setSplitMountSeq] = useState(0);
  const [resetPaneKey, setResetPaneKey] = useState<{ pane: number; seq: number } | null>(null);
  const [editingPaneId, setEditingPaneId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const stageRef = useRef<HTMLDivElement>(null);
  const [arrangement, setArrangement] = useState<SplitArrangement>("all");
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || layout !== "split") return;
    const measure = () => setArrangement(splitArrangement(stage.clientWidth, stage.clientHeight, variants.length + 1));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [layout, variants.length, contextLost]);

  const axisPlan = useMemo(() => computeAxisPlan(variants, angle), [variants, angle]);

  useEffect(() => {
    setContextLost(false);
  }, [variants, layout]);

  // Trigger listener & OrbitControls re-attachment reliably whenever split pane divs mount
  useEffect(() => {
    if (layout === "split") {
      setSplitMountSeq((s) => s + 1);
    } else {
      setEditingPaneId(null);
    }
  }, [layout, variants.length, contextLost]);

  const handleLost = useCallback(() => setContextLost(true), []);
  const handleRestored = useCallback(() => setContextLost(false), []);

  const commitRename = useCallback(
    (paneId: string, isVariant: boolean) => {
      const cleaned = draftName.trim().slice(0, 48);
      setEditingPaneId(null);
      if (!cleaned) return;
      if (!isVariant) {
        onRenameBase?.(cleaned);
      } else {
        onRenameVariant?.(paneId, cleaned);
      }
    },
    [draftName, onRenameBase, onRenameVariant],
  );

  const fallback = (
    <div className="studio-stage-fallback">
      <div className="studio-stage-fallback-card studio-surface-bar">
        <strong style={{ fontSize: "var(--ui-text-md)", color: "var(--studio-ink)" }}>
          3D viewport unavailable
        </strong>
        <span style={{ fontSize: "var(--ui-text-md)", lineHeight: 1.45 }}>
          WebGL could not be initialized or was lost. The change list and report download still work. Reload the
          page or enable hardware acceleration.
        </span>
      </div>
    </div>
  );

  if (contextLost) return <div ref={stageRef} className="studio-stage">{fallback}</div>;

  const paneDefs = [
    { id: "__base__", title: baseName || "Original", subtitle: "Reference", isVariant: false },
    ...variants.map((v) => ({
      id: v.id,
      title: variantLabels?.[v.id] || v.label,
      subtitle: v.subtitle,
      isVariant: true,
    })),
  ];

  const paired = variants.length > 1 && arrangement !== "all";
  const activeIndex = Math.max(0, variants.findIndex(v => v.id === activeVariantId));

  const initialPos: [number, number, number] = [
    axisPlan.center.x + angle[0] * axisPlan.radius * 1.8,
    axisPlan.center.y + angle[1] * axisPlan.radius * 1.8,
    axisPlan.center.z + angle[2] * axisPlan.radius * 1.8,
  ];

  const cameraProps = {
    fov: 35,
    near: Math.max(axisPlan.radius * 0.002, 0.05),
    far: Math.max(axisPlan.radius * 120, 1e5),
    up: [0, 0, 1] as [number, number, number],
    position: initialPos,
  };

  return (
    <div
      ref={stageRef}
      className="studio-stage"
      role="region"
      aria-label={layout === "split" ? "Side-by-side 3D comparison viewport" : "3D comparison viewport"}
      onContextMenu={(e) => e.preventDefault()}
    >
      <CanvasErrorBoundary fallback={fallback} resetKey={`${theme}-${layout}-${variants.length}`}>
        <div className="studio-stage-inner">
          <Canvas
            frameloop="demand"
            dpr={[1, 2]}
            // By default the model waits for a resize to end, and trails the edge of the inspector.
            resize={{ debounce: 0 }}
            gl={{ antialias: true, alpha: true, localClippingEnabled: true, powerPreference: "high-performance" }}
            camera={cameraProps}
            style={{ position: "absolute", inset: 0, touchAction: "none" }}
          >
            <StudioEngine
              {...props}
              resetPaneKey={resetPaneKey}
              paneElementsRef={paneElementsRef}
              splitMountSeq={splitMountSeq}
              arrangement={arrangement}
              axisPlan={axisPlan}
              onContextLost={handleLost}
              onContextRestored={handleRestored}
            />
          </Canvas>

          {layout === "split" && paired && variants.length > 1 && (
            <div className="studio-split-revisions">
              <span role="status">2 of {paneDefs.length} views · Revision {activeIndex + 1} of {variants.length}</span>
              <label>
                <span className="sr-only">Visible revision</span>
                <select value={activeVariantId} onChange={e => onSelectVariant?.(e.target.value)}>
                  {variants.map(v => <option key={v.id} value={v.id}>{variantLabels?.[v.id] || v.label}</option>)}
                </select>
              </label>
            </div>
          )}

          {/* N-Up Side-by-Side Flush Pane Headers + Scissored Canvas Regions */}
          {layout === "split" && (
            <div
              className="studio-split-grid"
              data-arrangement={paired ? arrangement : "all"}
              data-multi={variants.length > 1 || undefined}
              style={{ "--pane-count": paneDefs.length } as CSSProperties}
            >
              {paneDefs.map((p, idx) => {
                const isActiveVariant = p.isVariant && variants.length > 1 && activeVariantId === p.id;
                const canSelect = p.isVariant && variants.length > 1 && !!onSelectVariant;
                const canRename = p.isVariant ? !!onRenameVariant : !!onRenameBase;
                const isEditing = editingPaneId === p.id;
                return (
                  <div key={p.id} className="studio-split-pane" hidden={paired && p.isVariant && !isActiveVariant} data-variant={p.isVariant || undefined}>
                    <div
                      className="studio-pane-header"
                      data-selectable={canSelect || undefined}
                      data-active={isActiveVariant || undefined}
                      role={canSelect ? "button" : undefined}
                      tabIndex={canSelect ? 0 : undefined}
                      aria-pressed={canSelect ? isActiveVariant : undefined}
                      onClick={() => {
                        if (canSelect && !isEditing) onSelectVariant?.(p.id);
                      }}
                      onKeyDown={(e) => {
                        if (isEditing) return;
                        if (canSelect && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          onSelectVariant?.(p.id);
                        }
                      }}
                    >
                      <span className="studio-pane-title-wrap">
                        {isEditing ? (
                          <input
                            type="text"
                            className="studio-inline-rename-input"
                            value={draftName}
                            maxLength={48}
                            autoFocus
                            aria-label={`Rename ${p.title}`}
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => e.stopPropagation()}
                            onChange={(e) => setDraftName(e.target.value)}
                            onBlur={() => commitRename(p.id, p.isVariant)}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitRename(p.id, p.isVariant);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setEditingPaneId(null);
                              }
                            }}
                          />
                        ) : (
                          <>
                            <span
                              className="studio-pane-title"
                              onDoubleClick={(e) => {
                                if (!canRename) return;
                                e.stopPropagation();
                                setDraftName(p.title);
                                setEditingPaneId(p.id);
                              }}
                              data-tip={canRename ? "Double-click to rename" : undefined}
                            >
                              {p.title}
                            </span>
                            {canRename && (
                              <button
                                type="button"
                                className="studio-inline-rename-btn"
                                aria-label={`Rename ${p.title}`}
                                data-tip="Rename"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDraftName(p.title);
                                  setEditingPaneId(p.id);
                                }}
                                onPointerDown={(e) => e.stopPropagation()}
                              >
                                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M11.5 2.5a1.6 1.6 0 0 1 2.2 2.2L5.2 13.2 2 14l.8-3.2 8.7-8.3Z" />
                                </svg>
                              </button>
                            )}
                          </>
                        )}
                        {!isEditing && p.subtitle && <span className="studio-pane-subtitle">· {p.subtitle}</span>}
                      </span>
                      {!synced && (
                        <button
                          type="button"
                          className="studio-pane-reset"
                          onClick={(e) => {
                            e.stopPropagation();
                            setResetPaneKey((prev) => ({ pane: idx, seq: (prev?.seq ?? 0) + 1 }));
                          }}
                          data-tip={`Reset ${p.title} camera`}
                        >
                          Reset
                        </button>
                      )}
                    </div>
                    <div
                      ref={paneRefs[idx]}
                      className="studio-pane-canvas"
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </CanvasErrorBoundary>
    </div>
  );
}
