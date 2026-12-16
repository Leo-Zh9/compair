import "./style.css";
import { compareFiles, loadIndex, loadSample } from "./data.ts";
import { Viewer } from "./viewer.ts";
import type { ViewMode } from "./viewer.ts";
import { COLOR, LABEL, PRIORITY } from "./types.ts";
import type { BOMLine, Category, Change, Report, SampleInfo, Scene, Side } from "./types.ts";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string | null | undefined)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else el.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) el.append(k);
  return el;
}

const fmt = (v: number, digits = 1) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const short = (sha: string) => sha.slice(0, 7);

function swatch(cat: Category) {
  const s = h("span", { class: "sw" });
  s.style.background = COLOR[cat] ?? "#d1d5db";
  return s;
}

// ---------------------------------------------------------------- state

let viewer: Viewer | null = null;
let current: { report: Report; scene: Scene; sample?: SampleInfo } | null = null;
let filter = "default";
let selectedRow: number | null = null;
let bomTab = "geom";
let showAllBom = false;

function getViewer() {
  if (!viewer) {
    viewer = new Viewer($("#viewer"));
    viewer.onPick = pickFromView;
  }
  return viewer;
}

// ---------------------------------------------------------------- samples

async function initSamples() {
  const list = $("#samples");
  let samples: SampleInfo[];
  try {
    samples = await loadIndex();
  } catch (e) {
    list.textContent = `Could not load the samples: ${(e as Error).message}`;
    return;
  }
  for (const s of samples) {
    const counts = PRIORITY.filter((c) => s.counts[c] && c !== "metadata_changed" && c !== "quantity_changed")
      .map((c) => `${s.counts[c]} ${LABEL[c]}`)
      .join(" · ");
    const card = h("button", { class: "sample", type: "button", role: "listitem", "data-name": s.name },
      h("span", { class: "sample-title" }, s.title),
      h("span", { class: "sample-summary" }, s.summary),
      h("span", { class: "sample-meta" }, `${s.repo} · ${short(s.base.commit)} → ${short(s.head.commit)} · ${s.license} · ${(s.bytes / 1e6).toFixed(1)} MB`),
      h("span", { class: "sample-counts" }, counts),
    );
    card.addEventListener("click", () => openSample(s));
    list.append(card);
  }
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("sample");
  const first = samples.find((s) => s.name === fromHash) ?? samples[0];
  if (first) openSample(first, false);
}

async function openSample(s: SampleInfo, scroll = true) {
  document.querySelectorAll(".sample").forEach((el) => el.classList.toggle("on", (el as HTMLElement).dataset.name === s.name));
  history.replaceState(null, "", `#sample=${s.name}`);
  showResultShell(s.title, "loading");
  if (scroll) $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    const { scene, report } = await loadSample(s.name);
    show(report, scene, s);
  } catch (e) {
    viewerMessage(`Could not load this sample: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- dropped files

const files: Partial<Record<Side, File>> = {};

function setFile(side: Side, f: File | undefined) {
  if (!f) return;
  files[side] = f;
  $(`#${side}-file`).textContent = `${f.name} (${(f.size / 1e6).toFixed(1)} MB)`;
  $(`.slot[data-side="${side}"]`).classList.add("has-file");
  $<HTMLButtonElement>("#compare").disabled = !(files.base && files.head);
}

function initDrop() {
  const drop = $("#drop");
  // a file dropped next to the drop zone must not make the browser open it
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
  document.querySelectorAll<HTMLInputElement>('.slot input[type="file"]').forEach((inp) => {
    inp.addEventListener("change", () => setFile(inp.dataset.side as Side, inp.files?.[0]));
  });
  const over = (e: DragEvent) => {
    e.preventDefault();
    drop.classList.add("over");
  };
  drop.addEventListener("dragenter", over);
  drop.addEventListener("dragover", over);
  drop.addEventListener("dragleave", (e) => {
    if (!drop.contains(e.relatedTarget as Node)) drop.classList.remove("over");
  });
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const dropped = [...(e.dataTransfer?.files ?? [])];
    const slot = (e.target as HTMLElement).closest<HTMLElement>(".slot");
    if (dropped.length >= 2) {
      // two at once: the older file is the old revision
      const [a, b] = dropped.slice(0, 2).sort((x, y) => x.lastModified - y.lastModified);
      setFile("base", a);
      setFile("head", b);
    } else if (dropped.length === 1) {
      setFile((slot?.dataset.side as Side) ?? (files.base ? "head" : "base"), dropped[0]);
    }
  });
  $("#compare").addEventListener("click", runCompare);
}

