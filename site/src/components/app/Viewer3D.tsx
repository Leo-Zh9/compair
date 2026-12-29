"use client";

// The 3D view. Overlay: the old revision as a ghost, the new one coloured by change.
// Side by side: one canvas per revision, each with its own camera and orbit controls;
// when the cameras are linked, moving one moves the other.
//
// Loaded on demand (next/dynamic), so three.js is not part of any page's first load.

import { OrbitControls } from "@react-three/drei";
import { Canvas, events, useFrame, useThree } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Box3,
  EdgesGeometry,
  LineSegments,
  LineBasicMaterial,
  BufferAttribute,
  BufferGeometry,
  Color,
  DecrementStencilOp,
  Group,
  Matrix4,
  Mesh,
  MeshPhongMaterial,
  NotEqualStencilFunc,
  MOUSE,
  PerspectiveCamera,
  ReplaceStencilOp,
  Sphere,
  TOUCH,
  Vector3,
} from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { COLOR, NEUTRAL, PRIORITY, SELECTED } from "@/types";
import { advance, arc, clearView, places, spots } from "@/lib/clearView";
import type { Body, Place, Subject } from "@/lib/clearView";
import { markedGeometry } from "@/lib/marks";
import { centerLine, constantWidth, pickLine, viewHeight } from "@/lib/lines";
import type { Mask } from "@/lib/visibility";
import type { Category, Occurrence, Scene, Side } from "@/types";

export type ViewMode = "overlay" | "split" | "wipe";
export type CameraStore = Partial<Record<string, number[]>>;

export type ViewerColors = typeof COLOR & { neutral?: string; selected?: string };

export interface ViewerProps {
  colors: ViewerColors;
  front?: Side; // the solid revision in Overlay
  labels?: Record<Side, string>;
  scene: Scene;
  stacks: Record<Side, Map<number, number[]>>;
  mode: ViewMode;
  linked: boolean;
  dim: boolean;
  cutaway: boolean;
  active?: Category;
  framing: number;
  angle: [number, number, number];
  wipe: number;
  onWipe: (value: number) => void;
  cameras: CameraStore;
  selected: Mask;
  hidden: Mask;
  selectionMargin?: number;
  frameKey: number; // changes when the selection should be framed, 0 for a new result and after a fit
  fitKey: number; // changes when the whole model should be framed, 0 for a new result
  peak: number; // the largest distance between the two surfaces of the selected part
  place: number | null; // of the places that onPlaces told, the one to frame
  onPlaces: (places: Place[]) => void; // where the selected part changed
  openOnPart: boolean; // a new model starts on the whole part with its selected change
  whole: boolean; // the selected part has one color, not only where it changed
  onOpen: (closer: boolean) => void; // it did, and a click can go closer to the change
  onPick: (side: Side, index: number | null) => void;
  onHover: (side: Side, index: number | null) => void; // the part under the mouse, for the caption
}

// ------------------------------------------------------------------ materials

// Separate coincident faces by depth-buffer units, without moving the CAD geometry.
// Selected surfaces come first, then change priority, context, and finally ghosts.
const depthBias = (category: Category) => 4 + 4 * PRIORITY.indexOf(category);
const contextBias = 4 + 4 * PRIORITY.length;
const mat = (color: string, opacity = 1, bias = 0) =>
  new MeshPhongMaterial({
    color: new Color(color),
    shininess: 16,
    specular: new Color(0x505050),
    // a little self-light keeps colours clear against the dark background
    emissive: new Color(color).multiplyScalar(0.065),
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    polygonOffset: opacity < 1 || bias > 0,
    polygonOffsetFactor: opacity < 1 ? 1 : 0,
    polygonOffsetUnits: opacity < 1 ? contextBias + 4 : bias,
  });

// A drawing has thin lines only, so what stays in the background needs more of its color to be seen at all.
function makeMaterials(flat: boolean) {
  const byCat = new Map<string, MeshPhongMaterial>();
  const focused = new Map<string, MeshPhongMaterial>();
  const byCatFaded = new Map<string, MeshPhongMaterial>();
  for (const [cat, c] of Object.entries(COLOR)) {
    byCat.set(cat, mat(c!, 1, depthBias(cat as Category)));
    focused.set(cat, mat(c!));
    byCatFaded.set(cat, mat(c!, flat ? 0.5 : 0.27));
  }
  const all = {
    surface: new MeshPhongMaterial({
      vertexColors: true, shininess: 16, specular: 0x505050,
      polygonOffset: true, polygonOffsetUnits: depthBias("geometry_modified"),
    }),
    focusedSurface: new MeshPhongMaterial({ vertexColors: true, shininess: 16, specular: 0x505050 }),
    ghost: mat("#d4d4d4", flat ? 0.3 : 0.07),
    fade: mat(NEUTRAL, flat ? 0.3 : 0.095),
    neutral: mat(NEUTRAL, 1, contextBias),
    selected: mat(SELECTED),
    focused,
    byCat,
    byCatFaded,
  };
  // Deep inside an assembly, many faint parts in front of the selected one would turn its color gray. So only two of
  // them are drawn over it. The stencil starts at 3 there and at 0 elsewhere, and 1 is the end.
  if (!flat) {
    for (const m of [all.selected, all.focusedSurface, ...focused.values()])
      Object.assign(m, { stencilWrite: true, stencilRef: 3, stencilZPass: ReplaceStencilOp });
    for (const m of [all.ghost, all.fade])
      Object.assign(m, { stencilWrite: true, stencilRef: 1, stencilFunc: NotEqualStencilFunc, stencilZPass: DecrementStencilOp });
  }
  if (flat) {
    for (const m of [all.neutral, all.ghost, all.fade]) constantWidth(m, 1.25);
    for (const m of [all.selected, ...focused.values(), ...byCat.values(), ...byCatFaded.values()]) constantWidth(m, 2.5);
  }
  return all;
}


// ------------------------------------------------------------------ model

interface Item {
  mesh: Mesh;
  side: Side;
  index: number;
  occ: Occurrence;
  overlay: boolean;
}

interface Model {
  materials: ReturnType<typeof makeMaterials>;
  recolor(colors: ViewerColors): void;
  overlay: Group[];
  base: Group;
  head: Group;
  items: Item[];
  flat: boolean; // a drawing: seen from straight above, with lines of a constant width
  bounds: Box3;
  edgeCache: Map<BufferGeometry, EdgesGeometry>;
  wipe: { value: number };
  cut: (material: MeshPhongMaterial | LineBasicMaterial, side: Side) => MeshPhongMaterial | LineBasicMaterial;
  dispose(): void;
}

