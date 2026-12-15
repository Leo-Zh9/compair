"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";
import type { ChangeRow, RevisionModel } from "@/lib/contracts";
import { isUnder, leavesUnder, MARKED, NEUTRAL, SELECTED, worldBox, type ModelIndex } from "@/lib/model";
import type { ChangeMap } from "@/lib/review";
import { actions, useAppDispatch, useWorkbench, type Side } from "@/lib/store";
import type { ViewItem, ViewLayer } from "../Viewport";

const Viewport = dynamic(() => import("../Viewport"), { ssr: false, loading: () => <div className="viewport" /> });

interface Props {
  base: RevisionModel;
  head: RevisionModel;
  baseIdx: ModelIndex;
  headIdx: ModelIndex;
  map: ChangeMap;
  changes: ChangeRow[];
}

function items(model: RevisionModel, idx: ModelIndex, color: (key: string) => string, filter?: (key: string) => boolean): ViewItem[] {
  const out: ViewItem[] = [];
  for (const l of idx.leaves) {
    if (filter && !filter(l.key)) continue;
    const sha = model.geometries[l.geometryId!]?.meshSha;
    if (sha) out.push({ key: l.key, meshSha: sha, world: l.world, color: color(l.key) });
  }
  return out;
}

export default function CompareViewport({ base, head, baseIdx, headIdx, map, changes }: Props) {
  const dispatch = useAppDispatch();
  const mode = useWorkbench((s) => s.viewMode);
  const selection = useWorkbench((s) => s.selection);
  const changeId = useWorkbench((s) => s.selectedChangeId);
  const marked = useWorkbench((s) => s.markedPair);
  const frameNonce = useWorkbench((s) => s.frameNonce);
  const fitNonce = useWorkbench((s) => s.fitNonce);

  const target = changeId !== null ? map.targets.get(changeId) : undefined;
  const selected = (side: Side, key: string) => {
    if (side === "head" && marked) return marked.some((k) => isUnder(key, k)) ? MARKED : null;
    if (target) return target[side].some((k) => isUnder(key, k)) ? SELECTED : null;
    if (selection && selection.side === side && isUnder(key, selection.key)) return SELECTED;
    return null;
  };

  const layers = useMemo(() => {
    const headColor = (k: string) => selected("head", k) ?? map.headColor.get(k) ?? NEUTRAL;
    const baseColor = (k: string) => selected("base", k) ?? map.baseColor.get(k) ?? NEUTRAL;
    const changedBase = (k: string) => map.baseColor.has(k) || selected("base", k) !== null;
    const overlay: ViewLayer[] = [
      { id: "head", items: items(head, headIdx, headColor), pickable: true },
      { id: "base-changed", items: items(base, baseIdx, baseColor, changedBase), opacity: 0.38, pickable: true },
      { id: "base-rest", items: items(base, baseIdx, () => NEUTRAL, (k) => !changedBase(k)), opacity: 0.12, pickable: false },
    ];
    const side = {
      base: [{ id: "base", items: items(base, baseIdx, baseColor), pickable: true }] as ViewLayer[],
      head: [{ id: "head", items: items(head, headIdx, headColor), pickable: true }] as ViewLayer[],
    };
    return { overlay, side };
    // selected() reads the values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, head, baseIdx, headIdx, map, changeId, selection, marked]);

  const focus = useMemo(() => {
    let b: string[] = [];
    let h: string[] = [];
    if (marked) h = marked;
    else if (target) {
      b = target.base;
      h = target.head;
    } else if (selection) (selection.side === "base" ? b : h).push(selection.key);
    const occs = [...leavesUnder(baseIdx, b), ...leavesUnder(headIdx, h)];
    const boxes = [worldBox(leavesUnder(baseIdx, b), base.geometries), worldBox(leavesUnder(headIdx, h), head.geometries)].filter(
      (x): x is number[] => x !== null,
    );
    if (occs.length === 0 || boxes.length === 0) return null;
    return boxes.reduce((acc, x) => [
      Math.min(acc[0], x[0]),
      Math.min(acc[1], x[1]),
      Math.min(acc[2], x[2]),
      Math.max(acc[3], x[3]),
      Math.max(acc[4], x[4]),
      Math.max(acc[5], x[5]),
    ]);
  }, [marked, target, selection, baseIdx, headIdx, base.geometries, head.geometries]);

  const allBox = useMemo(() => {
    const boxes = [worldBox(baseIdx.leaves, base.geometries), worldBox(headIdx.leaves, head.geometries)].filter((x): x is number[] => x !== null);
    if (boxes.length === 0) return null;
    return boxes.reduce((acc, x) => [
      Math.min(acc[0], x[0]),
      Math.min(acc[1], x[1]),
      Math.min(acc[2], x[2]),
      Math.max(acc[3], x[3]),
      Math.max(acc[4], x[4]),
      Math.max(acc[5], x[5]),
    ]);
  }, [baseIdx, headIdx, base.geometries, head.geometries]);

  const onPick = (layerId: string, key: string) => {
    const side: Side = layerId.startsWith("base") ? "base" : "head";
    const hits = (side === "base" ? map.baseLeaf : map.headLeaf).get(key) ?? [];
    const best = hits.find((id) => changes.find((c) => c.id === id)) ?? null;
    dispatch(actions.selectChange({ changeId: best, selection: { side, key } }));
  };

  const common = { focusBox: focus, allBox, frameNonce, fitNonce, onPick };
  if (mode === "side") {
    return (
      <div className="side-by-side">
        <Viewport layers={layers.side.base} caption="previous (base)" {...common} />
        <Viewport layers={layers.side.head} caption="current (head)" {...common} />
      </div>
    );
  }
  return <Viewport layers={layers.overlay} caption="overlay: base ghosted, head coloured by change" {...common} />;
}