async function runCompare() {
  const status = $("#drop-status");
  const btn = $<HTMLButtonElement>("#compare");
  if (!files.base || !files.head) return;
  for (const f of [files.base, files.head]) {
    if (!/\.(step|stp)$/i.test(f.name)) {
      status.textContent = `${f.name} is not a .step or .stp file. Only STEP is supported.`;
      return;
    }
  }
  btn.disabled = true;
  document.querySelectorAll(".sample").forEach((el) => el.classList.remove("on"));
  history.replaceState(null, "", location.pathname + location.search);
  const title = `${files.base.name} → ${files.head.name}`;
  showResultShell(title, "approximate");
  $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    const out = await compareFiles(files.base, files.head, (m) => {
      status.textContent = m;
      viewerMessage(m);
    });
    out.report.notes = [
      `Read both files in ${fmt(out.timing.readMs / 1000)} s and compared them in ${Math.round(out.timing.diffMs)} ms, in this browser.`,
    ];
    status.textContent = "";
    show(out.report, out.scene, undefined, title);
  } catch (e) {
    status.textContent = `Could not compare: ${(e as Error).message}`;
    viewerMessage(`Could not compare: ${(e as Error).message}`);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- result

function viewerMessage(m: string) {
  const el = $("#viewer-msg");
  el.textContent = m;
  el.hidden = !m;
}

function showResultShell(title: string, mode: "loading" | "approximate") {
  const r = $("#result");
  r.hidden = false;
  $("#result-title").textContent = title;
  $("#result-mode").textContent = mode === "approximate" ? "In-browser, approximate" : "";
  $("#result-mode").className = "mode" + (mode === "approximate" ? " approx" : "");
  $("#result-counts").replaceChildren();
  $("#result-notes").replaceChildren();
  $("#changes tbody").replaceChildren();
  $("#tab-body").replaceChildren();
  $("#attribution").replaceChildren();
  $("#viewer-caption").textContent = "";
  getViewer().clear();
  viewerMessage("Loading…");
}

function show(report: Report, scene: Scene, sample?: SampleInfo, title?: string) {
  current = { report, scene, sample };
  selectedRow = null;
  filter = "default";
  $("#result-title").textContent = sample?.title ?? title ?? "";
  const mode = $("#result-mode");
  if (report.mode === "exact") {
    mode.textContent = "Computed with datum diff (exact geometry), ahead of time";
    mode.className = "mode exact";
  } else {
    mode.textContent = "In-browser, approximate: compared as meshes, see the limits below";
    mode.className = "mode approx";
  }

  const counts = $("#result-counts");
  counts.replaceChildren(
    ...PRIORITY.filter((c) => report.counts[c]).map((c) =>
      h("span", { class: "chip" }, swatch(c), `${report.counts[c]} ${LABEL[c]}`)),
  );
  if (!report.changes.length) counts.append(h("span", { class: "chip" }, "no changes found"));

  const notes = $("#result-notes");
  notes.replaceChildren();
  const note = (t: string) => notes.append(h("p", {}, t));
  if (sample?.story) notes.append(h("p", { class: "story" }, sample.story));
  const reg = report.registration;
  if (reg) {
    const t = reg.translation_mm;
    const dist = Math.hypot(t[0], t[1], t[2]);
    note(
      `The whole model sits ${fmt(dist, 0)} mm elsewhere in the new file (${t.map((v) => fmt(v)).join(", ")} mm` +
        (reg.rotation_deg ? `, turned ${fmt(reg.rotation_deg)}°` : "") +
        `): ${reg.agreeing_occurrences} of ${reg.of_occurrences} ` +
        (report.mode === "exact" ? "matched parts with known frames" : "uniquely named parts with unchanged shape") +
        ` moved by exactly that. ` +
        `That is the exporter's coordinate change, reported once; moves below are relative to it, and the 3D view draws the new revision in the old one's frame.`,
    );
  }
  if (report.reframed_placements) {
    note(`${report.reframed_placements} placements changed only because the exporter moved a part or sub-assembly frame; nothing moved in world space, so they are not listed.`);
  }
  if (report.symmetric_spins) {
    note(`${report.symmetric_spins} part${report.symmetric_spins > 1 ? "s" : ""} only turned about ${report.symmetric_spins > 1 ? "their" : "its"} own axis of symmetry, centre fixed, and ${report.symmetric_spins > 1 ? "are" : "is"} not listed as moves.`);
  }
  for (const n of report.notes ?? []) note(n);
  if (report.mode === "approximate") {
    note("Each solid is compared on its own: a moved sub-assembly shows as each of its parts moving. Mirrored parts, small reshapes and parts flipped in place can be missed.");
  }

  renderFilter();
  renderChanges();
  renderBom();
  renderAttribution(sample);
  viewerMessage("");
  const v = getViewer();
  v.load(scene);
  // a sample can name the change worth looking at first
  if (sample?.focus) {
    const i = report.changes.findIndex((c) => c.name === sample.focus || c.name.endsWith(`(${sample.focus})`) || c.name.includes(`/ ${sample.focus}`));
    if (i >= 0) selectRow(i, { camera: false, scroll: true });
  }
}

function visibleChanges(): [Change, number][] {
  const all = current?.report.changes.map((c, i) => [c, i] as [Change, number]) ?? [];
  if (filter === "all") return all;
  if (filter === "default") return all.filter(([c]) => c.category !== "metadata_changed");
  return all.filter(([c]) => c.category === filter);
}

function renderFilter() {
  const sel = $<HTMLSelectElement>("#filter");
  const counts = current?.report.counts ?? {};
  const total = current?.report.changes.length ?? 0;
  const meta = counts.metadata_changed ?? 0;
  sel.replaceChildren(
    h("option", { value: "default" }, meta ? `all but metadata (${total - meta})` : `all (${total})`),
    ...(meta ? [h("option", { value: "all" }, `all (${total})`)] : []),
    ...PRIORITY.filter((c) => counts[c]).map((c) => h("option", { value: c }, `${LABEL[c]} (${counts[c]})`)),
  );
  sel.value = filter;
}

function vec(v: unknown) {
  return Array.isArray(v) ? `[${v.map((x) => (typeof x === "number" ? fmt(x, 1) : String(x))).join(", ")}]` : String(v ?? "");
}

function colour(v: unknown) {
  if (!Array.isArray(v) || !v.length) return "none";
  return "#" + v.map((x) => Math.round(Number(x) * 255).toString(16).padStart(2, "0")).join("");
}

function detail(c: Change): string {
  const b = c.before as Record<string, number> | undefined, a = c.after as Record<string, number> | undefined;
  const ev = (c.evidence ?? {}) as Record<string, unknown>;
  switch (c.category) {
    case "geometry_modified": {
      if (!a || !b) return "";
      const parts = [`volume ${fmt(b.volume_mm3)} → ${fmt(a.volume_mm3)} mm³`];
      if (b.faces !== undefined && a.faces !== undefined) parts.push(`faces ${b.faces} → ${a.faces}`);
      else parts.push(`area ${fmt(b.area_mm2)} → ${fmt(a.area_mm2)} mm²`);
      return parts.join(", ");
    }
    case "geometry_inconclusive":
      return "geometry differs in the file; the exact check could not decide";
    case "position_modified": {
      if (typeof ev.world_translation_mm === "number") {
        return `moved ${fmt(ev.world_translation_mm as number, 3)} mm, turned ${fmt((ev.world_rotation_deg as number) ?? 0, 1)}°`;
      }
      if (typeof ev.centroid_moved_mm === "number") {
        return `centre moved ${fmt(ev.centroid_moved_mm, 3)} mm` + (ev.turned ? ", turned" : "");
      }
      return `${vec(c.before)} → ${vec(c.after)}`;
    }
    case "quantity_changed":
      return `qty ${c.before} → ${c.after}`;
    case "metadata_changed":
      if (c.field === "color") return `colour ${colour(c.before)} → ${colour(c.after)}`;
      return `${c.field ?? "name"}: ${c.before ?? ""} → ${c.after ?? ""}`;
    case "hierarchy_changed":
      return `parent ${c.before || "top level"} → ${c.after || "top level"}`;
    case "added":
    case "removed":
      return c.level === "definition" ? "part or assembly definition" : c.level === "instance" ? "placement" : "";
    case "unresolved_identity":
      return "ambiguous match; needs a person";
    default:
      return "";
  }
}

function renderChanges() {
  const body = $("#changes tbody");
  const rows = visibleChanges();
  $("#change-count").textContent = `(${rows.length})`;
  body.replaceChildren(
    ...rows.map(([c, i]) => {
      const tr = h("tr", { "data-i": String(i), tabindex: "0" },
        h("td", { class: "cat" }, swatch(c.category), LABEL[c.category]),
        h("td", { class: "comp", title: c.name }, c.name),
        h("td", { class: "det" }, detail(c)),
      );
      if (i === selectedRow) tr.classList.add("sel");
      if (!c.occ.base.length && !c.occ.head.length) tr.classList.add("no3d");
      tr.addEventListener("click", () => selectRow(i));
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectRow(i);
        }
      });
      return tr;
    }),
  );
  if (!rows.length) body.append(h("tr", {}, h("td", { colspan: "3", class: "muted" }, "Nothing in this category.")));
}

