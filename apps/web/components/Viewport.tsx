"use client";
import { GizmoHelper, GizmoViewport, OrbitControls } from "@react-three/drei";
import { addAfterEffect, Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Box3, Color, InstancedMesh, Matrix4, type Mesh, type MeshStandardMaterial, PerspectiveCamera, Sphere, Vector3 } from "three";
import {
  benchActive,
  benchAfterRender,
  benchBeforeRender,
  benchColoursApplied,
  benchDrawn,
  benchExpected,
  type RenderVariant,
} from "@/lib/bench";
import { useMesh } from "@/lib/meshes";
import { SELECTED } from "@/lib/model";

export interface ViewItem {
  key: string;
  meshSha: string;
  // Row-major 4x4 world transform in mm.
  world: number[];
  color: string;
}

export interface ViewLayer {
  id: string;
  items: ViewItem[];
  // Below 1 the layer draws see-through behind opaque layers.
  opacity?: number;
  pickable: boolean;
}

interface Props {
  layers: ViewLayer[];
  // [xmin, ymin, zmin, xmax, ymax, zmax] in mm
  focusBox: number[] | null;
  allBox: number[] | null;
  frameNonce: number;
  fitNonce: number;
  onPick?: (layerId: string, key: string) => void;
  caption?: string;
  // "baseline" is the unoptimised path kept for Benchmark E.
  variant?: RenderVariant;
}

const noRaycast = () => null;

interface OrbitControlsImpl {
  target: Vector3;
  update(): void;
}

function InstancedGroup({
  id,
  sha,
  items,
  opacity,
  pickable,
  onPick,
}: {
  id: string;
  sha: string;
  items: ViewItem[];
  opacity: number;
  pickable: boolean;
  onPick?: (key: string) => void;
}) {
  const geometry = useMesh(sha);
  const ref = useRef<InstancedMesh>(null);
  const invalidate = useThree((s) => s.invalidate);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new Matrix4();
    const c = new Color();
    items.forEach((it, i) => {
      mesh.setMatrixAt(i, m.fromArray(it.world).transpose());
      mesh.setColorAt(i, c.set(it.color));
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    // Raycasting tests the instance bounds, so they must follow the matrices.
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    benchDrawn(id, items.length);
    benchColoursApplied(items, SELECTED);
    invalidate();
  }, [id, items, geometry, invalidate]);
  useEffect(() => () => benchDrawn(id, 0), [id]);

  if (!geometry || items.length === 0) return null;

  const click = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 4 || e.instanceId === undefined) return;
    e.stopPropagation();
    onPick?.(items[e.instanceId].key);
  };

  return (
    <instancedMesh
      key={items.length}
      ref={ref}
      args={[geometry, undefined, items.length]}
      dispose={null}
      {...(pickable ? pointerProps(click) : { raycast: noRaycast })}
    >
      <Material color="white" opacity={opacity} />
    </instancedMesh>
  );
}

function Material({ color, opacity }: { color: string; opacity: number }) {
  return opacity < 1 ? (
    <meshStandardMaterial
      color={color}
      transparent
      opacity={opacity}
      depthWrite={false}
      polygonOffset
      polygonOffsetFactor={2}
      polygonOffsetUnits={2}
    />
  ) : (
    <meshStandardMaterial color={color} metalness={0.05} roughness={0.7} />
  );
}

const pointerProps = (onClick: (e: ThreeEvent<MouseEvent>) => void) => ({
  onClick,
  onPointerOver: (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = "pointer";
  },
  onPointerOut: () => {
    document.body.style.cursor = "";
  },
});