const noRaycast = () => {};

function buildModel(scene: Scene): Model {
  const flat = !!scene.flat;
  const materials = makeMaterials(flat);
  let palette: ViewerColors = COLOR;
  const geometries = scene.meshes.map((m) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(m.positions, 3));
    // STL already has one vertex per triangle corner. Reuse that buffer for
    // face colors instead of expanding the entire revision a second time.
    const sequential = m.positions.length === m.index.length * 3 && m.index.every((v, i) => v === i);
    if (!sequential) g.setIndex(new BufferAttribute(m.index, 1));
    g.computeVertexNormals();
    if (flat) centerLine(g);
    if (m.changedFaces) {
      const { geometry: flat, hot: mask } = markedGeometry(g, m);
      const region = new Box3(),
        point = new Vector3();
      const colors = new Uint8Array(mask.length * 9);
      const hot = new Color(COLOR.geometry_modified!).multiplyScalar(255);
      const cold = new Color(NEUTRAL).multiplyScalar(255);
      const corners = flat.getAttribute("position").array;
      for (let i = 0; i < mask.length * 3; i++) {
        const changed = mask[Math.floor(i / 3)];
        (changed ? hot : cold).toArray(colors, 3 * i);
        if (changed) region.expandByPoint(point.fromArray(corners, 3 * i));
      }
      if (!region.isEmpty()) flat.userData.region = region;
      flat.userData.hot = mask;
      if (m.changedCuts) flat.userData.outline = g.index ? g.toNonIndexed() : g; // edges come from the mesh as it was read
      flat.setAttribute("color", new BufferAttribute(colors, 3, true));
      flat.computeBoundingSphere();
      return flat;
    }
    g.computeBoundingSphere();
    return g;
  });
  // The head is drawn in the base's frame: when the exporter moved the whole model
  // (head = G * base), G^-1 brings it back.
  const reg = new Matrix4();
  if (scene.registration) {
    const r = scene.registration;
    reg.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1).invert();
  }
  // Reveal both revisions in one draw space, with a common camera and depth buffer.
  const wipe = { value: 0 };
  const variants = new Map<string, MeshPhongMaterial | LineBasicMaterial>();
  function cut(source: MeshPhongMaterial | LineBasicMaterial, side: Side) {
    const key = source.uuid + side;
    const cached = variants.get(key);
    if (cached) return cached;
    const variant = source.clone();
    variant.customProgramCacheKey = () => source.customProgramCacheKey() + "wipe-" + side;
    variant.onBeforeCompile = (shader, renderer) => {
      source.onBeforeCompile(shader, renderer);
      shader.uniforms.divider = wipe;
      shader.vertexShader =
        "varying vec2 screenPos;\n" +
        shader.vertexShader.replace(
          "#include <project_vertex>",
          "#include <project_vertex>\n screenPos = gl_Position.xw;",
        );
      shader.fragmentShader =
        "varying vec2 screenPos; uniform float divider;\n" +
        shader.fragmentShader.replace(
          "void main() {",
          "void main() { if ((screenPos.x / screenPos.y + 1.0) * 0.5 " +
            (side === "base" ? ">=" : "<") +
            " divider) discard;",
        );
    };
    variants.set(key, variant);
    return variant;
  }
  const edgeCache = new Map<BufferGeometry, EdgesGeometry>();
  const items: Item[] = [];
  const build = (side: Side, occ: Occurrence[], overlay: boolean) => {
    const group = new Group();
    if (side === "head") {
      group.matrixAutoUpdate = false;
      group.matrix.copy(reg);
    }
    occ.forEach((o, index) => {
      if (o.g < 0 || !geometries[o.g]) return;
      const mesh = new Mesh(geometries[o.g], materials.neutral);
      const m = o.m;
      mesh.matrixAutoUpdate = false;
      mesh.matrix.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);
      const item: Item = { mesh, side, index, occ: o, overlay };
      mesh.userData.item = item;
      group.add(mesh);
      items.push(item);
    });
    group.updateMatrixWorld(true);
    return group;
  };
  const ob = build("base", scene.base, true);
  const oh = build("head", scene.head, true);
  const sb = build("base", scene.base, false);
  const sh = build("head", scene.head, false);
  const bounds = new Box3().setFromObject(oh).union(new Box3().setFromObject(ob));
  return {
    materials,
    recolor(colors) {
      if (colors === palette) return;
      const paint = (material: MeshPhongMaterial, color: string) => {
        material.color.set(color);
        material.emissive.copy(material.color).multiplyScalar(0.065);
        for (const side of ["base", "head"]) {
          const clone = variants.get(material.uuid + side);
          if (clone instanceof MeshPhongMaterial) {
            clone.color.copy(material.color);
            clone.emissive.copy(material.emissive);
          }
        }
      };
      for (const map of [materials.byCat, materials.focused, materials.byCatFaded])
        for (const [key, material] of map) paint(material, colors[key as Category]!);
      if (colors.neutral) for (const material of [materials.neutral, materials.fade, materials.ghost]) paint(material, colors.neutral);
      if (colors.selected) paint(materials.selected, colors.selected);
      // Surface differences use per-face colors. Leave the neutral faces intact.
      if (palette.geometry_modified !== colors.geometry_modified) {
        const hot = new Color(colors.geometry_modified!).multiplyScalar(255);
        geometries.forEach((g) => {
          const mask = g.userData.hot as Uint8Array | undefined;
          if (!mask) return;
          const attr = g.getAttribute("color");
          for (let i = 0; i < mask.length; i++) {
            if (!mask[i]) continue;
            for (let k = 0; k < 3; k++) hot.toArray(attr.array, 9 * i + 3 * k);
          }
          attr.needsUpdate = true;
        });
      }
      palette = colors;
    },
    overlay: [ob, oh],
    base: sb,
    head: sh,
    items,
    flat,
    bounds,
    wipe,
    cut,
    edgeCache,
    dispose: () => {
      for (const entry of Object.values(materials)) {
        if (entry instanceof Map) entry.forEach(m => m.dispose());
        else entry.dispose();
      }
      geometries.forEach((g) => g.dispose());
      variants.forEach((m) => m.dispose());
      edgeCache.forEach((g) => g.dispose());
    },
  };
}

// The revision behind the other one in Overlay is a ghost, except for what only it has.
const behind = (it: Item, front: Side, category = it.occ.s) =>
  it.overlay && it.side !== front && category !== (front === "head" ? "removed" : "added");

