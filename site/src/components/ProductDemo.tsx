"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { loadSample } from "@/data";
import { changeRows } from "@/lib/rows";
import { sampleByName } from "@/lib/samples";
import { indexParts, maskFor } from "@/lib/visibility";
import { LABEL } from "@/types";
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
    change.category === category && change.occ.base.length + change.occ.head.length > 0 ? [i] : []
  ).slice(0, 3) : [], [result, category]);

  useEffect(() => {
    if (!result || !choices.length) return;
    if (active === null) {
      const rail = choices.find(i => result.report.changes[i].name.includes("HFSB5-2020-280-TPW v2"));
      setActive(rail ?? choices[0]);
      setFrameKey(k => k + 1);
    } else if (!choices.includes(active)) {
      setActive(choices[0]);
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
    const i = result.report.changes.findIndex(change => change.occ[side].includes(occurrence));
    if (i >= 0) selectRow(i);
  };
  const count = (id: Category) => result?.report.counts[id] ?? sample.counts[id] ?? 0;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden border border-line bg-black">
      <div className="flex min-h-11 shrink-0 items-center justify-between border-b border-line px-3 sm:px-4">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium">DoomCube · frame assembly</p>
          <p className="truncate font-mono text-[10px] text-faint">ac4685e <span aria-hidden="true">→</span> 28e4529</p>
        </div>
        <div className="seg shrink-0">
          <button type="button" aria-pressed={mode === "overlay"} onClick={() => setMode("overlay")}>Overlay</button>
          <button type="button" aria-pressed={mode === "split"} onClick={() => setMode("split")}>Compare</button>
        </div>
      </div>

      <div className="relative min-h-[150px] flex-1 bg-black sm:min-h-[280px]">
        {result && <Viewer3D scene={result.scene} mode={mode} linked={true} dim={true} selected={selected} hidden={hidden} frameKey={frameKey} fitKey={0} onPick={onPick} onHover={() => {}} />}
        {!result && <div role="status" className="absolute inset-0 grid place-items-center text-sm text-muted">{error || "Loading the real revision…"}</div>}
        <div className="pointer-events-none absolute left-3 top-3 flex gap-3 text-[10px] text-muted sm:left-4 sm:top-4">
          <span><i className="mr-1 inline-block size-2 rounded-full bg-added" />added</span>
          <span><i className="mr-1 inline-block size-2 rounded-full bg-removed" />removed</span>
          <span><i className="mr-1 inline-block size-2 rounded-full bg-moved" />moved</span>
        </div>
      </div>

      <div className="shrink-0 border-t border-line">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2.5 sm:px-4">
          <div className="seg max-w-full overflow-x-auto">
            {categories.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={category === id} onClick={() => { setCategory(id); setActive(null); }}>
                {label} <span className="font-mono text-faint">{count(id)}</span>
              </button>
            ))}
          </div>
          <span className="text-[10px] text-faint">change records</span>
        </div>
        <div className="min-h-24 px-3 pb-2.5 pt-1 sm:px-4">
          {!result ? <p className="py-3 text-xs text-muted">Loading this revision…</p> : choices.length ? choices.map((i, index) => {
            const change = result!.report.changes[i];
            const row = rows[i];
            const detail = row.movedMm !== undefined ? `${Math.round(row.movedMm)} mm${row.movedDeg ? ` · ${Math.round(row.movedDeg)}°` : ""}` : row.detail || LABEL[change.category];
            return (
              <button key={i} type="button" aria-pressed={active === i} onClick={() => selectRow(i)}
                className={`w-full items-center justify-between gap-3 border-b border-line py-1.5 text-left text-xs transition-colors hover:text-white aria-pressed:text-white sm:py-2 ${index > 1 ? "hidden sm:flex" : "flex"}`}>
                <span className="min-w-0 truncate">{partName(row.part)}</span>
                <span className="shrink-0 font-mono text-[10px] text-faint">{detail}</span>
              </button>
            );
          }) : <p className="py-3 text-xs text-muted">No {category.replaceAll("_", " ")} records in this revision.</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-3 py-2 text-[10px] text-faint sm:px-4">
        <span className="truncate">Public STEP sample · FrankenVoron / DoomCube-2 · GPL-3.0</span>
        <span className="shrink-0">Drag to orbit · Select a change</span>
      </div>
    </div>
  );
}
