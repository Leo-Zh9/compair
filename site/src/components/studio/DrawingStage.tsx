"use client";

// A drawing in Studio's stage: the drawing view, driven by Studio's selection, visibility and modes.

import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { changeRows } from "@/lib/rows";
import { partName } from "@/lib/review";
import { partChanges } from "@/lib/partChanges";
import type { Mask } from "@/lib/visibility";
import type { Category, Side } from "@/types";
import Viewer3D, { type CameraStore, type ViewMode, type ViewerColors } from "../app/Viewer3D";
import { ViewerGuard } from "../app/ViewerGuard";
import type { OccurrenceKeys } from "./occurrenceIdentity";
import {
  cleanDisplayName, statusLabelFor, STUDIO_PALETTES, targetAt,
  type HoverInfo, type OverlayFocus, type SelectedTarget, type SingleMode, type StudioLayout, type StudioTheme, type VariantRevision,
} from "./StudioViewport";

const sides = ["base", "head"] as const;
// Unchanged lines are thin, so they are darker on paper than an unchanged surface.
const inks: Record<StudioTheme, ViewerColors> = {
  light: { ...STUDIO_PALETTES.light, neutral: "#77756C", selected: STUDIO_PALETTES.light.cutFrame },
  dark: { ...STUDIO_PALETTES.dark, selected: STUDIO_PALETTES.dark.cutFrame },
};

export interface DrawingStageProps {
  variant: VariantRevision;
  identities: OccurrenceKeys;
  theme: StudioTheme;
  layout: StudioLayout;
  singleMode: SingleMode;
  overlayFocus: OverlayFocus;
  fadeUnchanged: boolean;
  wipe: number;
  onWipe: (value: number) => void;
  selection: SelectedTarget[];
  isolated: boolean;
  hiddenKeys: Set<string>;
  hiddenCats: Set<Category>;
  synced: boolean;
  fitKey: number;
  focusKey: number;
  labels: Record<Side, string>;
  startCamera: number[] | null;
  cameraRef: React.Ref<() => number[] | null>;
  onReady: (ready: boolean) => void;
  onPickTarget: (target: SelectedTarget | null, add: boolean) => void;
  onHover: (info: HoverInfo | null) => void;
}

export function DrawingStage({
  variant, identities, theme, layout, singleMode, overlayFocus, fadeUnchanged, wipe, onWipe, selection, isolated,
  hiddenKeys, hiddenCats, synced, fitKey, focusKey, labels, startCamera, cameraRef, onReady, onPickTarget, onHover,
}: DrawingStageProps) {
  const { report, scene } = variant;
  const { model, stacks } = useMemo(() => partChanges(scene, report), [scene, report]);
  const names = useMemo(() => new Map(changeRows(report, scene, variant.fileName).map(row => [row.i, cleanDisplayName(partName(row))])),
    [report, scene, variant.fileName]);
  // Each pair starts with its own cameras, also in the same slot.
  const pair = useRef({ variant, count: 0, cameras: {} as CameraStore });
  if (pair.current.variant !== variant || !pair.current.count) {
    const cameras: CameraStore = {};
    if (startCamera) for (const id of ["wipe", "overlay", "base", "head"]) cameras[id] = [...startCamera];
    pair.current = { variant, count: pair.current.count + 1, cameras };
  }
  const pointer = useRef({ x: 0, y: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [stopped, setStopped] = useState(false);
  const mode: ViewMode = layout === "split" ? "split" : singleMode === "wipe" ? "wipe" : "overlay";
  const standard = layout === "single" && singleMode === "standard";
  const last = selection.at(-1);
  const change = last?.kind === "change" ? report.changes[last.changeIndex] : undefined;

  const [chosen, hidden] = useMemo(() => {
    const chosen: Mask = { base: new Set(), head: new Set() }, hidden: Mask = { base: new Set(), head: new Set() };
    const changes = selection.flatMap(target => target.kind === "change" ? report.changes[target.changeIndex] ?? [] : []);
    const parts = new Set(selection.flatMap(target => target.kind === "part" ? [target.partKey] : []));
    for (const side of sides) scene[side].forEach((occ, i) => {
      const key = identities.key(variant.id, side, i);
      const own = changes.filter(change => change.occ[side].includes(i));
      const picked = own.length > 0 || parts.has(key);
      // The standard view is the new revision, with what was removed and where the selected part was.
      const old = standard && side === "base" && occ.s !== "removed" && !own.some(change => change.category === "position_modified");
      if (old || (!picked && (hiddenKeys.has(key) || (isolated && selection.length > 0) || (occ.s && hiddenCats.has(occ.s))))) hidden[side].add(i);
      else if (picked) chosen[side].add(i);
    });
    return [chosen, hidden];
  }, [scene, variant.id, identities, selection, report, standard, isolated, hiddenKeys, hiddenCats]);

  useImperativeHandle(cameraRef, () => () => pair.current.cameras[mode === "split" ? "head" : mode]?.slice(0, 6) ?? null, [mode]);

  // The browser can take the graphics context away, and give it back. Another layout or drawing has canvases of its own.
  useEffect(() => {
    const root = stage.current!, lost = new Set<EventTarget | null>(), listening = new AbortController();
    const listen = (type: string, change: (canvas: EventTarget | null) => void) =>
      root.addEventListener(type, e => { change(e.target); setStopped(lost.size > 0); }, { capture: true, signal: listening.signal });
    listen("webglcontextlost", canvas => lost.add(canvas));
    listen("webglcontextrestored", canvas => lost.delete(canvas));
    return () => { listening.abort(); setStopped(false); };
  }, [layout, variant]);

  useEffect(() => {
    onReady(!failed);
    return () => { onReady(false); onHover(null); };
  }, [failed, onReady, onHover]);

  return (
    <div ref={stage} className="studio-stage studio-drawing" role="region" aria-label="Drawing view"
      onPointerMoveCapture={e => { pointer.current = { x: e.clientX, y: e.clientY }; }}>
      {(failed || stopped) && (
        <div className="studio-stage-fallback">
          <div className="studio-stage-fallback-card studio-surface-bar">
            <strong>{failed ? "Drawing view unavailable" : "The drawing view has stopped"}</strong>
            <span>{failed && "This browser has no WebGL. "}The change list and report download still work.</span>
          </div>
        </div>
      )}
      <ViewerGuard retry={mode + pair.current.count} onFail={setFailed}>
        <Viewer3D
          key={pair.current.count}
          colors={inks[theme]}
          scene={model}
          stacks={stacks}
          mode={mode}
          front={mode === "overlay" && !standard && overlayFocus === "old" ? "base" : "head"}
          labels={labels}
          linked={synced}
          dim={selection.length > 0 || fadeUnchanged}
          active={selection.length === 1 ? change?.category : undefined} // several keep their own colors
          wipe={wipe}
          onWipe={onWipe}
          cameras={pair.current.cameras}
          selected={chosen}
          hidden={hidden}
          frameKey={focusKey}
          fitKey={fitKey}
          onPick={(side, i, add) => onPickTarget(i === null ? null : targetAt(variant, side, i, identities.key(variant.id, side, i)), add)}
          onHover={(side, i) => {
            if (i === null) return onHover(null);
            const target = targetAt(variant, side, i, identities.key(variant.id, side, i));
            onHover({
              name: target.kind === "change" ? names.get(target.changeIndex) ?? "" : cleanDisplayName(target.name),
              statusLabel: statusLabelFor(target.kind === "change" ? report.changes[target.changeIndex].category : target.category),
              ...pointer.current,
            });
          }}
        />
      </ViewerGuard>
    </div>
  );
}
