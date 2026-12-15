"use client";
import { useEffect, useState } from "react";
import { BufferGeometry, Matrix4, Mesh } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// One download and one GPU geometry per mesh hash, shared by every instance and view.
const cache = new Map<string, Promise<BufferGeometry>>();
const loaded = new Map<string, BufferGeometry>();
const loader = new GLTFLoader();

function load(sha: string): Promise<BufferGeometry> {
  let p = cache.get(sha);
  if (!p) {
    p = loader.loadAsync(`/api/meshes/${sha}`).then((gltf) => {
      gltf.scene.updateMatrixWorld(true);
      const parts: BufferGeometry[] = [];
      gltf.scene.traverse((o) => {
        if ((o as Mesh).isMesh) {
          const g = (o as Mesh).geometry.clone();
          g.applyMatrix4(new Matrix4().copy(o.matrixWorld));
          parts.push(g);
        }
      });
      const geometry = parts.length === 1 ? parts[0] : (mergeGeometries(parts) ?? new BufferGeometry());
      if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      loaded.set(sha, geometry);
      return geometry;
    });
    p.catch(() => cache.delete(sha));
    cache.set(sha, p);
  }
  return p;
}

export function useMesh(sha: string | null): BufferGeometry | null {
  const [geometry, setGeometry] = useState<BufferGeometry | null>(() => (sha ? (loaded.get(sha) ?? null) : null));
  useEffect(() => {
    if (!sha) return;
    const ready = loaded.get(sha);
    if (ready) {
      setGeometry(ready);
      return;
    }
    let live = true;
    load(sha).then(
      (g) => live && setGeometry(g),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [sha]);
  return geometry;
}