function applyVisibility(model: Model, hidden: Mask, front: Side) {
  model.bounds.makeEmpty();
  for (const it of model.items) {
    const { mesh, side, index, overlay } = it;
    mesh.visible = !hidden[side].has(index);
    // Three's raycaster also hits invisible meshes. Skip them and the old overlay ghosts.
    mesh.raycast = mesh.visible && !behind(it, front) ? (model.flat ? pickLine : Mesh.prototype.raycast) : noRaycast;
    if (overlay && mesh.visible) model.bounds.expandByObject(mesh);
  }
}

const contour = new LineBasicMaterial({ color: 0x101010, transparent: true, opacity: 0.27, depthWrite: false });
const edgeMaterial = new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, depthWrite: false });
function restyle(model: Model, { dim, selected, hidden, mode, cutaway, active, stacks, whole, front = "head" }: ViewerProps) {
  const m = model.materials;
  const any = selected.base.size + selected.head.size > 0;
  for (const it of model.items) {
    const focused = selected[it.side].has(it.index);
    const category = (focused && active) || it.occ.s;
    const old = behind(it, front, category);
    let mt = m.neutral;
    const stack = stacks[it.side].get(it.index);
    const primary = stack?.find(i => selected[it.side].has(i)) ?? stack?.find(i => !hidden[it.side].has(i));
    if (primary !== undefined && primary !== it.index && !focused) mt = m.ghost;
    else if (old) mt = focused && category ? (m.byCatFaded.get(category) ?? m.ghost) : m.ghost;
    else if ((focused || !any) && category === "geometry_modified" && it.mesh.geometry.hasAttribute("color") && !(focused && whole))
      mt = focused ? m.focusedSurface : m.surface;
    else if (focused) mt = (category && m.focused.get(category)) || m.selected;
    else if (!any && category && category !== "metadata_changed" && category !== "hierarchy_changed")
      mt = m.byCat.get(category) || m.neutral;
    else if (dim || (cutaway && it.occ.name === "Tap_Center_6mm_rods")) mt = m.fade;
    else if (it.overlay && it.side !== front) mt = m.ghost; // it only stands out while nothing is selected
    const wipe = !it.overlay && mode === "wipe";
    it.mesh.material = wipe ? model.cut(mt, it.side) : mt;
    it.mesh.renderOrder = mt.transparent ? 1 : 0;
    const outlined = !model.flat && !mt.transparent && it.overlay === (mode === "overlay") && (focused || model.items.length < 550);
    const line = focused ? edgeMaterial : contour;
    const source: BufferGeometry = it.mesh.geometry.userData.outline ?? it.mesh.geometry;
    if (outlined && !it.mesh.children.length && source.attributes.position.count < 150000) {
      let geometry = model.edgeCache.get(it.mesh.geometry);
      if (!geometry) {
        geometry = new EdgesGeometry(source, 42);
        model.edgeCache.set(it.mesh.geometry, geometry);
      }
      const edge = new LineSegments(geometry, line);
      edge.raycast = noRaycast;
      it.mesh.add(edge);
    }
    const edge = it.mesh.children[0] as LineSegments | undefined;
    if (edge) {
      edge.visible = outlined;
      edge.material = wipe ? model.cut(line, it.side) : line;
    }
  }
}

// ------------------------------------------------------------------ panes

interface CameraMove {
  start: number;
  from: Vector3; // both relative to the target
  to: Vector3;
  fromTarget: Vector3;
  toTarget: Vector3;
}

interface ZoomFrame {
  radius: number;
  size: Vector3;
  margin: number;
  resetDirection: boolean;
}

interface Pane {
  flat: boolean;
  zoomFrame?: ZoomFrame;
  direction: Vector3;
  id: string;
  camera: PerspectiveCamera;
  controls: OrbitControlsImpl;
  invalidate: () => void;
  move: CameraMove | null;
  userMoved: boolean;
}

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// The distance from which a sphere fills the pane.
function fill(camera: PerspectiveCamera, radius: number) {
  return radius / Math.sin(Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(camera.aspect || 1, 1)));
}

function frameDistance(p: Pane, { radius, size, margin, resetDirection }: ZoomFrame) {
  // A drawing fills the pane from edge to edge, with a little room around it.
  if (p.flat) return (1.06 * Math.max(size.y, size.x / (p.camera.aspect || 1), 0.001)) / (2 * Math.tan(p.camera.fov * Math.PI / 360));
  const fit = resetDirection && margin < 1 ? Math.max(margin, 0.91 / Math.max(1, p.camera.aspect || 1)) : margin;
  return fill(p.camera, radius * fit);
}

// Derive the range from the framed geometry, including a selected surface patch.
// Zooming out always reaches a view of the whole model.
function zoomRange(p: Pane, model: Box3) {
  if (!p.zoomFrame) return;
  const distance = frameDistance(p, p.zoomFrame);
  p.controls.minDistance = p.flat ? distance / 200 : Math.max(p.zoomFrame.radius * 1.12, distance / 2.5);
  p.controls.maxDistance = distance * 1.8;
  if (model.isEmpty()) return;
  const { center, radius } = model.getBoundingSphere(new Sphere());
  p.controls.maxDistance = Math.max(distance * 1.8, fill(p.camera, radius + center.distanceTo(p.controls.target)));
}

const zoomFrame = (box: Box3, margin: number, resetDirection: boolean): ZoomFrame =>
  ({ radius: Math.max(box.getBoundingSphere(new Sphere()).radius, 0.001), size: box.getSize(new Vector3()), margin, resetDirection });

// After a drag the model glides on for a moment, and that would turn the next view away from what it shows.
function stopGliding({ camera, controls }: Pane) {
  const [position, target] = [camera.position.clone(), controls.target.clone()];
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
  camera.position.copy(position);
  controls.target.copy(target);
}

const viewDirection = (p: Pane) => p.camera.position.clone().sub(p.controls.target).normalize();

