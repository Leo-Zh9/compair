"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";
import type { RevisionModel } from "@/lib/contracts";
import { isUnder, isVisible, leavesUnder, MARKED, NEUTRAL, SELECTED, worldBox, type ModelIndex } from "@/lib/model";
import { useBenchConfig } from "@/lib/bench";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";
import type { ViewItem, ViewLayer } from "./Viewport";

const Viewport = dynamic(() => import("./Viewport"), { ssr: false, loading: () => <div className="viewport" /> });

export function ViewportToolbar({ children }: { children?: React.ReactNode }) {
  const dispatch = useAppDispatch();
  const selection = useWorkbench((s) => s.selection);
  const hidden = useWorkbench((s) => s.hidden);
  const isolated = useWorkbench((s) => s.isolated);
  const key = selection?.key ?? null;
  return (
    <div className="row">
      <button disabled={key === null || key === ""} onClick={() => key !== null && dispatch(actions.hide(key))} title="Hide the selected component">
        Hide
      </button>
      <button disabled={key === null} onClick={() => key !== null && dispatch(actions.isolate(key))} title="Show only the selected component">
        Isolate
      </button>
      <button disabled={hidden.length === 0 && !isolated} onClick={() => dispatch(actions.showAll())}>
        Show all
      </button>
      <button onClick={() => dispatch(actions.fit())}>Fit view</button>
      {children}
    </div>
  );
}

export default function RevisionViewport({ model, idx }: { model: RevisionModel; idx: ModelIndex }) {
  const dispatch = useAppDispatch();
  const selection = useWorkbench((s) => s.selection);
  const hidden = useWorkbench((s) => s.hidden);
  const isolated = useWorkbench((s) => s.isolated);
  const marked = useWorkbench((s) => s.markedPair);
  const frameNonce = useWorkbench((s) => s.frameNonce);
  const fitNonce = useWorkbench((s) => s.fitNonce);
  const selKey = selection?.side === "head" ? selection.key : null;
  const { render } = useBenchConfig();

  const visibleLeaves = useMemo(() => idx.leaves.filter((l) => isVisible(l.key, hidden, isolated)), [idx, hidden, isolated]);

  const layers = useMemo<ViewLayer[]>(() => {
    const items: ViewItem[] = [];
    const rest: ViewItem[] = [];
    for (const l of visibleLeaves) {
      const sha = model.geometries[l.geometryId!]?.meshSha;
      if (!sha) continue;
      if (marked) {
        // A marked pair is usually buried inside the assembly; everything else turns see-through.
        if (marked.some((k) => isUnder(l.key, k))) items.push({ key: l.key, meshSha: sha, world: l.world, color: MARKED });
        else rest.push({ key: l.key, meshSha: sha, world: l.world, color: NEUTRAL });
        continue;
      }
      const color = selKey !== null && isUnder(l.key, selKey) ? SELECTED : NEUTRAL;
      items.push({ key: l.key, meshSha: sha, world: l.world, color });
    }
    return [
      { id: "head", items, pickable: true },
      { id: "context", items: rest, opacity: 0.18, pickable: false },
    ];
  }, [visibleLeaves, model.geometries, selKey, marked]);

  const focusKeys = marked ?? (selKey !== null ? [selKey] : []);
  const focusBox = worldBox(leavesUnder(idx, focusKeys), model.geometries);
  const allBox = worldBox(visibleLeaves, model.geometries);

  return (
    <Viewport
      layers={layers}
      focusBox={focusBox}
      allBox={allBox}
      frameNonce={frameNonce}
      fitNonce={fitNonce}
      variant={render}
      onPick={(_, key) => dispatch(actions.selectOccurrence({ selection: { side: "head", key } }))}
    />
  );
}
