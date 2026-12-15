"use client";
import { GizmoHelper, GizmoViewport, OrbitControls } from "@react-three/drei";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Box3, Color, InstancedMesh, Matrix4, PerspectiveCamera, Sphere, Vector3 } from "three";
import { useMesh } from "@/lib/meshes";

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
}

const noRaycast = () => null;

interface OrbitControlsImpl {
  target: Vector3;
  update(): void;
}

function InstancedGroup({
  sha,
  items,
  opacity,
  pickable,
  onPick,
}: {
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
    invalidate();
  }, [items, geometry, invalidate]);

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
      {...(pickable
        ? {
            onClick: click,
            onPointerOver: (e: ThreeEvent<PointerEvent>) => {
              e.stopPropagation();
              document.body.style.cursor = "pointer";
            },
            onPointerOut: () => {
              document.body.style.cursor = "";
            },
          }
        : { raycast: noRaycast })}
    >
      {opacity < 1 ? (
        <meshStandardMaterial
          color="white"
          transparent
          opacity={opacity}
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={2}
          polygonOffsetUnits={2}
        />
      ) : (
        <meshStandardMaterial color="white" metalness={0.05} roughness={0.7} />
      )}
    </instancedMesh>
  );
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

export default function Viewport({ layers, focusBox, allBox, frameNonce, fitNonce, onPick, caption }: Props) {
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
        {groups.map((g) => (
          <InstancedGroup
            key={g.id}
            sha={g.sha}
            items={g.items}
            opacity={g.opacity}
            pickable={g.pickable}
            onPick={onPick ? (key) => onPick(g.layer, key) : undefined}
          />
        ))}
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
