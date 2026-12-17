"use client";

// The app at /compare/: a sample (?sample=<name>) or two files of your own, the 3D
// view on one side and the result on the other.

import dynamic from "next/dynamic";
import { Brand } from "@/components/Brand";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { compareFiles, loadSample } from "@/data";
import { fmt } from "@/lib/format";
import { legendCounts } from "@/lib/legend";
import { BASE_PATH } from "@/lib/paths";
import { changeRows } from "@/lib/rows";
import { SAMPLES, sampleByName, short } from "@/lib/samples";
import { DEFAULT_SAMPLE } from "@/lib/site";
import { LABEL, PRIORITY, SELECTED } from "@/types";
import type { Category, Report, SampleInfo, Scene, Side } from "@/types";
import { indexParts, maskFor, updateHidden, type VisibilityAction } from "@/lib/visibility";
import { PartsPanel } from "./PartsPanel";
import { AboutPanel } from "./AboutPanel";
import { BomPanel } from "./BomPanel";
import { ChangesTable, defaultFilter } from "./ChangesTable";
import { FilesDialog } from "./FilesDialog";
import type { Files } from "./FilesDialog";
import type { ViewMode } from "./Viewer3D";

// three.js and the 3D view load only here, after the page is up
const Viewer3D = dynamic(() => import("./Viewer3D"), { ssr: false });

interface Result {
  report: Report;
  scene: Scene;
  sample?: SampleInfo;
  title: string;
  notes: string[];
}

type Tab = "parts" | "changes" | "bom" | "about";

const sampleCache = new Map<string, Promise<{ scene: Scene; report: Report }>>();
const fetchSample = (name: string) => {
  let p = sampleCache.get(name);
  if (!p) {
    p = loadSample(name);
    p.catch(() => sampleCache.delete(name));
    sampleCache.set(name, p);
  }
  return p;
};

function setUrl(sample: string | null) {
  const url = sample ? `?sample=${encodeURIComponent(sample)}` : location.pathname;
  history.replaceState(history.state, "", url);
}

