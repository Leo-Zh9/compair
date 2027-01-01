"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, type RefObject } from "react";
import { Matrix4, Vector3 } from "three";
import type { PartSize } from "../../lib/partSize";

export const sizeText = (mm: number) => (mm && mm < 0.01 ? mm.toPrecision(2) : String(+mm.toFixed(mm < 10 ? 2 : 1)));

const GAP = 14; // between the part and a line, in pixels
const SHORT = 8; // a line seen almost from its end is left out

// The three lines are drawn over the canvas, so that they keep one width and can be read at any zoom.
export function SizeOverlay({ ref }: { ref: RefObject<SVGSVGElement | null> }) {
  return (
    <svg ref={ref} className="studio-size-lines" aria-hidden="true">
      {[0, 1, 2].map((k) => <g key={k}><path /><text /></g>)}
    </svg>
  );
}

// Keeps the lines at the outer edges of the box around the part while the view turns.
export function SizeLines({ size, place, overlay }: {
  size: PartSize | null;
  place: Matrix4; // from the part's file to the scene
  overlay: RefObject<SVGSVGElement | null>;
}) {
  const { camera, size: stage, invalidate } = useThree();
  const last = useRef(size); // fades out where it was
  const sign = useRef([0, 0, 0]); // the side of the part that each line is on
  useEffect(() => {
    if (size) {
      last.current = size;
      sign.current = [0, 0, 0];
    }
    overlay.current?.toggleAttribute("data-on", !!size);
    invalidate();
  }, [size, place, overlay, invalidate]);
  useEffect(() => {
    const svg = overlay.current;
    return () => svg?.removeAttribute("data-on");
  }, [overlay]);

  // After the frame that moves the camera and draws the model.
  useFrame(() => {
    const svg = overlay.current, box = last.current;
    if (!svg || !box) return;
    const spot = (at: number[]) => {
      const p = at.reduce((sum, on, k) => sum.addScaledVector(new Vector3(...box.sides[k]), on), new Vector3(...box.corner)).applyMatrix4(place).project(camera);
      return { x: (p.x + 1) / 2 * stage.width, y: (1 - p.y) / 2 * stage.height, behind: p.z > 1 };
    };
    const middle = spot([0.5, 0.5, 0.5]), taken: number[][] = [];
    for (let k = 0; k < 3; k++) {
      const group = svg.children[k] as SVGGElement, [line, label] = group.children;
      const edges = [0, 1, 2, 3].map((i) => {
        const at = [0, 0, 0];
        at[(k + 1) % 3] = i & 1;
        at[(k + 2) % 3] = i >> 1;
        const a = spot(at);
        at[k] = 1;
        const b = spot(at), long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const n = { x: (b.y - a.y) / long, y: (a.x - b.x) / long }, mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return { a, b, n, mid, long, out: (mid.x - middle.x) * n.x + (mid.y - middle.y) * n.y };
      });
      const low = edges.reduce((p, q) => (q.out < p.out ? q : p)), high = edges.reduce((p, q) => (q.out > p.out ? q : p));
      const text = `${box.letters[k]} ${sizeText(box.mm[k])} mm`, half = text.length * 3.7 + 3;
      const put = (way: number) => {
        const edge = way > 0 ? high : low, nx = edge.n.x * way, ny = edge.n.y * way;
        const away = GAP + 8 + Math.abs(nx) * half + Math.abs(ny) * 7, x = edge.mid.x + nx * away, y = edge.mid.y + ny * away;
        return { ...edge, way, nx, ny, x, y, free: taken.every(([a, b, c]) => Math.abs(a - x) > c + half || Math.abs(b - y) > 16) };
      };
      // Of the two outlines, the one further down and to the right, unless the line is already at the other or has no room.
      const ahead = (high.mid.y - low.mid.y) + 0.4 * (high.mid.x - low.mid.x) + 24 * sign.current[k];
      const first = put(ahead >= 0 ? 1 : -1), side = first.free ? first : put(-first.way);
      const seen = side.free && side.long >= SHORT && !edges.some((e) => e.a.behind || e.b.behind);
      group.toggleAttribute("data-seen", seen);
      if (!seen) continue;
      const { a, b, nx, ny, x, y, way } = side, to = (p: { x: number; y: number }, d: number) => `${(p.x + nx * d).toFixed(1)} ${(p.y + ny * d).toFixed(1)}`;
      sign.current[k] = way;
      taken.push([x, y, half]);
      line.setAttribute("d", `M${to(a, 4)}L${to(a, GAP + 4)}M${to(b, 4)}L${to(b, GAP + 4)}M${to(a, GAP)}L${to(b, GAP)}`);
      if (label.textContent !== text) label.textContent = text;
      label.setAttribute("x", x.toFixed(1));
      label.setAttribute("y", y.toFixed(1));
    }
  }, 2);
  return null;
}
