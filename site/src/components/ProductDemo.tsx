"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { loadSample } from "@/data";
import { changeRows } from "@/lib/rows";
import { sampleByName } from "@/lib/samples";
import { indexParts, maskFor } from "@/lib/visibility";
import { COLOR, LABEL, PRIORITY } from "@/types";
import type { Category, Report, Scene, Side } from "@/types";
import type { ViewMode } from "@/components/app/Viewer3D";

const Viewer3D = dynamic(() => import("@/components/app/Viewer3D"), { ssr: false });
const categories: { id: Category; label: string }[] = [
  { id: "added", label: "Added" },
  { id: "removed", label: "Removed" },
  { id: "position_modified", label: "Moved" },
  { id: "quantity_changed", label: "Quantity" },
];

interface Result {
  scene: Scene;
  report: Report;
}

function partName(name: string) {
  return name.split(" / ").at(-1)?.replace(/:\d+\s+\([^)]*\)$/, "") ?? name;
}

export function ProductDemo() {
  const sample = sampleByName("doomcube-frame");
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [category, setCategory] = useState<Category>("added");
  const [active, setActive] = useState<number | null>(null);
  const [mode, setMode] = useState<ViewMode>("overlay");
  const [frameKey, setFrameKey] = useState(0);

  useEffect(() => {
    let mounted = true;
    loadSample("doomcube-frame").then((sample) => {
      if (mounted) setResult(sample);
    }).catch((e: unknown) => {
      if (mounted) setError((e as Error).message || "The sample could not be loaded.");
    });
    return () => { mounted = false; };
  }, []);

  const rows = useMemo(() => result ? changeRows(result.report, result.scene) : [], [result]);
  const index = useMemo(() => result ? indexParts(result.scene) : null, [result]);
  const choices = useMemo(() => result ? result.report.changes.flatMap((change, i) =>
    change.category === category && change.occ.base.length + change.occ.head.length > 0
      && (!["added", "removed"].includes(category) || change.level === "definition") ? [i] : []
  ).sort((a, b) => {
    const score = (i: number) => result.report.changes[i].name.includes("HFSB5-2020-280-TPW v2") ? 0 : result.report.changes[i].name.includes("HFSB5-2020-420") ? 1 : 2;
    return score(a) - score(b);
  }) : [], [result, category]);
  const visibleChoices = useMemo(() => {
    const first = choices.slice(0, 3);
    return active !== null && result?.report.changes[active]?.category === category && !first.includes(active) ? [active, ...first.slice(0, 2)] : first;
  }, [choices, active, result, category]);

  useEffect(() => {
    if (!result || !choices.length) return;
    if (active === null) {
      const rail = choices.find(i => result.report.changes[i].name.includes("HFSB5-2020-280-TPW v2"));
      setActive(rail ?? choices[0]);
      setFrameKey(k => k + 1);
    }
  }, [active, choices, result]);

  const selected = useMemo(() => {
    if (!result || !index || active === null) return { base: new Set<number>(), head: new Set<number>() };
    return maskFor(index.parts, index.ids(result.report.changes[active].occ));
  }, [active, index, result]);
  const hidden = useMemo(() => ({ base: new Set<number>(), head: new Set<number>() }), []);

  const selectRow = (i: number) => {
    setActive(i);
    setFrameKey(k => k + 1);
  };
  const onPick = (side: Side, occurrence: number | null) => {
    if (!result || occurrence === null) return;
    const i = result.report.changes.map((change, i) => ({ change, i }))
      .filter(({ change }) => change.occ[side].includes(occurrence))
      .sort((a, b) => PRIORITY.indexOf(a.change.category) - PRIORITY.indexOf(b.change.category))[0]?.i ?? -1;
    if (i >= 0) {
      setCategory(result.report.changes[i].category);
      selectRow(i);
    }
  };
  const count = (id: Category) => result?.report.counts[id] ?? sample.counts[id] ?? 0;

  return (
    <div className="product-demo flex h-full min-h-0 w-full flex-col overflow-hidden border border-line bg-black">
      <div className="demo-header flex shrink-0 items-center justify-between gap-3 border-b border-line px-3 py-3 sm:px-5">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium">DoomCube · frame assembly</p>
          <p className="truncate font-mono text-[10px] text-faint">ac4685e <span aria-hidden="true">→</span> 28e4529</p>
        </div>
        <div className="seg shrink-0">
          <button type="button" aria-pressed={mode === "overlay"} onClick={() => setMode("overlay")}>Overlay</button>
          <button type="button" aria-pressed={mode === "split"} onClick={() => setMode("split")}>Compare</button>
        </div>
      </div>

      <div aria-label="Change legend" className="flex shrink-0 items-center gap-4 border-b border-line px-3 py-2 text-[11px] text-muted sm:px-5">
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-added" />Added</span>
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-removed" />Removed</span>
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-moved" />Moved</span>
        <span className="ml-auto text-faint">Color = change type</span>
      </div>
      <div className="demo-viewport relative min-h-0 flex-1 bg-black">
        {result && <Viewer3D scene={result.scene} mode={mode} linked={true} dim={false} selectionMargin={1.25} selected={selected} hidden={hidden} frameKey={frameKey} fitKey={0} onPick={onPick} onHover={() => {}} />}
        {!result && <div role="status" className="absolute inset-0 grid place-items-center text-sm text-muted">{error || "Loading the real revision…"}</div>}
      </div>

      <div className="shrink-0 border-t border-line">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2.5 sm:px-4">
          <div className="seg demo-categories max-w-full">
            {categories.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={category === id} onClick={() => { setCategory(id); setActive(null); }}>
                {label} <span className="font-mono text-faint">{count(id)}</span>
              </button>
            ))}
          </div>
          <span className="hidden text-[10px] text-faint xl:block">change records</span>
        </div>
        <div className="min-h-24 px-3 pb-2.5 pt-1 sm:px-4">
          {!result ? <p className="py-3 text-xs text-muted">Loading this revision…</p> : visibleChoices.length ? visibleChoices.map((i, index) => {
            const change = result!.report.changes[i];
            const row = rows[i];
            const detail = change.category === "added" ? `${change.occ.head.length} ${change.occ.head.length === 1 ? "placement" : "placements"}` : change.category === "removed" ? `${change.occ.base.length} ${change.occ.base.length === 1 ? "placement" : "placements"}` : row.movedMm !== undefined ? `${Math.round(row.movedMm)} mm${row.movedDeg ? ` · ${Math.round(row.movedDeg)}°` : ""}` : row.detail || LABEL[change.category];
            return (
              <button key={i} type="button" aria-pressed={active === i} onClick={() => selectRow(i)}
                className={`demo-change w-full items-center justify-between gap-3 border-b border-line py-1.5 text-left px-2 text-xs transition-colors hover:text-white aria-pressed:bg-hover aria-pressed:text-white sm:py-2 flex`}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-white" aria-hidden="true">{active === i ? "→" : "·"}</span>
                  <i className="size-2 shrink-0 rounded-full" style={{ background: COLOR[change.category] ?? "#a3a3a3" }} aria-hidden="true" />
                  <span className="truncate">{partName(row.part)}</span>
                  {active === i && <span className="sr-only">Selected</span>}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-faint">{detail}</span>
              </button>
            );
          }) : <p className="py-3 text-xs text-muted">No {category.replaceAll("_", " ")} records in this revision.</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-3 py-2 text-[10px] text-faint sm:px-4">
        <span className="truncate">Public STEP sample · FrankenVoron / DoomCube-2 · GPL-3.0</span>
        <span className="hidden shrink-0 sm:block">Drag to orbit</span>
      </div>
    </div>
  );
}
