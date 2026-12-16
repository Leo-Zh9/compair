"use client";
import { useMemo } from "react";
import type { BomDiffLine, ChangeRow, Finding, GeometryPair, ImpactedRow, RevisionModel } from "@/lib/contracts";
import { CATEGORY_COLOR, encodeSel, indexModel } from "@/lib/model";
import { mapChanges } from "@/lib/review";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";
import { useQuerySync } from "@/lib/url";
import ChangeDetail from "./ChangeDetail";
import ChangeTable from "./ChangeTable";
import CompareViewport from "./CompareViewport";
import { useVisibility } from "./useVisibility";
import ReviewTabs from "./ReviewTabs";

const LEGEND: [string, string][] = [
  ["added", CATEGORY_COLOR.added!],
  ["removed", CATEGORY_COLOR.removed!],
  ["geometry changed", CATEGORY_COLOR.geometry_modified!],
  ["moved", CATEGORY_COLOR.position_modified!],
  ["unresolved / inconclusive", CATEGORY_COLOR.unresolved_identity!],
];

export default function ReviewClient(props: {
  base: RevisionModel;
  head: RevisionModel;
  changes: ChangeRow[];
  pairs: [number, number][];
  geometryPairs: GeometryPair[];
  bomDiff: BomDiffLine[];
  impacted: ImpactedRow[];
  findings: Finding[];
  acceptBlocked: string | null;
}) {
  const { base, head, changes } = props;
  const dispatch = useAppDispatch();
  const baseIdx = useMemo(() => indexModel(base), [base]);
  const headIdx = useMemo(() => indexModel(head), [head]);
  const map = useMemo(() => mapChanges(changes, base, baseIdx, head, headIdx), [changes, base, baseIdx, head, headIdx]);
  const view = useVisibility(baseIdx, headIdx, props.pairs, map);
  const changeId = useWorkbench((s) => s.selectedChangeId);
  const selection = useWorkbench((s) => s.selection);
  const mode = useWorkbench((s) => s.viewMode);

  useQuerySync({
    change: changeId !== null ? String(changeId) : null,
    sel: selection ? `${selection.side === "base" ? "b" : "h"}:${encodeSel(selection.key)}` : null,
  });

  const change = changes.find((c) => c.id === changeId) ?? null;
  const whereUsed = useMemo(() => {
    if (!change) return null;
    const side = change.headRef !== null ? "head" : "base";
    const ref = side === "head" ? change.headRef! : change.baseRef!;
    if (change.level === "definition") return { side, versionId: ref } as const;
    const model = side === "head" ? head : base;
    const occ = model.occurrences.find((o) => o.path[o.path.length - 1] === ref);
    return occ ? ({ side, versionId: occ.versionId } as const) : null;
  }, [change, head, base]);

  return (
    <div className="review-grid">
      <div className="wb-col">
        <ChangeTable changes={changes} map={map} />
        <ChangeDetail
          change={change}
          geometry={props.geometryPairs.find((g) => g.changeId === changeId)}
          headRevisionId={head.revisionId}
          baseRevisionId={base.revisionId}
          whereUsedVersion={whereUsed}
          acceptBlocked={props.acceptBlocked}
        />
      </div>
      <div className="wb-col">
        <section className="panel" style={{ flex: "1.4 1 0", display: "flex", flexDirection: "column" }}>
          <div className="panel-head" style={{ flexWrap: "wrap" }}>
            <div className="row">
              <div className="tabs">
                <button className={mode === "overlay" ? "on" : ""} onClick={() => dispatch(actions.setViewMode("overlay"))}>
                  Overlay
                </button>
                <button className={mode === "side" ? "on" : ""} onClick={() => dispatch(actions.setViewMode("side"))}>
                  Side by side
                </button>
              </div>
              <button onClick={() => dispatch(actions.fit())}>Fit</button>
              <button disabled={!view.count} onClick={view.toggle}>
                {view.off ? "Show" : "Hide"}{view.count > 1 && ` (${view.count})`}
              </button>
              <button disabled={!view.count} onClick={view.isolate}>Isolate</button>
              {view.canUndo && <button onClick={view.undo}>Undo</button>}
              {view.hidden > 0 && <button onClick={view.showAll}>Show all ({view.hidden} hidden)</button>}
            </div>
            <div className="row small">
              {LEGEND.map(([l, c]) => (
                <span key={l} className="cat">
                  <span className="swatch" style={{ background: c }} />
                  {l}
                </span>
              ))}
            </div>
          </div>
          <div className="grow" style={{ position: "relative" }}>
            <CompareViewport base={base} head={head} baseIdx={view.visible.base} headIdx={view.visible.head} map={map} changes={changes} />
          </div>
        </section>
        <ReviewTabs
          bomDiff={props.bomDiff}
          impacted={props.impacted}
          findings={props.findings}
          changes={changes}
          head={head}
          headIdx={headIdx}
        />
      </div>
    </div>
  );
}