function selectRow(i: number | null, opts: { camera?: boolean; scroll?: boolean } = { camera: true }) {
  if (!current) return;
  selectedRow = selectedRow === i ? null : i;
  document.querySelectorAll("#changes tr.sel").forEach((r) => r.classList.remove("sel"));
  const v = getViewer();
  if (selectedRow === null) {
    v.select([], [], false);
    $("#viewer-caption").textContent = "";
    return;
  }
  const c = current.report.changes[selectedRow];
  const tr = document.querySelector(`#changes tr[data-i="${selectedRow}"]`);
  tr?.classList.add("sel");
  if (tr instanceof HTMLElement && opts.scroll) {
    // scroll the table, never the page
    const wrap = $("#changes-wrap");
    const top = tr.offsetTop - wrap.clientHeight / 3;
    wrap.scrollTop = Math.max(0, top);
  }
  v.select(c.occ.base, c.occ.head, !!opts.camera);
  const n = c.occ.base.length + c.occ.head.length;
  $("#viewer-caption").textContent = n
    ? `${LABEL[c.category]}: ${c.name}`
    : `${LABEL[c.category]}: ${c.name} (not shown in 3D)`;
}

function pickFromView(side: Side, index: number | null) {
  if (!current || index === null) {
    selectRow(null);
    return;
  }
  const occ = current.scene[side][index];
  // the most important change touching this part
  let best: number | null = null;
  current.report.changes.forEach((c, i) => {
    if (!c.occ[side].includes(index)) return;
    if (best === null || PRIORITY.indexOf(c.category) < PRIORITY.indexOf(current!.report.changes[best].category)) best = i;
  });
  if (best !== null) {
    const cat = current.report.changes[best].category;
    if (filter !== "all" && filter !== "default" && filter !== cat) {
      filter = "all";
      renderFilter();
      renderChanges();
    } else if (filter === "default" && cat === "metadata_changed") {
      filter = "all";
      renderFilter();
      renderChanges();
    }
    selectedRow = null;
    selectRow(best, { camera: false, scroll: true });
  } else {
    selectRow(null);
    getViewer().select(side === "base" ? [index] : [], side === "head" ? [index] : [], false);
  }
  $("#viewer-caption").textContent = `${side === "base" ? "old" : "new"}: ${occ.path || occ.name}` + (best === null ? " (unchanged)" : "");
}