// Baseline for Benchmark E: one Mesh per occurrence with its own copy of the geometry and
// its own material, so every occurrence is a separate draw call and a separate GPU buffer.
// Memoised on the item's fields so React work stays comparable with the instanced path.
const BaselineMesh = memo(
  function BaselineMesh({
    item,
    opacity,
    pickable,
    onPick,
  }: {
    item: ViewItem;
    opacity: number;
    pickable: boolean;
    onPick?: (key: string) => void;
  }) {
    const shared = useMesh(item.meshSha);
    const geometry = useMemo(() => shared?.clone() ?? null, [shared]);
    useEffect(() => () => geometry?.dispose(), [geometry]);
    const matrix = useMemo(() => new Matrix4().fromArray(item.world).transpose(), [item.world]);
    const ref = useRef<Mesh>(null);
    const invalidate = useThree((s) => s.invalidate);
    useLayoutEffect(() => {
      if (!geometry || !ref.current) return;
      benchDrawn(item.key, 1);
      benchColoursApplied([item], SELECTED);
      invalidate();
    }, [item, geometry, invalidate]);
    useEffect(() => () => benchDrawn(item.key, 0), [item.key]);

    if (!geometry) return null;
    const click = (e: ThreeEvent<MouseEvent>) => {
      if (e.delta > 4) return;
      e.stopPropagation();
      onPick?.(item.key);
    };
    return (
      <mesh ref={ref} matrixAutoUpdate={false} matrix={matrix} geometry={geometry} {...(pickable ? pointerProps(click) : { raycast: noRaycast })}>
        <Material color={item.color} opacity={opacity} />
      </mesh>
    );
  },
  (a, b) =>
    a.item.key === b.item.key &&
    a.item.color === b.item.color &&
    a.item.meshSha === b.item.meshSha &&
    a.item.world === b.item.world &&
    a.opacity === b.opacity &&
    a.pickable === b.pickable,
);

