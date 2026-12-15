"use client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";
import { CHANGE_CATEGORIES, DECISIONS, type ChangeRow } from "@/lib/contracts";
import { CATEGORY_COLOR, CATEGORY_LABEL } from "@/lib/model";
import { changeDetail, type ChangeMap } from "@/lib/review";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";

export function Category({ c }: { c: ChangeRow["category"] }) {
  return (
    <span className="cat">
      <span className="swatch" style={{ background: CATEGORY_COLOR[c] ?? "#c4cad2" }} />
      {CATEGORY_LABEL[c]}
    </span>
  );
}

export function DecisionBadge({ d }: { d: ChangeRow["decision"] }) {
  return <span className={`badge d-${d}`}>{d.replace("_", " ")}</span>;
}

const COLS = "18px 150px minmax(140px, 1fr) minmax(160px, 1.3fr) 128px 44px";

export default function ChangeTable({ changes, map }: { changes: ChangeRow[]; map: ChangeMap }) {
  const dispatch = useAppDispatch();
  const selectedId = useWorkbench((s) => s.selectedChangeId);
  const [category, setCategory] = useState<string>("all");
  const [decision, setDecision] = useState<string>("all");
  const [open, setOpen] = useState<Set<number>>(new Set());

  const present = useMemo(() => CHANGE_CATEGORIES.filter((c) => changes.some((x) => x.category === c)), [changes]);
  const rows = useMemo(
    () =>
      changes.filter((c) => (category === "all" || c.category === category) && (decision === "all" || c.decision === decision)),
    [changes, category, decision],
  );

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 26,
    overscan: 12,
    getItemKey: (i) => rows[i].id,
  });

  useEffect(() => {
    if (selectedId === null) return;
    const i = rows.findIndex((r) => r.id === selectedId);
    if (i >= 0) virtual.scrollToIndex(i, { align: "auto" });
  }, [selectedId, rows, virtual]);

  const select = (c: ChangeRow) => {
    const t = map.targets.get(c.id);
    const key = t?.head[0] ?? t?.base[0];
    const side = t?.head[0] !== undefined ? "head" : "base";
    dispatch(actions.selectChange({ changeId: c.id, selection: key !== undefined ? { side, key } : null, frame: true }));
  };

  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className="panel grow" style={{ display: "flex", flexDirection: "column" }}>
      <div className="panel-head">
        <h2>
          Changes ({rows.length}
          {rows.length !== changes.length ? ` of ${changes.length}` : ""})
        </h2>
        <div className="row small">
          <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
            <option value="all">all categories</option>
            {present.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
          <select value={decision} onChange={(e) => setDecision(e.target.value)} aria-label="Filter by decision">
            <option value="all">all decisions</option>
            {DECISIONS.map((d) => (
              <option key={d} value={d}>
                {d.replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="small" style={{ display: "grid", gridTemplateColumns: COLS, borderBottom: "1px solid var(--line)", background: "#fafbfc" }}>
        {["", "Category", "Component", "Detail", "Decision", "Stale"].map((h) => (
          <div key={h} style={{ padding: "3px 6px", fontWeight: 600, color: "var(--muted)" }}>
            {h}
          </div>
        ))}
      </div>
      <div ref={scroller} className="scroll grow">
        {rows.length === 0 && <div className="panel-body muted">No changes match the filters.</div>}
        <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtual.getVirtualItems().map((v) => {
            const c = rows[v.index];
            const isOpen = open.has(c.id);
            return (
              <div
                key={v.key}
                data-index={v.index}
                ref={virtual.measureElement}
                style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${v.start}px)` }}
              >
                <div
                  className="small"
                  onClick={() => select(c)}
                  style={{
                    display: "grid",
                    gridTemplateColumns: COLS,
                    borderBottom: "1px solid var(--line)",
                    cursor: "pointer",
                    background: c.id === selectedId ? "var(--selected)" : undefined,
                  }}
                >
                  <div
                    style={{ padding: "4px 0 4px 6px", color: "var(--muted)" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(c.id);
                    }}
                    title="Show evidence"
                  >
                    {isOpen ? "▾" : "▸"}
                  </div>
                  <div style={{ padding: "4px 6px" }}>
                    <Category c={c.category} />
                  </div>
                  <div style={{ padding: "4px 6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={c.name}>
                    {c.name}
                  </div>
                  <div style={{ padding: "4px 6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={changeDetail(c)}>
                    {changeDetail(c)}
                  </div>
                  <div style={{ padding: "3px 6px" }}>
                    <DecisionBadge d={c.decision} />
                  </div>
                  <div style={{ padding: "3px 6px" }}>{c.stale ? <span className="badge stale">stale</span> : ""}</div>
                </div>
                {isOpen && (
                  <div className="small" style={{ padding: "4px 8px 8px 24px", borderBottom: "1px solid var(--line)", background: "#fbfcfd" }}>
                    <div className="kv">
                      <span>Level</span>
                      <span>{c.level}</span>
                      <span>Analysis</span>
                      <span>{c.analysisStatus}</span>
                      {c.match && (
                        <>
                          <span>Matched by</span>
                          <span>
                            {c.match.method} (stage {c.match.stage}, score {c.match.score}, {c.match.status})
                          </span>
                        </>
                      )}
                    </div>
                    {c.evidence != null && (
                      <>
                        <h3>Change evidence</h3>
                        <pre className="json">{JSON.stringify(c.evidence, null, 2)}</pre>
                      </>
                    )}
                    {c.match?.evidence != null && (
                      <>
                        <h3>Match evidence</h3>
                        <pre className="json">{JSON.stringify(c.match.evidence, null, 2)}</pre>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