function bomTable(lines: BOMLine[], first: string) {
  const t = h("table", { class: "grid bom" },
    h("thead", {}, h("tr", {}, h("th", {}, first), h("th", { class: "num" }, "Old qty"), h("th", { class: "num" }, "New qty"), h("th", { class: "num" }, "Δ"))),
  );
  const body = h("tbody");
  for (const l of lines) {
    const d = h("td", { class: "num " + (l.delta > 0 ? "pos" : l.delta < 0 ? "neg" : "") }, l.delta > 0 ? `+${l.delta}` : String(l.delta));
    body.append(h("tr", {}, h("td", {}, l.name + (l.kind === "assembly" ? " (assembly)" : "")), h("td", { class: "num" }, String(l.base_qty)), h("td", { class: "num" }, String(l.head_qty)), d));
  }
  t.append(body);
  return t;
}

function renderBom() {
  const r = current?.report;
  const body = $("#tab-body");
  document.querySelectorAll<HTMLElement>(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === bomTab));
  body.replaceChildren();
  if (!r) return;
  if (bomTab === "geom") {
    const lines = r.geometry_bom ?? [];
    body.append(h("p", { class: "muted small" },
      "Parts grouped by identical geometry: what you would buy or print. A part whose shape changed counts in its new shape's group. Only lines whose quantity changed."));
    body.append(lines.length ? bomTable(lines, "Part (by geometry)") : h("p", {}, "No quantity changed by geometry."));
  } else if (bomTab === "def") {
    const changed = r.bom.filter((l) => l.delta !== 0);
    const lines = showAllBom ? r.bom : changed;
    const toggle = h("label", { class: "check small" }, h("input", { type: "checkbox", ...(showAllBom ? { checked: "" } : {}) }), ` show all ${r.bom.length} lines`);
    toggle.querySelector("input")!.addEventListener("change", (e) => {
      showAllBom = (e.target as HTMLInputElement).checked;
      renderBom();
    });
    body.append(h("p", { class: "muted small" },
      r.mode === "exact"
        ? "Per matched definition. Exporters such as Fusion 360 give every placed screw its own definition, which splits this table into one-off lines."
        : "Per part name, with exporter counters removed; renamed parts that were paired are one line.",
      " ", toggle));
    body.append(lines.length ? bomTable(lines, r.mode === "exact" ? "Definition" : "Name") : h("p", {}, "No quantity changed."));
  } else {
    const imp = r.impacted_assemblies ?? [];
    body.append(h("p", { class: "muted small" },
      r.mode === "exact"
        ? "Assemblies that contain a changed part or placement. This is structural: it says what to review, not that the assembly is wrong."
        : "Top-level components that contain a change (the browser reader flattens deeper sub-assemblies)."));
    if (!imp.length) body.append(h("p", {}, "None."));
    else {
      const ul = h("ul", { class: "impact" });
      for (const a of imp) ul.append(h("li", {}, h("b", {}, a.name), ": ", a.because.join("; ")));
      body.append(ul);
    }
  }
}

