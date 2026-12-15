"use client";
import { useMemo, useState } from "react";
import type { Finding, RevisionModel, RevisionStatus } from "@/lib/contracts";
import { BenchContext, benchStart, parseBench } from "@/lib/bench";
import { encodeSel, indexModel } from "@/lib/model";
import { useWorkbench } from "@/lib/store";
import { useQuerySync } from "@/lib/url";
import AnalysisStatus from "./AnalysisStatus";
import Explorer from "./Explorer";
import Properties from "./Properties";
import RevisionViewport, { ViewportToolbar } from "./RevisionViewport";

export default function WorkbenchClient({
  revisionId,
  model,
  findings,
  status,
  compareBase,
  benchQuery = {},
}: {
  revisionId: number;
  model: RevisionModel | null;
  findings: Finding[];
  status: RevisionStatus;
  compareBase: string;
  benchQuery?: { render?: string; tree?: string; bench?: string };
}) {
  const [bench] = useState(() => parseBench(benchQuery));
  // Before any child renders, so the viewport finds the probe in place.
  if (typeof window !== "undefined") benchStart(bench);
  const idx = useMemo(() => (model ? indexModel(model) : null), [model]);
  const selection = useWorkbench((s) => s.selection);
  useQuerySync({ sel: selection ? encodeSel(selection.key) : null });

  const analysis = (
    <AnalysisStatus revisionId={revisionId} initialStatus={status} compareBase={compareBase} style={{ flex: model ? "2 1 0" : undefined }} />
  );

  if (!model || !idx) {
    return (
      <div className="wb-grid" style={{ gridTemplateColumns: "minmax(0, 1fr) 380px" }}>
        <div className="panel panel-body muted">
          {status === "failed"
            ? "This revision failed to import; see the error on the right."
            : "This revision is still importing. The structure and 3D view appear when it is ready."}
        </div>
        <div className="wb-col">{analysis}</div>
      </div>
    );
  }

  return (
    <BenchContext.Provider value={bench}>
      <div className="wb-grid">
        <div className="wb-col">
          <Explorer model={model} idx={idx} />
        </div>
        <div className="wb-col">
          <section className="panel grow">
            <div className="panel-head">
              <ViewportToolbar />
              <span className="small muted">{idx.leaves.length} part occurrences · mm</span>
            </div>
            <div className="grow" style={{ position: "relative" }}>
              <RevisionViewport model={model} idx={idx} />
            </div>
          </section>
        </div>
        <div className="wb-col">
          <Properties model={model} idx={idx} findings={findings} />
          {analysis}
        </div>
      </div>
    </BenchContext.Provider>
  );
}
