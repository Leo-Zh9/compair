"use client";
import { useState } from "react";
import type { BomDiffLine, ChangeRow, Finding, ImpactedRow, RevisionModel } from "@/lib/contracts";
import type { ModelIndex } from "@/lib/model";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";
import { FindingRows } from "../Properties";
import { Category } from "./ChangeTable";

export default function ReviewTabs({
  bomDiff,
  impacted,
  findings,
  changes,
  head,
  headIdx,
}: {
  bomDiff: BomDiffLine[];
  impacted: ImpactedRow[];
  findings: Finding[];
  changes: ChangeRow[];
  head: RevisionModel;
  headIdx: ModelIndex;
}) {
  const dispatch = useAppDispatch();
  const [tab, setTab] = useState<"bom" | "impacted" | "interference">("bom");
  const [showContact, setShowContact] = useState(false);
  const marked = useWorkbench((s) => s.markedPair);
  const serious = findings.filter((f) => f.state === "interference" || f.state === "inconclusive");
  const contacts = findings.filter((f) => f.state === "contact");
  const shown = showContact ? findings : serious;

  const selectPart = (partId: number | null) => {
    const c = changes.find((x) => x.partId !== null && x.partId === partId);
    if (c) dispatch(actions.selectChange({ changeId: c.id, frame: true }));
  };
  const selectVersion = (versionId: number) => {
    const o = head.occurrences.find((x) => x.versionId === versionId);
    if (o) dispatch(actions.selectChange({ changeId: null, selection: { side: "head", key: o.key }, frame: true }));
  };
  const markedId =
    marked &&
    findings.find((f) => headIdx.byKeyPath.get(f.aPath)?.key === marked[0] && headIdx.byKeyPath.get(f.bPath)?.key === marked[1])?.id;

  return (
    <section className="panel" style={{ flex: "1 1 0", display: "flex", flexDirection: "column" }}>
      <div className="panel-head">
        <div className="tabs">
          <button className={tab === "bom" ? "on" : ""} onClick={() => setTab("bom")}>
            BOM differences ({bomDiff.length})
          </button>
          <button className={tab === "impacted" ? "on" : ""} onClick={() => setTab("impacted")}>
            Affected assemblies ({impacted.length})
          </button>
          <button className={tab === "interference" ? "on" : ""} onClick={() => setTab("interference")}>
            Potential interference ({serious.length})
          </button>
        </div>
      </div>
      <div className="scroll grow">
        {tab === "bom" && (
          <table className="small">
            <thead>
              <tr>
                <th>Definition</th>
                <th>Kind</th>
                <th className="num">Base qty</th>
                <th className="num">Head qty</th>
                <th className="num">Δ</th>
              </tr>
            </thead>
            <tbody>
              {bomDiff.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    Bills of materials are identical.
                  </td>
                </tr>
              )}
              {bomDiff.map((b, i) => {
                const d = b.headQty - b.baseQty;
                return (
                  <tr key={`${b.partId}:${i}`} className="clickable" onClick={() => selectPart(b.partId)}>
                    <td>
                      {b.name}
                      {b.baseName && b.headName && b.baseName !== b.headName && <span className="muted"> (was {b.baseName})</span>}
                    </td>
                    <td className="muted">{b.kind}</td>
                    <td className="num">{b.baseQty}</td>
                    <td className="num">{b.headQty}</td>
                    <td className={`num ${d > 0 ? "diff-up" : d < 0 ? "diff-down" : ""}`}>{d > 0 ? `+${d}` : d}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {tab === "impacted" && (
          <>
            <div className="note" style={{ margin: 8 }}>
              Structural dependency: each assembly below contains a changed part, directly or through a sub-assembly. That makes it
              potentially affected. It does not mean the assembly is wrong.
            </div>
            <table className="small">
              <thead>
                <tr>
                  <th>Assembly (head)</th>
                  <th className="num">Changes inside</th>
                  <th>Categories</th>
                </tr>
              </thead>
              <tbody>
                {impacted.map((r) => (
                  <tr key={r.versionId} className="clickable" onClick={() => selectVersion(r.versionId)}>
                    <td>{r.name}</td>
                    <td className="num">{r.changes}</td>
                    <td className="wrap">
                      <span className="row">
                        {r.categories.map((c) => (
                          <Category key={c} c={c} />
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {tab === "interference" && (
          <>
            <div className="row small" style={{ padding: "6px 8px" }}>
              <span>
                {serious.filter((f) => f.state === "interference").length} interference,{" "}
                {serious.filter((f) => f.state === "inconclusive").length} inconclusive, {contacts.length} contact
              </span>
              <label className="row" style={{ gap: 3 }}>
                <input type="checkbox" checked={showContact} onChange={(e) => setShowContact(e.target.checked)} />
                show contact
              </label>
            </div>
            <div className="note" style={{ margin: "0 8px 6px" }}>
              Head revision only. Overlap is not automatically an error: press fits, modelled thread engagement and simplified purchased
              parts overlap by design.
            </div>
            <FindingRows
              findings={shown}
              idx={headIdx}
              selectedId={markedId ?? null}
              onPick={(f) => {
                const a = headIdx.byKeyPath.get(f.aPath)?.key;
                const b = headIdx.byKeyPath.get(f.bPath)?.key;
                if (a !== undefined && b !== undefined) {
                  dispatch(actions.selectChange({ changeId: null }));
                  dispatch(actions.markPair([a, b]));
                }
              }}
            />
          </>
        )}
      </div>
    </section>
  );
}
