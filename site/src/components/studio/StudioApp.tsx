"use client";

import dynamic from "next/dynamic";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SampleMenu } from "./SampleMenu";
import { STUDIO_SAMPLES } from "./studioSamples";
import { IconExternal, PrScope } from "@/components/PrScope";
import { FilesTrigger, IconCheck, IconChevronDown, StudioBrand, ThemeButton } from "../TopBar";
import { StudioHoverTip, type HoverTipHandle } from "./StudioHoverTip";
import { compareFiles, comparisonDevice, loadSample, prepareReader, readPair } from "@/data";
import { assertCadBatchInputMemory } from "@/formats/budget";
import { browserFormats } from "@/formats/registry";
import { defaults, ext, extensions, SCALE_BRACKETS, units, unitNames, type Unit } from "@/formats/settings";
import { remark } from "@/formats/remarks";
import { fmt } from "@/lib/format";
import { coverageText } from "@/lib/coverage";
import { withoutChanges } from "@/lib/remarks";
import { fetchPreview, findPreview, parsePreview, previewNote, previewParams, type Preview } from "@/lib/githubPreview";
import { facts, githubLink, isUncertain, partName, revision, type Decision, type Decisions } from "@/lib/review";
import { downloadReview, pairSettingsNotes, previewReviewNotes, reportNotes, reviewExport, type ReviewExportFormat } from "@/lib/reviewExport";
import { decisionDigest, decisionScope, hasEarlierDecisions, hasQuarantinedDecisions, hasEarlierFlags, readFlags, readReviewDecisions, writeFlags, writeReviewDecisions, type DecisionScope } from "@/lib/reviewDecisionStore";
import { changeRows, type ChangeRow } from "@/lib/rows";
import { reviewProgress } from "./reviewProgress";
import { guidedEvidence, guidedWipeSides, type GuidedRequest } from "./guidedReview";
import { buildOccurrenceKeys, type OccurrenceKeys } from "./occurrenceIdentity";
import { assertBatchMemory, batchResidentBytes } from "./batchMemory";
import { batchMeshScope, CompletedBatchMeshes } from "./batchMeshes";
import { canLackUnit, isModel, localComparison, localDefaults, needsCadPrecision, refitLocalBatch, replaceLocalFile, type InstalledLocalBatch, type LocalOptions, type LocalSlot } from "./localComparison";
import { changeSpots, type Spot } from "@/lib/regions";
import { sampleByName, short } from "@/lib/samples";
import { indexParts } from "@/lib/visibility";
import { linkedFiles, linkView, pairUnits, safeLinkedView, type LinkedFiles, type LinkView } from "./studioLink";
import { setupInAddress } from "../Integration";
import { LABEL, PRIORITY, type Category, type Occurrence, type Report, type Scene } from "@/types";
import {
  cleanAssemblyPath,
  cleanDisplayName,
  computeOccurrenceDims,
  mostSpecificChangeIndex,
  partAt,
  statusLabelFor,
  STUDIO_PALETTES,
  studioColorFor,
  type DragMode,
  type HoverInfo,
  type OverlayFocus,
  type SelectedTarget,
  sameTarget,
  targetAt,
  type SingleMode,
  type StudioLayout,
  type StudioTheme,
  type VariantRevision,
} from "./StudioViewport";
import { readStudioPrefs, subscribeStudioTheme, writeStudioPrefs } from "./studioPrefs";
import { fadeTheme } from "@/lib/themeFade";
import { clearRecentReviews, keepOmitted, localReview, pullRequestReview, readRecentReviews, saveRecentReview, withOmitted, type RecentReview } from "@/lib/recentReviews";
import { addsToSelection, studioActions, studioHint } from "./studioActions";
import { LoadingBar } from "./LoadingBar";
import { leaves } from "./leaves";
import { PanelResizer, type PanelEdge } from "./PanelResizer";
import { VernierScrubber } from "./VernierScrubber";
import { BrowserLimits } from "@/components/Limits";
import { glideHeight } from "../glideHeight";
import { seen, type Page } from "@/lib/analytics";
import { used } from "@/lib/usage";
import "./studio.css";

const StudioViewport = dynamic(
  () => import("./StudioViewport").then((mod) => mod.StudioViewport),
  {
    ssr: false,
    loading: () => (
      <div className="studio-stage-loading">
        <LoadingBar>Initializing viewport…</LoadingBar>
      </div>
    ),
  },
);

const AboutPanel = dynamic(() => import("../app/AboutPanel").then(mod => mod.AboutPanel));
const BomPanel = dynamic(() => import("../app/BomPanel").then(mod => mod.BomPanel));
const DrawingStage = dynamic(() => import("./DrawingStage").then(mod => mod.DrawingStage), { ssr: false });

type PanelTab = "changes" | "parts" | "bom" | "about";

const NO_DECISIONS: Decisions = {};
const unlessStated = (file: File | null) => file && ext(file.name) === "dxf" && " (if unspecified)";
const LOCAL_FORMATS = browserFormats.flatMap((f) => f.extensions);

const SHORTCUT_GROUPS = [
  {
    title: "View",
    items: [studioActions.standard, studioActions.wipe, studioActions.overlay, studioActions.layout,
      studioActions.fade, studioActions.hideRemoved, studioActions.pan, studioActions.sync, studioActions.reset],
  },
  {
    title: "Compare",
    items: [
      { key: "← / →", label: "Move wipe 1%" },
      { key: "Shift + ← / →", label: "Move wipe 5%" },
      { key: "Space", label: "Switch revisions" },
    ],
  },
  { title: "Selection", items: [{ key: "Shift + click", label: "Select several" }, studioActions.isolate, studioActions.hide, studioActions.clear] },
  { title: "Interface", items: [studioActions.theme, studioActions.shortcuts] },
];

function decisionStorage() {
  try { return window.localStorage; } catch { return null; }
}

function roundWipe(v: number): number {
  return Math.round(Math.max(0, Math.min(100, v)) * 10) / 10;
}

function formatWipe(v: number): string {
  const r = roundWipe(v);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

interface RefLink {
  label: string;
  href: string;
  title: string;
}

const issueRefLink = (href: string): RefLink => ({
  label: href.includes("/pull/") ? "Open pull request" : "Open issue", href, title: href,
});

function sampleRefLink(sampleId: string): RefLink | null {
  if (sampleId === "voron-tap-r6-r8") {
    return {
      label: "PR #62",
      href: "https://github.com/VoronDesign/Voron-Tap/pull/62",
      title: "VoronDesign/Voron-Tap pull request #62",
    };
  }
  if (sampleId === "stealthburner-cw2") {
    return {
      label: "Issue #24",
      href: "https://github.com/VoronDesign/Voron-Stealthburner/issues/24",
      title: "VoronDesign/Voron-Stealthburner issue #24",
    };
  }
  if (sampleId === "jubilee-groovemount") {
    const info = sampleByName("jubilee-groovemount");
    if (info?.repo && info.base.commit.length >= 7 && info.head.commit.length >= 7) {
      return {
        label: `${short(info.base.commit)} → ${short(info.head.commit)}`,
        href: `https://github.com/${info.repo}/compare/${info.base.commit}...${info.head.commit}`,
        title: `${info.repo} commit comparison`,
      };
    }
  }
  return null;
}

function changeHideKeys(v: VariantRevision, changeIndex: number, identities: OccurrenceKeys): string[] {
  const ch = v.report.changes[changeIndex];
  if (!ch) return [];
  const keys: string[] = [];
  ch.occ.head.forEach((hi) => {
    const o = v.scene.head[hi];
    if (o) keys.push(identities.key(v.id, "head", hi));
  });
  ch.occ.base.forEach((bi) => {
    const o = v.scene.base[bi];
    if (o) keys.push(identities.key(v.id, "base", bi));
  });
  return [...new Set(keys)];
}

function copyTextFallback(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ derive gantry-3way cleanly in memory

function buildGantry3WayVariants(loaded: { scene: Scene; report: Report }): VariantRevision[] {
  const { scene, report } = loaded;
  const v1: VariantRevision = {
    id: "v1",
    label: "v1",
    subtitle: "Full revision",
    scene,
    report,
  };

  const posChange = report.changes.find((c) => c.category === "position_modified");
  if (!posChange || !posChange.occ.base.length || !posChange.occ.head.length) {
    return [v1];
  }

  const refBase = scene.base[posChange.occ.base[0]];
  const refHead = scene.head[posChange.occ.head[0]];
  const dx = refHead && refBase ? refHead.m[3] - refBase.m[3] : 0;
  const dy = refHead && refBase ? refHead.m[7] - refBase.m[7] : 0;
  const dz = refHead && refBase ? refHead.m[11] - refBase.m[11] : 0;
  const movedSet = new Set(posChange.occ.base);

  const v2Base: Occurrence[] = scene.base.map((o, idx) => ({
    ...o,
    m: [...o.m],
    s: movedSet.has(idx) ? "position_modified" : undefined,
  }));

  const v2Head: Occurrence[] = scene.base.map((o, idx) => {
    const m = [...o.m];
    if (movedSet.has(idx)) {
      m[3] += dx;
      m[7] += dy;
      m[11] += dz;
    }
    return {
      ...o,
      m,
      s: movedSet.has(idx) ? "position_modified" : undefined,
    };
  });

  const v2Scene: Scene = {
    pairs: scene.base.map((_, i) => [i, i]),
    registration: scene.registration,
    meshes: scene.meshes,
    base: v2Base,
    head: v2Head,
  };

  const v2Report: Report = {
    mode: report.mode,
    registration: report.registration,
    reframed_placements: 0,
    symmetric_spins: 0,
    counts: { position_modified: 1 },
    changes: [
      {
        ...posChange,
        occ: { base: [...posChange.occ.base], head: [...posChange.occ.base] },
      },
    ],
    bom: report.bom.map((b) => ({ ...b, head_qty: b.base_qty, delta: 0 })),
    geometry_bom: [],
    impacted_assemblies: [],
    notes: ["In-memory variant derived from Gantry R1/R2 applying only the carriage shift."],
  };

  const v2: VariantRevision = {
    id: "v2",
    label: "v2",
    subtitle: "Carriage shift",
    scene: v2Scene,
    report: v2Report,
    isDerivedPreview: true,
  };

  return [v1, v2];
}

// ------------------------------------------------------------------ inline icons (strokeWidth 1.6)

function IconPlus() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

function IconKeyboard() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.8" y="3.5" width="12.4" height="9" rx="1.8" />
      <path d="M4.5 6.5h.01M7 6.5h.01M9.5 6.5h.01M12 6.5h.01M4.5 9.2h7" />
    </svg>
  );
}

function IconPanelRight() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.8" />
      <path d="M10 2.5v11" />
    </svg>
  );
}

function IconX() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function IconFlag() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 13.5V2.8M3.5 3.3h8l-1.5 2.8 1.5 2.8h-8" />
    </svg>
  );
}

function IconIsolate() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.2 13 5v6l-5 2.8L3 11V5l5-2.8Z" />
      <path d="M8 13.8V8M13 5 8 8 3 5" />
    </svg>
  );
}

function IconEye() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.6 8c1.1-2.4 3.5-4.2 6.4-4.2s5.3 1.8 6.4 4.2c-1.1 2.4-3.5 4.2-6.4 4.2S2.7 10.4 1.6 8Z" />
      <circle cx="8" cy="8" r="1.9" />
    </svg>
  );
}

function IconEyeOff() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.2 2.2l11.6 11.6M6.8 6.8a1.7 1.7 0 0 0 2.4 2.4" />
      <path d="M4 5.2C2.8 6.1 2 7.2 1.6 8c1.1 2.4 3.5 4.2 6.4 4.2 1 0 2-.2 2.8-.6M12 10.6c1.1-.8 1.9-1.7 2.4-2.6C13.3 5.6 10.9 3.8 8 3.8c-.6 0-1.2.1-1.7.2" />
    </svg>
  );
}

function IconShare() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.5 3.5 13 6l-2.5 2.5" />
      <path d="M13 6H7.2A3.2 3.2 0 0 0 4 9.2V12.5" />
    </svg>
  );
}

function IconPencil() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.5 2.5a1.6 1.6 0 0 1 2.2 2.2L5.2 13.2 2 14l.8-3.2 8.7-8.3Z" />
    </svg>
  );
}

function IconFit() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2" />
    </svg>
  );
}

// ------------------------------------------------------------------ formatting helpers

const fmtNum = (n: number) =>
  n && Math.abs(n) < 0.01 ? n.toPrecision(2) : String(+n.toFixed(n < 10 ? 2 : 1));

function fmtDelta(row: ChangeRow, report: Report): string {
  if (row.cat === "geometry_modified") {
    if (row.peak !== undefined) return `${fmtNum(row.peak)} mm`;
    if (row.mirrored) return "Mirrored";
    if (row.volBefore !== undefined && row.volAfter !== undefined) {
      const dv = row.volAfter - row.volBefore;
      if (Math.abs(dv) >= 0.05) {
        return `${dv > 0 ? "+" : "−"}${fmt(Math.abs(dv), Math.abs(dv) >= 100 ? 0 : 1)} mm³`;
      }
    }
    return "";
  }
  if (row.cat === "position_modified") {
    if (row.movedMm && row.movedMm >= 0.05) return `${fmtNum(row.movedMm)} mm`;
    if (row.movedDeg && row.movedDeg >= 0.1) return `${fmtNum(row.movedDeg)}°`;
    return "";
  }
  if (row.cat === "quantity_changed") {
    const ch = report.changes[row.i];
    if (ch?.before !== undefined && ch?.after !== undefined) return `${ch.before} → ${ch.after}`;
  }
  if (row.cat === "metadata_changed" && row.numbers) {
    return `${row.numbers.count}`;
  }
  return "";
}

function categoryShortLabel(cat: Category): string {
  const label = LABEL[cat];
  return label[0].toUpperCase() + label.slice(1);
}

function cliCommandFor(
  source:
    | { kind: "sample"; name: string }
    | { kind: "local"; baseName: string; variantName: string }
    | { kind: "pr"; preview: Preview },
): string {
  if (source.kind === "local") {
    return `compair diff -time-limit 90s -format json "${source.baseName}" "${source.variantName}"`;
  }
  if (source.kind === "pr") {
    const pair = source.preview.files[source.preview.index];
    if (pair.old === pair.next) {
      return `compair git -time-limit 90s -format json ${short(source.preview.base)} ${short(source.preview.head)} "${pair.old}"`;
    }
    return `compair diff -time-limit 90s -format json "${pair.old}" "${pair.next}"`;
  }
  const sampleKey = source.name === "gantry-3way" ? "gantry-review" : source.name;
  const info = sampleByName(sampleKey);
  const oldPath = info?.base.path || "old.step";
  const newPath = info?.head.path || "new.step";
  if (oldPath === newPath) {
    return `compair git -time-limit 90s -format json ${short(info.base.commit)} ${short(info.head.commit)} ${oldPath}`;
  }
  return `compair diff -time-limit 90s -format json ${oldPath} ${newPath}`;
}

function precisionMm(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return "—";
  if (v === 0) return "0 mm";
  if (v < 0.001) return `${v.toExponential(1)} mm`;
  return `${+v.toFixed(4)} mm`;
}

// ------------------------------------------------------------------ component

type SourceMeta =
  | { kind: "empty" }
  | { kind: "sample"; id: string; label: string; issue?: string }
  | ({ kind: "local"; baseName: string; digests: string[] | null } & InstalledLocalBatch)
  | { kind: "pr"; preview: Preview };

interface ChangeGroup {
  key: string;
  cat: Category;
  displayName: string;
  metric: string;
  items: ChangeRow[];
}

function instanceMetric(row: ChangeRow, report: Report) {
  if (row.cat !== "position_modified") return fmtDelta(row, report);
  return [
    row.movedMm !== undefined && row.movedMm >= 0.05 ? `${fmtNum(row.movedMm)} mm` : "",
    row.movedDeg !== undefined && row.movedDeg >= 0.1 ? `${fmtNum(row.movedDeg)}°` : "",
  ].filter(Boolean).join(" · ");
}

function selectedDimensions(variant: VariantRevision, index: number) {
  const change = variant.report.changes[index];
  for (const side of ["head", "base"] as const) {
    const indices = change.occ[side];
    if (indices.length === 0) continue;
    if (indices.length !== 1) return null;
    const occ = variant.scene[side][indices[0]];
    if (!occ || occ.g < 0) return null;
    const dims = computeOccurrenceDims(variant.scene, occ);
    return dims.some((n) => n > 0) ? { label: side === "head" ? "New bounds (XYZ)" : "Old bounds (XYZ)", dims } : null;
  }
  return null;
}