function renderAttribution(s?: SampleInfo) {
  const el = $("#attribution");
  el.replaceChildren();
  if (!s) return;
  const a = (href: string, text: string) => h("a", { href, rel: "noopener" }, text);
  el.append(
    h("h3", {}, "Source of this sample"),
    h("p", {},
      `${s.project}, `, a(s.repo_url, s.repo), `, licensed ${s.license} (`, a(s.license_url, "licence"), "). ",
      "Old: ", a(s.base.url, `${s.base.path} @ ${short(s.base.commit)}`), ". ",
      "New: ", a(s.head.url, `${s.head.path} @ ${short(s.head.commit)}`), ". ",
      `Upstream commit message: “${s.upstream_label}”.`,
      ...(s.issue ? [" See ", a(s.issue.url, s.issue.label), "."] : []),
    ),
    h("p", { class: "muted small" }, "The meshes shown are tessellations of the original STEP files made by datum; the files themselves are linked above."),
  );
}

// ---------------------------------------------------------------- wiring

function init() {
  initSamples();
  initDrop();
  $("#filter").addEventListener("change", (e) => {
    filter = (e.target as HTMLSelectElement).value;
    renderChanges();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("[data-view]").forEach((x) => x.classList.toggle("on", x === b));
      getViewer().setMode(b.dataset.view as ViewMode);
    }),
  );
  $("#fit").addEventListener("click", () => getViewer().fit());
  $<HTMLInputElement>("#dim").addEventListener("change", (e) => getViewer().setDim((e.target as HTMLInputElement).checked));
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      bomTab = b.dataset.tab!;
      renderBom();
    }),
  );
  const legend = $("#legend");
  for (const [cat, label] of [["added", "added"], ["removed", "removed"], ["geometry_modified", "geometry changed"], ["position_modified", "moved"], ["unresolved_identity", "unresolved / inconclusive"]] as [Category, string][]) {
    legend.append(h("span", {}, swatch(cat), label));
  }
}

init();