export function CompareApp() {
  // what is being shown
  // the default sample's heading is in the prerendered page; the URL can change it
  const [sampleName, setSampleName] = useState<string | null>(DEFAULT_SAMPLE); // null: your files
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState("Loading the sample…");
  const loadToken = useRef(0);

  // view state
  const [mode, setMode] = useState<ViewMode>("overlay");
  const [linked, setLinked] = useState(true);
  const [dim, setDim] = useState(true);
  const [fitKey, setFitKey] = useState(0);
  const [frameKey, setFrameKey] = useState(0);
  const [tab, setTab] = useState<Tab>("changes");

  // A change may cover several placements. Picking a mesh targets just one.
  const [row, setRow] = useState<number | null>(null);
  const [partFilter, setPartFilter] = useState("all");
  const [partQuery, setPartQuery] = useState("");
  const [pick, setPick] = useState<number | null>(null);
  const [views, setViews] = useState<Set<number>[]>([new Set()]);
  const hidden = views[views.length - 1];
  const [scrollKey, setScrollKey] = useState(0);

  // table filters
  const [cats, setCats] = useState<Category[]>([]);
  const [query, setQuery] = useState("");

  // your files
  const [dialog, setDialog] = useState(false);
  const [files, setFiles] = useState<Files>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const [limitsOpen, setLimitsOpen] = useState(false);

  const show = useCallback((r: Result, view?: URLSearchParams) => {
    setResult(r);
    setTab("changes");
    setViews([new Set()]);
    setPartFilter("all");
    setPartQuery("");
    setCopied("");
    setRow(null);
    setPick(null);
    setQuery("");
    setCats(defaultFilter(r.report.counts));
    setMessage("");
    if (view?.has("view")) {
      const count = indexParts(r.scene).parts.length;
      const valid = (id: number) => Number.isInteger(id) && id >= 0 && id < count;
      const ids = (view.get("hide") ?? "").split(",").filter(Boolean).map(Number).filter(valid);
      setViews([new Set(ids)]);
      setMode(view.get("view") === "split" ? "split" : "overlay");
      setDim(!view.has("solid"));
      setLinked(!view.has("unlinked"));
      const part = Number(view.get("part"));
      const change = Number(view.get("change"));
      if (view.has("part") && valid(part)) setPick(part);
      if (view.has("change") && r.report.changes[change]) {
        setRow(change);
        const cat = r.report.changes[change].category;
        setCats(cur => cur.includes(cat) ? cur : [...cur, cat]);
      }
      return;
    }
    // a sample can name the change worth looking at first
    const focus = r.sample?.focus;
    if (focus) {
      const i = r.report.changes.findIndex(
        (c) => c.name === focus || c.name.endsWith(`(${focus})`) || c.name.includes(`/ ${focus}`),
      );
      if (i >= 0) {
        setRow(i);
        setScrollKey((k) => k + 1);
      }
    }
  }, []);

  const openSample = useCallback(
    async (name: string, view?: URLSearchParams) => {
      const s = sampleByName(name);
      const token = ++loadToken.current;
      setSampleName(s.name);
      if (!view?.has("view")) setUrl(s.name);
      setResult(null);
      setMessage("Loading the sample…");
      try {
        const { scene, report } = await fetchSample(s.name);
        if (token !== loadToken.current) return;
        show({ report, scene, sample: s, title: s.title, notes: [] }, view);
      } catch (e) {
        if (token === loadToken.current) setMessage(`Could not load this sample: ${(e as Error).message}`);
      }
    },
    [show],
  );

  // first load: the sample in the URL, or the default; ?files=1 opens the file dialog
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    openSample(q.get("sample") ?? "", q);
    if (q.has("files")) setDialog(true);
  }, [openSample]);

  const setFile = useCallback((side: Side, f: File | undefined) => {
    if (!f) return;
    setStatus("");
    setFiles((cur) => ({ ...cur, [side]: f }));
  }, []);

  // files dropped anywhere on the page open the dialog with them filled in
  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const dropped = [...(e.dataTransfer?.files ?? [])];
      if (!dropped.length) return;
      if (dropped.length >= 2) {
        // two at once: the older file is the old revision
        const [a, b] = dropped.slice(0, 2).sort((x, y) => x.lastModified - y.lastModified);
        setFiles({ base: a, head: b });
      } else {
        setFiles((cur) => (cur.base ? { ...cur, head: dropped[0] } : { ...cur, base: dropped[0] }));
      }
      setStatus("");
      setDialog(true);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  const runCompare = async () => {
    const { base, head } = files;
    if (!base || !head) return;
    setBusy(true);
    setDialog(false);
    const token = ++loadToken.current;
    setSampleName(null);
    setUrl(null);
    setResult(null);
    const title = `${base.name} → ${head.name}`;
    try {
      const out = await compareFiles(base, head, (m) => {
        setStatus(m);
        setMessage(m);
      });
      if (token !== loadToken.current) return;
      setStatus("");
      show({
        report: out.report,
        scene: out.scene,
        title,
        notes: [
          `Read both files in ${fmt(out.timing.readMs / 1000)} s and compared them in ${Math.round(out.timing.diffMs)} ms, in this browser.`,
        ],
      });
      setTab("changes");
    } catch (e) {
      const m = `Could not compare: ${(e as Error).message}`;
      setStatus(m);
      setMessage(m);
      setDialog(true);
    } finally {
      setBusy(false);
    }
  };

  const rows = useMemo(() => (result ? changeRows(result.report, result.scene) : []), [result]);

  const index = useMemo(() => result && indexParts(result.scene), [result]);
  const parts = index?.parts ?? [];
  const targets = useMemo(() => {
    if (!index) return [];
    if (pick !== null) return [pick];
    return result && row !== null ? index.ids(result.report.changes[row].occ) : [];
  }, [index, result, row, pick]);
  const selected = useMemo(() => maskFor(parts, targets.filter(i => !hidden.has(i))), [parts, targets, hidden]);
  const hiddenMask = useMemo(() => maskFor(parts, index ? hidden : []), [parts, hidden, index]);
  const off = targets.length > 0 && targets.every(i => hidden.has(i));
  const fit = () => setFitKey(k => k + 1);
  const changeVisibility = (action: VisibilityAction, ids: number[]) => {
    const next = updateHidden(parts, hidden, action, ids);
    if (next.size === hidden.size && [...next].every(i => hidden.has(i))) return;
    setViews([...views.slice(-30), next]);
    if (action !== "hide") fit();
  };

  // the most important change touching a part, or null when the part is unchanged
  const changeAt = useCallback(
    (side: Side, index: number): number | null => {
      if (!result) return null;
      let best: number | null = null;
      result.report.changes.forEach((c, i) => {
        if (!c.occ[side].includes(index)) return;
        if (best === null || PRIORITY.indexOf(c.category) < PRIORITY.indexOf(result.report.changes[best].category)) best = i;
      });
      return best;
    },
    [result],
  );

  const selectRow = (i: number) => {
    if (row === i && pick === null) {
      setRow(null);
      return;
    }
    setRow(i);
    setPick(null);
    setFrameKey((k) => k + 1);
  };

  const onPick = useCallback(
    (side: Side, occurrence: number | null) => {
      if (!result || occurrence === null) {
        setRow(null);
        setPick(null);
        return;
      }
      const best = changeAt(side, occurrence);
      setPick(index?.lookup[side][occurrence] ?? null);
      setRow(best);
      if (best !== null) {
        const cat = result.report.changes[best].category;
        setCats((cur) => (cur.includes(cat) ? cur : [...cur, cat]));
        const name = result.report.changes[best].name.toLowerCase();
        setQuery((q) => (name.includes(q.trim().toLowerCase()) ? q : ""));
        if (tab !== "parts") setTab("changes");
        setScrollKey((k) => k + 1);
      }
    },
    [result, index, tab, changeAt],
  );

  // a part as the caption names it: the change and the part's own name, as in the table
  const describe = useCallback(
    (side: Side, index: number): string => {
      if (!result) return "";
      const i = changeAt(side, index);
      if (i !== null) return `${LABEL[result.report.changes[i].category]}: ${rows[i]?.part ?? result.report.changes[i].name}`;
      const o = result.scene[side][index];
      const path = o?.path || o?.name || "";
      return `${side === "base" ? "old" : "new"}: ${path.split(" / ").pop()} (unchanged)`;
    },
    [result, rows, changeAt],
  );

  const caption = useMemo(() => {
    if (!result) return "";
    if (row !== null) {
      const c = result.report.changes[row];
      const n = c.occ.base.length + c.occ.head.length;
      return `${LABEL[c.category]}: ${rows[row]?.part ?? c.name}${n ? "" : " (not shown in 3D)"}`;
    }
    if (pick !== null) {
      const p = parts[pick];
      if (p.head !== undefined) return describe("head", p.head);
      if (p.base !== undefined) return describe("base", p.base);
    }
    return "";
  }, [result, row, pick, parts, rows, describe]);

  // hover lives in the caption only, so moving the mouse does not re-render the page
  const hoverSink = useRef<((h: { side: Side; index: number } | null) => void) | null>(null);
  const onHover = useCallback((side: Side, index: number | null) => {
    hoverSink.current?.(index === null ? null : { side, index });
  }, []);

  const copyLink = async () => {
    if (!sampleName) return;
    const params = new URLSearchParams({ sample: sampleName, view: mode });
    if (hidden.size) params.set("hide", [...hidden].join(","));
    if (row !== null) params.set("change", String(row));
    if (pick !== null) params.set("part", String(pick));
    if (!linked) params.set("unlinked", "1");
    if (!dim) params.set("solid", "1");
    const url = `${location.origin}${BASE_PATH}/compare/?${params}`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      // no clipboard permission (unfocused tab, old browser): the older route
      const t = document.createElement("textarea");
      t.value = url;
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.append(t);
      t.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      t.remove();
    }
    setCopied(ok ? "ok" : "fail");
    setTimeout(() => setCopied(""), 1800);
  };

  const exportSummary = (format: "md" | "json") => {
    if (!result) return;
    const { report, title, notes } = result;
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    let content = "";
    let filename = "";
    let mime = "";

    if (format === "json") {
      content = JSON.stringify({ title, notes, report }, null, 2);
      filename = "datum-comparison.json";
      mime = "application/json";
    } else {
      const counts = Object.entries(report.counts)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `- ${n} ${k.replaceAll("_", " ")}`)
        .join("\n");
      const changes = report.changes
        .slice(0, 40)
        .map((c) => {
          const who = c.name || c.head || c.base || "—";
          return `- **${c.category.replaceAll("_", " ")}** · ${who}`;
        })
        .join("\n");
      content = `# ${title || "CAD comparison"}

${notes?.length ? notes.map((n) => `> ${n}`).join("\n") + "\n\n" : ""}**Mode:** ${report.mode}  
**Generated:** ${stamp}

## Counts
${counts || "_No changes_"}

## Changes${report.changes.length > 40 ? ` (showing first 40 of ${report.changes.length})` : ""}
${changes || "_None_"}

---
Generated by Datum. Local comparison — files never left this browser.
`;
      filename = "datum-comparison.md";
      mime = "text/markdown";
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sample = result?.sample ?? (sampleName ? sampleByName(sampleName) : undefined);
  const legend = result ? legendCounts(result.report.counts) : [];
  const anySelected = selected.base.size + selected.head.size > 0;
  const exact = result ? result.report.mode === "exact" : !!sampleName;
  const shownTitle = result?.title ?? (sampleName ? sample?.title : files.base && files.head ? `${files.base.name} → ${files.head.name}` : "");

  const tabs: { id: Tab; label: string; n?: number }[] = [
    {
      id: "changes",
      label: "Changes",
      // before the data arrives, the bundled index already knows the count
      n: result ? rows.length : sampleName && sample ? Object.values(sample.counts).reduce((a, b) => a + b, 0) : undefined,
    },
    { id: "parts", label: "Parts", n: index?.parts.length },
    { id: "bom", label: "BOM" },
    { id: "about", label: "About" },
  ];
  const tabKeys = (e: React.KeyboardEvent, k: number) => {
    const next = e.key === "ArrowRight" ? (k + 1) % tabs.length : e.key === "ArrowLeft" ? (k + tabs.length - 1) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(tabs[next].id);
    document.getElementById(`tab-${tabs[next].id}`)?.focus();
  };

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <a
        href="#result"
        className="sr-only z-30 rounded-md bg-fg px-3 py-2 text-bg focus:not-sr-only focus:fixed focus:left-4 focus:top-3"
      >
        Skip to the result
      </a>

      {/* top bar */}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2 sm:px-6 lg:h-14 lg:flex-nowrap lg:py-0">
        <Brand />
        <nav aria-label="Samples" className="order-3 w-full overflow-x-auto lg:order-none lg:w-auto">
          <div className="seg">
            {SAMPLES.map((s) => (
              <button
                key={s.name}
                type="button"
                aria-pressed={sampleName === s.name}
                onClick={() => sampleName !== s.name && openSample(s.name)}
                title={s.hook ?? s.title}
              >
                {s.label ?? s.project}
              </button>
            ))}
          </div>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setDialog(true)}
          >
            <span aria-hidden="true" className="font-mono text-base leading-none">+</span> Compare files
          </button>
        </div>
      </header>

      <main className="flex-1 lg:grid lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_minmax(30rem,55%)]">
        {/* 3D view */}
        <section
          aria-label="3D view"
          className="flex flex-col border-b border-line lg:min-h-0 lg:border-b-0 lg:border-r"
        >
          <div className="relative h-[50svh] min-h-72 lg:h-auto lg:min-h-0 lg:flex-1">
            {result && (
              <Viewer3D
                scene={result.scene}
                mode={mode}
                linked={linked}
                dim={dim}
                selected={selected}
                hidden={hiddenMask}
                frameKey={frameKey}
                fitKey={fitKey}
                onPick={onPick}
                onHover={onHover}
              />
            )}
            {message && (
              <p className="absolute inset-0 grid place-items-center px-8 text-center text-sm text-muted" role="status">
                {message}
              </p>
            )}

            {/* legend: only the kinds of change in this result */}
            <ul
              className={`pointer-events-none absolute left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap gap-x-3 gap-y-1 rounded-md bg-bg/80 px-2.5 py-1.5 text-xs empty:hidden sm:left-4 ${
                mode === "split" ? "top-12 sm:top-14" : "top-3 sm:top-4"
              }`}
              aria-label="Colours in the 3D view"
            >
              {legend.map((l) => (
                <li key={l.key} className="legend-item flex items-center gap-1.5" title={l.cats.map((c) => LABEL[c]).join(", ")}>
                  <span className="swatch" style={{ background: l.color }} aria-hidden="true" />
                  {l.label}
                  <span className="font-mono tabular-nums text-muted">{l.n}</span>
                </li>
              ))}
              {result && anySelected && (
                <li className="flex items-center gap-1.5">
                  <span className="swatch" style={{ background: SELECTED }} aria-hidden="true" />
                  selected
                </li>
              )}
            </ul>

            {parts.length > 0 && hidden.size === parts.length && (
              <div role="status" className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted">
                All parts hidden
              </div>
            )}
            <Caption text={off ? `Hidden · ${caption}` : caption} describe={describe} sink={hoverSink} resetKey={result} />
          </div>

          {result && (
            <div role="group" aria-label="Part visibility" className="flex flex-wrap items-center gap-1.5 border-t border-line px-3 py-2 sm:px-4">
              <button className="btn btn-secondary disabled:opacity-40" disabled={!targets.length}
                onClick={() => changeVisibility(off ? "show" : "hide", targets)}>
                {off ? "Show" : "Hide"}{targets.length > 1 && ` (${targets.length})`}
              </button>
              <button className="btn btn-secondary disabled:opacity-40" disabled={!targets.length}
                onClick={() => changeVisibility("isolate", targets)}>Isolate</button>
              <button className="btn btn-ghost" aria-live="polite" onClick={() => {
                setPartFilter(hidden.size ? "hidden" : "all");
                setPartQuery("");
                setTab("parts");
                document.getElementById("result")?.scrollIntoView({ block: "nearest" });
              }}>
                {hidden.size ? `${hidden.size} hidden` : "Parts"}
              </button>
              <div className="ml-auto flex gap-1">
                {views.length > 1 && <button className="btn btn-ghost" onClick={() => {
                  setViews(views.slice(0, -1));
                  fit();
                }}>Undo</button>}
                {hidden.size > 0 && <button className="btn btn-secondary" onClick={() => changeVisibility("show", [...hidden])}>Show all</button>}
              </div>
            </div>
          )}
          <div
            role="toolbar"
            aria-label="View"
            className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 sm:px-4"
          >
            <div className="seg" role="group" aria-label="Layout">
              <button type="button" aria-pressed={mode === "overlay"} onClick={() => setMode("overlay")}>
                Overlay
              </button>
              <button type="button" aria-pressed={mode === "split"} onClick={() => setMode("split")}>
                Side by side
              </button>
            </div>
            {mode === "split" && (
              <button
                type="button"
                className={`btn btn-secondary ${linked ? "border-fg! bg-hover!" : ""}`}
                onClick={() => setLinked((v) => !v)}
                title={linked ? "The two views turn together. Click to turn each on its own." : "Each view turns on its own. Click to turn them together."}
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
                  {linked ? (
                    <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1" />
                  ) : (
                    <path d="M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1M3 3l1.5 1.5M13 13l-1.5-1.5" />
                  )}
                </svg>
                {linked ? "Linked" : "Unlinked"}
              </button>
            )}
            <div className="ml-auto flex items-center gap-2">
              <button type="button" className="btn btn-secondary" onClick={fit} title="Fit visible parts">
                Fit
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                aria-pressed={dim}
                onClick={() => setDim((v) => !v)}
                title="Fade parts that did not change"
              >
                <span className="check" aria-hidden="true" />
                <span>
                  Fade<span className="hidden sm:inline"> unchanged</span>
                </span>
              </button>
            </div>
          </div>
        </section>

        {/* result */}
        <section id="result" aria-label="Result" className="flex min-w-0 flex-col lg:min-h-0" tabIndex={-1}>
          <div className="space-y-2 px-4 pb-4 pt-5 sm:px-6">
            <p className="truncate font-mono text-xs text-faint">
              {sample && sampleName
                ? sample.source === "demo" ? "Designed sample · R1 → R2" : `${sample.project} · ${short(sample.base.commit)} → ${short(sample.head.commit)}`
                : sampleName === null
                  ? "Local files"
                  : " "}
            </p>
            <h1 className="line-clamp-2 text-lg font-semibold leading-snug lg:line-clamp-1" title={shownTitle}>
              {shownTitle}
            </h1>
            <p className="line-clamp-2 text-sm text-muted">
              {sampleName ? sample?.hook : "Mesh comparison. See About for limitations."}
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs">
              <button
                type="button"
                onClick={() => setTab("about")}
                className="rounded-sm border border-line-strong px-1.5 py-0.5 font-mono text-muted hover:border-fg hover:text-fg"
                title={exact ? "Computed ahead of time with datum diff and exact geometry checks" : "Compared in this browser from triangle meshes"}
              >
                {exact ? "Exact geometry" : "Approximate"}
              </button>
              {sampleName && result && (
                <button type="button" className="link text-muted" onClick={copyLink}>
                  {copied === "ok" ? "Link copied" : copied === "fail" ? "Copy failed" : "Copy view link"}
                </button>
              )}
              {result && (
                <div className="flex items-center gap-2">
                  <button type="button" className="link text-muted" onClick={() => exportSummary("md")}>
                    Export Markdown
                  </button>
                  <button type="button" className="link text-muted" onClick={() => exportSummary("json")}>
                    JSON
                  </button>
                </div>
              )}
            </div>
          </div>

          <div role="tablist" aria-label="Result" className="flex gap-1 border-b border-line px-2 sm:px-4">
            {tabs.map((t, k) => (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                role="tab"
                type="button"
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => tabKeys(e, k)}
                className={`-mb-px flex h-10 items-center gap-1.5 border-b-2 px-2 text-sm transition-colors ${
                  tab === t.id ? "border-fg text-fg" : "border-transparent text-muted hover:text-fg"
                }`}
              >
                {t.label}
                {t.n !== undefined && <span className="font-mono text-xs tabular-nums text-faint">{t.n}</span>}
              </button>
            ))}
          </div>

          <div
            id={`panel-${tab}`}
            role="tabpanel"
            aria-labelledby={`tab-${tab}`}
            className={`tab-panel flex min-h-0 flex-1 flex-col ${tab === "changes" ? "pt-4" : tab === "parts" ? "" : "lg:overflow-y-auto"}`}
          >
            {!result ? (
              <p className="px-6 py-8 text-sm text-muted">{message}</p>
            ) : tab === "changes" ? (
              <ChangesTable
                rows={rows}
                counts={result.report.counts}
                cats={cats}
                setCats={setCats}
                query={query}
                setQuery={setQuery}
                selected={row}
                onSelect={selectRow}
                scrollKey={scrollKey}
              />
            ) : tab === "parts" ? (
              <PartsPanel
                parts={parts} hidden={hidden} selected={targets} onVisibility={changeVisibility}
                filter={partFilter} setFilter={setPartFilter} query={partQuery} setQuery={setPartQuery}
                onSelect={id => {
                  setRow(null);
                  setPick(id === pick ? null : id);
                  if (id !== pick) setFrameKey(k => k + 1);
                }} />
            ) : tab === "bom" ? (
              <BomPanel report={result.report} />
            ) : (
              <AboutPanel
                report={result.report}
                sample={result.sample}
                title={result.title}
                notes={result.notes}
                openBrowserLimits={limitsOpen}
              />
            )}
          </div>
        </section>
      </main>

      <FilesDialog
        open={dialog}
        onClose={() => setDialog(false)}
        files={files}
        setFile={setFile}
        onCompare={runCompare}
        busy={busy}
        status={status}
        onShowLimits={() => {
          setDialog(false);
          setLimitsOpen(true);
          setTab("about");
          document.getElementById("result")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      />
    </div>
  );
}

// The line under the 3D view: the selected part, and the part under the mouse as a fainter hint.
function Caption({
  text,
  describe,
  sink,
  resetKey,
}: {
  text: string;
  describe: (side: Side, index: number) => string;
  sink: React.RefObject<((h: { side: Side; index: number } | null) => void) | null>;
  resetKey: unknown;
}) {
  const [hover, setHover] = useState<{ side: Side; index: number } | null>(null);
  useEffect(() => {
    sink.current = (h) => setHover((cur) => (cur?.side === h?.side && cur?.index === h?.index ? cur : h));
    return () => {
      sink.current = null;
    };
  }, [sink]);
  useEffect(() => setHover(null), [resetKey]);
  const hint = hover ? describe(hover.side, hover.index) : "";
  const showHint = hint && hint !== text;
  if (!text && !showHint) return null;
  return (
    <p className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-1.5rem)] truncate rounded-sm bg-bg/80 px-1.5 font-mono text-xs leading-6 sm:left-4">
      <span className="text-fg" aria-live="polite">
        {text}
      </span>
      {showHint && (
        <span className="text-faint" aria-hidden="true">
          {text ? "  ·  " : ""}pointing at {hint}
        </span>
      )}
    </p>
  );
}