// Benchmark E probe: counts rendered frames, reports the first complete frame and
// selection highlights, and runs the scripted orbit.
function BenchProbe() {
  const get = useThree((s) => s.get);
  useFrame(benchBeforeRender);
  useEffect(() => {
    const s = benchActive();
    if (!s) return;
    const off = addAfterEffect(benchAfterRender);
    s.orbit = (ms = 5000) =>
      new Promise((resolve) => {
        const { camera, controls, invalidate } = get();
        const c = controls as unknown as OrbitControlsImpl;
        const target = c.target.clone();
        const start = camera.position.clone();
        const offset = start.clone().sub(target);
        const axis = new Vector3(0, 0, 1);
        const f0 = s.frames;
        let rafs = 0;
        let t0 = -1;
        const step = (now: number) => {
          if (t0 < 0) t0 = now;
          const t = now - t0;
          if (t >= ms) {
            camera.position.copy(start);
            c.update();
            invalidate();
            resolve({ frames: s.frames - f0, ms: t, rafs });
            return;
          }
          rafs++;
          camera.position.copy(target).add(offset.clone().applyAxisAngle(axis, (2 * Math.PI * t) / ms));
          c.update();
          invalidate();
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    // What is on screen: one entry per drawn occurrence (vertex count and world matrix),
    // so the two variants can be checked for drawing the same thing.
    s.digest = () => {
      const out: string[] = [];
      const m = new Matrix4();
      const round = (e: number[]) => e.map((x) => (Math.abs(x) < 5e-4 ? 0 : x).toFixed(3)).join(",");
      get().scene.traverse((o) => {
        const mesh = o as InstancedMesh;
        if (!mesh.isMesh || !mesh.visible || !(mesh.material as MeshStandardMaterial).isMeshStandardMaterial) return;
        const n = mesh.geometry.getAttribute("position")?.count ?? 0;
        if (mesh.isInstancedMesh) {
          for (let i = 0; i < mesh.count; i++) {
            mesh.getMatrixAt(i, m);
            out.push(`${n}|${round(m.premultiply(mesh.matrixWorld).elements)}`);
          }
        } else out.push(`${n}|${round(mesh.matrixWorld.elements)}`);
      });
      return out.sort();
    };
    return () => {
      off();
      s.orbit = null;
      s.digest = null;
    };
  }, [get]);
  return null;
}

function frame(camera: PerspectiveCamera, controls: OrbitControlsImpl, b: number[], margin: number) {
  const box = new Box3(new Vector3(b[0], b[1], b[2]), new Vector3(b[3], b[4], b[5]));
  const sphere = box.getBoundingSphere(new Sphere());
  const r = Math.max(sphere.radius, 1);
  const vfov = (camera.fov * Math.PI) / 180;
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  const dist = (r / Math.sin(Math.min(vfov, hfov) / 2)) * margin;
  const dir = camera.position.clone().sub(controls.target);
  if (dir.lengthSq() < 1e-9) dir.set(1, -1.2, 0.9);
  dir.normalize();
  camera.position.copy(sphere.center).addScaledVector(dir, dist);
  camera.near = Math.max(dist / 1000, 0.01);
  camera.far = dist * 100;
  camera.updateProjectionMatrix();
  controls.target.copy(sphere.center);
  controls.update();
}

function CameraRig({ focusBox, allBox, frameNonce, fitNonce }: Omit<Props, "layers" | "onPick" | "caption">) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null;
  const invalidate = useThree((s) => s.invalidate);
  const last = useRef({ frame: -1, fit: -1 });
  useEffect(() => {
    if (!controls) return;
    const l = last.current;
    let box: number[] | null = null;
    // A selected part is framed with room around it so its neighbours stay visible.
    let margin = 1.05;
    if (l.frame === -1 || frameNonce !== l.frame) {
      box = focusBox ?? allBox;
      if (focusBox) margin = 1.6;
    } else if (fitNonce !== l.fit) box = allBox;
    last.current = { frame: frameNonce, fit: fitNonce };
    if (box) {
      frame(camera, controls, box, margin);
      invalidate();
    }
    // Boxes are read at the moment a nonce changes; their identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameNonce, fitNonce, controls, camera, invalidate]);
  return null;
}

export default function Viewport({ layers, focusBox, allBox, frameNonce, fitNonce, onPick, caption, variant = "optimised" }: Props) {
  const groups = useMemo(() => {
    const out: { id: string; sha: string; items: ViewItem[]; opacity: number; pickable: boolean; layer: string }[] = [];
    for (const layer of layers) {
      const bySha = new Map<string, ViewItem[]>();
      for (const it of layer.items) {
        const list = bySha.get(it.meshSha);
        if (list) list.push(it);
        else bySha.set(it.meshSha, [it]);
      }
      for (const [sha, items] of bySha) {
        out.push({ id: `${layer.id}:${sha}`, sha, items, opacity: layer.opacity ?? 1, pickable: layer.pickable, layer: layer.id });
      }
    }
    return out;
  }, [layers]);

  useEffect(() => benchExpected(layers.reduce((n, l) => n + l.items.length, 0)), [layers]);

  return (
    <div className="viewport">
      <Canvas
        frameloop="demand"
        dpr={[1, 2]}
        camera={{ position: [700, -900, 600], up: [0, 0, 1], fov: 35, near: 1, far: 100000 }}
        onCreated={({ gl }) => gl.setClearColor("#eef0f3")}
      >
        <hemisphereLight args={["#ffffff", "#8a8f98", 1.6]} />
        <directionalLight position={[1, -2, 3]} intensity={1.4} />
        <directionalLight position={[-2, 1, -1]} intensity={0.5} />
        {variant === "baseline"
          ? groups.flatMap((g) =>
              g.items.map((it) => (
                <BaselineMesh
                  key={`${g.layer}:${it.key}`}
                  item={it}
                  opacity={g.opacity}
                  pickable={g.pickable}
                  onPick={onPick ? (key) => onPick(g.layer, key) : undefined}
                />
              )),
            )
          : groups.map((g) => (
              <InstancedGroup
                key={g.id}
                id={g.id}
                sha={g.sha}
                items={g.items}
                opacity={g.opacity}
                pickable={g.pickable}
                onPick={onPick ? (key) => onPick(g.layer, key) : undefined}
              />
            ))}
        {benchActive() && <BenchProbe />}
        <OrbitControls makeDefault enableDamping={false} screenSpacePanning />
        <CameraRig focusBox={focusBox} allBox={allBox} frameNonce={frameNonce} fitNonce={fitNonce} />
        <GizmoHelper alignment="bottom-right" margin={[56, 56]}>
          <GizmoViewport axisColors={["#c0392b", "#2e8b57", "#2c5aa0"]} labelColor="#111" />
        </GizmoHelper>
      </Canvas>
      {caption && <div className="viewport-caption">{caption}</div>}
    </div>
  );
}
