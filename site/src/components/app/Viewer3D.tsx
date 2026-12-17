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
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Sphere,
  Vector3,
} from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { COLOR, NEUTRAL, SELECTED } from "@/types";
import type { Mask } from "@/lib/visibility";
import type { Category, Occurrence, Scene, Side } from "@/types";

export type ViewMode = "overlay" | "split";

export interface ViewerProps {
  scene: Scene;
  mode: ViewMode;
  linked: boolean;
  dim: boolean;
  selected: Mask;
  hidden: Mask;
  selectionMargin?: number;
  frameKey: number; // changes when the selection should be framed
  fitKey: number; // changes when the whole model should be framed
  onPick: (side: Side, index: number | null) => void;
  onHover: (side: Side, index: number | null) => void; // the part under the mouse, for the caption
}

// ------------------------------------------------------------------ materials

const mat = (color: string, opacity = 1) =>
  new MeshLambertMaterial({
    color: new Color(color),
    // a little self-light keeps colours clear against the dark background
    emissive: new Color(color).multiplyScalar(0.22),
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    // see-through surfaces sit exactly on solid ones (an unchanged part over its
    // ghost); push them back so they do not fight for the same depth
    polygonOffset: opacity < 1,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 4,
  });

let materials: ReturnType<typeof makeMaterials> | null = null;
function makeMaterials() {
  const byCat = new Map<string, MeshLambertMaterial>();
  const byCatFaded = new Map<string, MeshLambertMaterial>();
  for (const [cat, c] of Object.entries(COLOR)) {
    byCat.set(cat, mat(c!));
    byCatFaded.set(cat, mat(c!, 0.27));
  }
  return {
    ghost: mat("#d4d4d4", 0.07),
    fade: mat(NEUTRAL, 0.16),
    neutral: mat(NEUTRAL),
    selected: mat(SELECTED),
    removedGhost: mat(COLOR.removed!, 0.55),
    byCat,
    byCatFaded,
  };
}
const M = () => (materials ??= makeMaterials());

// ------------------------------------------------------------------ model

interface Item {
  mesh: Mesh;
  side: Side;
  index: number;
  occ: Occurrence;
  overlay: boolean;
}

interface Model {
  overlay: Group[];
  base: Group;
  head: Group;
  items: Item[];
  bounds: Box3;
  dispose(): void;
}

const noRaycast = () => {};