function frameBox(p: Pane, model: Box3, box: Box3, margin: number, resetDirection: boolean, animate: boolean, direction?: Vector3) {
  if (box.isEmpty()) return;
  stopGliding(p);
  const cam = p.camera;
  p.zoomFrame = zoomFrame(box, margin, resetDirection);
  const dir = direction ?? (resetDirection ? p.direction.clone().normalize() : viewDirection(p));
  const target = box.getCenter(new Vector3());
  const position = target.clone().addScaledVector(dir, frameDistance(p, p.zoomFrame));
  if (!animate || reducedMotion()) {
    p.move = null;
    p.controls.target.copy(target);
    cam.position.copy(position);
    zoomRange(p, model);
    p.controls.update();
    p.invalidate();
    return;
  }
  // During a fly-to, allow the camera to travel between the old and new ranges.
  p.controls.minDistance = 0;
  p.controls.maxDistance = Infinity;
  p.move = {
    start: performance.now(), from: cam.position.clone().sub(p.controls.target), to: position.sub(target),
    fromTarget: p.controls.target.clone(), toTarget: target,
  };
  p.invalidate();
}

// Runs a search while the page waits, but not for long. What is left goes on in small steps between
// the pictures, with a first view in the meantime, until the reader or another view takes over.
function look<T>(p: Pane, shared: Shared, search: Generator<void, T>, found: (result: T) => void, meanwhile: () => void) {
  const first = advance(search, 100);
  if (first) return found(first.value);
  meanwhile();
  const go = () => {
    if (shared.panes.get(p.id) !== p) return;
    const more = advance(search, 12);
    if (more) found(more.value);
    else wait();
  };
  const wait = () => later(shared, go, 4);
  wait();
}

function later(shared: Shared, run: () => void, delay = 0) {
  const timer = window.setTimeout(() => {
    shared.searches.delete(timer);
    run();
  }, delay);
  shared.searches.add(timer);
}

function cancelSearch(shared: Shared) {
  shared.due = false;
  cancelAnimationFrame(shared.frame);
  shared.searches.forEach((timer) => clearTimeout(timer));
  shared.searches.clear();
}

// The revision on the larger side of the divider.
const inView = ({ wipe }: Model): Side => (wipe.value > 0.5 ? "base" : "head");

const around = (box: Box3) => new Sphere(box.getCenter(new Vector3()), zoomFrame(box, 1, false).radius);

const NOTICED = 300; // pixels
const SHARE = 1 / 8; // On average a surface shows a quarter of itself to one side, and about half of that is hidden.

// From how far marks of this area cover so many pixels, if this share of them is seen.
const reach = ({ camera, controls }: Pane, area: number, pixels: number) =>
  Math.sqrt(area * SHARE / pixels) * controls.domElement!.clientHeight / (2 * Math.tan(camera.fov * Math.PI / 360));

interface CloseUp {
  box: Box3;
  subjects: Subject[];
  area: number; // of the marks in one place
  total: number; // and in all
  piece?: (share: number) => Pick<CloseUp, "box" | "subjects"> | null; // of the place, if so much of its marks is seen
}

const placed = ({ mesh }: Item) => spots({ geometry: mesh.geometry, matrix: mesh.matrixWorld, hot: mesh.geometry.userData.hot })
  .map((spot) => ({
    ...spot, box: spot.box.clone().applyMatrix4(mesh.matrixWorld), at: spot.at.clone().applyMatrix4(mesh.matrixWorld),
    triangles: spot.triangles.map((triangle) => triangle.map((v) => v.clone().applyMatrix4(mesh.matrixWorld))),
  }));

// The closest views of the selection: all that changed or, if that is far apart or a few pixels small, one place
// after the other. If only a long thin line of it is seen, such as a chamfer
// or the floor of a slot, there is a view of one piece.
function closeUps(p: Pane, shared: Shared) {
  const box = shared.selectionBox(p.id), subjects = shared.subjects(p.id, true);
  const chosen = shared.place();
  const places = chosen ? [chosen] : subjects.flatMap(({ targets }) => targets.flatMap((body) =>
    spots(body).map(({ box, area, at }) =>
      ({ box: box.clone().applyMatrix4(body.matrix), area, at: at.clone().applyMatrix4(body.matrix) }))))
    .sort((a, b) => b.area - a.area);
  const total = places.reduce((sum, { area }) => sum + area, 0);
  const near = frameDistance(p, zoomFrame(box, shared.selectionMargin, false));
  const inside = (within: Box3) =>
    subjects.map((s) => ({ ...s, targets: s.targets.map((body): Body => ({ ...body, within })) }));
  const together = !chosen && (!places.length || (around(places[0].box).radius * 8 > around(box).radius && reach(p, total, NOTICED) > near));
  const views: CloseUp[] = together ? [{ box, subjects, area: total, total }] : places.slice(0, 4).map((place) => (
    { ...place, total, subjects: inside(place.box.clone().expandByScalar(around(place.box).radius * 0.01)) }));
  if (places.length) {
    const { box, area, at } = places[0], length = 2 * around(box).radius;
    views[0].piece = (share) => {
      const width = Math.min(share, SHARE) * area / length;
      const box = new Box3().setFromCenterAndSize(at, new Vector3().setScalar(60 * width / Math.sqrt(3)));
      return width * 300 < length || area * 75 < length ** 2 ? { box, subjects: inside(box) } : null;
    };
  }
  return views;
}

// Frame the change from a side where nothing stands in front of it. A change inside a closed
// body cannot be seen from any side, so show the whole part, or else the whole model.
function frameSelection(p: Pane, shared: Shared, resetDirection: boolean, animate: boolean) {
  const model = shared.model.bounds, part = shared.selectionBox(p.id, false);
  if (part.isEmpty()) return;
  const current = resetDirection ? p.direction.clone().normalize() : viewDirection(p);
  const views: Pick<CloseUp, "box" | "subjects" | "piece">[] = [...closeUps(p, shared), { box: part, subjects: shared.subjects(p.id, false) }];
  const show = (box: Box3, direction: Vector3) =>
    frameBox(p, model, box, box === model ? shared.framing : shared.selectionMargin, resetDirection, animate, direction);
  const away = (box: Box3) => frameDistance(p, zoomFrame(box, shared.selectionMargin, resetDirection));
  function* search() {
    for (const { box, subjects, piece } of views) {
      const seen = yield* clearView(subjects, around(box), away(box), current, shared.place() ? SHARE : undefined);
      if (!seen) continue;
      const near = piece?.(seen.share);
      // One of the best sides, because little is seen from any. Seen from as far as the whole place. From close by, the camera could be inside the part and look out through it.
      const closer = near && (yield* clearView(near.subjects, around(near.box), away(box), seen.direction, 0.9));
      return near && closer ? { box: near.box, direction: closer.direction } : { box, direction: seen.direction };
    }
    return { box: model, direction: current };
  }
  look(p, shared, search(), ({ box, direction }) => show(box, direction), () => show(views[0].box, current));
}

