"use client";

// The app at /compare/: a sample (?sample=<name>) or two files of your own, the 3D
// view on one side and the result on the other.

import dynamic from "next/dynamic";
import { Brand } from "@/components/Brand";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { defaults, kind, validate, type Settings } from "@/formats/settings";
import { compareFiles, loadSample } from "@/data";
import { fmt } from "@/lib/format";
import { Integration } from "../Integration";
import { displayName, githubLink, revision, savedDecisions, type Decision, type Decisions } from "@/lib/review";
import type { CameraStore } from "./Viewer3D";
import { BASE_PATH } from "@/lib/paths";
import { changeRows } from "@/lib/rows";
import { SAMPLES, sampleByName, short } from "@/lib/samples";
import { DEFAULT_SAMPLE } from "@/lib/site";
import { LABEL, PRIORITY } from "@/types";
import type { Category, Report, SampleInfo, Scene, Side } from "@/types";
import { indexParts, maskFor, updateHidden, type VisibilityAction } from "@/lib/visibility";
import { PartsPanel } from "./PartsPanel";
import { AboutPanel } from "./AboutPanel";
import { BomPanel } from "./BomPanel";
import { ChangeList } from "./ChangeList";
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
  key: string;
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

async function fingerprint(file: File) {
  const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
const angles: Record<string, [number, number, number]> = {
  "jubilee-groovemount": [-1.45, -1, 0.85],
  "stealthburner-cw2": [-1.4, 1, 0.9],
  "voron-tap-r6-r8": [-1, 2.35, 0.7],
};
const discussion: Record<string, string> = {
  "stealthburner-cw2": "https://github.com/VoronDesign/Voron-Stealthburner/issues/24",
  "voron-tap-r6-r8": "https://github.com/VoronDesign/Voron-Tap/pull/62",
};
export function CompareApp({ home = false }: { home?: boolean }) {
  const incoming = useRef<URLSearchParams | null>(null);
  const setup = useRef<HTMLDialogElement>(null);
  const cameras = useRef<CameraStore>({});
  const [introduce, setIntroduce] = useState(false);
  const [wipe, setWipe] = useState(100);
  const [large, setLarge] = useState(false);
  const [notice, setNotice] = useState("");
  const [decisions, setDecisions] = useState<Decisions>({});
  const [issue, setIssue] = useState("");
  const [previous, setPrevious] = useState<string[]>([]);
  const [revisionKey, setRevisionKey] = useState("");
  const decide = (id: number, d?: Decision) => {
    if (!result) return;
    const next = { ...decisions };
    if (d) next[id] = d;
    else delete next[id];
    setDecisions(next);
    try {
      localStorage.setItem(result.key, JSON.stringify(next));
      if (!result.sample && revisionKey) {
        // Store only the flagged names locally. A new comparison never inherits approval.
        localStorage.setItem(
          "datum:check:" + revisionKey,
          JSON.stringify(rows.filter((r) => next[r.i] === "investigate").map((r) => r.name)),
        );
      }
    } catch {
      setNotice("Storage unavailable. Decisions will last for this session.");
    }
  };
  // what is being shown
  // the default sample's heading is in the prerendered page; the URL can change it
  const [sampleName, setSampleName] = useState<string | null>(DEFAULT_SAMPLE); // null: your files
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState("Loading the sample…");
  const loadToken = useRef(0);

  // view state
  const [mode, setMode] = useState<ViewMode>("wipe");
  const [linked, setLinked] = useState(true);
  const [dim, setDim] = useState(false);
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
  const [settings, setSettings] = useState<Settings>(defaults);
  const [files, setFiles] = useState<Files>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const [limitsOpen, setLimitsOpen] = useState(false);

  const show = useCallback((r: Result, view?: URLSearchParams) => {
    setResult(r);
    setLarge(false);
    setIssue(githubLink(view?.get("source") ?? "") || discussion[r.sample?.name ?? ""] || "");
    setNotice("");
    setPrevious([]);
    setRevisionKey("");
    setDecisions({});
    try {
      setDecisions(savedDecisions(localStorage.getItem(r.key), changeRows(r.report, r.scene)));
      if (!r.sample && r.key.startsWith("datum:local:")) {
        const [, , base, head] = r.key.split(":");
        setRevisionKey(head);
        const flags = JSON.parse(localStorage.getItem("datum:check:" + base) ?? "[]");
        if (Array.isArray(flags)) setPrevious(flags.filter((n) => typeof n === "string"));
      }
    } catch {
      /* local storage is optional */
    }
    cameras.current = {};
    setMode("wipe");
    const animate =
      r.sample?.name === "jubilee-groovemount" &&
      !view?.has("view") &&
      !view?.has("change") &&
      !view?.has("files") &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setIntroduce(animate);
    setWipe(animate ? 0 : 100);
    setLinked(true);
    setDim(false);
    if (view?.has("rev") && r.sample && view.get("rev") !== revision(r.sample)) {
      setNotice("This link references an older revision. Showing the current assembly.");
      view = undefined;
    }
    setTab("changes");
    setViews([new Set()]);
    setPartFilter("all");
    setPartQuery("");
    setCopied("");
    setRow(null);
    setPick(null);
    setQuery("");
    const available = PRIORITY.filter((c) => r.report.counts[c]);
    setCats(available.filter((c) => c !== "metadata_changed" || available.length === 1));
    setMessage("");
    if (view && (view.has("view") || view.has("change"))) {
      const t = view.get("tab");
      if (t === "parts" || (t === "bom" && r.report.bom.length > 0) || t === "about") setTab(t);
      for (const id of ["base", "head", "wipe", "overlay"]) {
        const cam = view.get(id + "Cam");
        if (cam) cameras.current[id] = cam.split(",").map(Number);
      }
      const count = indexParts(r.scene).parts.length;
      const valid = (id: number) => Number.isInteger(id) && id >= 0 && id < count;
      const ids = (view.get("hide") ?? "").split(",").filter(Boolean).map(Number).filter(valid);
      const only = new Set((view.get("only") ?? "").split(",").filter(Boolean).map(Number).filter(valid));
      setViews([
        new Set(view.has("only") ? Array.from({ length: count }, (_, i) => i).filter((i) => !only.has(i)) : ids),
      ]);
      setMode(view.get("view") === "wipe" ? "wipe" : view.get("view") === "split" ? "split" : "overlay");
      const pos = Number(view.get("pos") ?? 100);
      if (Number.isFinite(pos)) setWipe(Math.min(100, Math.max(0, pos)));
      setDim(!view.has("solid"));
      setLinked(!view.has("unlinked"));
      const part = Number(view.get("part"));
      const change = Number(view.get("change"));
      if (view.has("part") && valid(part)) setPick(part);
      if (view.has("change") && r.report.changes[change]) {
        setRow(change);
        setScrollKey((k) => k + 1);
        const cat = r.report.changes[change].category;
        setCats((cur) => (cur.includes(cat) ? cur : [...cur, cat]));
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

  // One introductory sweep. Any interaction hands control to the reviewer.
  useEffect(() => {
    if (!introduce || !result) return;
    let frame = 0,
      start = 0;
    const cancel = () => {
      cancelAnimationFrame(frame);
      setIntroduce(false);
    };
    const tick = (time: number) => {
      if (!document.querySelector(".viewport canvas")) {
        frame = requestAnimationFrame(tick);
        return;
      }
      if (!start) start = time;
      const t = Math.min(1, Math.max(0, (time - start - 550) / 1650));
      setWipe(Math.round(100 * t * t * (3 - 2 * t)));
      if (t < 1) frame = requestAnimationFrame(tick);
      else setIntroduce(false);
    };
    frame = requestAnimationFrame(tick);
    window.addEventListener("pointerdown", cancel);
    window.addEventListener("keydown", cancel);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [introduce, result]);

  const openSample = useCallback(
    async (name: string, view?: URLSearchParams) => {
      const s = sampleByName(name);
      const token = ++loadToken.current;
      setSampleName(s.name);
      if (!view?.has("view") && !view?.has("change") && !view?.has("source"))
        setUrl(home && s.name === DEFAULT_SAMPLE ? null : s.name);
      setResult(null);
      setMessage("Loading the sample…");
      try {
        const { scene, report } = await fetchSample(s.name);
        if (token !== loadToken.current) return;
        show(
          { report, scene, sample: s, title: s.title, notes: [], key: "datum:sample:" + s.name + ":" + revision(s) },
          view,
        );
      } catch (e) {
        if (token === loadToken.current) setMessage(`Could not load this sample: ${(e as Error).message}`);
      }
    },
    [show, home],
  );

  // first load: the sample in the URL, or the default; ?files=1 opens the file dialog
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has("files") && location.hash.length > 1) {
      incoming.current = new URLSearchParams(location.hash.slice(1));
      if (incoming.current.has("units")) {
        const [base, head, t] = incoming.current.get("units")!.split(",");
        const saved = { base, head, tolerance: Number(t) } as Settings;
        try {
          validate(saved);
          setSettings(saved);
        } catch {
          /* ignore invalid URL settings */
        }
      }
      if (incoming.current.has("pair")) setStatus("Choose the same two revisions to restore this view.");
    }
    if (!q.has("files")) {
      const source = githubLink(new URLSearchParams(location.hash.slice(1)).get("source") ?? "");
      if (source) q.set("source", source);
      openSample(q.get("sample") ?? "", q);
    } else {
      setSampleName(null);
      setMessage("Choose two files to compare.");
    }
    if (q.has("files")) setDialog(true);
    if (q.has("setup") && !q.has("files")) setup.current?.showModal();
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
    setMessage("Reading revisions…");
    setResult(null);
    const title = `${base.name} → ${head.name}`;
    try {
      if (Math.max(base.size, head.size) > 100 * 1024 * 1024) throw new Error("Choose files up to 100 MB each.");
      const selectedSettings = kind(base.name) === "model" ? settings : { ...settings, tolerance: defaults.tolerance };
      validate(selectedSettings);
      const ids = crypto.subtle ? await Promise.all([fingerprint(base), fingerprint(head)]) : null;
      const view = incoming.current;
      if (view?.has("pair") && (!ids || view.get("pair") !== ids.join("-"))) {
        throw new Error("This link requires the original file pair in the same order.");
      }
      const out = await compareFiles(
        base,
        head,
        (m) => {
          setStatus(m);
          setMessage(m);
        },
        selectedSettings,
      );
      if (token !== loadToken.current) return;
      setStatus("");
      show(
        {
          key: ids
            ? "datum:local:" +
              ids.join(":") +
              ":" +
              [selectedSettings.base, selectedSettings.head, selectedSettings.tolerance].join(",") +
              ":v2"
            : "datum:session:" + Date.now(),
          report: out.report,
          scene: out.scene,
          title,
          notes: [
            ...(out.report.notes ?? []),
            `Read both files in ${fmt(out.timing.readMs / 1000)} s and compared them in ${Math.round(out.timing.diffMs)} ms, in this browser.`,
          ],
        },
        view ?? undefined,
      );
      incoming.current = null;
    } catch (e) {
      if (token !== loadToken.current) return;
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
  const selected = useMemo(
    () =>
      maskFor(
        parts,
        targets.filter((i) => !hidden.has(i)),
      ),
    [parts, targets, hidden],
  );
  const hiddenMask = useMemo(() => maskFor(parts, index ? hidden : []), [parts, hidden, index]);
  const off = targets.length > 0 && targets.every((i) => hidden.has(i));
  const fit = () => setFitKey((k) => k + 1);
  const changeVisibility = (action: VisibilityAction, ids: number[]) => {
    const next = updateHidden(parts, hidden, action, ids);
    if (next.size === hidden.size && [...next].every((i) => hidden.has(i))) return;
    setViews([...views.slice(-30), next]);
    if (action !== "hide") fit();
  };

  // the most important change touching a part, or null when the part is unchanged
  const changeAt = useCallback(
    (side: Side, index: number): number | null => {
      if (!result) return null;
      if (row !== null && result.report.changes[row].occ[side].includes(index)) return row;
      let best: number | null = null;
      result.report.changes.forEach((c, i) => {
        if (!c.occ[side].includes(index)) return;
        if (best === null || PRIORITY.indexOf(c.category) < PRIORITY.indexOf(result.report.changes[best].category))
          best = i;
      });
      return best;
    },
    [result, row],
  );

  const selectRow = (i: number) => {
    if (row === i && pick === null) {
      setRow(null);
      return;
    }
    setRow(i);
    const c = result?.report.changes[i];
    if (c && c.occ.head.length + c.occ.base.length > 0) setDim(true);
    if (c && mode === "wipe") {
      if (c.occ.base.length && !c.occ.head.length) setWipe(0);
      else if (c.occ.head.length && !c.occ.base.length) setWipe(100);
    }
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
      setFrameKey((k) => k + 1);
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
      if (i !== null)
        return `${LABEL[result.report.changes[i].category]}: ${rows[i]?.part ?? result.report.changes[i].name}`;
      const o = result.scene[side][index];
      const path = o?.name || o?.path || "";
      return `${side === "base" ? "old" : "new"}: ${path.split(" / ").pop()} (unchanged)`;
    },
    [result, rows, changeAt],
  );

  const caption = useMemo(() => {
    if (!result) return "";
    if (row !== null) {
      const c = result.report.changes[row];
      const n = c.occ.base.length + c.occ.head.length;
      return `${LABEL[c.category]}: ${displayName(rows[row]?.part ?? c.name)}${n ? "" : " (not shown in 3D)"}`;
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
    if (!result) return;
    const params = new URLSearchParams({ view: mode, tab });
    if (sampleName) {
      params.set("sample", sampleName);
      params.set("rev", revision(sampleByName(sampleName)));
    } else if (result.key.startsWith("datum:local:")) {
      params.set("pair", result.key.split(":").slice(2, 4).join("-"));
      params.set("units", result.key.split(":")[4]);
    } else return;
    if (mode === "wipe") params.set("pos", String(wipe));
    if (githubLink(issue) && !sampleName) params.set("source", issue);
    for (const id of mode === "split" ? ["base", "head"] : [mode]) {
      const a = cameras.current[id];
      if (a) params.set(id + "Cam", a.map((n) => +n.toFixed(5)).join(","));
    }
    if (hidden.size > parts.length / 2)
      params.set(
        "only",
        parts
          .filter((p) => !hidden.has(p.id))
          .map((p) => p.id)
          .join(","),
      );
    else if (hidden.size) params.set("hide", [...hidden].join(","));
    if (row !== null) params.set("change", String(row));
    if (pick !== null) params.set("part", String(pick));
    if (!linked) params.set("unlinked", "1");
    if (!dim) params.set("solid", "1");
    // Fragments stay on the recipient's device. Never include file contents, paths or decisions.
    const sourceFragment = sampleName && githubLink(issue) ? "#" + new URLSearchParams({ source: issue }) : "";
    const url = `${location.origin}${BASE_PATH}/compare/?${sampleName ? "" : "files=1#"}${params}${sourceFragment}`;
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
      content = JSON.stringify({ title, notes, report, review: decisions, source: githubLink(issue) }, null, 2);
      filename = "datum-comparison.json";
      mime = "application/json";
    } else {
      const counts = Object.entries(report.counts)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `- ${n} ${k.replaceAll("_", " ")}`)
        .join("\n");
      const changes = report.changes
        .map((c, i) => {
          const evidence =
            c.category === "property_changed"
              ? " · " + c.field + " · " + (c.before ?? "—") + " → " + (c.after ?? "—")
              : typeof c.evidence?.max_sample_mm === "number"
                ? " · " + fmt(c.evidence.max_sample_mm, 3) + " mm peak sampled difference"
                : "";
          const who = c.name || c.head || c.base || "—";
          return `- **${c.category.replaceAll("_", " ")}** · ${who}${evidence}${decisions[i] ? " · " + decisions[i] : ""}`;
        })
        .join("\n");
      content = `# ${title || "CAD comparison"}

${notes?.length ? notes.map((n) => `> ${n}`).join("\n") + "\n\n" : ""}**Mode:** ${report.mode}  
**Generated:** ${stamp}

## Counts
${counts || "_No changes_"}

${githubLink(issue)}

## Changes
${changes || "_None_"}

---
Reviewed in Datum.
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
  const active = row === null ? undefined : rows[row]?.cat;
  const ref =
    sample && sample.source !== "demo"
      ? "https://github.com/" + sample.repo + "/compare/" + sample.base.commit + "..." + sample.head.commit
      : "";
  const source = githubLink(issue) || ref;
  const tabs: { id: Tab; label: string }[] = [
    { id: "changes", label: "Changes" },
    { id: "parts", label: "Parts" },
    ...(result?.report.bom.length ? [{ id: "bom" as const, label: "BOM" }] : []),
    { id: "about", label: "Report" },
  ];
  const isHome = home && !!sample;
  const changeMode = (next: ViewMode) => {
    const saved = cameras.current[mode === "split" ? "base" : mode];
    cameras.current = saved ? (next === "split" ? { base: saved, head: saved } : { [next]: saved }) : {};
    if (mode === "split" || next === "split") cameras.current = {};
    setMode(next);
  };
  const tabKeys = (e: React.KeyboardEvent, k: number) => {
    const next =
      e.key === "ArrowRight" ? (k + 1) % tabs.length : e.key === "ArrowLeft" ? (k + tabs.length - 1) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    setTab(tabs[next].id);
    document.getElementById(`tab-${tabs[next].id}`)?.focus();
  };

  return (
    <div className={"studio" + (isHome ? " landing" : "") + (large ? " expanded" : "")}>
      <a href="#result" className="sr-only focus:not-sr-only">
        Skip to review
      </a>
      <header className="mast">
        <Brand />
        <button onClick={() => setup.current?.showModal()}>GitHub setup</button>
        <button className="btn btn-primary" onClick={() => setDialog(true)}>
          Compare files <span aria-hidden>↗</span>
        </button>
      </header>
      {isHome && (
        <div className="intro">
          <h1>See what changed in your CAD.</h1>
          <p>Compare CAD, meshes and robot models here or in a GitHub pull request.</p>
        </div>
      )}
      <main className="workspace">
        <section className="stage" aria-label="3D view">
          <nav className="models" aria-label="Samples">
            {SAMPLES.map((s) => (
              <button
                key={s.name}
                aria-pressed={sampleName === s.name}
                onClick={() => sampleName !== s.name && openSample(s.name)}
              >
                {s.label}
              </button>
            ))}
          </nav>
          <div className="viewport">
            {result && (
              <Viewer3D
                scene={result.scene}
                mode={mode}
                linked={linked}
                dim={dim}
                cutaway={sampleName === "voron-tap-r6-r8" && row !== null && rows[row].part.includes("belt cover")}
                active={active}
                framing={
                  sampleName === "jubilee-groovemount"
                    ? 0.66
                    : sampleName === "stealthburner-cw2"
                      ? 0.79
                      : sampleName === "voron-tap-r6-r8"
                        ? 0.75
                        : 1
                }
                angle={angles[sampleName ?? ""] ?? [1, -1.4, 0.9]}
                wipe={wipe}
                cameras={cameras.current}
                selectionMargin={1.45}
                selected={selected}
                hidden={hiddenMask}
                frameKey={frameKey}
                fitKey={fitKey}
                onPick={onPick}
                onHover={onHover}
              />
            )}
            {message && (
              <p className="absolute inset-0 grid place-items-center text-muted" role="status">
                {message}
              </p>
            )}
            {parts.length > 0 && hidden.size === parts.length && (
              <p className="absolute inset-0 grid place-items-center pointer-events-none">All parts hidden</p>
            )}
            <Caption
              text={off ? "Hidden · " + caption : caption}
              describe={describe}
              sink={hoverSink}
              resetKey={result}
            />
          </div>
          <div className="tools">
            <div className="revisions">
              <select
                aria-label="Comparison mode"
                value={mode}
                onChange={(e) => changeMode(e.target.value as ViewMode)}
              >
                <option value="wipe">Swipe</option>
                <option value="overlay">Overlay</option>
                <option value="split">Side by side</option>
              </select>
              {mode === "wipe" && (
                <>
                  <button onClick={() => setWipe(0)} aria-pressed={wipe === 0}>
                    Before
                  </button>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={wipe}
                    onChange={(e) => setWipe(+e.target.value)}
                    aria-label="Before and after"
                    aria-valuetext={wipe + "% after"}
                  />
                  <button onClick={() => setWipe(100)} aria-pressed={wipe === 100}>
                    After
                  </button>
                </>
              )}
              {mode === "split" && (
                <button onClick={() => setLinked(!linked)} aria-pressed={linked}>
                  {linked ? "Linked" : "Unlinked"}
                </button>
              )}
            </div>
            <div className="actions">
              <button onClick={fit}>Fit</button>
              <button aria-pressed={dim} onClick={() => setDim(!dim)}>
                X-ray
              </button>
              <button disabled={!targets.length} onClick={() => changeVisibility(off ? "show" : "hide", targets)}>
                {off ? "Show" : "Hide"}
              </button>
              {hidden.size > 0 && views.length > 1 && (
                <button
                  onClick={() => {
                    setViews(views.slice(0, -1));
                    fit();
                  }}
                >
                  Undo
                </button>
              )}
              {hidden.size > 0 ? (
                <button onClick={() => changeVisibility("show", [...hidden])}>Show all</button>
              ) : (
                <button disabled={!targets.length} onClick={() => changeVisibility("isolate", targets)}>
                  Isolate
                </button>
              )}
            </div>
          </div>
        </section>
        <section id="result" tabIndex={-1} aria-label="Result">
          <button className="drawer" aria-expanded={large} onClick={() => setLarge(!large)}>
            {large ? "Show model ↓" : "Expand review ↑"}
          </button>
          <div className="report-title">
            <div>
              <h2>{sample?.title ?? "Local files"}</h2>
              <p>
                {sample
                  ? short(sample.base.commit) + " → " + short(sample.head.commit)
                  : result?.notes.some((n) => n.startsWith("Schematic"))
                    ? "Schematic · external meshes excluded"
                    : result?.notes.some((n) => n.startsWith("Combined"))
                      ? "Combined surfaces · no part counts"
                      : "Approximate · on this device"}
              </p>
            </div>
            {result && (sample || revisionKey) && (
              <button
                title={
                  sample
                    ? "Share this view"
                    : "Recipients need the same two files. Only view settings, file hashes and the linked issue are shared."
                }
                onClick={copyLink}
                aria-live="polite"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden
                >
                  <path d="m9 15 6-6M10 7l3-3a5 5 0 0 1 7 7l-3 3M14 17l-3 3a5 5 0 0 1-7-7l3-3" />
                </svg>
                {copied === "ok"
                  ? sample
                    ? "Copied"
                    : "Copied · files required"
                  : copied === "fail"
                    ? "Copy failed"
                    : "Copy link"}
              </button>
            )}
          </div>
          {notice && <p role="status">{notice}</p>}
          {previous.length > 0 && (
            <button className="link text-xs" onClick={() => setTab("about")}>
              {previous.length} flagged on the prior revision
            </button>
          )}
          <div className="review-tabs" role="tablist" aria-label="Result">
            {tabs.map((t, k) => (
              <button
                key={t.id}
                id={"tab-" + t.id}
                role="tab"
                aria-selected={tab === t.id}
                aria-controls={"panel-" + t.id}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => tabKeys(e, k)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div id={"panel-" + tab} role="tabpanel" aria-labelledby={"tab-" + tab} className="tab-panel">
            {!result ? null : tab === "changes" ? (
              <ChangeList
                rows={rows}
                scene={result.scene}
                report={result.report}
                selected={row}
                focus={sample?.focus}
                onSelect={selectRow}
                scrollKey={scrollKey}
                decisions={decisions}
                decide={decide}
                cats={cats}
                setCats={setCats}
                query={query}
                setQuery={setQuery}
              />
            ) : tab === "parts" ? (
              <PartsPanel
                parts={parts}
                hidden={hidden}
                selected={targets}
                onVisibility={changeVisibility}
                filter={partFilter}
                setFilter={setPartFilter}
                query={partQuery}
                setQuery={setPartQuery}
                onSelect={(id) => {
                  setRow(null);
                  setPick(id === pick ? null : id);
                  if (id !== pick) setFrameKey((k) => k + 1);
                }}
              />
            ) : tab === "bom" ? (
              <BomPanel report={result.report} />
            ) : (
              <div className="report-body">
                <div className="exports">
                  <button onClick={() => exportSummary("md")}>Save Markdown ↓</button>
                  <button onClick={() => exportSummary("json")}>Save JSON ↓</button>
                </div>
                {!sample && (
                  <p className="mb-4 text-sm text-muted">
                    A view link includes file fingerprints and viewing settings. Teammates need both original files.
                    Share decisions with an export.
                  </p>
                )}
                <label className="source">
                  Link a GitHub issue or pull request
                  <input
                    type="url"
                    placeholder="https://github.com/…"
                    value={issue}
                    onChange={(e) => setIssue(e.target.value.trim())}
                  />
                  {issue && !githubLink(issue) && <span>Use a github.com issue or pull request URL.</span>}
                </label>
                {previous.length > 0 && (
                  <p className="px-4 wrap-anywhere">
                    Flagged on the previous revision · {previous.join(", ")}. Verify each change before accepting.
                  </p>
                )}
                <AboutPanel
                  report={result.report}
                  sample={result.sample}
                  title={result.title}
                  notes={result.notes}
                  openBrowserLimits={limitsOpen}
                />
              </div>
            )}
          </div>
          {source && (
            <a className="source-link" target="_blank" rel="noopener noreferrer" href={source}>
              {githubLink(issue)
                ? issue.includes("/pull/")
                  ? "Open pull request"
                  : "Open issue"
                : "View source revisions"}{" "}
              ↗
            </a>
          )}
        </section>
      </main>

      <dialog ref={setup} className="setup" aria-label="GitHub setup">
        <button className="close" onClick={() => setup.current?.close()}>
          Close ×
        </button>
        <Integration />
      </dialog>
      <FilesDialog
        open={dialog}
        onClose={() => {
          incoming.current = null;
          setStatus("");
          setDialog(false);
          if (!result && !busy) openSample(DEFAULT_SAMPLE);
        }}
        files={files}
        setFile={setFile}
        settings={settings}
        setSettings={setSettings}
        onCompare={runCompare}
        busy={busy}
        status={status}
        onShowLimits={() => {
          setDialog(false);
          if (!result && !busy) {
            setDialog(true);
            setStatus(
              "Mesh checks can miss small edits, mirrored parts and ambiguous matches. GitHub uses exact geometry for STEP pairs.",
            );
            return;
          }
          setLimitsOpen(true);
          setTab("about");
          setLarge(true);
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
    <p className="model-caption">
      <span className="text-fg" aria-live="polite">
        {showHint ? hint : text}
      </span>
    </p>
  );
}
