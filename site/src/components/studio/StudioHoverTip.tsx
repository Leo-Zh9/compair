"use client";

import { forwardRef, useImperativeHandle, useState } from "react";
import type { HoverInfo } from "./StudioViewport";

export interface HoverTipHandle {
  show: (info: HoverInfo | null) => void;
}

// Pointer coordinates change frequently. Keep them out of the assembly and
// inspector state so moving the tooltip does not rebuild the review list.
export const StudioHoverTip = forwardRef<HoverTipHandle>(function StudioHoverTip(_, ref) {
  const [info, setInfo] = useState<HoverInfo | null>(null);
  useImperativeHandle(ref, () => ({ show: setInfo }), []);
  if (!info) return null;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const b = info.bounds;
  const maxWidth = b ? Math.max(110, Math.min(256, b.right - b.left - 16)) : 256;
  const minX = b ? b.left + 8 : 12;
  const maxX = b ? Math.max(minX, b.right - maxWidth - 8) : vw - 270;
  const minY = b ? b.top + 8 : 56;
  const maxY = b ? Math.max(minY, b.bottom - 38) : vh - 44;
  const left = Math.max(minX, Math.min(maxX, info.x + 14));
  const top = Math.max(minY, Math.min(maxY, info.y + 14));
  return (
    <div className="studio-hover-tip studio-popover-surface" style={{ left, top, maxWidth }} aria-hidden="true">
      <span className="studio-hover-tip-name">{info.name}</span>
      <span className="studio-hover-tip-status">· {info.statusLabel}</span>
    </div>
  );
});