// Own files open on the whole part with their first change, so that the reader recognizes it, seen
// from a side that shows the change. They open on the whole model if that is no farther away, until
// such a side is found, and for a drawing, where every line is a part. A change that would be a few
// pixels small is framed nearer, with as much around it as leaves it large enough to notice.
function framePart(p: Pane, shared: Shared) {
  const model = shared.model.bounds, current = p.direction.clone().normalize();
  const away = (box: Box3, margin: number) => frameDistance(p, zoomFrame(box, margin, false));
  const part = shared.selectionBox(p.id, false), partAway = away(part, shared.selectionMargin);
  const all = away(model, shared.framing), [place] = closeUps(p, shared), near = away(place.box, shared.selectionMargin);
  const wide = { box: model, margin: shared.framing };
  const first = shared.model.flat || partAway >= all ? wide : { box: part, margin: shared.selectionMargin };
  const show = ({ box, margin }: typeof wide, seen: { direction: Vector3; share: number } | null, animate = false) => {
    frameBox(p, model, box, margin, false, animate, seen?.direction ?? current);
    p.userMoved = true;
    remember(p, shared); // the controls do not report the first view of a new canvas
    const piece = seen && place.piece?.(seen.share);
    shared.onOpen((piece ? away(piece.box, shared.selectionMargin) : seen ? near : partAway) < away(box, margin) * 0.95);
  };
  if (shared.model.flat) return show(wide, { direction: current, share: 1 });
  function* search() {
    if (place.total && reach(p, place.total, NOTICED) < away(first.box, first.margin)) {
      const distance = Math.max(near, reach(p, place.area, 2 * NOTICED));
      const seen = yield* clearView(place.subjects, around(place.box), distance, current, SHARE);
      if (seen) return { view: { box: place.box, margin: shared.selectionMargin * distance / near }, seen };
    }
    const seen = yield* clearView(shared.subjects(p.id, true), around(first.box), away(first.box, first.margin), current);
    return { view: first, seen };
  }
  let waited = false;
  look(p, shared, search(), ({ view, seen }) => show(view, seen, waited), () => {
    waited = true;
    show(wide, { direction: current, share: 1 });
  });
}

interface Shared {
  framing: number;
  angle: [number, number, number];
  cameras: CameraStore;
  selectionMargin: number;
  panes: Map<string, Pane>;
  linked: boolean;
  syncing: boolean;
  model: Model;
  selectionBox: (paneId: string, patches?: boolean) => Box3;
  subjects: (paneId: string, patches: boolean) => Subject[];
  hasSelection: () => boolean;
  place: () => Place | undefined; // the one that the reader chose
  openOnPart: boolean;
  onOpen: (closer: boolean) => void;
  margin: number; // around all that is shown
  fit: (p: Pane) => void;
  due: boolean; // a selection waits to be framed, also for a view that is not there yet
  frameDue: () => void;
  frame: number; // the animation frame that starts a search for a view
  searches: Set<number>; // timers of the searches that have not ended
}

// For the other modes and for a copied link. The last number says that the view is of a selection.
function remember(p: Pane, shared: Shared) {
  shared.cameras[p.id] = [...p.camera.position.toArray(), ...p.controls.target.toArray(), p.zoomFrame?.resetDirection === false ? 1 : 0];
}

// The reader takes over the camera, with the pointer or the keyboard.
function takeOver(p: Pane, shared: Shared) {
  cancelSearch(shared);
  p.userMoved = true;
  zoomRange(p, shared.model.bounds);
  p.move = null;
}