function buildModel(scene: Scene): Model {
  const geometries = scene.meshes.map((m) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(m.positions, 3));
    g.setIndex(new BufferAttribute(m.index, 1));
    g.computeVertexNormals();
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
  const items: Item[] = [];
  const build = (side: Side, occ: Occurrence[], overlay: boolean) => {
    const group = new Group();
    if (side === "head") {
      group.matrixAutoUpdate = false;
      group.matrix.copy(reg);
    }
    occ.forEach((o, index) => {
      if (o.g < 0 || !geometries[o.g]) return;
      const mesh = new Mesh(geometries[o.g], M().neutral);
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
    overlay: [ob, oh],
    base: sb,
    head: sh,
    items,
    bounds,
    dispose: () => geometries.forEach((g) => g.dispose()),
  };
}

function applyVisibility(model: Model, hidden: Mask) {
  model.bounds.makeEmpty();
  for (const { mesh, side, index, overlay, occ } of model.items) {
    mesh.visible = !hidden[side].has(index);
    // Three's raycaster also hits invisible meshes. Skip them and the old overlay ghosts.
    const ghost = overlay && side === "base" && occ.s !== "removed";
    mesh.raycast = mesh.visible && !ghost ? Mesh.prototype.raycast : noRaycast;
    if (overlay && mesh.visible) model.bounds.expandByObject(mesh);
  }
}

function restyle(model: Model, dim: boolean, selected: Mask) {
  const m = M();
  const anySel = selected.base.size + selected.head.size > 0;
  for (const it of model.items) {
    const s: Category | undefined = it.occ.s;
    let mt: MeshLambertMaterial;
    if (selected[it.side].has(it.index)) mt = (s && m.byCat.get(s)) || m.selected;
    else if (it.overlay && it.side === "base") mt = s === "removed" ? m.removedGhost : m.ghost;
    else if (s && m.byCat.has(s)) mt = (anySel ? m.byCatFaded : m.byCat).get(s)!;
    else mt = dim || anySel ? m.fade : m.neutral;
    it.mesh.material = mt;
    // draw opaque parts first so transparent ghosts blend over them
    it.mesh.renderOrder = mt.transparent ? 1 : 0;
  }
}

// ------------------------------------------------------------------ panes

interface SpringState {
  pos: Vector3;
  vel: Vector3;
  target: Vector3;
  stiffness: number;
  damping: number;
}

interface Pane {
  id: string;
  camera: PerspectiveCamera;
  controls: OrbitControlsImpl;
  invalidate: () => void;
  springPos: SpringState | null;
  springTarget: SpringState | null;
  userMoved: boolean;
}

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function makeSpring(current: Vector3, target: Vector3): SpringState {
  return {
    pos: current.clone(),
    vel: new Vector3(),
    target: target.clone(),
    stiffness: 140,
    damping: 24, // roughly critically damped for a short, natural settle
  };
}

function stepSpring(s: SpringState, dt: number): boolean {
  // F = -k (x - target) - b v
  const force = s.target.clone().sub(s.pos).multiplyScalar(s.stiffness);
  force.addScaledVector(s.vel, -s.damping);
  s.vel.addScaledVector(force, dt);
  s.pos.addScaledVector(s.vel, dt);
  const settled = s.vel.lengthSq() < 0.0001 && s.pos.distanceToSquared(s.target) < 0.0001;
  if (settled) {
    s.pos.copy(s.target);
    s.vel.set(0, 0, 0);
  }
  return settled;
}

function frameBox(p: Pane, box: Box3, margin: number, resetDirection: boolean, animate: boolean) {
  if (box.isEmpty()) return;
  const sphere = box.getBoundingSphere(new Sphere());
  const r = Math.max(sphere.radius, 1) * margin;
  const cam = p.camera;
  const fov = (cam.fov * Math.PI) / 180;
  const aspect = Math.min(cam.aspect || 1, 1);
  const d = r / Math.sin(Math.atan(Math.tan(fov / 2) * aspect));
  const dir = resetDirection
    ? new Vector3(1, -1.4, 0.9).normalize()
    : cam.position.clone().sub(p.controls.target).normalize();
  const target = sphere.center.clone();
  const position = sphere.center.clone().addScaledVector(dir, d);
  cam.near = Math.max(d / 1000, 0.01);
  cam.far = d * 100;
  cam.updateProjectionMatrix();
  if (!animate || reducedMotion()) {
    p.springPos = null;
    p.springTarget = null;
    p.controls.target.copy(target);
    cam.position.copy(position);
    p.controls.update();
    p.invalidate();
    return;
  }
  // spring to the new view: interruptible and frame-rate independent
  p.springPos = makeSpring(cam.position, position);
  p.springTarget = makeSpring(p.controls.target, target);
  p.invalidate();
}

interface Shared {
  selectionMargin: number;
  panes: Map<string, Pane>;
  linked: boolean;
  syncing: boolean;
  model: Model;
  selectionBox: (paneId: string) => Box3;
  hasSelection: () => boolean;
}

function syncFrom(shared: Shared, from: Pane) {
  if (!shared.linked || shared.syncing) return;
  shared.syncing = true;
  for (const p of shared.panes.values()) {
    if (p === from) continue;
    p.springPos = null;
    p.springTarget = null;
    p.camera.position.copy(from.camera.position);
    p.camera.near = from.camera.near;
    p.camera.far = from.camera.far;
    p.camera.updateProjectionMatrix();
    p.controls.target.copy(from.controls.target);
    p.controls.update();
    p.userMoved = from.userMoved;
    p.invalidate();
  }
  shared.syncing = false;
}

function PaneScene({ id, objects, shared, onPick, onHover }: { id: string; objects: Group[]; shared: Shared; onPick: ViewerProps["onPick"]; onHover: ViewerProps["onHover"] }) {
  const { camera, invalidate, size } = useThree();
  const controls = useRef<OrbitControlsImpl>(null);
  const pane = useRef<Pane | null>(null);

  useEffect(() => {
    if (!controls.current) return;
    const p: Pane = { id, camera: camera as PerspectiveCamera, controls: controls.current, invalidate, springPos: null, springTarget: null, userMoved: false };
    pane.current = p;
    shared.panes.set(id, p);
    // a new pane opens on the selection if there is one, else on the whole model
    const sel = shared.hasSelection() ? shared.selectionBox(id) : null;
    if (sel && !sel.isEmpty()) frameBox(p, sel, shared.selectionMargin, true, false);
    else frameBox(p, shared.model.bounds, 1, true, false);
    return () => {
      shared.panes.delete(id);
      pane.current = null;
    };
  }, [id, camera, invalidate, shared]);

  // a phone turning or a layout change: refit unless the view was moved by hand
  useEffect(() => {
    const p = pane.current;
    if (p && !p.userMoved && !shared.model.bounds.isEmpty()) frameBox(p, shared.model.bounds, 1, true, false);
  }, [size.width, size.height, shared]);

  useFrame((_, delta) => {
    const p = pane.current;
    if (!p || (!p.springPos && !p.springTarget)) return;
    const dt = Math.min(delta, 0.05); // clamp large frames
    let settled = true;
    if (p.springPos) {
      const done = stepSpring(p.springPos, dt);
      p.camera.position.copy(p.springPos.pos);
      if (done) p.springPos = null;
      else settled = false;
    }
    if (p.springTarget) {
      const done = stepSpring(p.springTarget, dt);
      p.controls.target.copy(p.springTarget.pos);
      if (done) p.springTarget = null;
      else settled = false;
    }
    p.controls.update();
    if (!settled) p.invalidate();
  });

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
      <ambientLight intensity={0.8} />
      <directionalLight position={[1, -1.5, 2]} intensity={1.45} />
      <directionalLight position={[-1.5, 1, -0.5]} intensity={0.6} />
      {objects.map((o) => (
        <primitive key={o.uuid} object={o} onClick={click} onPointerMove={move} onPointerOut={out} />
      ))}
      <OrbitControls
        ref={controls}
        makeDefault
        enableDamping
        dampingFactor={0.08}
        onStart={() => {
          const p = pane.current;
          if (!p) return;
          p.userMoved = true;
          p.springPos = null;
          p.springTarget = null;
        }}
        onChange={() => {
          const p = pane.current;
          if (p) syncFrom(shared, p);
        }}
      />
    </>
  );
}

function View({ id, objects, shared, onPick, onHover, label }: { id: string; objects: Group[]; shared: Shared; onPick: ViewerProps["onPick"]; onHover: ViewerProps["onHover"]; label?: string }) {
  return (
    <div className="relative min-h-0 min-w-0">
      <Canvas
        events={(state) => ({
          ...events(state),
          filter: (hits) => hits.sort((a, b) => {
            // A translucent context part must not intercept a colored change.
            const rank = (object: typeof a.object) => {
              const item = object.userData.item as Item | undefined;
              if (item?.occ.s && COLOR[item.occ.s]) return 0;
              return object instanceof Mesh && !(object.material as MeshLambertMaterial).transparent ? 0 : 1;
            };
            return rank(a.object) - rank(b.object) || a.distance - b.distance;
          }),
        })}
        frameloop="demand"
        flat
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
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
        <span className="pointer-events-none absolute left-3 top-3 rounded-sm border border-line-strong bg-bg px-2 py-0.5 text-xs font-medium text-fg sm:left-4 sm:top-4">
          {label}
        </span>
      )}
    </div>
  );
}