export function StudioApp() {
  const [theme, setTheme] = useState<StudioTheme>("light");
  const [layout, setLayout] = useState<StudioLayout>("single");
  const [singleMode, setSingleMode] = useState<SingleMode>("standard");
  const [overlayFocus, setOverlayFocus] = useState<OverlayFocus>("new");
  const [fadeUnchanged, setFadeUnchanged] = useState(false);
  const [wipe, setWipe] = useState(50);
  const [displayWipe, setDisplayWipe] = useState(50);
  const displayWipeRef = useRef(50);
  const [scrubbing, setScrubbing] = useState(false);
  const [synced, setSynced] = useState(true);
  const [dragMode, setDragMode] = useState<DragMode>("orbit");

  const [sampleId, setSampleId] = useState<string>("jubilee-groovemount");
  const [source, setSource] = useState<SourceMeta>({ kind: "empty" });
  const [variants, setVariants] = useState<VariantRevision[]>([]);
  const [activeVariantId, setActiveVariantId] = useState<string>("v1");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [panelOpen, setPanelOpen] = useState(true);
  const [panelWidth, setPanelWidth] = useState<number>();
  const [drawerViewport, setDrawerViewport] = useState(false);
  const panelEdge = useRef<PanelEdge>(null);
  const hidePanel = useCallback(() => panelEdge.current?.hide(), []);
  const panelRef = useRef<HTMLElement>(null);
  const panelTriggerRef = useRef<HTMLButtonElement>(null);
  const filesTriggerRef = useRef<HTMLButtonElement>(null);
  const filesModalRef = useRef<HTMLDivElement>(null);
  const [panelTab, setPanelTab] = useState<PanelTab>("changes");
  const [partSearch, setPartSearch] = useState("");
  const [filterCat, setFilterCat] = useState<Category | "all">("all");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [detailsOpen, setDetailsOpen] = useState(false);

  const [selection, setSelection] = useState<SelectedTarget[]>([]);
  const selected = selection.at(-1) ?? null; // the panel shows the last one
  const setSelected = useCallback((target: SelectedTarget | null) => setSelection(target ? [target] : []), []);
  const hoverTipRef = useRef<HoverTipHandle>(null);
  const setHoverInfo = useCallback((info: HoverInfo | null) => hoverTipRef.current?.show(info), []);
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(() => new Set());
  const [hideRemoved, setHideRemoved] = useState(false);
  const [decisions, setDecisions] = useState<Record<string, Decisions>>({});
  const [earlierDecisions, setEarlierDecisions] = useState(false);
  const [quarantinedDecisions, setQuarantinedDecisions] = useState(false);
  const [earlierLink, setEarlierLink] = useState(false);
  const decisionsRef = useRef<Record<string, Decisions>>({});
  const decisionBindings = useRef(new Map<string, { variant: VariantRevision; scope: DecisionScope | null }>());
  const pendingRefitFocus = useRef<{ variant: VariantRevision; trigger: HTMLButtonElement } | null>(null);
  const [isolated, setIsolated] = useState(false);
  const [fitKey, setFitKey] = useState(0);
  const [focusKey, setFocusKey] = useState(0);
  const [focusSpot, setFocusSpot] = useState<{ key: number; spot: Spot } | null>(null);
  const [guidedScope, setGuidedScope] = useState<VariantRevision | null>(null);
  const [guidedRequest, setGuidedRequest] = useState<GuidedRequest | null>(null);
  const [viewportReady, setViewportReady] = useState(false);

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [catMenuOpen, setCatMenuOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesTab, setFilesTab] = useState<"local" | "pr" | "recent">("local");
  const [recent, setRecent] = useState<RecentReview[]>([]);
  const recentRef = useRef<RecentReview[]>([]);
  const [recentLocal, setRecentLocal] = useState<RecentReview | null>(null);

  const [versionNames, setVersionNames] = useState<Record<string, string>>({});
  const [editingRevId, setEditingRevId] = useState<string | null>(null);
  const [revDraftName, setRevDraftName] = useState("");

  const [localBase, setLocalBase] = useState<File | null>(null);
  const [localBaseNameDraft, setLocalBaseNameDraft] = useState<{ value: string | null }>({ value: null });
  const [baseUnitDraft, setBaseUnitDraft] = useState<{ value: Unit }>({ value: defaults.base });
  const localBaseUnit = baseUnitDraft.value;
  const [localOptions, setLocalOptions] = useState<LocalOptions>(localDefaults);
  const [localNewSlots, setLocalNewSlots] = useState<LocalSlot[]>([{ id: 1, file: null, customName: null, unit: defaults.head }]);
  const nextSlotIdRef = useRef(2);
  const [prUrlInput, setPrUrlInput] = useState("");
  const [prError, setPrError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const compareAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const active = compareAbortRef.current;
    compareAbortRef.current = null;
    active?.abort();
  }, []);
  const dragDepthRef = useRef(0);
  const shortcutsRef = useRef<HTMLDivElement | null>(null);
  const shareMenuRef = useRef<HTMLDivElement | null>(null);
  const catMenuRef = useRef<HTMLDivElement | null>(null);
  const shareCopyTimerRef = useRef<number | null>(null);
  const prevHtmlRef = useRef<{ bg: string; colorScheme: string; studioTheme: string | undefined } | null>(null);
  const prefsHydratedRef = useRef(false);
  const [prefsReady, setPrefsReady] = useState(false);
  const localFileAccept = prefsReady && matchMedia("(pointer: fine)").matches
    ? extensions.map((x) => "." + x).join(",") : undefined;
  const pendingRestoreRef = useRef<LinkView | null>(null);
  const [startCamera, setStartCamera] = useState<number[] | null>(null);
  const cameraRef = useRef<(() => number[] | null) | null>(null);
  const [sharedCamera, setSharedCamera] = useState<number[] | null>(null);
  // The files that a link was made with, until the same ones are compared.
  const [linked, setLinked] = useState<(LinkedFiles & { view: LinkView }) | null>(null);
  const [issue, setIssue] = useState("");
  const linkedIssue = githubLink(issue);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  const rememberReview = useCallback((review: RecentReview) => {
    const entries = saveRecentReview(review, recentRef.current);
    recentRef.current = entries;
    setRecent(entries);
  }, []);

  // Install source, comparison and restored decisions together, only for the
  // request that is still current. No persistence writes during restoration.
  const installReview = useCallback((request: AbortController, nextSource: SourceMeta, revisions: VariantRevision[], scopes: (DecisionScope | null)[], retainExactDecisions = false, earlierKeys: readonly string[] = []) => {
    if (request.signal.aborted || compareAbortRef.current !== request) return false;
    const storage = decisionStorage();
    const next: Record<string, Decisions> = {};
    const byKey = new Map<string, Decisions>();
    const bindings = new Map<string, { variant: VariantRevision; scope: DecisionScope | null }>();
    const previous = new Map<string, Decisions>();
    if (retainExactDecisions) {
      for (const [id, binding] of decisionBindings.current) {
        if (binding.scope) previous.set(binding.scope.key, decisionsRef.current[id] ?? {});
      }
    }
    revisions.forEach((variant, index) => {
      const scope = scopes[index] ?? null;
      // Identical report-bound pairs share decisions, independent of slot or label.
      const map = scope ? byKey.get(scope.key) ?? previous.get(scope.key) ?? readReviewDecisions(scope, storage) : {};
      if (scope) byKey.set(scope.key, map);
      next[variant.id] = map;
      bindings.set(variant.id, { variant, scope });
    });
    if (nextSource.kind !== "sample") localReturn.current = null;
    decisionsRef.current = next;
    decisionBindings.current = bindings;
    setDecisions(next);
    setEarlierDecisions(earlierKeys.some(key => hasEarlierDecisions(key, storage)));
    const quarantined = scopes.some(scope => hasQuarantinedDecisions(scope, storage));
    setQuarantinedDecisions(quarantined);
    if (quarantined) showToast("Earlier saved decisions may be unreliable. Review the changes again.");
    setEarlierLink(false);
    setSource(nextSource);
    setVariants(revisions);
    setStartCamera(null);
    setActiveVariantId(revisions[0]?.id ?? "v1");
    return true;
  }, [showToast]);

  const identities = useMemo(() => buildOccurrenceKeys(variants), [variants]);
  const activeVariant = useMemo(
    () => variants.find((v) => v.id === activeVariantId) ?? variants[0] ?? null,
    [variants, activeVariantId],
  );

  // A keyboard-invoked refit can remove its own button. Focus the stable
  // active revision (or inspector tab) only if the user kept focus there.
  useLayoutEffect(() => {
    const pending = pendingRefitFocus.current;
    pendingRefitFocus.current = null;
    if (!pending || activeVariant !== pending.variant ||
        (document.activeElement !== document.body && document.activeElement !== pending.trigger)) return;
    const target = panelRef.current?.querySelector<HTMLButtonElement>('.studio-panel-rev-btn[aria-pressed="true"]')
      ?? panelRef.current?.querySelector<HTMLButtonElement>('.studio-panel-tab[aria-selected="true"]');
    target?.focus({ preventScroll: true });
  }, [activeVariant]);

  const sourceKey = useMemo(() => {
    if (source.kind === "empty") return "empty";
    if (source.kind === "sample") return `sample:${source.id}`;
    if (source.kind === "pr") return `pr:${source.preview.repo}#${source.preview.pr}`;
    return `local:${source.baseName}`;
  }, [source]);

  const baseDisplayName = versionNames[`${sourceKey}:__base__`] || "Original";

  const getVariantLabel = useCallback(
    (v: { id: string; label: string }) => versionNames[`${sourceKey}:${v.id}`] || v.label,
    [versionNames, sourceKey],
  );

  const variantLabelsMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const v of variants) {
      out[v.id] = getVariantLabel(v);
    }
    return out;
  }, [variants, getVariantLabel]);

  const setCustomVersionName = useCallback(
    (key: string, rawName: string) => {
      const cleaned = rawName.trim().slice(0, 48);
      setVersionNames((prev) => {
        const next = { ...prev };
        if (cleaned) next[key] = cleaned;
        else delete next[key];
        if (prefsHydratedRef.current) writeStudioPrefs({ versionNames: next });
        return next;
      });
    },
    [],
  );

  const commitRevRename = useCallback(
    (variantId: string) => {
      const cleaned = revDraftName.trim().slice(0, 48);
      setEditingRevId(null);
      if (!cleaned) return;
      setCustomVersionName(`${sourceKey}:${variantId}`, cleaned);
    },
    [revDraftName, setCustomVersionName, sourceKey],
  );

  // Close popovers on outside click
  useEffect(() => {
    if (!shortcutsOpen && !shareOpen && !catMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (shortcutsOpen && shortcutsRef.current && !shortcutsRef.current.contains(target)) {
        setShortcutsOpen(false);
      }
      if (shareOpen && shareMenuRef.current && !shareMenuRef.current.contains(target)) {
        setShareOpen(false);
      }
      if (catMenuOpen && catMenuRef.current && !catMenuRef.current.contains(target)) {
        setCatMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [shortcutsOpen, shareOpen, catMenuOpen]);

  // Capture initial <html> styling once on mount; restore only if navigating away from / or /studio*
  useEffect(() => {
    const html = document.documentElement;
    prevHtmlRef.current = {
      bg: html.style.backgroundColor,
      colorScheme: html.style.colorScheme,
      studioTheme: html.dataset.studioTheme,
    };
    return () => {
      const p = location.pathname;
      if (p !== "/" && p !== "/studio" && !p.startsWith("/studio/") && p !== "/compare" && !p.startsWith("/compare/")) {
        const prev = prevHtmlRef.current;
        if (prev) {
          html.style.backgroundColor = prev.bg;
          html.style.colorScheme = prev.colorScheme;
          if (prev.studioTheme === undefined) delete html.dataset.studioTheme;
          else html.dataset.studioTheme = prev.studioTheme;
        }
      }
    };
  }, []);

  // Sync theme to <html> immediately after hydration
  useEffect(() => {
    if (!prefsReady) return;
    const html = document.documentElement;
    html.dataset.studioTheme = theme;
    html.style.backgroundColor = theme === "dark" ? "#050505" : "#F4F3EE";
    html.style.colorScheme = theme;
  }, [prefsReady, theme]);

  // Smooth exponential wipe animation (snaps instantly while dragging or with reduced motion)
  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (scrubbing || reduced || Math.abs(wipe - displayWipeRef.current) < 0.05) {
      displayWipeRef.current = wipe;
      setDisplayWipe(wipe);
      return;
    }

    let rafId = 0;
    let lastTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const current = displayWipeRef.current;
      const diff = wipe - current;
      if (Math.abs(diff) < 0.05) {
        displayWipeRef.current = wipe;
        setDisplayWipe(wipe);
        return;
      }
      const alpha = 1 - Math.exp(-dt * 14);
      const next = current + diff * alpha;
      displayWipeRef.current = next;
      setDisplayWipe(next);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [wipe, scrubbing]);

  // Subscribe to cross-tab theme updates
  useEffect(() => subscribeStudioTheme((t) => setTheme(t)), []);

  // Persist user preferences once hydrated (gated on prefsReady state so React batches
  // hydrated values before the writer runs, avoiding overwriting saved dark theme/layout)
  useEffect(() => {
    if (!prefsReady) return;
    writeStudioPrefs({ theme, layout, singleMode, fadeUnchanged, synced, panelOpen, panelWidth });
  }, [prefsReady, theme, layout, singleMode, fadeUnchanged, synced, panelOpen, panelWidth]);

  // Clean up timers on unmount
  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (shareCopyTimerRef.current) window.clearTimeout(shareCopyTimerRef.current);
  }, []);

  // Apply the view of a link once, when its revisions are here.
  const applyPendingRestore = useCallback((loaded: VariantRevision[], targetSourceKey: string) => {
    const pendingView = pendingRestoreRef.current;
    pendingRestoreRef.current = null;
    if (!pendingView) return;
    const { view, omittedEarlierIndices } = safeLinkedView(pendingView);
    setEarlierLink(omittedEarlierIndices);
    if (omittedEarlierIndices) showToast("Earlier link: select the changes and parts again.");

    if (view.names) {
      const named = Object.entries(view.names).map(([id, name]) => [`${targetSourceKey}:${id}`, name]);
      setVersionNames((prev) => {
        const next = { ...prev, ...Object.fromEntries(named) };
        if (prefsHydratedRef.current) writeStudioPrefs({ versionNames: next });
        return next;
      });
    }
    if (view.layout) setLayout(view.layout);
    if (view.mode) setSingleMode(view.mode);
    if (view.fade !== undefined) setFadeUnchanged(view.fade);
    if (view.sync !== undefined) setSynced(view.sync);
    if (view.tab) setPanelTab(view.tab);

    const variant = loaded.find((v) => v.id === view.variantId) ?? loaded[0];
    setActiveVariantId(variant.id);
    const keys = buildOccurrenceKeys(loaded);
    const { parts } = indexParts(variant.scene);
    const keysOf = (id: number) => (["head", "base"] as const).flatMap(side => {
      const i = parts[id]?.[side];
      return i === undefined ? [] : keys.key(variant.id, side, i);
    });
    const hidden = new Set([...keys.restoreHidden(view.hide ?? []), ...(view.hideNumbers ?? []).flatMap(keysOf)]);
    if (view.onlyNumbers) {
      const shown = new Set(view.onlyNumbers.flatMap(keysOf));
      for (const part of parts) for (const key of keysOf(part.id)) if (!shown.has(key)) hidden.add(key);
    }
    setHiddenKeys(hidden);
    setHideRemoved(view.removed === false);

    const targetOf = (change?: number, partKey?: string | null): SelectedTarget | null => {
      if (change !== undefined && variant.report.changes[change]) return { kind: "change", changeIndex: change, variantId: variant.id };
      for (const side of ["head", "base"] as const) {
        const i = partKey ? variant.scene[side].findIndex((o, k) => o.g >= 0 && keys.key(variant.id, side, k) === partKey) : -1;
        if (i >= 0) return partAt(variant, side, i, partKey!);
      }
      return null;
    };
    const target = targetOf(view.change, view.part !== undefined ? keys.resolve(variant.id, view.part)
      : view.partNumber !== undefined ? keysOf(view.partNumber)[0] : null);
    if (target) {
      const also = (view.also ?? []).flatMap(({ change, part }) => targetOf(change, part && keys.resolve(variant.id, part)) ?? []);
      setSelection([...also, target]);
      setIsolated(!!view.isolate);
    }
    if (typeof view.wipe === "number") setWipe(view.wipe);
    else if (view.wipe) {
      const old = target?.kind === "part" ? target.side === "base" : target && !variant.report.changes[target.changeIndex].occ.head.length;
      setWipe(old ? 0 : 100);
    }
    if (view.camera) setStartCamera(view.camera);
    else if (target) setFocusKey((k) => k + 1);
  }, [showToast]);

  // Load sample (including built-in 3-way Gantry showcase)
  // Keep only the last local review while browsing examples. The browser
  // history entry contains an opaque token, never files or geometry.
  const localReturn = useRef<{ token: string; restore: () => void } | null>(null);
  const captureLocalReturn = useRef<(() => () => void) | null>(null);
  const fetchSample = useCallback(async (id: string, opts?: { preserveViewPrefs?: boolean; issue?: string; beforeInstall?: () => void; onInstall?: () => void }) => {
    compareAbortRef.current?.abort();
    const abort = new AbortController();
    compareAbortRef.current = abort;
    if (!opts || opts.onInstall) pendingRestoreRef.current = null;
    if (!setupInAddress()) seen(`/studio/sample/${id}` as Page);
    setProgress("Loading assembly…");
    setCompareError(null);
    setPrError(null);
    setLoading(true);
    setLoadError(null);
    const resetReviewContext = () => {
      setSelected(null);
      setHoverInfo(null);
      setHiddenKeys(new Set());
      setHideRemoved(false);
      setIsolated(false);
      setFilterCat("all");
      setPartSearch("");
      setExpandedGroups(new Set());
      setDetailsOpen(false);
      setCopied(false);
    };

    const meta = STUDIO_SAMPLES.find((s) => s.id === id) ?? STUDIO_SAMPLES[0];
    const nextSource: SourceMeta = { kind: "sample", id, label: meta.label, issue: opts?.issue };

    try {
      if (id === "gantry-3way") {
        const loaded = await loadSample("gantry-review", abort.signal);
        abort.signal.throwIfAborted();
        const built = buildGantry3WayVariants(loaded);
        // Demo revisions have no complete artifact pin here. Keep them session-only.
        opts?.beforeInstall?.();
        if (!installReview(abort, nextSource, built, built.map(() => null))) return;
        resetReviewContext();
        if (!opts?.preserveViewPrefs) {
          setLayout("split");
          setSynced(true);
          setPanelOpen(window.innerWidth >= 1280);
        }
        setFitKey((k) => k + 1);
        applyPendingRestore(built, `sample:${id}`);
      } else {
        const loaded = await loadSample(id, abort.signal);
        abort.signal.throwIfAborted();
        const info = sampleByName(id);
        const rev: VariantRevision = {
          id: "v1",
          label: "v1",
          subtitle: info.head.commit.length > 8 ? short(info.head.commit) : info.head.commit,
          scene: loaded.scene,
          report: loaded.report,
        };
        const scope = info.source === "demo" ? null : await decisionScope({
          kind: "sample", repo: info.repo, id: info.name, base: info.base, head: info.head,
        }, rev.report, rev.scene);
        const earlierKey = `compair:sample:${info.name}:${revision(info)}`;
        opts?.beforeInstall?.();
        if (!installReview(abort, nextSource, [rev], [scope], false, [earlierKey])) return;
        resetReviewContext();
        if (!opts?.preserveViewPrefs) {
          setLayout("single");
          setSingleMode("standard");
          setFadeUnchanged(false);
          setWipe(50);
          setPanelOpen(window.innerWidth > 900);
        }
        setFitKey((k) => k + 1);
        const { revision: linkedRevision } = pendingRestoreRef.current ?? {};
        if (linkedRevision && linkedRevision !== revision(info)) {
          pendingRestoreRef.current = null;
          showToast("This link is for an older revision. Showing the current one.");
        }
        applyPendingRestore([rev], `sample:${id}`);
      }
      opts?.onInstall?.();
      used("sample", id);
      setSampleId(id);
      // The view in a link belongs to the review that it opened.
      if (new URLSearchParams(location.search).get("sample") !== id)
        history.replaceState(history.state, "", "?sample=" + encodeURIComponent(id) + (setupInAddress() ? "&setup=1" : ""));
    } catch (err) {
      if (!abort.signal.aborted && compareAbortRef.current === abort) {
        const message = err instanceof Error ? err.message : "Could not load sample.";
        setLoadError(message);
        if (decisionBindings.current.size) showToast("Could not load sample. Previous review is unchanged.");
      }
    } finally {
      if (compareAbortRef.current === abort) {
        compareAbortRef.current = null;
        setProgress(null);
        setLoading(false);
      }
    }
  }, [applyPendingRestore, installReview, showToast]);

  // Capture the most recently committed local view immediately before a
  // successful sample install, not when its network request starts.
  useLayoutEffect(() => {
    if (source.kind !== "local") {
      captureLocalReturn.current = null;
      return;
    }
    captureLocalReturn.current = () => {
      const bindings = decisionBindings.current;
      const savedDecisions = decisionsRef.current;
      return () => {
        compareAbortRef.current?.abort();
        compareAbortRef.current = null;
        decisionBindings.current = bindings;
        decisionsRef.current = savedDecisions;
        setDecisions(savedDecisions);
        setEarlierDecisions(earlierDecisions);
        setQuarantinedDecisions(quarantinedDecisions);
        setEarlierLink(earlierLink);
        setVariants(variants);
        setStartCamera(null);
        setSource(source);
        setSampleId(sampleId);
        setActiveVariantId(activeVariantId);
        setSelection(selection);
        setHiddenKeys(hiddenKeys);
        setHideRemoved(hideRemoved);
        setIsolated(isolated);
        setFilterCat(filterCat);
        setExpandedGroups(expandedGroups);
        setPanelTab(panelTab);
        setPanelOpen(panelOpen);
        setPartSearch(partSearch);
        setDetailsOpen(detailsOpen);
        setLayout(layout);
        setSingleMode(singleMode);
        setFadeUnchanged(fadeUnchanged);
        setSynced(synced);
        setWipe(wipe);
        setHoverInfo(null);
        setLoading(false);
        setProgress(null);
        setLoadError(null);
        setFilesOpen(false);
        setFitKey(k => k + 1);
      };
    };
  });

  // The open sample stays as it is, unless this cancels something else or repeats what failed.
  const idle = !loading && !progress && !loadError;
  const openExample = useCallback((id: string, forward = false) => {
    if (!forward && idle && source.kind === "sample" && source.id === id) return;
    if (!forward && !captureLocalReturn.current) return void fetchSample(id);
    let restore: (() => void) | null = null;
    void fetchSample(id, { beforeInstall() {
      restore = captureLocalReturn.current?.() ?? null;
    }, onInstall() {
      if (!restore) return;
      if (forward) {
        if (localReturn.current) localReturn.current.restore = restore;
        return;
      }
      const token = String(Date.now());
      localReturn.current = { token, restore };
      history.replaceState({ ...history.state, localToken: token }, "", location.href);
      history.pushState({ exampleToken: token }, "", "?sample=" + encodeURIComponent(id));
      showToast("Use Back to return to your local review.");
    } });
  }, [fetchSample, showToast, idle, source]);

  useEffect(() => {
    const navigate = (event: PopStateEvent) => {
      const saved = localReturn.current;
      if (saved && event.state?.localToken === saved.token) {
        saved.restore();
      } else if (saved && event.state?.exampleToken === saved.token) {
        const id = new URLSearchParams(location.search).get("sample");
        if (id && STUDIO_SAMPLES.some(sample => sample.id === id)) openExample(id, true);
      } else if (event.state?.localToken || event.state?.exampleToken) {
        location.reload();
      }
    };
    window.addEventListener("popstate", navigate);
    return () => window.removeEventListener("popstate", navigate);
  }, [openExample]);

  // Run GitHub PR preview comparison with precision: "auto"
  const loadPrPreview = useCallback(
    async (preview: Preview, opts?: { preserveViewPrefs?: boolean }) => {
      compareAbortRef.current?.abort();
      const pairMeta = preview.files[preview.index];
      keepOmitted(preview);
      const abort = new AbortController();
      compareAbortRef.current = abort;
      if (!opts) pendingRestoreRef.current = null;

      setCompareError(null);
      setPrError(null);
      setLoadError(null);
      setSelected(null);
      setHoverInfo(null);
      setHiddenKeys(new Set());
      setHideRemoved(false);
      setIsolated(false);
      setFilterCat("all");
      setPartSearch("");
      setExpandedGroups(new Set());
      setDetailsOpen(false);
      setCopied(false);
      setLoading(true);
      setProgress(`Loading PR #${preview.pr}…`);
      seen("/studio/pull-request");

      try {
        const fileName = pairMeta.next.split("/").at(-1) || pairMeta.next;
        await prepareReader([pairMeta.old, pairMeta.next]);
        abort.signal.throwIfAborted();

        const [oldFile, newFile] = await fetchPreview(preview, abort.signal);
        abort.signal.throwIfAborted();

        setProgress(`Reading PR #${preview.pr}…`);
        const pair = await readPair(oldFile, newFile, abort.signal);
        const settings = { ...preview.settings, precision: "auto" as const };
        const out = await compareFiles(
          pair,
          (msg) => { if (compareAbortRef.current === abort && !abort.signal.aborted) setProgress(`Comparing PR #${preview.pr} · ${msg}`); },
          settings,
          abort.signal,
        );
        abort.signal.throwIfAborted();

        const rev: VariantRevision = {
          id: "v1",
          label: "v1",
          subtitle: fileName,
          fileName,
          scene: out.scene,
          report: out.report,
          reviewSettings: settings,
        };
        const scope = await decisionScope({
          kind: "pr", repo: preview.repo, pr: preview.pr,
          base: { commit: preview.base, path: pairMeta.old },
          head: { commit: preview.head, path: pairMeta.next }, settings,
        }, rev.report, rev.scene);
        const earlierKey = "compair:github:" + JSON.stringify([preview.repo, preview.base, preview.head, pairMeta, preview.settings]);
        if (!installReview(abort, { kind: "pr", preview }, [rev], [scope], false, [earlierKey])) return;
        used("pull-request", JSON.stringify([preview.repo, preview.base, preview.head, pairMeta.old, pairMeta.next]));
        setPrUrlInput(`https://github.com/${preview.repo}/pull/${preview.pr}`);
        if (!opts?.preserveViewPrefs) {
          setLayout("single");
          setSingleMode("standard");
          setWipe(50);
          setPanelOpen(window.innerWidth > 900);
        }
        setFilesOpen(false);
        setFitKey((k) => k + 1);
        applyPendingRestore([rev], `pr:${preview.repo}#${preview.pr}`);
        rememberReview(pullRequestReview(preview));
        const url = new URL(window.location.href);
        if (!opts) {
          url.search = "";
          url.hash = previewParams(preview).toString();
        }
        url.searchParams.set("preview", "1");
        window.history.replaceState(window.history.state, "", url);
      } catch (err) {
        if (!abort.signal.aborted) {
          const msg = err instanceof TypeError
            ? "Could not download the public revisions. Check the pull request or choose local files."
            : err instanceof Error ? err.message : "Could not load pull request.";
          setPrError(msg);
          setLoadError(msg);
          if (decisionBindings.current.size) showToast("Could not load pull request. Previous review is unchanged.");
        }
      } finally {
        if (compareAbortRef.current === abort) {
          compareAbortRef.current = null;
          setProgress(null);
          setLoading(false);
        }
      }
    },
    [applyPendingRestore, installReview, rememberReview, showToast],
  );

  // Hydrate saved preferences + URL share parameters on mount
  useEffect(() => {
    const saved = readStudioPrefs();
    recentRef.current = readRecentReviews();
    setRecent(recentRef.current);
    const params = new URLSearchParams(window.location.search);
    const fragment = window.location.hash;
    const urlSample = params.get("sample");
    const urlPreview = params.get("preview");
    const linkIssue = githubLink(new URLSearchParams(fragment.replace(/^#/, "")).get("source") ?? "");
    setIssue(linkIssue);
    const localEntry = params.get("files") === "1" && urlPreview !== "1" && !urlSample;

    setTheme(saved.theme);
    setVersionNames(saved.versionNames);
    if (saved.layout) setLayout(saved.layout);
    if (saved.singleMode) setSingleMode(saved.singleMode);
    if (saved.fadeUnchanged !== undefined) setFadeUnchanged(saved.fadeUnchanged);
    if (saved.synced !== undefined) setSynced(saved.synced);

    setPanelWidth(saved.panelWidth);
    if (window.innerWidth <= 900) setPanelOpen(false);
    else if (saved.panelOpen !== undefined) setPanelOpen(saved.panelOpen);

    prefsHydratedRef.current = true;
    setPrefsReady(true);

    const preserveViewPrefs =
      saved.layout !== undefined ||
      saved.singleMode !== undefined ||
      saved.fadeUnchanged !== undefined ||
      saved.synced !== undefined;

    const view = linkView(window.location.search, fragment);
    if (!localEntry) pendingRestoreRef.current = view;

    if (urlPreview === "1") {
      try {
        const parsed = withOmitted(parsePreview(new URLSearchParams(fragment.replace(/^#/, ""))));
        void loadPrPreview(parsed, { preserveViewPrefs });
        return;
      } catch (err) {
        setPrError(err instanceof Error ? err.message : "Invalid GitHub preview link.");
        setLoadError(err instanceof Error ? err.message : "Invalid GitHub preview link.");
        setLoading(false);
        setFilesTab("pr");
        setFilesOpen(true);
        return;
      }
    }

    if (params.get("files") === "1") {
      setFilesTab("local");
      setFilesOpen(true);
      if (localEntry) {
        const files = linkedFiles(fragment);
        if (files) {
          setLinked({ ...files, view });
          setBaseUnitDraft({ value: files.base });
          setLocalOptions(files.options);
          setLocalNewSlots(files.heads.map(unit => ({ id: nextSlotIdRef.current++, file: null, customName: null, unit })));
        }
        // Without the files' fingerprints a link has no view to restore.
        const url = new URL(window.location.href);
        url.search = "?files=1";
        if (!files) url.hash = linkIssue && new URLSearchParams({ source: linkIssue }).toString();
        window.history.replaceState(window.history.state, "", url);
        setLoading(false);
        seen("/studio/files");
        return;
      }
    }

    const chosenSample =
      urlSample && STUDIO_SAMPLES.some((s) => s.id === urlSample)
        ? urlSample
        : "jubilee-groovemount";
    void fetchSample(chosenSample, { preserveViewPrefs: preserveViewPrefs || Boolean(urlSample), issue: linkIssue });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Run one immutable base-to-revisions batch sequentially with explicit pair settings.
  const runLocalMultiCompare = useCallback(
    async (baseFile: File, baseUnit: Unit, slots: readonly LocalSlot[], options: LocalOptions, baseNameDraft: { value: string | null },
      refit?: { variantId: string; updatePicker: () => void; keyboardTrigger?: HTMLButtonElement }) => {
      compareAbortRef.current?.abort();
      compareAbortRef.current = null;
      pendingRestoreRef.current = null;
      setProgress(null);
      setLoading(false);
      let pairs: ReturnType<typeof localComparison>;
      try {
        // Validate every filled pair before preparing or reading any file.
        pairs = localComparison(baseFile, baseUnit, slots, options);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unsupported file.";
        if (refit) showToast("Could not compare with suggested units. " + message);
        else {
          setCompareError(message);
          setFilesTab("local");
          setFilesOpen(true);
        }
        return;
      }
      const expected = refit ? null : linked?.digests;
      const otherFiles = "This link needs the files that it was made with, in the same order.";
      if (expected && expected.length !== pairs.length + 1) {
        setCompareError(otherFiles);
        setFilesTab("local");
        setFilesOpen(true);
        return;
      }
      const abort = new AbortController();
      compareAbortRef.current = abort;
      const newFiles = pairs.map(pair => pair.file);
      const reserving = pairs.length > 1 && [baseFile, ...newFiles].some(needsCadPrecision);
      const device = reserving ? comparisonDevice() : null;
      const installed = device ? variants.map(variant => variant.scene) : [];

      setCompareError(null);
      setPrError(null);
      setProgress("Preparing reader…");
      setLoading(false);
      setFilesOpen(false);

      try {
        // Every pair must be able to fit even before its geometry is read.
        // A refusal leaves the installed review untouched and avoids starting a batch that cannot finish.
        if (device) {
          const resident = batchResidentBytes(installed, []);
          for (const file of newFiles) assertCadBatchInputMemory(baseFile, file, device, resident);
        }
        await prepareReader([baseFile.name, ...newFiles.map((f) => f.name)]);
        abort.signal.throwIfAborted();

        const results: VariantRevision[] = [];
        const scopes: (DecisionScope | null)[] = [];
        const completedMeshes = new CompletedBatchMeshes();
        const digests: (string | null)[] = [];
        const earlierKeys: string[] = [];
        for (let i = 0; i < newFiles.length; i++) {
          const { file: nf, settings } = pairs[i];
          const label = `v${i + 1}`;
          setProgress(`Comparing Base → ${label} · Reading files…`);
          const resident = device ? batchResidentBytes(installed, results.map(result => result.scene)) : 0;
          if (device) assertCadBatchInputMemory(baseFile, nf, device, resident);
          const pair = await readPair(baseFile, nf, abort.signal);
          // The worker may transfer these buffers, so digest the actual bytes first.
          // Reuse the immutable base File's digest and hash one buffer at a time.
          if (!digests.length) digests.push(await decisionDigest(pair[0].bytes));
          abort.signal.throwIfAborted();
          const [baseDigest] = digests, headDigest = baseDigest ? await decisionDigest(pair[1].bytes) : null;
          digests.push(headDigest);
          abort.signal.throwIfAborted();
          if (expected && digests.some((digest, k) => digest !== expected[k])) throw new Error(otherFiles);
          const out = await compareFiles(
            pair,
            (msg) => { if (compareAbortRef.current === abort && !abort.signal.aborted) setProgress(`Comparing Base → ${label} · ${msg}`); },
            settings,
            abort.signal,
            resident,
          );
          abort.signal.throwIfAborted();
          out.scene = completedMeshes.reuse(out.scene, batchMeshScope(baseFile.name, nf.name, settings, out.report));
          if (baseDigest && baseDigest === headDigest)
            remark(out.report, { kind: "check_files", text: "Both files are the same, byte for byte.", differs: false });
          const scope = baseDigest && headDigest ? await decisionScope({
            kind: "local", base: { sha256: baseDigest, extension: ext(baseFile.name) },
            head: { sha256: headDigest, extension: ext(nf.name) }, settings,
          }, out.report, out.scene) : null;
          abort.signal.throwIfAborted();
          const cad = [baseFile, nf].some(needsCadPrecision);
          if (baseDigest && headDigest) earlierKeys.push(["compair:local", baseDigest, headDigest,
            [settings.base, settings.head, settings.tolerance, ...(cad ? [settings.precision] : [])], "v2"].join(":"));
          scopes.push(scope);
          results.push({
            id: label,
            label,
            subtitle: nf.name,
            fileName: nf.name,
            scene: out.scene,
            report: out.report,
            reviewSettings: settings,
            ...(out.fits && { unitFit: out.fits }),
          });
        }

        if (device) assertBatchMemory(device, installed, results.map(result => result.scene));
        const shouldRestoreFocus = refit?.keyboardTrigger && document.activeElement === refit.keyboardTrigger;
        const batch: InstalledLocalBatch = {
          baseFile, baseUnit: pairs[0].settings.base, options: Object.freeze({ ...options }),
          nameSlots: Object.freeze(pairs.map((pair, i) => Object.freeze({
            id: pair.id, file: pair.file, variantId: results[i].id, unit: pair.settings.head,
          }))),
        };
        const pinned = digests.every(digest => digest !== null) ? digests as string[] : null;
        if (!installReview(abort, { kind: "local", baseName: baseFile.name, digests: pinned, ...batch }, results, scopes, !!refit, earlierKeys)) return;
        setSelected(null);
        setHoverInfo(null);
        setHiddenKeys(new Set());
        setHideRemoved(false);
        setIsolated(false);
        setFilterCat("all");
        setPartSearch("");
        setExpandedGroups(new Set());
        setDetailsOpen(false);
        setCopied(false);

        const localKey = `local:${baseFile.name}`;
        setVersionNames((prev) => {
          const next = { ...prev };
          const applyDraftName = (key: string, value: string | null) => {
            if (value === null) return; // no draft edit; preserve explicit pane renames
            const name = value.trim().slice(0, 48);
            if (name) next[key] = name;
            else delete next[key];
          };
          applyDraftName(`${localKey}:__base__`, baseNameDraft.value);
          const previousLocal = source.kind === "local" && source.baseFile === baseFile ? source : null;
          pairs.forEach(({ id, file, customName }, i) => {
            const binding = previousLocal?.nameSlots.find(item => item.id === id && item.file === file);
            // Removing a slot can change displayed revision numbers. An
            // untouched name follows its exact file/slot, not its old index.
            const name = customName ?? (previousLocal ? (binding ? prev[`${localKey}:${binding.variantId}`] ?? "" : "") : null);
            applyDraftName(`${localKey}:v${i + 1}`, name);
          });
          if (prefsHydratedRef.current) writeStudioPrefs({ versionNames: next });
          return next;
        });
        // Consume only the aliases this request installed. A file or name edit
        // during loading has a new draft object and must survive this completion.
        setLocalBaseNameDraft(prev => prev === baseNameDraft && prev.value !== null ? { value: null } : prev);
        setLocalNewSlots(prev => prev.map(slot =>
          slot.file && slot.customName !== null && slots.some(captured => captured === slot)
            ? { ...slot, customName: null } : slot));

        if (refit) {
          setActiveVariantId(refit.variantId);
          const revised = results.find(variant => variant.id === refit.variantId);
          if (shouldRestoreFocus && revised && refit.keyboardTrigger)
            pendingRefitFocus.current = { variant: revised, trigger: refit.keyboardTrigger };
          refit.updatePicker();
          showToast("Comparison updated with suggested units.");
        } else {
          if (results.length >= 2) {
            setLayout("split");
            setSynced(true);
            setPanelOpen(window.innerWidth >= 1280);
          } else {
            setLayout("single");
            setSingleMode("standard");
            setFadeUnchanged(false);
            setPanelOpen(window.innerWidth > 900);
          }
          setWipe(50);
        }
        setFitKey((k) => k + 1);
        pendingRestoreRef.current = expected ? linked!.view : null;
        applyPendingRestore(results, localKey);
        setLinked(null);
        setLoadError(null);
        setRecentLocal(null);
        rememberReview(localReview(baseFile, newFiles));
        seen("/studio/own-files");
        used("own-files", [...digests].sort().join(" "));
        const url = new URL(window.location.href);
        url.search = "?files=1";
        // After a reload the same files are chosen again. With the same settings their decisions come back.
        url.hash = new URLSearchParams({ units: pairUnits(batch), ...(linkedIssue && { source: linkedIssue }) }).toString();
        window.history.replaceState(window.history.state, "", url);
      } catch (err) {
        if (!abort.signal.aborted) {
          const message = err instanceof Error ? err.message : "Comparison failed.";
          if (refit) showToast("Could not compare with suggested units. " + message);
          else {
            setCompareError(message);
            setFilesTab("local");
            setFilesOpen(true);
          }
        }
      } finally {
        if (compareAbortRef.current === abort) {
          compareAbortRef.current = null;
          setProgress(null);
        }
      }
    },
    [applyPendingRestore, installReview, linked, linkedIssue, rememberReview, showToast, source, variants],
  );

  const handleLoadPrUrl = useCallback(async () => {
    const trimmed = prUrlInput.trim();
    if (!trimmed) return;
    compareAbortRef.current?.abort();
    const abort = new AbortController();
    compareAbortRef.current = abort;
    pendingRestoreRef.current = null;
    setPrError(null);
    setLoading(false);
    setProgress("Resolving GitHub PR…");
    try {
      const preview = await findPreview(trimmed, abort.signal);
      abort.signal.throwIfAborted();
      await loadPrPreview(preview);
    } catch (err) {
      if (!abort.signal.aborted) {
        setPrError(err instanceof Error ? err.message : "Could not load pull request.");
        setProgress(null);
        compareAbortRef.current = null;
      }
    }
  }, [prUrlInput, loadPrPreview]);

  const cancelCompare = useCallback(() => {
    compareAbortRef.current?.abort();
    compareAbortRef.current = null;
    pendingRestoreRef.current = null;
    setProgress(null);
    setLoading(false);
  }, []);

  // Precompute rows per variant for accurate revision switcher counts
  const rowsByVariant = useMemo(() => {
    const map = new Map<string, ChangeRow[]>();
    for (const v of variants) {
      map.set(v.id, changeRows(v.report, v.scene, v.fileName));
    }
    return map;
  }, [variants]);

  const rows = useMemo(
    () => (activeVariant ? rowsByVariant.get(activeVariant.id) ?? [] : []),
    [activeVariant, rowsByVariant],
  );

  const categoryCounts = useMemo(() => {
    const counts = new Map<Category, number>();
    for (const r of rows) counts.set(r.cat, (counts.get(r.cat) ?? 0) + 1);
    return PRIORITY.filter((c) => counts.has(c)).map((c) => ({ cat: c, count: counts.get(c)! }));
  }, [rows]);

  const visibleRows = useMemo(() => {
    const list = filterCat === "all" ? rows : rows.filter((r) => r.cat === filterCat);
    return [...list].sort((a, b) => a.rank - b.rank || (b.peak ?? b.movedMm ?? 0) - (a.peak ?? a.movedMm ?? 0));
  }, [rows, filterCat]);

  // Smart grouping of repeated identical changes: (cat, cleanDisplayName, metric)
  const groupedChanges = useMemo((): ChangeGroup[] => {
    if (!activeVariant) return [];
    const map = new Map<string, ChangeGroup>();
    const order: string[] = [];
    for (const row of visibleRows) {
      const name = cleanDisplayName(partName(row));
      const metric = instanceMetric(row, activeVariant.report);
      const key = `${row.cat}::${name}::${metric}`;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(row);
      } else {
        map.set(key, { key, cat: row.cat, displayName: name, metric, items: [row] });
        order.push(key);
      }
    }
    return order.map((k) => map.get(k)!);
  }, [visibleRows, activeVariant]);

  // Full unfiltered All Parts list (total badge count NEVER mutates during search)
  const totalPartsList = useMemo(() => {
    if (!activeVariant) return [];
    const seen = new Map<
      string,
      {
        partKey: string;
        side: "head" | "base";
        occIndex: number;
        displayName: string;
        rawName: string;
        cleanPath: string;
        rawPath: string;
        category?: Category;
        statusLabel: string;
      }
    >();
    const addSide = (side: "head" | "base") => {
      activeVariant.scene[side].forEach((occ, idx) => {
        if (occ.g < 0) return;
        const key = identities.key(activeVariant.id, side, idx);
        if (seen.has(key)) return;
        const rawName = occ.name || "Unnamed part";
        const rawPath = occ.path || occ.name || "";
        seen.set(key, {
          partKey: key,
          side,
          occIndex: idx,
          displayName: cleanDisplayName(rawName),
          rawName,
          cleanPath: cleanAssemblyPath(rawPath),
          rawPath,
          category: occ.s,
          statusLabel: statusLabelFor(occ.s),
        });
      });
    };
    addSide("head");
    addSide("base");
    return [...seen.values()];
  }, [activeVariant, identities]);

  const trimmedSearch = partSearch.trim().toLowerCase();
  const filteredPartsList = useMemo(() => {
    if (!trimmedSearch) return totalPartsList;
    return totalPartsList.filter(
      (p) =>
        p.displayName.toLowerCase().includes(trimmedSearch) ||
        p.rawName.toLowerCase().includes(trimmedSearch) ||
        p.statusLabel.toLowerCase().includes(trimmedSearch) ||
        p.cleanPath.toLowerCase().includes(trimmedSearch) ||
        p.rawPath.toLowerCase().includes(trimmedSearch),
    );
  }, [totalPartsList, trimmedSearch]);

  // Selected change row if applicable
  const selectedRow = useMemo(() => {
    if (selected?.kind !== "change" || !activeVariant) return null;
    if (selected.variantId !== activeVariant.id) {
      const srcV = variants.find((v) => v.id === selected.variantId);
      if (!srcV) return null;
      return (rowsByVariant.get(srcV.id) ?? []).find((r) => r.i === selected.changeIndex) ?? null;
    }
    return rows.find((r) => r.i === selected.changeIndex) ?? null;
  }, [selected, activeVariant, variants, rowsByVariant, rows]);

  const selectedVariant = useMemo(
    () => (selected ? variants.find((v) => v.id === selected.variantId) ?? activeVariant : activeVariant),
    [selected, variants, activeVariant],
  );

  // Selected part keys for Hide / Unhide (H)
  const hideKeysOf = useCallback((target: SelectedTarget) => {
    const variant = variants.find((v) => v.id === target.variantId);
    return target.kind === "part" ? [target.partKey] : variant ? changeHideKeys(variant, target.changeIndex, identities) : [];
  }, [variants, identities]);
  const selectedHideKeys = useMemo(() => selection.flatMap(hideKeysOf), [selection, hideKeysOf]);

  const removedKeys = useMemo(() => new Set(activeVariant?.scene.base.flatMap((occ, i) =>
    occ.s === "removed" && occ.g >= 0 ? identities.key(activeVariant.id, "base", i) : [])), [activeVariant, identities]);
  const removedHidden = hideRemoved && removedKeys.size > 0;
  const areHidden = (keys: string[]) => keys.length > 0 && keys.every((k) =>
    hiddenKeys.has(k) || (removedHidden && removedKeys.has(k) && !selectedHideKeys.includes(k)));
  const toggleRemoved = useCallback(() => {
    if (!removedKeys.size) return;
    if (!hideRemoved) {
      const left = selection.filter((target) => {
        const keys = hideKeysOf(target);
        return !keys.length || keys.some((k) => !removedKeys.has(k));
      });
      if (left.length < selection.length) setSelection(left);
      if (!left.length) setIsolated(false);
    }
    setHideRemoved(!hideRemoved);
  }, [hideRemoved, removedKeys, selection, hideKeysOf]);

  const isSelectedHidden = useMemo(
    () => selectedHideKeys.length > 0 && selectedHideKeys.every((k) => hiddenKeys.has(k)),
    [selectedHideKeys, hiddenKeys],
  );

  const autoAdjustWipeForTarget = useCallback(
    (target: SelectedTarget, force = false) => {
      if (!force && (layout !== "single" || singleMode !== "wipe")) return;
      if (target.kind === "part") {
        if (target.side === "base") setWipe(0);
        else setWipe((prev) => (prev < 50 ? 100 : prev));
        return;
      }
      const v = variants.find((x) => x.id === target.variantId) ?? activeVariant;
      const ch = v?.report.changes[target.changeIndex];
      if (!ch) return;
      const hasBase = ch.occ.base.length > 0;
      const hasHead = ch.occ.head.length > 0;
      if (hasBase && !hasHead) setWipe(0);
      else if (hasHead && !hasBase) setWipe((prev) => (prev < 50 ? 100 : prev));
    },
    [layout, singleMode, variants, activeVariant],
  );

  const handleSwitchVariant = useCallback((variantId: string) => {
    setActiveVariantId(variantId);
    setSelected(null);
    setIsolated(false);
    setFilterCat("all");
    setExpandedGroups(new Set());
    setDetailsOpen(false);
  }, []);

  // A plain click selects one thing, or clears it when it is the only one. `add` adds what is missing, or takes out what is all there.
  const handleSelect = useCallback(
    (targets: SelectedTarget[], add = false) => {
      if (add && !targets.length) return;
      setCopied(false);
      setDetailsOpen(false);
      const missing = targets.filter((t) => !selection.some((s) => sameTarget(s, t)));
      const rest = selection.filter((s) => !targets.some((t) => sameTarget(s, t)));
      const next = add ? (missing.length ? [...selection, ...missing] : rest) : missing.length || rest.length ? targets : [];
      setSelection(next);
      const last = next.at(-1);
      if (!last) return void setIsolated(false);
      if (last.variantId !== activeVariantId) setActiveVariantId(last.variantId);
      if (add) return; // the view stays where the next part can be clicked
      autoAdjustWipeForTarget(last);
      setFocusKey((k) => k + 1);
    },
    [selection, activeVariantId, autoAdjustWipeForTarget],
  );

  const handleSelectTarget = useCallback(
    (target: SelectedTarget | null, add: boolean) => handleSelect(target ? [target] : [], add), [handleSelect]);

  const handlePickRows = useCallback(
    (rowIdxs: number[], add: boolean) => {
      if (!activeVariant) return;
      handleSelect(rowIdxs.map((changeIndex) => ({ kind: "change", changeIndex, variantId: activeVariant.id })), add);
    },
    [activeVariant, handleSelect],
  );

  const toggleGroupExpand = useCallback((groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  const handlePickPartFromList = useCallback(
    (item: (typeof totalPartsList)[number], add: boolean) => {
      if (activeVariant) handleSelect([targetAt(activeVariant, item.side, item.occIndex, item.partKey)], add);
    },
    [activeVariant, handleSelect],
  );

  const unhideKeys = useCallback((keys: string[]) => {
    if (!keys.length) return;
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      keys.forEach((k) => next.delete(k));
      return next;
    });
  }, []);

  const toggleHideSelected = useCallback(() => {
    if (!selectedHideKeys.length) return;
    if (isSelectedHidden) {
      unhideKeys(selectedHideKeys);
      return;
    }
    setHiddenKeys((prev) => {
      const next = new Set(prev);
      selectedHideKeys.forEach((k) => next.add(k));
      return next;
    });
    setSelected(null);
    setIsolated(false);
  }, [selectedHideKeys, isSelectedHidden, unhideKeys]);

  // Selecting shows a part that is hidden only because it was removed.
  const unhideRow = (keys: string[], select: () => void) => {
    unhideKeys(keys);
    if (removedHidden && keys.every((k) => removedKeys.has(k))) select();
  };

  const showAllHidden = useCallback(() => {
    setHiddenKeys(new Set());
  }, []);

  const clearSelection = useCallback(() => {
    setSelected(null);
    setIsolated(false);
    setDetailsOpen(false);
    setCopied(false);
  }, []);

  const flipRevision = useCallback(() => {
    if (layout === "single" && singleMode === "overlay") {
      setOverlayFocus((prev) => (prev === "new" ? "old" : "new"));
    } else if (layout === "single" && singleMode === "wipe") {
      setWipe((prev) => (prev >= 50 ? 0 : 100));
    }
  }, [layout, singleMode]);

  const setRowDecision = useCallback(
    (vid: string, rowIdx: number, next: Decision | null) => {
      const variant = variants.find(v => v.id === vid);
      const binding = decisionBindings.current.get(vid);
      const change = variant?.report.changes[rowIdx];
      // Do not let a stale render or an uncertain row write an approval.
      if (!variant || binding?.variant !== variant || !Number.isSafeInteger(rowIdx) || rowIdx < 0 ||
          !change || (next === "accepted" && ["geometry_inconclusive", "unresolved_identity"].includes(change.category))) return;
      const map = { ...(decisionsRef.current[vid] ?? {}) };
      if (next) map[rowIdx] = next;
      else delete map[rowIdx];
      const updated = { ...decisionsRef.current, [vid]: map };
      if (binding.scope) {
        for (const [id, other] of decisionBindings.current) {
          if (other.scope?.key === binding.scope.key) updated[id] = map;
        }
      }
      decisionsRef.current = updated;
      setDecisions(updated);
      // Keep the in-memory decision even if storage or hashing was unavailable.
      writeReviewDecisions(binding.scope, map, decisionStorage());
      const file = source.kind === "local" && source.digests?.[variants.indexOf(binding.variant) + 1];
      if (file) writeFlags(file, changeRows(binding.variant.report, binding.variant.scene)
        .filter(row => map[row.i] === "investigate").map(row => row.file ?? row.name), decisionStorage());
    },
    [source, variants],
  );

  // Decides on every selected change, or takes that decision back when they all have it.
  const decided = (decision: Decision) => selection.every((t) => t.kind === "part" || decisions[t.variantId]?.[t.changeIndex] === decision);
  const decide = (next: Decision) => {
    if (compareAbortRef.current) return;
    for (const t of selection) if (t.kind === "change") setRowDecision(t.variantId, t.changeIndex, decided(next) ? null : next);
  };

  const fitView = useCallback(() => setFitKey((k) => k + 1), []);
  const toggleTheme = useCallback(() => fadeTheme(() => setTheme((prev) => (prev === "light" ? "dark" : "light"))), []);
  const toggleLayout = useCallback(() => setLayout((prev) => (prev === "single" ? "split" : "single")), []);
  const toggleFade = useCallback(() => setFadeUnchanged((prev) => !prev), []);
  const toggleSync = useCallback(() => setSynced((prev) => !prev), []);

  const cliCommand = useMemo(() => {
    if (source.kind === "empty") return "";
    if (source.kind === "local") {
      return cliCommandFor({
        kind: "local",
        baseName: source.baseName,
        variantName: activeVariant?.fileName ?? "new.step",
      });
    }
    if (source.kind === "pr") {
      return cliCommandFor({ kind: "pr", preview: source.preview });
    }
    return cliCommandFor({ kind: "sample", name: source.id });
  }, [source, activeVariant]);

  const handleCopyCli = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      if (copyTextFallback(cliCommand)) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    }
  }, [cliCommand]);

  const setWipeClamped = useCallback((v: number) => setWipe(roundWipe(v)), []);

  const panelTabs: { id: PanelTab; label: string; count?: number }[] = [
    { id: "changes", label: "Changes", count: rows.length },
    { id: "parts", label: "All parts", count: totalPartsList.length },
    // The derived demo revisions have no result of their own to report.
    ...(!activeVariant || activeVariant.isDerivedPreview ? [] : [
      ...(activeVariant.report.bom.length && totalPartsList.length > 1 ? [{ id: "bom" as const, label: "BOM" }] : []),
      { id: "about" as const, label: "Report" },
    ]),
  ];
  const shownTab = panelTabs.some(tab => tab.id === panelTab) ? panelTab : "changes";

  // A link holds only a short list of hidden parts.
  const hiddenList = useMemo(() => [...hiddenKeys].join(","), [hiddenKeys]);
  const hiddenFits = hiddenKeys.size <= 24 && hiddenList.length <= 600;

  const shareUrl = useMemo(() => {
    if (typeof window === "undefined") return "";
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    const local = source.kind === "local" ? source : null;
    // What a link says about a visitor's own files stays behind the #, which no server receives.
    const params = local ? new URLSearchParams() : url.searchParams;

    if (source.kind === "sample") {
      params.set("sample", source.id);
      if (source.issue) url.hash = new URLSearchParams({ source: source.issue }).toString();
    } else if (source.kind === "pr") {
      params.set("preview", "1");
      url.hash = previewParams(source.preview).toString();
    } else {
      url.searchParams.set("files", "1");
      if (!local?.digests) return url.toString();
      params.set("pair", local.digests.join("-"));
      params.set("units", pairUnits(local));
      if (linkedIssue) params.set("source", linkedIssue);
    }

    params.set("layout", layout);
    params.set("mode", singleMode);
    params.set("fade", fadeUnchanged ? "1" : "0");
    params.set("sync", synced ? "1" : "0");
    if (layout === "single" && singleMode === "wipe") params.set("pos", String(wipe));
    if (shownTab !== "changes") params.set("tab", shownTab);
    if (sharedCamera) params.set("cam", sharedCamera.map(n => +n.toPrecision(6)).join(","));
    if (activeVariant) params.set("v", activeVariant.id);

    if (selected) {
      // The one in the panel comes first: earlier versions of this page read only that.
      for (const target of [selected, ...selection.slice(0, -1).filter((t) => t.variantId === selected.variantId)])
        params.append("sel", target.kind === "change" ? `c:${target.changeIndex}` : `p:${target.partKey}`);
      if (isolated) params.set("isolate", "1");
    }

    const customNamesForSource: Record<string, string> = {};
    const prefix = `${sourceKey}:`;
    for (const [k, val] of Object.entries(versionNames)) {
      if (k.startsWith(prefix) && val.trim()) {
        customNamesForSource[k.slice(prefix.length)] = val.trim();
      }
    }
    if (!local && Object.keys(customNamesForSource).length > 0) {
      params.set("names", JSON.stringify(customNamesForSource));
    }

    if (hiddenList && hiddenFits) params.set("hide", hiddenList);
    if (removedHidden) params.set("removed", "0");

    if (local) url.hash = params.toString();
    return url.toString();
  }, [source, linkedIssue, sharedCamera, shownTab, layout, singleMode, wipe, fadeUnchanged, synced, activeVariant, selected, selection, isolated, sourceKey, versionNames, hiddenList, hiddenFits, removedHidden]);

  const handleCopyShareLink = useCallback(async () => {
    if (!shareUrl) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(shareUrl);
      ok = true;
    } catch {
      ok = copyTextFallback(shareUrl);
    }

    if (ok) {
      setShareCopied(true);
      if (shareCopyTimerRef.current) window.clearTimeout(shareCopyTimerRef.current);
      shareCopyTimerRef.current = window.setTimeout(() => setShareCopied(false), 1800);
    } else {
      showToast("Could not copy link");
    }
  }, [shareUrl, showToast]);

  useLayoutEffect(() => {
    if (shareOpen) setSharedCamera(cameraRef.current?.() ?? null);
  }, [shareOpen]);

  // Keep the drawer's modal semantics in sync with the CSS breakpoint.
  useEffect(() => {
    const media = window.matchMedia("(max-width: 900px)");
    const sync = () => setDrawerViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const drawerOpen = drawerViewport && panelOpen && !!activeVariant && !filesOpen;
  useEffect(() => {
    if (drawerViewport && filesOpen) setPanelOpen(false);
  }, [drawerViewport, filesOpen]);
  useEffect(() => {
    if (!drawerOpen) return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = () => Array.from(panel.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
    )).filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0);
    focusable()[0]?.focus();
    const containFocus = (e: FocusEvent) => {
      // It lets go of the focus as soon as it starts to close.
      if (e.target instanceof Node && !panel.contains(e.target) && !panel.closest('[data-panel-settling="closed"]')) {
        focusable()[0]?.focus();
      }
    };
    const trapTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const controls = focusable();
      if (!controls.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("focusin", containFocus);
    panel.addEventListener("keydown", trapTab);
    return () => {
      document.removeEventListener("focusin", containFocus);
      panel.removeEventListener("keydown", trapTab);
      // A breakpoint change can leave the inspector and its focused control
      // visible. Only restore focus when that control is no longer usable.
      const active = document.activeElement;
      const visible = (el: Element | null | undefined) => el instanceof HTMLElement &&
        el !== document.body && el !== document.documentElement && el.isConnected &&
        el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible" &&
        !el.matches(":disabled") && !el.closest("[inert]");
      if (!document.querySelector(".studio-files-modal") && !visible(active)) {
        const trigger = panelTriggerRef.current;
        if (visible(trigger)) trigger?.focus();
      }
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!filesOpen) return;
    // Drag-and-drop and restored links can open Files without using its trigger.
    // Do not leave an underlying popup active while the dialog owns focus.
    setCatMenuOpen(false);
    setShareOpen(false);
    setShortcutsOpen(false);
    const modal = filesModalRef.current;
    if (!modal) return;
    const focusable = () => Array.from(modal.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'
    )).filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0);
    (modal.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? focusable()[0])?.focus();
    const containFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !modal.contains(event.target)) focusable()[0]?.focus();
    };
    const trapTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0], last = items[items.length - 1];
      if (first && last && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("focusin", containFocus);
    modal.addEventListener("keydown", trapTab);
    const stopGlide = glideHeight(modal);
    return () => {
      stopGlide();
      document.removeEventListener("focusin", containFocus);
      modal.removeEventListener("keydown", trapTab);
      filesTriggerRef.current?.focus();
    };
  }, [filesOpen]);

  // Open popup choices with focus on the current selection (or first item).
  useEffect(() => {
    if (catMenuOpen) {
      const menu = catMenuRef.current;
      (menu?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
        ?? menu?.querySelector<HTMLElement>('[role="option"]'))?.focus();
    }
  }, [catMenuOpen]);

  // The change list has independent buttons for expanding and unhiding rows.
  // Do not use listbox roles for that composite. Arrow keys move between the
  // main row buttons without activating a change.
  function moveRowFocus(e: React.KeyboardEvent<HTMLElement>, selector: string) {
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(selector));
    const index = buttons.indexOf(e.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    if (e.key === "ArrowDown") next = Math.min(index + 1, buttons.length - 1);
    else if (e.key === "ArrowUp") next = Math.max(index - 1, 0);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    else return;
    e.preventDefault();
    buttons[next]?.focus();
  }

  function moveTabFocus(e: React.KeyboardEvent<HTMLElement>) {
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = tabs.indexOf(e.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    if (e.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    else return;
    e.preventDefault();
    tabs[next]?.focus();
    tabs[next]?.click();
  }

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? "";
      const isField = tag === "input" || tag === "textarea" || tag === "select" || !!target?.isContentEditable;
      const isButton = tag === "button" || tag === "a";
      const interactive = !!target?.closest('button, a[href], input, textarea, select, [contenteditable="true"], [role="tab"], [role="option"], [role="slider"], [role="dialog"]');

      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (filesOpen) {
          e.preventDefault();
          return void setFilesOpen(false);
        }
        if (catMenuOpen) {
          setCatMenuOpen(false);
          catMenuRef.current?.querySelector<HTMLButtonElement>(".studio-cat-trigger")?.focus();
          return;
        }
        if (shareOpen) return void setShareOpen(false);
        if (shortcutsOpen) return void setShortcutsOpen(false);
        if (drawerOpen) return void hidePanel();
        if (selected || isolated) return void clearSelection();
        return;
      }

      if (isField || filesOpen || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (drawerOpen && interactive) return;
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && interactive) return;
      if (e.repeat && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;

      if (e.key === "/" || e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        setFilesOpen(false);
        setShareOpen(false);
        setCatMenuOpen(false);
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === studioActions.layout.key.toLowerCase()) {
        e.preventDefault();
        return void toggleLayout();
      }
      if (lower === studioActions.fade.key.toLowerCase()) {
        e.preventDefault();
        return void toggleFade();
      }
      if (lower === studioActions.hideRemoved.key.toLowerCase()) {
        e.preventDefault();
        return void toggleRemoved();
      }
      if (lower === studioActions.theme.key.toLowerCase()) {
        e.preventDefault();
        return void toggleTheme();
      }
      if (lower === studioActions.reset.key.toLowerCase()) {
        e.preventDefault();
        return void fitView();
      }
      if (lower === studioActions.pan.key.toLowerCase()) {
        e.preventDefault();
        return void setDragMode((m) => (m === "orbit" ? "pan" : "orbit"));
      }
      if (lower === studioActions.sync.key.toLowerCase() && layout === "split") {
        e.preventDefault();
        return void toggleSync();
      }
      if (lower === studioActions.isolate.key.toLowerCase() && selected) {
        e.preventDefault();
        return void setIsolated((v) => !v);
      }
      if (lower === studioActions.hide.key.toLowerCase() && selected) {
        e.preventDefault();
        return void toggleHideSelected();
      }

      if (e.key === studioActions.standard.key) {
        setLayout("single");
        setSingleMode("standard");
        return;
      }
      if (e.key === studioActions.wipe.key) {
        setLayout("single");
        setSingleMode("wipe");
        if (selected) autoAdjustWipeForTarget(selected, true);
        return;
      }
      if (e.key === studioActions.overlay.key) {
        setLayout("single");
        setSingleMode("overlay");
        return;
      }

      if (e.key === " " && !isButton && layout === "single" && (singleMode === "wipe" || singleMode === "overlay")) {
        e.preventDefault();
        return void flipRevision();
      }
      if (layout === "single" && singleMode === "wipe" && (e.key === "ArrowLeft" || e.key === "ArrowRight") && target?.getAttribute("role") !== "slider") {
        const step = e.shiftKey ? 5 : 1;
        e.preventDefault();
        setWipe((prev) => roundWipe(prev + (e.key === "ArrowRight" ? step : -step)));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    catMenuOpen,
    shareOpen,
    shortcutsOpen,
    filesOpen,
    drawerOpen,
    selected,
    isolated,
    clearSelection,
    toggleLayout,
    toggleFade,
    toggleRemoved,
    toggleSync,
    toggleTheme,
    fitView,
    toggleHideSelected,
    flipRevision,
    autoAdjustWipeForTarget,
    layout,
    singleMode,
  ]);

  // Drop-anywhere handlers (supports 2 files or 3+ multi-revision drop)
  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const dropped = [...e.dataTransfer.files];
    if (dropped.length > 5) {
      showToast("Choose one base and up to four revisions.");
      return;
    }
    if (dropped.length >= 2) {
      const base = dropped[0];
      const slots = dropped.slice(1).map((file, i) => ({ id: i + 1, file, customName: null, unit: linked?.heads[i] ?? defaults.head }));
      const baseUnit = linked?.base ?? defaults.base, options = linked?.options ?? localDefaults;
      setLocalBase(base);
      setBaseUnitDraft({ value: baseUnit });
      const baseNameDraft = { value: null };
      setLocalBaseNameDraft(baseNameDraft);
      setLocalOptions(options);
      setLocalNewSlots(slots);
      nextSlotIdRef.current = slots.length + 1;
      void runLocalMultiCompare(base, baseUnit, slots, options, baseNameDraft);
    } else if (dropped.length === 1) {
      setCompareError(null);
      if (!localBase) {
        setLocalBase(dropped[0]);
        setLocalBaseNameDraft(prev => ({ ...prev }));
      } else {
        const present = localNewSlots.filter(s => s.file);
        if (present.length >= 4) {
          showToast("Choose one base and up to four revisions.");
          return;
        }
        setLocalNewSlots([...present, { id: nextSlotIdRef.current++, file: dropped[0], customName: null, unit: linked?.heads[present.length] ?? defaults.head }]);
      }
      setFilesTab("local");
      setFilesOpen(true);
    }
  };

  const reportSample = source.kind === "sample" ? sampleByName(source.id === "gantry-3way" ? "gantry-review" : source.id) : undefined;
  const reportFormats = source.kind === "local" ? [ext(source.baseName), ext(activeVariant?.fileName ?? "")]
    : source.kind === "pr" ? Object.values(source.preview.files[source.preview.index]).map(ext) : ["step"];

  const flaggedBefore = useMemo(() => source.kind === "local" && source.digests ? readFlags(source.digests[0], decisionStorage()) : [], [source]);
  const earlierFlags = useMemo(() => source.kind === "local" && !!source.digests && hasEarlierFlags(source.digests[0], decisionStorage()), [source]);

  const heroAngle: [number, number, number] =
    STUDIO_SAMPLES.find((s) => s.id === sampleId)?.angle ?? [1, -1.4, 0.9];
  const palette = STUDIO_PALETTES[theme];
  const activeDecisions = decisions[activeVariant?.id ?? ""] ?? NO_DECISIONS;
  const selectedChanges = useMemo(() => new Set(selection.flatMap((target) =>
    target.kind === "change" && target.variantId === activeVariant?.id ? [target.changeIndex] : [])), [selection, activeVariant]);
  const selectedReviewId = selected?.kind === "change" && selected.variantId === activeVariant?.id
    ? selected.changeIndex : null;
  const review = useMemo(() => reviewProgress(
    rows.map(row => ({ i: row.i, uncertain: isUncertain(row) })),
    groupedChanges.flatMap(group => group.items.map(row => row.i)),
    activeDecisions,
    selectedReviewId,
  ), [rows, groupedChanges, activeDecisions, selectedReviewId]);
  const reviewSelectionAnnouncement = useMemo(() => {
    if (selection.length > 1) return `${selection.length} selected.`;
    if (selectedReviewId === null || !selectedRow) return "No change selected.";
    const group = groupedChanges.find(g => g.items.some(row => row.i === selectedReviewId));
    const instance = group && group.items.length > 1
      ? `, instance ${group.items.findIndex(row => row.i === selectedReviewId) + 1} of ${group.items.length}` : "";
    const state = activeDecisions[selectedReviewId];
    const uncertain = isUncertain(selectedRow);
    const status = [
      state === "investigate" ? "Flagged" : !uncertain && state === "accepted" ? "Approved" : "Unreviewed",
      uncertain ? "Needs verification" : "",
      !group ? "Outside current filter" : "",
    ].filter(Boolean).join(". ");
    return `Selected ${cleanDisplayName(partName(selectedRow))}${instance}. ${status}.`;
  }, [selection, selectedReviewId, selectedRow, groupedChanges, activeDecisions]);
  const reviewListRef = useRef<HTMLDivElement>(null);
  const pendingReviewScroll = useRef<{ variantId: string; id: number } | null>(null);
  const guidedReview = !!activeVariant && guidedScope === activeVariant;
  const guidedSides = guidedWipeSides(singleMode === "wipe", wipe, displayWipe);
  const guideEligibility = (id: number) => !activeVariant || activeVariant.isDerivedPreview ? "unavailable" :
    guidedEvidence(activeVariant.scene, activeVariant.report, id, hiddenKeys, identities, activeVariant.id, guidedSides);
  const guidedActive = guidedReview && layout === "single" && viewportReady && !loading && !progress &&
    (!guidedRequest || guideEligibility(guidedRequest.changeIndex) === "ready");
  useEffect(() => {
    // Do not keep the previous report and its mesh buffers alive after switching reviews.
    if (guidedScope && !guidedReview) setGuidedScope(null);
    if (guidedRequest && (!guidedReview || guidedRequest.variant !== activeVariant)) setGuidedRequest(null);
  }, [guidedReview, guidedScope, guidedRequest, activeVariant]);
  const guidedUnavailable = useCallback(() => showToast("Could not frame the affected parts in this view. Inspect the report and use the camera controls."), [showToast]);
  const navigateReview = (id: number | null) => {
    if (id === null || !activeVariant) return;
    const group = groupedChanges.find(g => g.items.some(row => row.i === id));
    if (!group) return;
    if (group.items.length > 1) {
      setExpandedGroups(prev => new Set(prev).add(group.key));
    }
    pendingReviewScroll.current = { variantId: activeVariant.id, id };
    // Free review leaves the camera and wipe alone. Framing is a separate,
    // explicitly enabled request bound to this exact installed report.
    setCopied(false);
    setDetailsOpen(false);
    setSelected({ kind: "change", variantId: activeVariant.id, changeIndex: id });
    if (guidedReview && layout === "single") {
      const evidence = guideEligibility(id);
      if (!viewportReady || loading || progress || evidence !== "ready") {
        showToast(evidence === "hidden" ? "Unhide the affected parts to frame this change." :
          evidence === "other_revision" ? "Move the wipe to the affected revision to frame this change." :
          "Framing unavailable. Inspect the change report and use the camera controls.");
      } else {
        if (activeVariant.scene.flat) setFocusKey(k => k + 1);
        else setGuidedRequest({ variant: activeVariant, changeIndex: id });
      }
    }
  };
  useEffect(() => {
    const pending = pendingReviewScroll.current;
    pendingReviewScroll.current = null;
    if (!pending || pending.variantId !== activeVariant?.id || pending.id !== selectedReviewId) return;
    const id = pending.id;
    const list = reviewListRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-review-change="${id}"]`);
    if (!list || !row) return;
    const bounds = list.getBoundingClientRect(), item = row.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [selectedReviewId, expandedGroups, activeVariant?.id]);

  const changed = useMemo(() => selectedRow?.cat === "geometry_modified" && selectedVariant && !selectedVariant.scene.flat
    ? changeSpots(selectedVariant.scene, selectedVariant.report, selectedRow.i) : null, [selectedRow, selectedVariant]);
  const shownSpot = focusSpot?.key === focusKey ? focusSpot.spot : null;
  const lookAt = (spot: Spot) => {
    if (spot === shownSpot) return setFocusSpot(null);
    setFocusSpot({ key: focusKey + 1, spot });
    setFocusKey(focusKey + 1);
    if (drawerViewport) hidePanel(); // it covers the model
  };

  const activeBounds = selectedVariant?.report.error_bounds;
  const bracketInfo = activeBounds ? SCALE_BRACKETS.find((b) => b.name === activeBounds.scaleBracket) : undefined;
  const inspectorRowFacts = selectedRow ? facts(selectedRow).filter((f) => !f.folded && !f.caveat).slice(0, 2) : [];
  const inspectorMetric = selectedRow && selectedVariant ? instanceMetric(selectedRow, selectedVariant.report) : "";
  const inspectorCat = selectedRow?.cat ?? (selected?.kind === "part" ? selected.category : undefined);
  const inspectorColor = studioColorFor(inspectorCat, theme);
  const several = selection.length > 1;
  const selectedChangeRows = selection.flatMap((t) =>
    t.kind === "change" ? rowsByVariant.get(t.variantId)?.find((row) => row.i === t.changeIndex) ?? [] : []);
  const inspectorTitle = selectedRow
    ? cleanDisplayName(partName(selectedRow))
    : selected?.kind === "part"
      ? cleanDisplayName(selected.name)
      : "";
  const inspectorSubtitle = selectedRow
    ? categoryShortLabel(selectedRow.cat)
    : selected?.kind === "part"
      ? selected.statusLabel
      : "";
  const inspectorPath = cleanAssemblyPath(
    selected?.kind === "part" ? selected.path : selectedRow?.assembly ?? "",
  );
  const bounds = useMemo(() => {
    if (selectedVariant?.scene.flat) return null; // it would measure the drawn line
    if (selected?.kind === "part" && selected.dimsMm.some((n) => n > 0)) {
      return { label: "Bounds (XYZ)", dims: selected.dimsMm };
    }
    if (selected?.kind === "change" && selectedVariant && selectedRow) {
      return selectedDimensions(selectedVariant, selectedRow.i);
    }
    return null;
  }, [selected, selectedVariant, selectedRow]);

  const filledNewSlots = localNewSlots.filter((s): s is LocalSlot & { file: File } => !!s.file);
  const filledNewFiles = filledNewSlots.map((s) => s.file);
  const installedLocal = source.kind === "local" && source.baseFile === localBase ? source : null;
  const basePickerName = localBaseNameDraft.value ?? (installedLocal ? versionNames[`${sourceKey}:__base__`] ?? "" : "");
  const slotPickerName = (slot: LocalSlot) => {
    if (slot.customName !== null) return slot.customName;
    const binding = installedLocal?.nameSlots.find(item => item.id === slot.id && item.file === slot.file);
    return binding ? versionNames[`${sourceKey}:${binding.variantId}`] ?? "" : "";
  };
  const pickedModel = [localBase, ...filledNewFiles].some(isModel);
  const customSettings = (pickedModel && localOptions.tolerance !== localDefaults.tolerance) ||
    ((needsCadPrecision(localBase) || filledNewFiles.some(needsCadPrecision)) && localOptions.precision !== localDefaults.precision) ||
    (canLackUnit(localBase) && localBaseUnit !== defaults.base) ||
    filledNewSlots.some(slot => canLackUnit(slot.file) && slot.unit !== defaults.head);
  let draftError = "";
  if (localBase && filledNewFiles.length) {
    try {
      localComparison(localBase, localBaseUnit, localNewSlots, localOptions);
    } catch (err) {
      draftError = err instanceof Error ? err.message : "Check comparison settings.";
    }
  }
  const unitHint = activeVariant?.unitFit && source.kind === "local"
    ? activeVariant.report.remarks?.find(remark => remark.kind === "check_files")
    : undefined;
  const unitRefit = activeVariant?.unitFit && unitHint && source.kind === "local"
    ? refitLocalBatch(source, activeVariant.id, activeVariant.unitFit) : null;

  const applyUnitRefit = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!unitRefit || !activeVariant?.unitFit || source.kind !== "local" ||
        loading || progress || compareAbortRef.current || decisionBindings.current.get(activeVariant.id)?.variant !== activeVariant) return;
    const keyboardTrigger = event.detail === 0 && document.activeElement === event.currentTarget
      ? event.currentTarget : undefined;
    const hint = activeVariant.unitFit;
    const target = source.nameSlots.find(slot => slot.variantId === activeVariant.id);
    const baseSnapshot = source.baseFile === localBase && source.baseUnit === localBaseUnit ? baseUnitDraft : null;
    const headSnapshot = localNewSlots.find(slot => target && slot.id === target.id && slot.file === target.file && slot.unit === target.unit);
    void runLocalMultiCompare(unitRefit.baseFile, unitRefit.baseUnit, unitRefit.slots, unitRefit.options, { value: null }, {
      variantId: activeVariant.id,
      keyboardTrigger,
      updatePicker: () => {
        // Update matching untouched units only. Do not consume other drafts,
        // replace picker files, or overwrite edits made during this request.
        if (hint.side === "base" && baseSnapshot) {
          setBaseUnitDraft(prev => prev === baseSnapshot ? { value: hint.unit } : prev);
        } else if (hint.side === "head" && headSnapshot) {
          setLocalNewSlots(prev => prev.map(slot => slot === headSnapshot ? { ...slot, unit: hint.unit } : slot));
        }
      },
    });
  };

  const paneCount = 1 + variants.length;
  const prPreview = source.kind === "pr" ? source.preview : null;
  const prPath = prPreview?.files[prPreview.index].next;
  const pinnedPrListing = !!prPreview && !prPreview.run && prPreview.files.length === 1 &&
    !!prPreview.total && parseInt(prPreview.total, 10) > 3;
  const versionSummary = variants.length > 0 ? variants.map((v) => getVariantLabel(v)).join(" · ") : "v1";
  const intakeName = source.kind === "sample" ? source.label
    : source.kind === "pr" ? source.preview.repo.split("/").at(-1) || source.preview.repo
    : source.kind === "local" ? cleanDisplayName(source.baseName) : "Choose files";
  const activeDisplayLabel = activeVariant ? getVariantLabel(activeVariant) : "v1";
  const resultOrigin = activeVariant?.isDerivedPreview
    ? "Demo revision derived in your browser: the carriage move only. No file was compared for it."
    : activeVariant?.report.mode !== "exact"
      ? null
      : source.kind === "sample" && source.id.startsWith("gantry")
        ? "Generated demo assembly. Prepared result from an exact STEP comparison."
        : "Prepared sample result from an exact STEP comparison.";
  // What limits a result stays above the changes. These notes sit under them.
  const resultNotes = activeVariant ? [
    activeVariant.isDerivedPreview ? null : resultOrigin,
    activeVariant.report.symmetric_spins > 0
      ? `Excluded rotations with fixed centres: ${activeVariant.report.symmetric_spins}. Symmetry was not checked.` : null,
  ].filter(note => note !== null) : [];

  const refLink: RefLink | null = useMemo(() => {
    if (source.kind === "pr") {
      return {
        label: `PR #${source.preview.pr}`,
        href: `https://github.com/${source.preview.repo}/pull/${source.preview.pr}`,
        title: `${source.preview.repo} pull request #${source.preview.pr}`,
      };
    }
    if (source.kind === "sample") {
      return source.issue ? issueRefLink(source.issue) : sampleRefLink(source.id);
    }
    return linkedIssue ? issueRefLink(linkedIssue) : null;
  }, [linkedIssue, source]);

  const exportActiveReview = (format: ReviewExportFormat) => {
    if (!activeVariant || loading || progress || source.kind === "empty") return;
    const { report, scene, fileName } = activeVariant;
    const notes = reportNotes(report);
    const variant = getVariantLabel(activeVariant);
    let title: string;
    if (source.kind === "local") {
      title = `${source.baseName} → ${fileName ?? activeVariant.subtitle}`;
      notes.push(`Revision: ${variant}`,
        `Report covers the base and revision ${variants.indexOf(activeVariant) + 1} of ${variants.length}.`);
      if (activeVariant.reviewSettings && fileName) {
        notes.push(...pairSettingsNotes(report, activeVariant.reviewSettings, source.baseName, fileName));
      }
    } else if (source.kind === "pr") {
      const pair = source.preview.files[source.preview.index];
      title = `${pair.old} → ${pair.next}`;
      if (activeVariant.reviewSettings) notes.push(...previewReviewNotes(source.preview, report, activeVariant.reviewSettings));
    } else {
      title = `${source.label} · ${variant}`;
      const sample = sampleByName(source.id === "gantry-3way" ? "gantry-review" : source.id);
      notes.push(`Sample source: ${sample.repo}`);
      if (activeVariant.isDerivedPreview) notes.push("Derived demonstration, not a separate source revision.");
      else if (sample.source !== "demo") notes.push(
        `Base: ${sample.base.path} @ ${sample.base.commit}`, `New: ${sample.head.path} @ ${sample.head.commit}`);
    }
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    downloadReview(reviewExport(format, { title, notes: [...new Set(notes)], report, scene },
      changeRows(report, scene, fileName), activeDecisions, githubLink(refLink?.href ?? ""), stamp));
  };

  // The files window and the empty stage say the same.
  const intakeNote = (
    <p className="studio-files-note">Files stay on this device.</p>
  );
  const intakeSamples = (
    <section className="studio-intake-samples" aria-label="Try a sample">
      <h4>Try a sample</h4>
      <ul onKeyDown={e => moveRowFocus(e, "button")}>
        {STUDIO_SAMPLES.filter(sample => !sample.unlisted).map(sample => {
          const active = source.kind === "sample" && source.id === sample.id;
          return (
            <li key={sample.id}>
              <button type="button" className="studio-intake-sample"
                aria-current={active || undefined}
                onClick={() => {
                  setFilesOpen(false);
                  openExample(sample.id);
                }}>
                <span>{sample.label}</span>
                {active && <span className="studio-intake-selected" aria-hidden="true"><IconCheck /></span>}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <div
      className="studio-root"
      data-studio-theme={prefsReady ? theme : undefined}
      data-pr-scope={!!prPreview}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* ── Row 1: Flush Docked Top Bar (48px) ── */}
      <header className="studio-topbar">
        <div className="studio-topbar-left">
          <StudioBrand />

          <span className="studio-divider-v" aria-hidden="true" />

          {source.kind === "sample" && <SampleMenu current={source.id} onOpen={openExample} />}

          <FilesTrigger
            ref={filesTriggerRef}
            name={source.kind === "sample" ? "Files" : intakeName}
            detail={activeVariant && (prPath ? prPath.split("/").at(-1) : `${baseDisplayName} → ${versionSummary}`)}
            aria-expanded={filesOpen}
            aria-label={prPath ? "Pull request files" : activeVariant ? `Files and versions (${intakeName}, ${versionSummary})` : "Files and versions"}
            title={prPath || "Open files, samples or pull requests"}
            onClick={() => {
              if (!filesOpen) setFilesTab(prPreview ? "pr" : "local");
              setFilesOpen((v) => !v);
              setShortcutsOpen(false);
              setShareOpen(false);
              setCatMenuOpen(false);
            }}
          />

          {refLink && (
            <a
              href={refLink.href}
              target="_blank"
              rel="noopener noreferrer"
              className="studio-pr-chip"
              title={refLink.title}
            >
              <span>{refLink.label}</span>
              <IconExternal />
            </a>
          )}
        </div>

        {/* Center cluster: fixed-width Layout switch */}
        <div className="studio-topbar-center">
          <div className="studio-layout-switch" role="group" aria-label="Viewport layout">
            <span className="studio-layout-indicator" data-layout={layout} aria-hidden="true" />
            <button
              type="button"
              className="studio-layout-btn"
              aria-pressed={layout === "single"}
              aria-label="Single view"
              onClick={() => setLayout("single")}
              title="Single view (L)"
            >
              <span className="studio-layout-full">Single view</span>
              <span className="studio-layout-short">Single</span>
            </button>
            <button
              type="button"
              className="studio-layout-btn"
              aria-pressed={layout === "split"}
              aria-label="Side by side"
              onClick={() => setLayout("split")}
              title="Side by side (L)"
            >
              <span className="studio-layout-full">
                Side by side{variants.length > 1 ? ` (${paneCount})` : ""}
              </span>
              <span className="studio-layout-short">
                Split{variants.length > 1 ? ` (${paneCount})` : ""}
              </span>
            </button>
          </div>
        </div>

        {/* Right cluster */}
        <div className="studio-topbar-right">
          <div ref={shareMenuRef}>
            <button
              type="button"
              className="studio-top-btn studio-share-btn"
              disabled={!activeVariant}
              aria-expanded={shareOpen}
              aria-haspopup="dialog"
              onClick={() => {
                setShareOpen((v) => !v);
                setShareCopied(false);
                setShortcutsOpen(false);
                setFilesOpen(false);
                setCatMenuOpen(false);
              }}
              aria-label="Share link"
              title="Share link"
            >
              <IconShare />
              <span className="studio-share-label">Share</span>
            </button>

            {shareOpen && (
              <div ref={leaves} className="studio-share-popover studio-popover-surface" role="dialog" aria-label="Share link">
                <div className="studio-share-head">
                  <span className="studio-popover-title">Share link</span>
                  <button
                    type="button"
                    className="studio-icon-close"
                    aria-label="Close share dialog"
                    onClick={() => setShareOpen(false)}
                  >
                    <IconX />
                  </button>
                </div>
                <div className="studio-share-row">
                  <input
                    type="text"
                    readOnly
                    className="studio-share-input"
                    value={shareUrl}
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="Shareable link"
                  />
                  <button
                    type="button"
                    className="studio-share-copy-btn"
                    data-copied={shareCopied || undefined}
                    onClick={() => void handleCopyShareLink()}
                  >
                    {shareCopied ? (
                      <>
                        <IconCheck />
                        <span>Copied</span>
                      </>
                    ) : (
                      <span>Copy link</span>
                    )}
                  </button>
                </div>
                {(source.kind !== "local" || source.digests) && !hiddenFits && (
                  <div className="studio-share-caption" role="status">
                    This link shows the {hiddenKeys.size} parts that you hid. They are too many for a link to keep.
                  </div>
                )}
                {source.kind === "local" && (
                  <>
                    <div className="studio-share-caption">
                      {source.digests ? "Holds this view, not your files. Send the files too." : "Opens the file picker. Files and view are not included."}
                    </div>
                    <label className="studio-share-issue">
                      GitHub issue or pull request
                      <input type="url" className="studio-share-input" placeholder="https://github.com/…" value={issue}
                        onChange={(e) => setIssue(e.target.value.trim())} />
                    </label>
                    {issue && !linkedIssue && <div className="studio-share-caption" role="status">Use a github.com issue or pull request link.</div>}
                  </>
                )}
                {source.kind === "pr" && source.preview.files.length > 3 && (
                  <div className="studio-share-caption">This link includes only the current file pair, pinned to these two commits.</div>
                )}
                <div className="studio-export-options">
                  <p>Download report · {activeDisplayLabel}</p>
                  <p className="studio-share-caption">Includes file names, active revision changes and review decisions. Saved locally.</p>
                  <div className="studio-export-actions">
                    <button type="button" disabled={!activeVariant || loading || !!progress} onClick={() => exportActiveReview("md")}>Save Markdown</button>
                    <button type="button" disabled={!activeVariant || loading || !!progress} onClick={() => exportActiveReview("json")}>Save JSON</button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <ThemeButton
            dark={theme === "dark"}
            onClick={toggleTheme}
            title={studioHint(studioActions.theme)}
            aria-label={studioActions.theme.label}
          />

          <div ref={shortcutsRef}>
            <button
              type="button"
              className="studio-top-btn is-icon-only studio-shortcuts-btn"
              aria-expanded={shortcutsOpen}
              aria-label="Keyboard shortcuts"
              title={studioHint(studioActions.shortcuts)}
              onClick={() => {
                setShortcutsOpen((v) => !v);
                setShareOpen(false);
                setFilesOpen(false);
                setCatMenuOpen(false);
              }}
            >
              <IconKeyboard />
            </button>

            {shortcutsOpen && (
              <div ref={leaves} className="studio-shortcuts-popover studio-popover-surface" role="dialog" aria-label="Keyboard shortcuts">
                <div className="studio-popover-title">Shortcuts</div>
                <div className="studio-shortcut-groups">
                  {SHORTCUT_GROUPS.map((group) => (
                    <div key={group.title} className="studio-shortcut-group">
                      <div className="studio-shortcut-group-title">{group.title}</div>
                      <div className="studio-shortcut-list">
                        {group.items.map((s) => (
                          <div key={s.label} className="studio-shortcut-row">
                            <span>{s.label}</span>
                            <kbd className="studio-kbd">{s.key === "Escape" ? "Esc" : s.key}</kbd>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="studio-top-btn"
            ref={panelTriggerRef}
            disabled={!activeVariant}
            aria-expanded={panelOpen && !!activeVariant}
            aria-label={panelOpen && activeVariant ? "Collapse inspector panel" : `Open inspector panel (${rows.length} changes)`}
            title={panelOpen && activeVariant ? "Collapse inspector" : "Open inspector"}
            onClick={() => panelOpen ? hidePanel() : setPanelOpen(true)}
          >
            <IconPanelRight />
            {!panelOpen && activeVariant && (
              <span className="studio-badge-count">{rows.length}</span>
            )}
          </button>
        </div>
      </header>

      {prPreview && <PrScope preview={prPreview} />}

      {/* ── Row 2: Docked Workspace ── */}
      <div
        className="studio-workspace"
        data-panel-open={panelOpen && !!activeVariant}
        style={panelWidth ? { "--panel-size": `${panelWidth}px` } as CSSProperties : undefined}
      >
        {/* Main Viewport Cell */}
        <main className="studio-viewport-area">
          {activeVariant?.scene.flat ? (
            <DrawingStage
              key={activeVariant.id}
              startCamera={startCamera}
              cameraRef={cameraRef}
              variant={activeVariant}
              identities={identities}
              theme={theme}
              layout={layout}
              singleMode={singleMode}
              overlayFocus={overlayFocus}
              fadeUnchanged={fadeUnchanged}
              wipe={displayWipe}
              onWipe={setWipeClamped}
              selection={selection}
              isolated={isolated}
              hiddenKeys={hiddenKeys}
              removedHidden={removedHidden}
              synced={synced}
              fitKey={fitKey}
              focusKey={focusKey}
              onReady={setViewportReady}
              onPickTarget={handleSelectTarget}
              onHover={setHoverInfo}
              labels={{ base: baseDisplayName, head: activeDisplayLabel }}
            />
          ) : variants.length > 0 && activeVariant ? (
            <StudioViewport
              startCamera={startCamera}
              cameraRef={cameraRef}
              variants={variants}
              activeVariantId={activeVariant.id}
              theme={theme}
              layout={layout}
              singleMode={singleMode}
              overlayFocus={overlayFocus}
              fadeUnchanged={fadeUnchanged}
              wipe={displayWipe}
              scrubbing={scrubbing}
              angle={heroAngle}
              selection={selection}
              isolated={isolated}
              hiddenKeys={hiddenKeys}
              removedHidden={removedHidden}
              synced={synced}
              dragMode={dragMode}
              fitKey={fitKey}
              focusKey={focusKey}
              focusSpot={focusSpot}
              guidedRequest={guidedRequest}
              guidedActive={guidedActive}
              onGuidedUnavailable={guidedUnavailable}
              onViewportReady={setViewportReady}
              onSelectVariant={handleSwitchVariant}
              onPickTarget={handleSelectTarget}
              onHover={setHoverInfo}
              baseName={baseDisplayName}
              variantLabels={variantLabelsMap}
              onRenameBase={(name) => setCustomVersionName(`${sourceKey}:__base__`, name)}
              onRenameVariant={(vid, name) => setCustomVersionName(`${sourceKey}:${vid}`, name)}
            />
          ) : (
            <div className="studio-stage-loading">
              {loadError ? (
                <div className="studio-stage-fallback-card studio-surface-bar">
                  <strong style={{ fontSize: "var(--ui-text-md)" }}>Could not load assembly</strong>
                  <span style={{ fontSize: "var(--ui-text-md)", color: "var(--studio-ink-2)" }}>{loadError}</span>
                </div>
              ) : progress ? null : loading ? (
                <LoadingBar>Loading assembly…</LoadingBar>
              ) : !filesOpen && (
                <div className="studio-stage-fallback-card studio-stage-empty studio-surface-bar">
                  <strong>Choose files to compare</strong>
                  {intakeNote}
                  <button type="button" className="studio-primary-btn" onClick={() => { setFilesTab("local"); setFilesOpen(true); }}>Choose files</button>
                  {intakeSamples}
                </div>
              )}
            </div>
          )}

          {/* Optical Wipe readout pill (only visible while actively scrubbing) */}
          {layout === "single" && singleMode === "wipe" && variants.length > 0 && (
            <div className="studio-wipe-readout studio-surface-bar" data-active={scrubbing} aria-hidden="true">
              <span>{baseDisplayName}</span>
              <span className="studio-mono">{formatWipe(displayWipe)}%</span>
              <span>{activeDisplayLabel}</span>
            </div>
          )}

          {/* Orthogonal Display Bar + Contextual Tray */}
          {(activeVariant || progress) && <VernierScrubber
            layout={layout}
            singleMode={singleMode}
            onSingleMode={(m) => {
              setSingleMode(m);
              if (m === "wipe" && selected) autoAdjustWipeForTarget(selected, true);
            }}
            overlayFocus={overlayFocus}
            onOverlayFocus={(f) => setOverlayFocus(f)}
            fadeUnchanged={fadeUnchanged}
            onToggleFade={toggleFade}
            removedHidden={removedHidden}
            onToggleRemoved={removedKeys.size > 0 ? toggleRemoved : undefined}
            synced={synced}
            onToggleSync={toggleSync}
            dragMode={dragMode}
            onToggleDragMode={activeVariant?.scene.flat ? undefined : () => setDragMode((m) => (m === "orbit" ? "pan" : "orbit"))}
            wipe={displayWipe}
            targetWipe={wipe}
            onWipe={setWipeClamped}
            onScrubChange={setScrubbing}
            onFitAll={fitView}
            baseLabel={baseDisplayName}
            activeLabel={activeDisplayLabel}
            hiddenCount={panelOpen ? 0 : hiddenKeys.size}
            onShowAllHidden={showAllHidden}
            empty={!activeVariant}
            progressMessage={progress}
            onCancelProgress={progress ? cancelCompare : undefined}
          />}
        </main>

        {/* Mobile/Tablet Drawer Backdrop */}
        {panelOpen && activeVariant && (
          <div
            className="studio-panel-backdrop"
            aria-hidden="true"
            onClick={hidePanel}
          />
        )}

        {activeVariant && (
          <PanelResizer ref={panelEdge} open={panelOpen} width={panelWidth} drawer={drawerViewport} onResize={setPanelWidth}
            onOpen={() => setPanelOpen(true)} onClose={() => setPanelOpen(false)} />
        )}

        {/* Docked Right Inspector Panel (340px desktop, slide-over drawer <= 900px) */}
        {panelOpen && activeVariant && (
          <aside ref={panelRef} className="studio-panel" role={drawerOpen ? "dialog" : undefined} aria-modal={drawerOpen || undefined} aria-label="Inspector">
            {/* Region 1: Panel Header */}
            <div className="studio-panel-header">
              <div className="studio-panel-tabs" role="tablist" aria-label="Inspector view" onKeyDown={moveTabFocus}>
                {panelTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={shownTab === tab.id}
                    tabIndex={shownTab === tab.id ? 0 : -1}
                    className="studio-panel-tab"
                    onClick={() => setPanelTab(tab.id)}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== undefined && <span className="studio-panel-tab-count">{tab.count}</span>}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="studio-icon-close"
                aria-label="Collapse inspector"
                title="Collapse inspector"
                onClick={hidePanel}
              >
                <IconX />
              </button>
            </div>

            {/* Revision switcher strip when multiple variants exist */}
            {variants.length > 1 && (
              <div className="studio-panel-revs" role="group" aria-label="Compare revision">
                {variants.map((v) => {
                  const vRows = rowsByVariant.get(v.id)?.length ?? 0;
                  const vLabel = getVariantLabel(v);
                  const isEditing = editingRevId === v.id;
                  return isEditing ? (
                    <input
                      key={v.id}
                      type="text"
                      className="studio-inline-rename-input is-rev-chip"
                      value={revDraftName}
                      maxLength={48}
                      autoFocus
                      aria-label={`Rename ${vLabel}`}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRevDraftName(e.target.value)}
                      onBlur={() => commitRevRename(v.id)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRevRename(v.id);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingRevId(null);
                        }
                      }}
                    />
                  ) : (
                    <div
                      key={v.id}
                      className="studio-panel-rev-wrap"
                      data-active={activeVariant.id === v.id || undefined}
                    >
                      <button
                        type="button"
                        className="studio-panel-rev-btn"
                        aria-pressed={activeVariant.id === v.id}
                        onClick={() => handleSwitchVariant(v.id)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setRevDraftName(vLabel);
                          setEditingRevId(v.id);
                        }}
                        title="Double-click to rename"
                      >
                        <span>{vLabel}</span>
                        <span className="studio-panel-rev-count">
                          · {vRows}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="studio-inline-rename-btn is-rev"
                        aria-label={`Rename ${vLabel}`}
                        title="Rename"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRevDraftName(vLabel);
                          setEditingRevId(v.id);
                        }}
                      >
                        <IconPencil />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Compact hidden parts restore strip */}
            {(hiddenKeys.size > 0 || removedHidden) && (
              <div className="studio-hidden-strip">
                <span className="studio-tabular">
                  {[removedHidden && "Removed parts hidden", hiddenKeys.size > 0 && `${hiddenKeys.size} hidden`].filter(Boolean).join(" · ")}
                </span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  className="studio-hidden-show-all"
                  onClick={() => { showAllHidden(); setHideRemoved(false); }}
                >
                  Show all
                </button>
              </div>
            )}

            {earlierLink && (
              <p className="studio-coverage-note" role="status">This earlier link uses change or part numbers that cannot be matched to this report. Select the changes and parts again.</p>
            )}

            {quarantinedDecisions && (
              <p className="studio-coverage-note" role="status">Earlier saved review decisions may have been assigned to the wrong changes. They remain on this device but are not restored. Review the changes again.</p>
            )}

            {/* Region 2 & 3: Changes Tab OR All Parts Tab */}
            {shownTab === "changes" ? (
              <>
                {categoryCounts.length > 0 && (
                  <div className="studio-filter-area">
                    <div className="studio-cat-spectrum" aria-hidden="true">
                      {categoryCounts.map(({ cat, count }) => (
                        <span
                          key={cat}
                          className="studio-cat-spectrum-seg"
                          style={{
                            flex: count,
                            background: palette[cat],
                            opacity: filterCat === "all" || filterCat === cat ? 1 : 0.25,
                          }}
                          title={`${categoryShortLabel(cat)}: ${count}`}
                        />
                      ))}
                    </div>
                    <div className="studio-filter-bar" ref={catMenuRef}>
                      <div className="studio-filter-left">
                        <button
                          type="button"
                          className="studio-cat-trigger"
                          aria-haspopup="listbox"
                          aria-expanded={catMenuOpen}
                          aria-label="Filter changes by category"
                          title={filterCat === "all" ? "All changes" : categoryShortLabel(filterCat)}
                          onClick={() => {
                            setCatMenuOpen((v) => !v);
                            setShareOpen(false);
                            setShortcutsOpen(false);
                            setFilesOpen(false);
                          }}
                        >
                          {filterCat === "all" ? (
                            <>
                              <span className="studio-cat-trigger-label">All changes</span>
                              <span className="studio-cat-trigger-count">{rows.length}</span>
                            </>
                          ) : (
                            <>
                              <span
                                className="studio-cat-swatch"
                                style={{ background: palette[filterCat] }}
                                aria-hidden="true"
                              />
                              <span className="studio-cat-trigger-label">{categoryShortLabel(filterCat)}</span>
                              <span className="studio-cat-trigger-count">
                                {categoryCounts.find((c) => c.cat === filterCat)?.count ?? 0}
                              </span>
                            </>
                          )}
                          <span className="studio-chevron" aria-hidden="true">
                            <IconChevronDown />
                          </span>
                        </button>

                        {filterCat !== "all" && (
                          <button
                            type="button"
                            className="studio-cat-clear"
                            aria-label="Clear category filter"
                            title="Show all changes"
                            onClick={() => {
                              setFilterCat("all");
                              setCatMenuOpen(false);
                            }}
                          >
                            <IconX />
                          </button>
                        )}

                        {catMenuOpen && (
                          <div
                            ref={leaves}
                            className="studio-cat-popover studio-popover-surface"
                            role="listbox"
                            aria-label="Change categories"
                            onKeyDown={e => moveRowFocus(e, '[role="option"]')}
                          >
                            <button
                              type="button"
                              role="option"
                              aria-selected={filterCat === "all"}
                              className="studio-cat-option"
                              onClick={() => {
                                setFilterCat("all");
                                setCatMenuOpen(false);
                                catMenuRef.current?.querySelector<HTMLButtonElement>(".studio-cat-trigger")?.focus();
                              }}
                            >
                              <span className="studio-cat-swatch-spacer" aria-hidden="true" />
                              <span className="studio-cat-option-label">All changes</span>
                              <span className="studio-cat-option-count">{rows.length}</span>
                              <span className="studio-cat-option-check" aria-hidden="true">
                                {filterCat === "all" ? <IconCheck /> : null}
                              </span>
                            </button>
                            {categoryCounts.map(({ cat, count }) => (
                              <button
                                key={cat}
                                type="button"
                                role="option"
                                aria-selected={filterCat === cat}
                                className="studio-cat-option"
                                title={categoryShortLabel(cat)}
                                onClick={() => {
                                  setFilterCat(cat);
                                  setCatMenuOpen(false);
                                  catMenuRef.current?.querySelector<HTMLButtonElement>(".studio-cat-trigger")?.focus();
                                }}
                              >
                                <span
                                  className="studio-cat-swatch"
                                  style={{ background: palette[cat] }}
                                  aria-hidden="true"
                                />
                                <span className="studio-cat-option-label">{categoryShortLabel(cat)}</span>
                                <span className="studio-cat-option-count">{count}</span>
                                <span className="studio-cat-option-check" aria-hidden="true">
                                  {filterCat === cat ? <IconCheck /> : null}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="studio-cat-quick" role="group" aria-label="Quick category filters">
                        {categoryCounts.slice(0, 4).map(({ cat, count }) => {
                          const label = categoryShortLabel(cat);
                          return (
                            <button
                              key={cat}
                              type="button"
                              className="studio-cat-quick-btn"
                              aria-pressed={filterCat === cat}
                              title={`Filter by ${label} (${count})`}
                              aria-label={`Filter by ${label} (${count})`}
                              onClick={() => setFilterCat((prev) => (prev === cat ? "all" : cat))}
                            >
                              <span
                                className="studio-cat-swatch"
                                style={{ background: palette[cat] }}
                                aria-hidden="true"
                              />
                              <span className="studio-cat-quick-count">{count}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {review.total > 0 && (
                  <section className="studio-review-progress" aria-label="Review progress">
                    <div className="studio-review-count" role="status">
                      <span><strong>{review.approved} of {review.total}</strong> approved · {review.unresolved} unresolved</span>
                      {(review.flagged > 0 || review.uncertain > 0) && (
                        <span className="studio-review-note">
                          {[
                            review.flagged > 0 ? `${review.flagged} flagged` : "",
                            review.uncertain > 0 ? `${review.uncertain} need verification` : "",
                          ].filter(Boolean).join(" · ")}
                        </span>
                      )}
                      {filterCat !== "all" && <span className="studio-review-note">{review.inView} unresolved in view</span>}
                    </div>
                    <div className="studio-review-nav" role="group" aria-label="Navigate unresolved changes">
                      <button type="button" aria-label="Previous unresolved change" aria-disabled={review.previous === null}
                        onClick={() => navigateReview(review.previous)}>← Prev</button>
                      <button type="button" aria-label="Next unresolved change" aria-disabled={review.next === null}
                        onClick={() => navigateReview(review.next)}>Next →</button>
                    </div>
                    <span className="sr-only studio-review-selection" role="status" aria-atomic="true">
                      {reviewSelectionAnnouncement}
                    </span>
                  </section>
                )}

                {earlierDecisions && (
                  <p className="studio-coverage-note" role="status">Earlier review decisions remain saved on this device, but cannot be matched to this report. Review the changes again.</p>
                )}
                {earlierFlags && (
                  <p className="studio-coverage-note">Earlier flags on the previous revision may be unreliable and are not shown. Review the changes again.</p>
                )}
                {flaggedBefore.length > 0 && (
                  <p className="studio-coverage-note">Flagged on the previous revision: {flaggedBefore.join(", ")}.</p>
                )}
                {resultOrigin && activeVariant.isDerivedPreview && <p className="studio-coverage-note studio-result-origin">{resultOrigin}</p>}
                {rows.length > 0 && activeVariant.report.coverage && (
                  <p className="studio-coverage-note">{coverageText(activeVariant.report)}</p>
                )}
                <div ref={reviewListRef} className="studio-list-scroll" role="group" aria-label="Detected changes" onKeyDown={e => moveRowFocus(e, ".studio-list-row, .studio-group-main-btn")}>
                  {unitRefit && unitHint && activeVariant.unitFit && (
                    <div className="studio-unit-fit" role="group" aria-label="Suggested units">
                      <p>{unitHint.text}</p>
                      <button type="button" className="studio-source-link" aria-disabled={loading || !!progress} onClick={applyUnitRefit}>
                        Compare with {activeVariant.unitFit.side === "base" ? source.kind === "local" && source.baseFile.name : activeVariant.fileName} in {unitNames[activeVariant.unitFit.unit]}
                      </button>
                      {variants.length > 1 && <p>{activeVariant.unitFit.side === "base" ? "The base unit changes for every pair." : "Only this revision’s unit changes."} All revisions are compared again.</p>}
                    </div>
                  )}
                  {groupedChanges.length === 0 ? (
                    <div className="studio-panel-empty">
                      {rows.length === 0 ? withoutChanges(activeVariant.report) : "No matching changes."}
                    </div>
                  ) : (
                    groupedChanges.map((group) => {
                      const rowColor = studioColorFor(group.cat, theme);
                      if (group.items.length === 1) {
                        const row = group.items[0];
                        const isSelected = selectedChanges.has(row.i);
                        const decision = activeDecisions[row.i];
                        const rowKeys = changeHideKeys(activeVariant, row.i, identities);
                        const isRowHidden = areHidden(rowKeys);
                        return (
                          <div key={row.i} className="studio-list-row-wrap" data-hidden={isRowHidden || undefined}>
                            <button
                              type="button"
                              aria-pressed={isSelected}
                              className="studio-list-row"
                              data-review-change={row.i}
                              onClick={(e) => handlePickRows([row.i], addsToSelection(e))}
                            >
                              <span className="studio-row-dot" style={{ background: rowColor }} aria-hidden="true" />
                              <span className="studio-row-main">
                                <span className="studio-row-name" title={group.displayName}>{group.displayName}</span>
                                <span className="studio-row-sub">
                                  {isRowHidden ? "Hidden" : categoryShortLabel(row.cat)}
                                </span>
                              </span>
                              <span className="studio-row-meta">
                                {group.metric && <span className="studio-row-delta">{group.metric}</span>}
                                {decision && (
                                  <span
                                    className="studio-decision-mark"
                                    data-state={decision}
                                    title={decision === "accepted" ? "Approved" : "Flagged"}
                                  >
                                    {decision === "accepted" ? <IconCheck /> : <IconFlag />}
                                  </span>
                                )}
                              </span>
                            </button>
                            {isRowHidden && (
                              <button
                                type="button"
                                className="studio-row-unhide"
                                title="Unhide"
                                aria-label={`Unhide ${group.displayName}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  unhideRow(rowKeys, () => handlePickRows([row.i], false));
                                }}
                              >
                                <IconEyeOff />
                              </button>
                            )}
                          </div>
                        );
                      }

                      const isExpanded = expandedGroups.has(group.key);
                      const instancePaths = isExpanded ? group.items.map((row) => cleanAssemblyPath(row.assembly)) : [];
                      const sharedPath = instancePaths.every((path) => path === instancePaths[0]) ? instancePaths[0] : "";
                      const instanceListId = `studio-instances-${group.items[0].i}`;
                      const isGroupHidden = (removedHidden || hiddenKeys.size > 0) &&
                        group.items.every((row) => areHidden(changeHideKeys(activeVariant, row.i, identities)));
                      const groupHasSelection = group.items.some((row) => selectedChanges.has(row.i));

                      return (
                        <div key={group.key} className="studio-group-wrap">
                          <div className="studio-group-row" data-selected={groupHasSelection || undefined} data-hidden={isGroupHidden || undefined} data-collapsed={!isExpanded || undefined}>
                            <button
                              type="button"
                              className="studio-group-main-btn"
                              aria-pressed={groupHasSelection}
                              onClick={(e) => handlePickRows((addsToSelection(e) ? group.items : group.items.slice(0, 1)).map((row) => row.i), addsToSelection(e))}
                            >
                              <span className="studio-row-dot" style={{ background: rowColor }} aria-hidden="true" />
                              <span className="studio-row-main">
                                <span className="studio-group-name">
                                  <span className="studio-row-name" title={group.displayName}>{group.displayName}</span>
                                  <span className="studio-instance-count" aria-label={`${group.items.length} instances`}>×{group.items.length}</span>
                                </span>
                                <span className="studio-row-sub">{isGroupHidden ? "Hidden" : categoryShortLabel(group.cat)}</span>
                              </span>
                              <span className="studio-row-meta">
                                {group.metric && <span className="studio-row-delta">{group.metric}</span>}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="studio-group-toggle"
                              aria-expanded={isExpanded}
                              aria-controls={isExpanded ? instanceListId : undefined}
                              aria-label={isExpanded ? `Collapse ${group.displayName} instances` : `Expand ${group.displayName} instances`}
                              onClick={() => toggleGroupExpand(group.key)}
                            >
                              <span className="studio-group-chevron" data-open={isExpanded || undefined}>
                                <IconChevronDown />
                              </span>
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="studio-group-children" id={instanceListId}>
                              {sharedPath && <div className="studio-instance-context" title={sharedPath}>{sharedPath}</div>}
                              {group.items.map((row, idx) => {
                                const isSelected = selectedChanges.has(row.i);
                                const decision = activeDecisions[row.i];
                                const instPath = instancePaths[idx];
                                const metric = instanceMetric(row, activeVariant.report);
                                const rowKeys = changeHideKeys(activeVariant, row.i, identities);
                                const isRowHidden = areHidden(rowKeys);
                                return (
                                  <div key={row.i} className="studio-list-row-wrap is-child" data-hidden={isRowHidden || undefined}>
                                    <button
                                      type="button"
                                      aria-pressed={isSelected}
                                      className="studio-list-row"
                                      data-review-change={row.i}
                                      onClick={(e) => handlePickRows([row.i], addsToSelection(e))}
                                    >
                                      <span className="studio-row-main">
                                        <span className="studio-row-name">Instance {idx + 1}</span>
                                        {(isRowHidden || (instPath && !sharedPath)) && (
                                          <span className="studio-row-sub" title={instPath}>{isRowHidden ? "Hidden" : instPath}</span>
                                        )}
                                      </span>
                                      <span className="studio-row-meta">
                                        {metric && <span className="studio-row-delta">{metric}</span>}
                                        {decision && (
                                          <span
                                            className="studio-decision-mark"
                                            data-state={decision}
                                            title={decision === "accepted" ? "Approved" : "Flagged"}
                                          >
                                            {decision === "accepted" ? <IconCheck /> : <IconFlag />}
                                          </span>
                                        )}
                                      </span>
                                    </button>
                                    {isRowHidden && (
                                      <button
                                        type="button"
                                        className="studio-row-unhide"
                                        title="Unhide"
                                        aria-label={`Unhide ${group.displayName} instance ${idx + 1}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          unhideRow(rowKeys, () => handlePickRows([row.i], false));
                                        }}
                                      >
                                        <IconEyeOff />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
                {(review.total > 0 || resultNotes.length > 0) && (
                  <div className="studio-list-foot">
                    {review.total > 0 && layout === "single" && (
                      <label className="studio-guided-review">
                        <input type="checkbox" checked={guidedReview} disabled={!viewportReady || loading || !!progress}
                          onChange={event => setGuidedScope(event.target.checked ? activeVariant : null)}
                          aria-describedby={guidedReview ? "studio-guided-description" : undefined} />
                        <span>Frame on Prev / Next</span>
                      </label>
                    )}
                    {review.total > 0 && layout === "single" && guidedReview && (
                      <span id="studio-guided-description" className="studio-review-note">
                        Frames whole parts, not single edits. Wipe and hidden parts can still cover the change.
                      </span>
                    )}
                    {resultNotes.length > 0 && (
                      <details className="studio-result-notes" open={rows.length === 0}>
                        <summary>Notes on this result ({resultNotes.length}) <IconChevronDown /></summary>
                        {resultNotes.map(note => (
                          <p key={note} className={`studio-coverage-note${note === resultOrigin ? " studio-result-origin" : ""}`}>{note}</p>
                        ))}
                      </details>
                    )}
                  </div>
                )}
              </>
            ) : shownTab === "bom" ? (
              <div className="studio-report-panel"><BomPanel report={activeVariant.report} /></div>
            ) : shownTab === "about" ? (
              <div className="studio-report-panel px-4">
                <AboutPanel report={activeVariant.report} sample={reportSample} formats={reportFormats}
                  several={totalPartsList.length > 1} notes={[...new Set(reportNotes(activeVariant.report))]} />
              </div>
            ) : (
              <>
                <div className="studio-search-wrap">
                  <div className="studio-search-box">
                    <input
                      type="search"
                      className="studio-search-input"
                      placeholder="Filter parts or path…"
                      value={partSearch}
                      onChange={(e) => setPartSearch(e.target.value)}
                      aria-label="Filter all parts"
                    />
                    {partSearch && (
                      <button
                        type="button"
                        className="studio-search-clear"
                        aria-label="Clear search"
                        onClick={() => setPartSearch("")}
                      >
                        <IconX />
                      </button>
                    )}
                  </div>
                  {trimmedSearch && (
                    <div className="studio-search-caption">
                      {filteredPartsList.length} matching
                    </div>
                  )}
                </div>

                <div className="studio-list-scroll" role="group" aria-label="All parts in assembly" onKeyDown={e => moveRowFocus(e, ".studio-list-row")}>
                  {filteredPartsList.length === 0 ? (
                    <div className="studio-panel-empty">No matching parts.</div>
                  ) : (
                    filteredPartsList.map((item) => {
                      const isHidden = areHidden([item.partKey]);
                      const isSelected = selection.some((target) => target.kind === "part" && target.partKey === item.partKey);
                      const dotColor = studioColorFor(item.category, theme);
                      const matchedViaPath =
                        !!trimmedSearch &&
                        !item.displayName.toLowerCase().includes(trimmedSearch) &&
                        !item.statusLabel.toLowerCase().includes(trimmedSearch) &&
                        item.cleanPath.length > 0;
                      return (
                        <div key={item.partKey} className="studio-list-row-wrap" data-hidden={isHidden || undefined}>
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            className="studio-list-row"
                            onClick={(e) => handlePickPartFromList(item, addsToSelection(e))}
                          >
                            <span className="studio-row-dot" style={{ background: dotColor }} aria-hidden="true" />
                            <span className="studio-row-main">
                              <span className="studio-row-name">{item.displayName}</span>
                              <span className="studio-row-sub">
                                {isHidden
                                  ? "Hidden"
                                  : matchedViaPath
                                    ? item.cleanPath
                                    : item.statusLabel}
                              </span>
                            </span>
                          </button>
                          {isHidden && (
                            <button
                              type="button"
                              className="studio-row-unhide"
                              title="Unhide"
                              aria-label={`Unhide ${item.displayName}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                unhideRow([item.partKey], () => handlePickPartFromList(item, false));
                              }}
                            >
                              <IconEyeOff />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* Region 4: Integrated Selected-Part Inspector Section */}
            {selected && selectedVariant && (
              <section className="studio-inspector" aria-label="Selected part details">
                <div className="studio-inspector-head">
                  <span className="studio-row-dot" style={{ background: inspectorColor }} aria-hidden="true" />
                  <div style={{ minWidth: 0 }}>
                    <h2 className="studio-inspector-title">{several ? `${selection.length} selected` : inspectorTitle}</h2>
                    <div className="studio-inspector-sub">{several ? `Last: ${inspectorTitle}` : inspectorSubtitle}</div>
                  </div>
                  <button
                    type="button"
                    className="studio-icon-close"
                    onClick={clearSelection}
                    aria-label={studioActions.clear.label}
                    title={studioHint(studioActions.clear)}
                  >
                    <IconX />
                  </button>
                </div>

                {!several && inspectorPath && <div className="studio-inspector-path">{inspectorPath}</div>}

                {!several && bounds && (
                  <div className="studio-inspector-metric">
                    <span className="studio-inspector-metric-label">{bounds.label}</span>
                    <span>{bounds.dims.map(fmtNum).join(" × ")} mm</span>
                  </div>
                )}

                {!several && selectedRow && inspectorMetric && (
                  <div className="studio-inspector-metric">
                    <span className="studio-inspector-metric-label">Change</span>
                    <span>{inspectorMetric}</span>
                  </div>
                )}

                {!several && inspectorRowFacts.length > 0 && (
                  <div className="studio-inspector-facts">
                    {inspectorRowFacts.map((f, idx) => (
                      <div key={idx}>{f.text}</div>
                    ))}
                  </div>
                )}

                {!several && !!changed?.spots.length && (
                  <div className="studio-spots" role="group" aria-label="Changed spots">
                    <span className="studio-inspector-metric-label">
                      {changed.omitted ? "Largest changed spots" : `${changed.spots.length} changed spot${changed.spots.length > 1 ? "s" : ""} found`}
                    </span>
                    <div className="studio-spots-list">
                      {changed.spots.map((spot, i) => (
                        <button
                          key={i}
                          type="button"
                          className="studio-action-btn"
                          aria-label={`Show changed spot ${i + 1}`}
                          aria-pressed={spot === shownSpot}
                          onClick={() => lookAt(spot)}
                        >
                          {i + 1}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Equal-width Action Grid Row 1 */}
                <div className="studio-action-grid-3">
                  <button
                    type="button"
                    className="studio-action-btn"
                    aria-pressed={isolated}
                    onClick={() => setIsolated((v) => !v)}
                    title={studioHint(studioActions.isolate)}
                  >
                    <IconIsolate />
                    <span>{studioActions.isolate.label}</span>
                  </button>
                  <button
                    type="button"
                    className="studio-action-btn"
                    onClick={toggleHideSelected}
                    aria-label={isSelectedHidden ? "Unhide selected" : "Hide selected"}
                    title={isSelectedHidden ? "Unhide selected (H)" : "Hide selected (H)"}
                  >
                    {isSelectedHidden ? <IconEye /> : <IconEyeOff />}
                    <span>{isSelectedHidden ? "Unhide" : "Hide"}</span>
                  </button>
                  <button
                    type="button"
                    className="studio-action-btn"
                    onClick={fitView}
                    title={studioHint(studioActions.reset)}
                  >
                    <IconFit />
                    <span>{studioActions.reset.label}</span>
                  </button>
                </div>

                {/* Equal-width Action Grid Row 2 (Decisions) */}
                {selectedChangeRows.length > 0 && (
                  <div className="studio-action-grid-2">
                    <button
                      type="button"
                      className="studio-action-btn"
                      data-decision="accepted"
                      disabled={selectedChangeRows.some(isUncertain) || loading || !!progress}
                      aria-pressed={decided("accepted")}
                      onClick={() => decide("accepted")}
                    >
                      <IconCheck />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      className="studio-action-btn"
                      data-decision="investigate"
                      disabled={loading || !!progress}
                      aria-pressed={decided("investigate")}
                      onClick={() => decide("investigate")}
                    >
                      <IconFlag />
                      <span>Flag</span>
                    </button>
                  </div>
                )}

                {/* Accessible Collapsible Engineering Details */}
                {!several && selectedRow && (
                  <div className="studio-details">
                    <button
                      type="button"
                      className="studio-details-trigger"
                      aria-expanded={detailsOpen}
                      aria-controls="studio-eng-details"
                      onClick={() => setDetailsOpen((v) => !v)}
                    >
                      <span>Engineering details</span>
                      <span className="studio-group-chevron" data-open={detailsOpen || undefined}>
                        <IconChevronDown />
                      </span>
                    </button>

                    {detailsOpen && (
                      <div id="studio-eng-details" className="studio-details-body">
                        <dl className="studio-kv">
                          <dt>Comparison mode</dt>
                          <dd>{selectedVariant.isDerivedPreview ? "not compared (derived demo)" : selectedVariant.report.mode}</dd>
                          {activeBounds?.precisionTier && (
                            <>
                              <dt>Precision tier</dt>
                              <dd>{activeBounds.precisionTier}</dd>
                            </>
                          )}
                          {activeBounds?.tessellationDeflectionMm !== undefined && (
                            <>
                              <dt>Tessellation deflection</dt>
                              <dd>{precisionMm(activeBounds.tessellationDeflectionMm)}</dd>
                            </>
                          )}
                          {bracketInfo && (
                            <>
                              <dt>Scale bracket</dt>
                              <dd>{bracketInfo.label}</dd>
                            </>
                          )}
                          {(activeBounds?.significanceThresholdMm ?? selectedVariant.report.threshold_mm) !== undefined && (
                            <>
                              <dt>Review threshold</dt>
                              <dd>{precisionMm(activeBounds?.significanceThresholdMm ?? selectedVariant.report.threshold_mm)}</dd>
                            </>
                          )}
                          {activeBounds && (
                            <>
                              <dt>Coordinate roundoff</dt>
                              <dd>{precisionMm(activeBounds.sourcePrecisionMm)}</dd>
                              <dt>Numerical noise</dt>
                              <dd>{precisionMm(activeBounds.numericalErrorMm)}</dd>
                            </>
                          )}
                        </dl>

                        <div className="studio-cli-box">
                          <div className="studio-cli-head">
                            <span className="studio-cli-label">CLI command</span>
                            <button type="button" className="studio-copy-btn" onClick={handleCopyCli}>
                              {copied ? "Copied" : "Copy"}
                            </button>
                          </div>
                          <pre className="studio-cli-pre" tabIndex={0}>
                            <code>{cliCommand}</code>
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}
          </aside>
        )}
      </div>

      <StudioHoverTip ref={hoverTipRef} />

      {/* ── Centered Files & Versions Modal ── */}
      {filesOpen && (
        <div
          ref={leaves}
          className="studio-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            // Not on the second click of a double click on the button that opened the window.
            if (e.target === e.currentTarget && e.detail < 2) setFilesOpen(false);
          }}
        >
          <div
            className="studio-files-modal studio-popover-surface"
            ref={filesModalRef}
            role="dialog"
            aria-modal="true"
            aria-label="Files and versions"
          >
            <div className="studio-files-head">
              <h3>Files &amp; versions</h3>
              <button
                type="button"
                className="studio-icon-close"
                aria-label="Close modal"
                onClick={() => setFilesOpen(false)}
              >
                <IconX />
              </button>
            </div>

            <div className="studio-modal-tabs" role="tablist" aria-label="Source type" onKeyDown={moveTabFocus}>
              <button
                type="button"
                role="tab"
                aria-selected={filesTab === "local"}
                tabIndex={filesTab === "local" ? 0 : -1}
                className="studio-panel-tab"
                onClick={() => setFilesTab("local")}
              >
                Local files
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filesTab === "pr"}
                tabIndex={filesTab === "pr" ? 0 : -1}
                className="studio-panel-tab"
                onClick={() => setFilesTab("pr")}
              >
                Pull request
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filesTab === "recent"}
                tabIndex={filesTab === "recent" ? 0 : -1}
                className="studio-panel-tab"
                onClick={() => setFilesTab("recent")}
              >
                Recent
              </button>
            </div>

            {/* The head and tabs stay while this part changes. A new tab starts new: at the top, faded in. */}
            <div className="studio-files-body" key={filesTab}>
              {filesTab === "local" ? (
                <>
                  {intakeNote}
                  {recentLocal && (
                    <p className="studio-source-note" role="status">
                      Choose <strong>{recentLocal.title}</strong> again, then {recentLocal.files.join(", ")}.
                    </p>
                  )}
                  {linked?.digests && (
                    <p className="studio-source-note" role="status">
                      Choose the files of this link, in the same order, to restore its view.{" "}
                      <button type="button" className="studio-source-link" onClick={() => { setLinked(null); setCompareError(null); }}>Ignore the link</button>
                    </p>
                  )}
                  <div className="studio-file-list">
                    <div className="studio-file-row is-with-name">
                      <input
                        type="text"
                        className="studio-slot-name-input"
                        aria-label="Base version name"
                        placeholder="Original"
                        maxLength={48}
                        value={basePickerName}
                        onChange={(e) => setLocalBaseNameDraft({ value: e.target.value })}
                      />
                      <label className="studio-file-slot" data-filled={!!localBase}>
                        <input
                          type="file"
                          accept={localFileAccept}
                          className="sr-only"
                          aria-label="Base file"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            setLocalBase(file);
                            e.target.value = "";
                            setLocalBaseNameDraft(prev => ({ ...prev }));
                            if (localBase) setBaseUnitDraft({ value: defaults.base });
                            setCompareError(null);
                          }}
                        />
                        <span className="studio-file-slot-name">
                          {localBase ? localBase.name : "Base file"}
                        </span>
                      </label>
                    </div>

                    {localNewSlots.map((slot, idx) => (
                      <div
                        key={slot.id}
                        className={`studio-file-row is-with-name${localNewSlots.length > 1 ? " is-removable" : ""}`}
                      >
                        <input
                          type="text"
                          className="studio-slot-name-input"
                          aria-label={`v${idx + 1} version name`}
                          placeholder={`v${idx + 1}`}
                          maxLength={48}
                          value={slotPickerName(slot)}
                          onChange={(e) => {
                            const val = e.target.value;
                            setLocalNewSlots((prev) => prev.map((s) => (s.id === slot.id ? { ...s, customName: val } : s)));
                          }}
                        />
                        <label className="studio-file-slot" data-filled={!!slot.file}>
                          <input
                            type="file"
                            accept={localFileAccept}
                            className="sr-only"
                            aria-label={`v${idx + 1} file`}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              e.target.value = "";
                              setLocalNewSlots((prev) => prev.map((s) => (s.id === slot.id ? replaceLocalFile(s, f) : s)));
                              setCompareError(null);
                            }}
                          />
                          <span className="studio-file-slot-name">
                            {slot.file ? slot.file.name : `v${idx + 1} file`}
                          </span>
                        </label>
                        {localNewSlots.length > 1 && (
                          <button
                            type="button"
                            className="studio-file-remove"
                            aria-label={`Remove v${idx + 1}`}
                            onClick={() => {
                              setLocalNewSlots((prev) => prev.filter((s) => s.id !== slot.id));
                              setCompareError(null);
                            }}
                          >
                            <IconX />
                          </button>
                        )}
                      </div>
                    ))}

                    {localNewSlots.length < 4 && (
                      <button
                        type="button"
                        className="studio-add-ver-btn"
                        onClick={() => setLocalNewSlots((prev) => [...prev, { id: nextSlotIdRef.current++, file: null, customName: null, unit: defaults.head }])}
                      >
                        <IconPlus />
                        <span>Add version</span>
                      </button>
                    )}
                  </div>

                  {(pickedModel || [localBase, ...filledNewFiles].some(canLackUnit)) && (
                    <details className="studio-comparison-settings">
                      <summary>Comparison settings{customSettings ? " · Custom" : ""}</summary>
                      <fieldset disabled={!!progress}>
                        <p className="studio-source-note">Choose the same files and settings to restore saved decisions.</p>
                        {canLackUnit(localBase) && (
                          <label>Base file units{unlessStated(localBase)}
                            <select value={localBaseUnit} onChange={e => { setBaseUnitDraft({ value: e.target.value as Unit }); setCompareError(null); }}>
                              {Object.keys(units).map(unit => <option key={unit}>{unit}</option>)}
                            </select>
                          </label>
                        )}
                        {localNewSlots.map((slot, index) => canLackUnit(slot.file) && (
                          <label key={slot.id}>v{index + 1} file units{unlessStated(slot.file)}
                            <select value={slot.unit} onChange={e => {
                              const unit = e.target.value as Unit;
                              setLocalNewSlots(prev => prev.map(s => s.id === slot.id ? { ...s, unit } : s));
                              setCompareError(null);
                            }}>
                              {Object.keys(units).map(unit => <option key={unit}>{unit}</option>)}
                            </select>
                          </label>
                        ))}
                        <label>Surface threshold (mm)
                          <input type="number" min="0.001" max="100" step="any"
                            value={Number.isFinite(localOptions.tolerance) ? localOptions.tolerance : ""}
                            onChange={e => {
                              const tolerance = e.target.valueAsNumber;
                              setLocalOptions(prev => ({ ...prev, tolerance }));
                              setCompareError(null);
                            }} />
                        </label>
                        {(needsCadPrecision(localBase) || filledNewFiles.some(needsCadPrecision)) && (
                          <label>CAD precision
                            <select value={localOptions.precision} onChange={e => {
                              const precision = e.target.value as LocalOptions["precision"];
                              setLocalOptions(prev => ({ ...prev, precision }));
                              setCompareError(null);
                            }}>
                              <option value="auto">Auto (recommended)</option>
                              <option value="ultra">Ultra (0.01 mm)</option>
                              <option value="high">High (0.02 mm)</option>
                              <option value="standard">Standard (0.1 mm)</option>
                              <option value="coarse">Coarse (0.25 mm)</option>
                            </select>
                          </label>
                        )}
                        <p className="studio-source-note">Precision controls tessellation and does not guarantee accuracy.</p>
                        <button type="button" className="studio-source-link" onClick={() => {
                          setBaseUnitDraft({ value: defaults.base });
                          setLocalNewSlots(prev => prev.map(slot => ({ ...slot, unit: defaults.head })));
                          setLocalOptions(localDefaults);
                          setCompareError(null);
                        }}>Reset comparison settings</button>
                      </fieldset>
                    </details>
                  )}

                  {(compareError || draftError) && <div className="studio-error-line" role="alert">{compareError || draftError}</div>}

                  <button
                    type="button"
                    className="studio-primary-btn"
                    disabled={!localBase || filledNewFiles.length === 0 || !!progress || !!draftError}
                    onClick={() => {
                      if (localBase && filledNewFiles.length > 0) {
                        void runLocalMultiCompare(localBase, localBaseUnit, localNewSlots, localOptions, localBaseNameDraft);
                      }
                    }}
                  >
                    {progress
                      ? "Comparing…"
                      : filledNewFiles.length > 1
                        ? `Compare ${filledNewFiles.length + 1} versions`
                        : "Compare"}
                  </button>
                  <details className="studio-comparison-limits">
                    <summary>Comparison limits</summary>
                    <p>STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, expanded Xacro and basic DXF. Up to 100 MB each, or about 200 MB for binary STL.</p>
                    <BrowserLimits formats={LOCAL_FORMATS} />
                  </details>
                  {intakeSamples}
                </>
              ) : filesTab === "pr" ? (
                <div className="studio-pr-pane">
                  <input
                    type="url"
                    className="studio-search-input"
                    placeholder="https://github.com/owner/repo/pull/123"
                    aria-label="GitHub pull request URL"
                    value={prUrlInput}
                    onChange={(e) => setPrUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleLoadPrUrl();
                      }
                    }}
                  />

                  <p className="studio-source-note">Choose a changed file from a public pull request. Added and deleted files stay in the GitHub diff. For private repositories, use local files.</p>

                  {prPreview && (
                    <div className="studio-pr-files">
                      <label htmlFor="studio-pr-file">File to compare</label>
                      <select
                        id="studio-pr-file"
                        value={prPreview.index}
                        disabled={!!progress}
                        aria-describedby={`studio-pr-file-note${pinnedPrListing ? " studio-pr-route-note" : ""}`}
                        onChange={(event) => void loadPrPreview({ ...prPreview, index: Number(event.target.value) })}
                      >
                        {prPreview.files.map((file, index) => (
                          <option key={file.next} value={index}>{file.next}</option>
                        ))}
                      </select>
                      <p id="studio-pr-file-note" className="studio-source-note">
                        {previewNote(prPreview) || `${prPreview.files.length} comparable ${prPreview.files.length === 1 ? "file" : "files"}.`}
                      </p>
                      {prPreview.files.length > 3 && <p className="studio-source-note">A shared link includes only the selected pair at these commits.</p>}
                      {pinnedPrListing && <p id="studio-pr-route-note" className="studio-source-note">Only this pinned pair is listed. Reopen the PR to see the others.</p>}
                      <a className="studio-source-link" href={`https://github.com/${prPreview.repo}/pull/${prPreview.pr}/files`}>See all changed files on GitHub <IconExternal /></a>
                    </div>
                  )}

                  {prError && <div className="studio-error-line">{prError}</div>}

                  <button
                    type="button"
                    className="studio-primary-btn"
                    disabled={!prUrlInput.trim() || !!progress}
                    onClick={() => void handleLoadPrUrl()}
                  >
                    {progress ? "Loading…" : "Open pull request"}
                  </button>
                </div>
              ) : (
                <section className="studio-recent" aria-label="Recent comparisons">
                  <p className="studio-source-note">Saved in this browser. Local files must be selected again.</p>
                  {recent.length ? (
                    <>
                      <ul>
                        {recent.map((review) => (
                          <li key={review.key}>
                            <button
                              type="button"
                              className="studio-recent-review"
                              title={review.files.join("\n")}
                              onClick={() => {
                                if (review.kind === "pr") {
                                  void loadPrPreview(withOmitted(parsePreview(new URLSearchParams(review.params))));
                                } else {
                                  setRecentLocal(review);
                                  setLinked(null);
                                  setLocalBase(null);
                                  setLocalBaseNameDraft({ value: null });
                                  setBaseUnitDraft({ value: defaults.base });
                                  setLocalOptions(localDefaults);
                                  setCompareError(null);
                                  setLocalNewSlots(review.files.slice(0, 4).map(() => ({ id: nextSlotIdRef.current++, file: null, customName: null, unit: defaults.head })));
                                  setFilesTab("local");
                                }
                              }}
                            >
                              <span>{review.title}</span>
                              <time dateTime={new Date(review.viewedAt).toISOString()}>{new Date(review.viewedAt).toLocaleDateString()}</time>
                              <small>{review.files.map((path) => path.split("/").at(-1)).join(", ")}</small>
                            </button>
                          </li>
                        ))}
                      </ul>
                      <button type="button" className="studio-source-link" onClick={() => {
                        clearRecentReviews();
                        recentRef.current = [];
                        setRecent([]);
                        setRecentLocal(null);
                      }}>Clear recent comparisons</button>
                    </>
                  ) : <p className="studio-source-note">No recent comparisons.</p>}
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Brief quiet toast */}
      {toast && (
        <div ref={leaves} className="studio-toast studio-surface-bar" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      {/* ── Drop-Anywhere Architectural Frame ── */}
      {dragActive && (
        <div ref={leaves} className="studio-drop-overlay" aria-hidden="true">
          <div className="studio-drop-card studio-surface-bar">
            <div className="studio-drop-title">Drop CAD files to compare</div>
          </div>
        </div>
      )}
    </div>
  );
}