// The same keys as on the home page. They turn and zoom the way a drag and the wheel do.
function pressKey(p: Pane, shared: Shared, key: string) {
  const { controls } = p;
  const step = p.flat && { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[key];
  if (step) {
    // A drawing moves by a tenth of the view.
    const height = 2 * p.camera.position.distanceTo(controls.target) * Math.tan(p.camera.fov * Math.PI / 360);
    takeOver(p, shared);
    for (const at of [p.camera.position, controls.target]) at.add(new Vector3(...step).multiplyScalar(height / 10));
    p.invalidate();
    return true;
  }
  const turn = Math.PI / 12;
  const act = {
    ArrowLeft: () => controls.setAzimuthalAngle(controls.getAzimuthalAngle() + turn),
    ArrowRight: () => controls.setAzimuthalAngle(controls.getAzimuthalAngle() - turn),
    ArrowUp: () => controls.setPolarAngle(Math.min(Math.PI, controls.getPolarAngle() + turn)),
    ArrowDown: () => controls.setPolarAngle(Math.max(0, controls.getPolarAngle() - turn)),
    "+": () => controls.dollyIn(0.9),
    "=": () => controls.dollyIn(0.9),
    "-": () => controls.dollyOut(0.9),
    Home: () => shared.fit(p),
    Escape: shared.hasSelection() ? undefined : () => shared.fit(p), // with a selection, it clears that
  }[key];
  if (!act) return false;
  takeOver(p, shared);
  controls.enableDamping = !reducedMotion();
  act();
  controls.enableDamping = true;
  p.invalidate();
  return true;
}

function syncFrom(shared: Shared, from: Pane) {
  if (!shared.linked || shared.syncing) return;
  shared.syncing = true;
  for (const p of shared.panes.values()) {
    if (p === from) continue;
    p.move = null;
    p.zoomFrame = from.zoomFrame;
    p.controls.minDistance = from.controls.minDistance;
    p.controls.maxDistance = from.controls.maxDistance;
    p.camera.position.copy(from.camera.position);
    p.controls.target.copy(from.controls.target);
    p.controls.update();
    p.userMoved = from.userMoved;
    p.invalidate();
  }
  shared.syncing = false;
}

// Drag to move a drawing, and zoom to the pointer.
const FLAT_CONTROLS = {
  enableRotate: false,
  zoomToCursor: true,
  mouseButtons: { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN },
  touches: { ONE: TOUCH.PAN, TWO: TOUCH.DOLLY_PAN },
};

// Straight down on a drawing, with y up. A camera that looks along its own upright has no left and right.
const ABOVE = new Vector3(0, -1e-4, 1).normalize();

function PaneScene({
  id,
  objects,
  shared,
  onPick,
  onHover,
}: {
  id: string;
  objects: Group[];
  shared: Shared;
  onPick: ViewerProps["onPick"];
  onHover: ViewerProps["onHover"];
}) {
  const { camera, invalidate, size } = useThree();
  const controls = useRef<OrbitControlsImpl>(null);
  const pane = useRef<Pane | null>(null);

  useEffect(() => {
    if (!controls.current) return;
    const { flat } = shared.model;
    const p: Pane = {
      id,
      flat,
      direction: flat ? ABOVE : new Vector3(...shared.angle),
      camera: camera as PerspectiveCamera,
      controls: controls.current,
      invalidate,
      move: null,
      userMoved: false,
    };
    pane.current = p;
    shared.panes.set(id, p);
    const saved = shared.cameras[id];
    if (
      saved &&
      (saved.length === 6 || saved.length === 7) &&
      saved.every((n) => Number.isFinite(n) && Math.abs(n) < 1e8) &&
      new Vector3(...saved.slice(0, 3)).distanceTo(new Vector3(...saved.slice(3))) > 0.001
    ) {
      p.camera.position.fromArray(saved);
      p.controls.target.fromArray(saved, 3);
      const away = p.camera.position.distanceTo(p.controls.target);
      // Links from before drawings were flat look from the side.
      if (flat) p.camera.position.copy(p.controls.target).addScaledVector(ABOVE, away);
      const selection = shared.hasSelection() ? shared.selectionBox(id) : new Box3();
      // Older links have only position and target. Use the assembly for those
      // unless the camera is already zoomed in on a small selection.
      const focus = !selection.isEmpty() && (saved.length === 7 ? saved[6] === 1 :
        selection.containsPoint(p.controls.target) && away <
          shared.model.bounds.getBoundingSphere(new Sphere()).radius * 2);
      const box = focus ? selection : shared.model.bounds;
      if (!box.isEmpty()) {
        p.zoomFrame = zoomFrame(box, focus ? shared.selectionMargin : shared.framing, !focus);
        zoomRange(p, shared.model.bounds);
      }
      p.userMoved = true;
      p.controls.update();
      invalidate();
    } else if (shared.openOnPart && !shared.selectionBox(id).isEmpty()) {
      framePart(p, shared);
    } else {
      // Start with the entire assembly in view.
      frameBox(p, shared.model.bounds, shared.model.bounds, shared.margin, true, false);
    }
    if (shared.due) later(shared, () => shared.frameDue());
    return () => {
      shared.panes.delete(id);
      pane.current = null;
    };
  }, [id, camera, invalidate, shared]);

  // a phone turning or a layout change: refit unless the view was moved by hand
  useEffect(() => {
    const p = pane.current;
    if (!p || shared.model.bounds.isEmpty()) return;
    if (!p.userMoved) frameBox(p, shared.model.bounds, shared.model.bounds, shared.margin, true, false);
    else if (!p.move) {
      zoomRange(p, shared.model.bounds);
      p.controls.update();
      invalidate();
    }
  }, [size.width, size.height, shared, invalidate]);

  // Keep depth precision as the camera moves, including dolly, transitions and shared links.
  useFrame(() => {
    const p = pane.current;
    if (!p) return;
    viewHeight.value = size.height;
    const cam = p.camera;
    const distance = cam.position.distanceTo(p.controls.target);
    const bounds = shared.model.bounds;
    const near = Math.max(distance * 0.04, 0.00001);
    const far = bounds.isEmpty() ? near * 100 :
      Math.max(near * 100, cam.position.distanceTo(bounds.min) + cam.position.distanceTo(bounds.max));
    if (cam.near === near && cam.far === far) return;
    cam.near = near;
    cam.far = far;
    cam.updateProjectionMatrix();
  });

  useFrame(() => {
    const p = pane.current;
    if (!p?.move) return;
    const move = p.move;
    const t = Math.min(1, (performance.now() - move.start) / 440);
    const progress = t * t * (3 - 2 * t);
    p.controls.target.lerpVectors(move.fromTarget, move.toTarget, progress);
    p.camera.position.copy(arc(move.from, move.to, progress)).add(p.controls.target);
    if (t === 1) {
      p.move = null;
      zoomRange(p, shared.model.bounds);
    }
    p.controls.update();
    if (p.move) p.invalidate();
    else syncFrom(shared, p);
  }, -0.5);

  const click = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 6) return; // a drag, not a click
    const it = e.object.userData.item as Item | undefined;
    if (!it) return;
    e.stopPropagation();
    onPick(it.side, it.index);
  };

  // hover is a mouse hint only: no touch, and nothing while a drag turns the view
  const move = (e: ThreeEvent<PointerEvent>) => {
    if (e.pointerType === "touch" || e.buttons) return;
    const it = e.object.userData.item as Item | undefined;
    if (!it) return;
    e.stopPropagation();
    onHover(it.side, it.index);
  };
  const out = (e: ThreeEvent<PointerEvent>) => {
    if (e.pointerType !== "touch") onHover("head", null);
  };

  return (
    <>
      <hemisphereLight intensity={0.55} color="#ffffff" groundColor="#898989" />
      <directionalLight position={[1, -1.5, 2]} intensity={2.55} />
      <directionalLight position={[-1.5, 1, -0.5]} intensity={0.55} />
      <directionalLight position={[-1, 2, 0.45]} intensity={1.5} />
      {objects.map((o) => (
        <primitive key={o.uuid} object={o} onClick={click} onPointerMove={move} onPointerOut={out} />
      ))}
      <OrbitControls
        ref={controls}
        makeDefault
        enableDamping
        dampingFactor={0.08}
        {...(shared.model.flat && FLAT_CONTROLS)}
        onStart={() => {
          const p = pane.current;
          if (p) takeOver(p, shared);
        }}
        onChange={() => {
          const p = pane.current;
          if (p) {
            if (p.flat) p.controls.target.z = 0; // zooming to the pointer moves it off the drawing
            remember(p, shared);
            syncFrom(shared, p);
          }
        }}
      />
    </>
  );
}