export default function Viewer3D(props: ViewerProps) {
  const { scene, mode, linked, dim, selected: selSets, hidden, frameKey, fitKey, onPick, onHover } = props;
  const model = useMemo(() => buildModel(scene), [scene]);
  useEffect(() => () => model.dispose(), [model]);

  const sharedRef = useRef<Shared | null>(null);
  useEffect(() => {
    applyVisibility(model, hidden);
    for (const p of sharedRef.current?.panes.values() ?? []) p.invalidate();
  }, [model, hidden]);

  if (!sharedRef.current) {
    sharedRef.current = {
      selectionMargin: props.selectionMargin ?? 2.5,
      panes: new Map(),
      linked,
      syncing: false,
      model,
      selectionBox: () => new Box3(),
      hasSelection: () => false,
    };
  }
  const shared = sharedRef.current;
  shared.selectionMargin = props.selectionMargin ?? 2.5;
  shared.linked = linked;
  shared.model = model;
  shared.hasSelection = () => selSets.base.size + selSets.head.size > 0;
  shared.selectionBox = (paneId: string) => {
    const box = new Box3();
    // linked panes share one camera view, so they frame the selection on both sides
    const sides: Side[] = paneId === "overlay" || linked ? ["base", "head"] : [paneId as Side];
    for (const it of model.items) {
      if (it.overlay !== (paneId === "overlay")) continue;
      if (sides.includes(it.side) && selSets[it.side].has(it.index)) box.expandByObject(it.mesh);
    }
    return box;
  };

  useEffect(() => {
    restyle(model, dim, selSets);
    for (const p of shared.panes.values()) p.invalidate();
  }, [model, dim, selSets, shared]);

  // a new model: frame every pane
  const firstModel = useRef(model);
  useEffect(() => {
    if (firstModel.current === model) return;
    firstModel.current = model;
    // a sample opens on the change it is about, if it names one
    for (const p of shared.panes.values()) {
      p.userMoved = false;
      const sel = shared.hasSelection() ? shared.selectionBox(p.id) : null;
      if (sel && !sel.isEmpty()) frameBox(p, sel, shared.selectionMargin, true, false);
      else frameBox(p, model.bounds, 1, true, false);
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
    for (const p of shared.panes.values()) {
      p.userMoved = false;
      frameBox(p, model.bounds, 1, true, true);
      if (linked) break; // the others follow
    }
  }, [fitKey, model, linked, shared]);

  const lastFrame = useRef(frameKey);
  useEffect(() => {
    if (lastFrame.current === frameKey) return;
    lastFrame.current = frameKey;
    for (const p of shared.panes.values()) {
      const box = shared.selectionBox(p.id);
      if (box.isEmpty()) continue;
      frameBox(p, box, shared.selectionMargin, false, true);
      p.userMoved = true;
      if (linked) break;
    }
  }, [frameKey, shared, linked]);

  const [vertical, setVertical] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setVertical(el.clientWidth < el.clientHeight * 0.9));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={host} className="absolute inset-0">
      {mode === "overlay" ? (
        <div className="grid h-full">
          <View id="overlay" objects={model.overlay} shared={shared} onPick={onPick} onHover={onHover} />
        </div>
      ) : (
        <div className={`grid h-full gap-px bg-line ${vertical ? "grid-rows-2" : "grid-cols-2"}`}>
          <div className="relative grid bg-bg">
            <View id="base" objects={[model.base]} shared={shared} onPick={onPick} onHover={onHover} label="Old revision" />
          </div>
          <div className="relative grid bg-bg">
            <View id="head" objects={[model.head]} shared={shared} onPick={onPick} onHover={onHover} label="New revision" />
          </div>
        </div>
      )}
    </div>
  );
}
