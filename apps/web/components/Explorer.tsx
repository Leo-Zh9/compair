"use client";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Occurrence, RevisionModel } from "@/lib/contracts";
import { benchMarkSelect, useBenchConfig } from "@/lib/bench";
import { ancestors, isVisible, label, pathNames, ROOT, type ModelIndex } from "@/lib/model";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";

interface Row {
  occ: Occurrence;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  subtitle?: string;
}

export default function Explorer({ model, idx }: { model: RevisionModel; idx: ModelIndex }) {
  const dispatch = useAppDispatch();
  const selection = useWorkbench((s) => s.selection);
  const search = useWorkbench((s) => s.search);
  const partsOnly = useWorkbench((s) => s.partsOnly);
  const hidden = useWorkbench((s) => s.hidden);
  const isolated = useWorkbench((s) => s.isolated);
  const [tab, setTab] = useState<"tree" | "bom">("tree");
  const { render, expandAll } = useBenchConfig();
  // The baseline variant (Benchmark E) puts every row in the DOM instead of virtualising.
  const flat = render === "baseline";
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    expandAll ? new Set([ROOT, ...[...idx.children].filter(([, kids]) => kids.length > 0).map(([k]) => k)]) : new Set([ROOT]),
  );
  const selectedKey = selection?.side === "head" ? selection.key : null;

  const qty = useMemo(() => new Map(model.bom.map((b) => [b.versionId, b.quantity])), [model.bom]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const q = search.trim().toLowerCase();
    if (partsOnly) {
      for (const o of idx.leaves) {
        if (q && !label(o).toLowerCase().includes(q)) continue;
        out.push({ occ: o, depth: 0, hasChildren: false, expanded: false, subtitle: pathNames(idx, o.parentKey ?? ROOT) });
      }
      return out;
    }
    let keep: Set<string> | null = null;
    if (q) {
      keep = new Set();
      for (const o of model.occurrences) {
        if (label(o).toLowerCase().includes(q)) {
          keep.add(o.key);
          for (const a of ancestors(o.key)) keep.add(a);
        }
      }
    }
    const walk = (o: Occurrence, depth: number) => {
      const kids = idx.children.get(o.key) ?? [];
      const open = keep ? true : expanded.has(o.key);
      out.push({ occ: o, depth, hasChildren: kids.length > 0, expanded: open && kids.length > 0 });
      if (!open) return;
      for (const k of kids) if (!keep || keep.has(k.key)) walk(k, depth + 1);
    };
    const root = idx.byKey.get(ROOT);
    if (root && (!keep || keep.has(ROOT))) walk(root, 0);
    return out;
  }, [model.occurrences, idx, expanded, search, partsOnly]);

  // A selection made elsewhere (viewport, URL) opens its ancestors and scrolls to it.
  useEffect(() => {
    if (selectedKey === null) return;
    setExpanded((prev) => {
      const need = ancestors(selectedKey).filter((a) => !prev.has(a));
      if (need.length === 0) return prev;
      const next = new Set(prev);
      need.forEach((a) => next.add(a));
      return next;
    });
  }, [selectedKey]);

  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: flat ? 0 : rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 22,
    overscan: 24,
  });

  useEffect(() => {
    if (selectedKey === null || tab !== "tree") return;
    if (flat) {
      scroller.current?.querySelector(`[data-key="${CSS.escape(selectedKey)}"]`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    const i = rows.findIndex((r) => r.occ.key === selectedKey);
    if (i >= 0) virtual.scrollToIndex(i, { align: "auto" });
  }, [selectedKey, rows, virtual, tab, flat]);

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const select = (key: string) => dispatch(actions.selectOccurrence({ selection: { side: "head", key }, frame: true }));

  const renderRow = (r: Row, style: React.CSSProperties) => {
    const o = r.occ;
    const shown = isVisible(o.key, hidden, isolated);
    return (
      <div
        key={o.key || "root"}
        role="treeitem"
        data-key={o.key}
        data-kind={o.kind}
        aria-selected={o.key === selectedKey}
        aria-expanded={r.hasChildren ? r.expanded : undefined}
        className={`tree-row${o.key === selectedKey ? " sel" : ""}${shown ? "" : " hidden-occ"}`}
        style={{ ...style, paddingLeft: 4 + r.depth * 14 }}
        onClick={(e) => {
          benchMarkSelect(o.key, e.timeStamp);
          select(o.key);
        }}
        title={pathNames(idx, o.key) || o.defName}
      >
        <span
          className="twisty"
          onClick={(e) => {
            e.stopPropagation();
            if (r.hasChildren && !search) toggle(o.key);
          }}
        >
          {r.hasChildren ? (r.expanded ? "▾" : "▸") : ""}
        </span>
        <span className={`kind ${o.kind}`} />
        <span className="name">
          {label(o)}
          {r.subtitle && <span className="muted"> · {r.subtitle}</span>}
        </span>
        {o.key !== ROOT && <span className="qty">×{qty.get(o.versionId) ?? 1}</span>}
      </div>
    );
  };

  return (
    <section className="panel grow">
      <div className="panel-head">
        <div className="tabs">
          <button className={tab === "tree" ? "on" : ""} onClick={() => setTab("tree")}>
            Structure
          </button>
          <button className={tab === "bom" ? "on" : ""} onClick={() => setTab("bom")}>
            Parts ({model.bom.length})
          </button>
        </div>
        <span className="small muted">{model.occurrences.length} occurrences</span>
      </div>
      {tab === "tree" ? (
        <>
          <div className="panel-body row" style={{ paddingBottom: 4 }}>
            <input
              type="search"
              placeholder="Search components"
              value={search}
              onChange={(e) => dispatch(actions.setSearch(e.target.value))}
              style={{ flex: 1 }}
            />
            <label className="small row" style={{ gap: 3 }}>
              <input type="checkbox" checked={partsOnly} onChange={(e) => dispatch(actions.setPartsOnly(e.target.checked))} />
              parts only
            </label>
          </div>
          <div ref={scroller} className="scroll grow" role="tree">
            {flat ? (
              rows.map((r) => renderRow(r, {}))
            ) : (
              <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
                {virtual
                  .getVirtualItems()
                  .map((v) => renderRow(rows[v.index], { position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${v.start}px)` }))}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="scroll grow">
          <table>
            <thead>
              <tr>
                <th>Definition</th>
                <th>Kind</th>
                <th className="num">Qty</th>
              </tr>
            </thead>
            <tbody>
              {[...model.bom]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((b) => {
                  const first = model.occurrences.find((o) => o.versionId === b.versionId);
                  const sel = selectedKey !== null && idx.byKey.get(selectedKey)?.versionId === b.versionId;
                  return (
                    <tr key={b.versionId} className={`clickable${sel ? " sel" : ""}`} onClick={() => first && select(first.key)}>
                      <td>{b.name}</td>
                      <td className="muted">{b.kind}</td>
                      <td className="num">{b.quantity}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