function View({
  id,
  objects,
  shared,
  onPick,
  onHover,
  label,
}: {
  id: string;
  objects: Group[];
  shared: Shared;
  onPick: ViewerProps["onPick"];
  onHover: ViewerProps["onHover"];
  label?: string;
}) {
  return (
    <div
      className="relative min-h-0 min-w-0 focus-visible:-outline-offset-2"
      tabIndex={0}
      role="application"
      aria-label={(label ? label + ", " : "") + (shared.model.flat ? "Drawing, arrow keys move" : "3D model, arrow keys turn") + ", plus and minus zoom"}
      onKeyDown={(e) => {
        const p = shared.panes.get(id);
        if (p && !e.ctrlKey && !e.metaKey && !e.altKey && pressKey(p, shared, e.key)) e.preventDefault();
      }}
    >
      <Canvas
        events={(state) => ({
          ...events(state),
          filter: (hits) =>
            hits
              .filter((hit) => {
                // Overlay and Wipe share this canvas, which keeps the first filter it gets. So ask each time.
                if (!shared.panes.has("wipe")) return true;
                const side = (state.getState().pointer.x + 1) / 2 < shared.model.wipe.value ? "base" : "head";
                return hit.object.userData.item?.side === side;
              })
              .sort((a, b) => {
                // A translucent context part must not intercept a colored change.
                const rank = (object: typeof a.object) => {
                  return object instanceof Mesh && !(object.material as MeshPhongMaterial).transparent ? 0 : 1;
                };
                const layer = rank(a.object) - rank(b.object);
                if (layer) return layer;
                // Use the same depth bias for picking as for drawing coincident faces.
                const camera = state.getState().camera;
                const depth = (hit: typeof a) => {
                  const material = (hit.object as Mesh).material as MeshPhongMaterial;
                  return hit.point.clone().project(camera).z * 0.5 + material.polygonOffsetUnits / 2 ** 24;
                };
                return depth(a) - depth(b) || a.distance - b.distance;
              }),
        })}
        frameloop="demand"
        flat
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true, stencil: true, powerPreference: "high-performance" }}
        camera={{ fov: 35, near: 0.1, far: 1e6, up: [0, 0, 1], position: [100, -140, 90] }}
        onPointerMissed={(e) => {
          if (e.type === "click") onPick("head", null);
        }}
        style={{ position: "absolute", inset: 0, touchAction: "none" }}
        aria-hidden="true"
      >
        <PaneScene id={id} objects={objects} shared={shared} onPick={onPick} onHover={onHover} />
      </Canvas>
      {label && (
        <span className="revision-label">
          {label}
        </span>
      )}
    </div>
  );
}

export default function Viewer3D(props: ViewerProps) {
  const { scene, mode, linked, dim, selected: selSets, hidden, front = "head", frameKey, fitKey, onPick, onHover } = props;
  const model = useMemo(() => buildModel(scene), [scene]);
  useEffect(() => () => model.dispose(), [model]);

  const sharedRef = useRef<Shared | null>(null);
  useEffect(() => {
    const shared = sharedRef.current!;
    applyVisibility(model, hidden, front);
    for (const p of shared.panes.values()) p.invalidate();
    if (!shared.hasSelection()) cancelSearch(shared); // it is hidden now, so stay here
  }, [model, hidden, front]);

  if (!sharedRef.current) {
    sharedRef.current = {
      framing: props.framing,
      angle: props.angle,
      cameras: props.cameras,
      selectionMargin: props.selectionMargin ?? 2.5,
      panes: new Map(),
      linked,
      syncing: false,
      model,
      selectionBox: () => new Box3(),
      subjects: () => [],
      hasSelection: () => false,
      place: () => undefined,
      openOnPart: false,
      onOpen: () => {},
      margin: 1,
      fit: () => {},
      due: false,
      frameDue: () => {},
      frame: 0,
      searches: new Set(),
    };
  }
  const shared = sharedRef.current;
  shared.selectionMargin = props.selectionMargin ?? 2.5;
  shared.linked = linked;
  shared.angle = props.angle;
  shared.framing = props.framing;
  shared.margin = hidden.base.size || hidden.head.size ? 0.89 : props.framing;
  shared.cameras = props.cameras;
  shared.model = model;
  shared.openOnPart = props.openOnPart;
  shared.onOpen = props.onOpen;
  shared.hasSelection = () => selSets.base.size + selSets.head.size > 0;
  shared.fit = (p: Pane) => {
    cancelSearch(shared);
    p.userMoved = false;
    frameBox(p, model.bounds, model.bounds, shared.margin, true, true);
  };
  shared.frameDue = () => {
    if (!shared.due || !(mode === "split" ? ["base", "head"] : [mode]).every((id) => shared.panes.has(id))) return;
    shared.due = false;
    for (const p of shared.panes.values()) {
      if (shared.selectionBox(p.id).isEmpty()) continue;
      frameSelection(p, shared, false, true);
      p.userMoved = true;
      if (linked) break;
    }
  };
  // A few copies can have the same edit, and then the list goes from one to the next.
  const found = useMemo(() => {
    const [base, head] = (["base", "head"] as const).map((side) =>
      model.items.filter((it) => !it.overlay && it.side === side && selSets[side].has(it.index)));
    const single = props.active === "geometry_modified" && props.peak > 0 && base.length < 2 && head.length < 2;
    if (!single) return [];
    const size = Math.max(...[...base, ...head].map((it) => it.mesh.geometry.boundingSphere!.radius));
    return places(base.flatMap(placed), head.flatMap(placed), Math.min(1.5 * props.peak, size / 25));
  }, [model, selSets, props.active, props.peak]);
  useEffect(() => props.onPlaces(found), [found]);
  shared.place = () => (props.place === null ? undefined : found[props.place]);
  // linked panes share one camera view, so they frame the selection on both sides
  const sidesOf = (paneId: string): Side[] =>
    paneId === "overlay" || paneId === "wipe" || linked ? ["base", "head"] : [paneId as Side];
  const patchOf = (it: Item) =>
    props.active === "geometry_modified" ? it.mesh.geometry.userData.region as Box3 | undefined : undefined;
  // The revision in view, if the other one is so much larger or smaller that no picture shows both. A file in another
  // unit does this. Otherwise both stay in one picture, and the slider follows a part from one to the other.
  const alone = (paneId: string) => {
    if (paneId !== "wipe") return null;
    const boxes = (["base", "head"] as const).map((side) => boxOf(paneId, false, [side]));
    if (boxes.some((box) => box.isEmpty())) return null; // added or removed
    const sizes = boxes.map((box) => around(box).radius);
    return Math.max(...sizes) > 50 * Math.min(...sizes) ? inView(model) : null;
  };
  const boxOf = (paneId: string, patches: boolean, sides: Side[]) => {
    const box = new Box3();
    const region = new Box3();
    for (const it of model.items) {
      if (it.overlay !== (paneId === "overlay")) continue;
      if (!sides.includes(it.side) || !selSets[it.side].has(it.index)) continue;
      box.expandByObject(it.mesh);
      const patch = patchOf(it);
      if (patches && patch) region.union(patch.clone().applyMatrix4(it.mesh.matrixWorld));
    }
    return model.flat || region.isEmpty() ? box : region;
  };
  shared.selectionBox = (paneId: string, patches = true) => {
    const side = alone(paneId), box = boxOf(paneId, patches, side ? [side] : sidesOf(paneId));
    if (!model.flat || box.isEmpty()) return box;
    // One hole of a drawing says little. Show what is around it, but not what is beyond the sheet, and stay
    // near enough to see a small hole on a large sheet.
    const [size, sheet] = [box, model.bounds].map((b) => b.getSize(new Vector3()).length());
    return box.expandByScalar(Math.min(Math.max(0.6 * size, 0.2 * sheet), 5 * size)).intersect(model.bounds);
  };
  shared.subjects = (paneId: string, patches: boolean) => {
    if (model.flat) return []; // nothing hides anything, so the view stays from above
    const items = model.items.filter((it) => it.overlay === (paneId === "overlay") && it.mesh.visible);
    const chosen = items.filter((it) => selSets[it.side].has(it.index));
    const partial = patches && chosen.some(patchOf);
    const faint = (it: Item) => (it.mesh.material as MeshPhongMaterial).transparent;
    let shown = partial ? chosen.filter(patchOf) : chosen;
    // In Overlay the old shape is only a sketch, often inside the new one. Then the new one is what to see.
    if (!shown.every(faint)) shown = shown.filter((it) => !faint(it));
    const targets = new Set(shown);
    const body = (it: Item): Body => ({
      geometry: it.mesh.geometry,
      matrix: it.mesh.matrixWorld,
      hot: partial && targets.has(it) ? it.mesh.geometry.userData.hot : undefined,
    });
    const all = sidesOf(paneId).map((side) => ({
      side,
      targets: [...targets].filter((it) => it.side === side).map(body),
      // faded and ghosted parts hide nothing, and neither does the change itself
      blockers: items.filter((it) => (it.side === side || it.overlay) && !faint(it) &&
        (partial || !targets.has(it))).map(body),
    })).filter((s) => s.targets.length);
    const { value } = model.wipe; // the divider can cover one revision completely
    const drawn = all.filter((s) => paneId !== "wipe" || (s.side === "base" ? value > 0 : value < 1));
    return drawn.length ? drawn : all;
  };

  useEffect(() => {
    const before = inView(model);
    model.wipe.value = 1 - props.wipe / 100;
    for (const p of shared.panes.values()) {
      p.invalidate();
      if (inView(model) === before || !alone(p.id)) continue;
      cancelSearch(shared);
      frameBox(p, model.bounds, shared.selectionBox(p.id), shared.selectionMargin, false, true);
    }
  }, [model, props.wipe, shared]);
  useEffect(() => {
    model.recolor(props.colors);
    restyle(model, props);
    for (const p of shared.panes.values()) p.invalidate();
  }, [model, dim, selSets, hidden, shared, mode, front, props.cutaway, props.active, props.stacks, props.colors, props.whole]);

  // a new model: frame every pane
  const firstModel = useRef(model);
  useEffect(() => {
    if (firstModel.current === model) return;
    firstModel.current = model;
    cancelSearch(shared);
    // a sample opens on the change it is about, if it names one
    for (const p of shared.panes.values()) {
      p.userMoved = false;
      const selected = shared.hasSelection() && !shared.selectionBox(p.id).isEmpty();
      if (selected && shared.openOnPart) framePart(p, shared);
      else if (selected) frameSelection(p, shared, true, false);
      else frameBox(p, model.bounds, model.bounds, 1, true, false);
    }
  }, [model, shared]);

  // linking: the second pane takes the first one's view
  useEffect(() => {
    if (!linked) return;
    const first = shared.panes.get("base");
    if (first) syncFrom(shared, first);
  }, [linked, shared]);

  const lastFit = useRef(fitKey);
  useEffect(() => {
    if (lastFit.current === fitKey) return;
    lastFit.current = fitKey;
    if (!fitKey) return;
    for (const p of shared.panes.values()) {
      shared.fit(p);
      if (linked) break; // the others follow
    }
  }, [fitKey, model, linked, shared]);

  const lastFrame = useRef(0); // a click can come before this
  useEffect(() => {
    if (lastFrame.current === frameKey) return;
    lastFrame.current = frameKey;
    if (!frameKey) return;
    cancelSearch(shared);
    shared.due = true;
    // Paint the selection first: on a large model it takes a moment to find a view.
    shared.frame = requestAnimationFrame(() => later(shared, () => shared.frameDue()));
    return () => cancelSearch(shared);
  }, [frameKey, fitKey, shared, linked]); // another selection or Fit cancels it

  const [dragging, setDragging] = useState(false);
  const [vertical, setVertical] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => setDragging(false), [mode]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setVertical(el.clientWidth < el.clientHeight * 0.9));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={host} className="absolute inset-0">
      {mode === "wipe" ? (
        <div className="relative grid h-full">
          <View id="wipe" objects={[model.base, model.head]} shared={shared} onPick={onPick} onHover={onHover} />
          {(dragging || (props.wipe > 0 && props.wipe < 100)) && (
            <div
              aria-hidden="true"
              className="wipe-divider"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                setDragging(true);
              }}
              onLostPointerCapture={() => setDragging(false)}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId) || !host.current) return;
                const rect = host.current.getBoundingClientRect();
                props.onWipe(Math.max(0, Math.min(100, Math.round(((rect.right - event.clientX) / rect.width) * 100))));
              }}
              style={{ left: 100 - props.wipe + "%" }}
            >
              <svg width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="black" strokeWidth="1.6">
                <path d="M11 10l-4 4 4 4m6-8 4 4-4 4" />
              </svg>
            </div>
          )}
        </div>
      ) : mode === "overlay" ? (
        <div className="grid h-full">
          <View id="overlay" objects={model.overlay} shared={shared} onPick={onPick} onHover={onHover} />
        </div>
      ) : (
        <div className={`grid h-full gap-px bg-line ${vertical ? "grid-rows-2" : "grid-cols-2"}`}>
          <div className="relative grid bg-bg">
            <View
              id="base"
              objects={[model.base]}
              shared={shared}
              onPick={onPick}
              onHover={onHover}
              label={props.labels?.base ?? "Before"}
            />
          </div>
          <div className="relative grid bg-bg">
            <View
              id="head"
              objects={[model.head]}
              shared={shared}
              onPick={onPick}
              onHover={onHover}
              label={props.labels?.head ?? "After"}
            />
          </div>
        </div>
      )}
    </div>
  );
}
