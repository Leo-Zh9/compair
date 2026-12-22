"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { COLOR, LABEL, PRIORITY, type Category, type Report, type Scene } from "@/types";
import type { ChangeRow } from "@/lib/rows";
import { delta, displayName, groupsFor, isUncertain, sectionFor, sections, type Section, type Decision, type Decisions } from "@/lib/review";
import { fmt } from "@/lib/format";

export function ChangeList({
  colors,
  rows,
  scene,
  report,
  focus,
  selected,
  onSelect,
  related,
  onRelated,
  scrollKey,
  decisions,
  decide,
  onClear,
  query,
  setQuery,
}: {
  colors: typeof COLOR;
  rows: ChangeRow[];
  scene: Scene;
  report: Report;
  focus?: string;
  selected: number | null;
  onSelect: (i: number) => void;
  related: { row: number; part: number; overlap?: string }[];
  onRelated: (i: number, part: number) => void;
  scrollKey: number;
  decisions: Decisions;
  decide: (i: number, d?: Decision) => void;
  onClear: () => void;
  query: string;
  setQuery: (q: string) => void;
}) {
  const [search, setSearch] = useState(!!query);
  const [review, setReview] = useState("");
  const [category, setCategory] = useState<Category | "">("");
  const [expanded, setExpanded] = useState<Partial<Record<Section, boolean>>>({});
  const active = useRef<HTMLLIElement>(null);
  const groups = useMemo(() => groupsFor(rows, scene, report, focus), [rows, scene, report, focus]);
  const filtered = groups
    .map((group) =>
      group.filter(
        (r) =>
          (!category || category === r.cat) &&
          (r.name + " " + r.part + " " + displayName(r.part) + " " + r.assembly)
            .toLowerCase()
            .includes(query.toLowerCase().trim()) &&
          (!review || (decisions[r.i] ?? "pending") === review),
      ),
    )
    .filter((group) => group.length);
  useEffect(() => {
    const element = active.current;
    if (!element) return;
    const list = element.parentElement!;
    const reveal = () => {
      const y = element.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (y < 0 || y + element.offsetHeight > list.clientHeight) list.scrollTop += y;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [scrollKey, selected, review, category]);
  useEffect(() => {
    if (scrollKey) {
      setReview("");
      setCategory("");
    }
  }, [scrollKey]);
  const available = PRIORITY.filter((c) => report.counts[c]);
  const narrowed = !!(query || category || review);
  const reset = () => {
    setCategory("");
    setQuery("");
    setReview("");
  };
  const large = groups.length > 12;
  const measured = filtered.length > 0 && filtered.every((g) => g.every((r) => r.property));
  const selectedSection = selected === null ? undefined : sectionFor(rows[selected]);
  const activeSection = groups[0] ? sectionFor(groups[0][0]) : undefined;
  const lists = sections.map((name) => {
    const items = filtered.filter((g) => sectionFor(g[0]) === name);
    const heading = !narrowed && (large || (name === "File details" && items.length !== groups.length));
    const open = !heading || selectedSection === name || (expanded[name] ?? name === activeSection);
    return { name, items, heading, open };
  }).filter(({ items }) => items.length);
  const design = filtered.filter(([r]) => !isUncertain(r) && sectionFor(r) !== "File details").length;
  const verify = filtered.filter(([r]) => isUncertain(r)).length;
  const checked = filtered.filter((g) => g.every((r) => decisions[r.i])).length;
  function renderGroup(group: ChangeRow[]) {
    const current = group.find((r) => r.i === selected);
    const r = current ?? group[0];
    const c = report.changes[r.i];
    const multi = group.length > 1;
    const repeated = multi && group.every((other) => other.cat === "position_modified");
    const def = group.find(
      (item) => report.changes[item.i].level === "definition" && item.cat !== "quantity_changed",
    );
    const n = Math.max(c.occ.base.length, c.occ.head.length);
    const hint = r.cat === "property_changed" && r.detail.length <= 17
      ? r.detail
      : typeof c.evidence?.max_sample_mm === "number"
        ? fmt(c.evidence.max_sample_mm, 3) + " mm peak"
        : delta(r);
    const label = multi && !current && !def ? group.length + " " + LABEL[r.cat] : hint;
    return (
      <li
        key={group[0].i}
        data-current={!!current}
        style={current ? { borderLeftColor: colors[r.cat] } : undefined}
        ref={current ? active : null}
      >
        <button className={measured ? "change measured" : "change"} aria-pressed={!!current} onClick={() => onSelect(r.i)}>
          <i style={{ background: colors[r.cat] }} />
          <strong>
            {measured && r.property
              ? <>{displayName(r.name)}<small>{r.property.field}</small></>
              : displayName(r.part)}
            {!current && decisions[r.i] && (
              <small> · {decisions[r.i] === "accepted" ? "Accepted" : "Investigate"}</small>
            )}
          </strong>
          {measured && r.property ? (
            <>
              <span><b className="sr-only">Before </b>{r.property.before}</span>
              <span><b className="sr-only">After </b>{r.property.after}</span>
            </>
          ) : (
            <span style={{ color: current || isUncertain(r) ? colors[r.cat] : undefined }}>{label}</span>
          )}
        </button>
        {current && (
          <div className="evidence" key={r.i}>
            {multi && repeated && (
              <div className="placements">
                Placement{" "}
                {group.map((p, i) => (
                  <button key={p.i} aria-pressed={p.i === r.i} onClick={() => onSelect(p.i)}>
                    {i + 1}
                  </button>
                ))}
              </div>
            )}
            {focus === "6mm belt cover (1)" && r.part.includes("belt cover") && (
              <p>Center carriage shown transparent</p>
            )}
            {focus === "Latch" && r.part === "Latch" && <p>STEP changed · released STL unchanged</p>}
            {!measured && c.category === "property_changed" && label !== r.detail && <p className="wrap-anywhere">{r.detail}</p>}
            {typeof c.evidence?.max_sample_mm === "number" && (
              <p>Peak sampled difference · {fmt(c.evidence.max_sample_mm, 3)} mm</p>
            )}
            {n > 1 && <p>{n} placements</p>}
            {r.volBefore !== undefined && r.volAfter !== undefined && (
              <p>
                {fmt(r.volBefore)} → {fmt(r.volAfter)} mm³
              </p>
            )}
            {isUncertain(r) && <p>{r.detail}</p>}
            {!r.in3d && <p>No linked 3D geometry</p>}
            {related.map(({ row, part, overlap }) => (
              <div className="related-change" key={part + "-" + row}>
                {overlap ? "Overlaps" : "Also on this part"}
                <button onClick={() => onRelated(row, part)} style={{ color: colors[rows[row].cat] }}>
                  {overlap ? displayName(overlap) + " · " : ""}{delta(rows[row])}
                </button>
              </div>
            ))}
            <label className="review-state">
              <span className="sr-only">Review on this device</span>
              <select
                value={decisions[r.i] ?? ""}
                onChange={(e) => {
                  decide(r.i, (e.target.value as Decision) || undefined);
                  if (review && (e.target.value || "pending") !== review) onClear();
                }}
              >
                <option value="">Pending</option>
                <option disabled={isUncertain(r)} value="accepted">
                  Accepted
                </option>
                <option value="investigate">Investigate</option>
              </select>
            </label>
            <details
              onToggle={(e) => {
                if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest" });
              }}
            >
              <summary>Details</summary>
              <div className="record">
                {multi && !repeated && (
                  <div className="placements">
                    {group.map((p, i) => (
                      <button key={p.i} aria-pressed={p.i === r.i} onClick={() => onSelect(p.i)}>
                        {p.cat === "quantity_changed"
                          ? "Quantity"
                          : report.changes[p.i].level === "definition"
                            ? "Part"
                            : "Placement " + (i + (def ? 0 : 1))}
                      </button>
                    ))}
                  </div>
                )}
                <p>{r.name}</p>
                {r.assembly && r.assembly !== r.name && !r.name.startsWith(r.assembly + " / ") && (
                  <p>Assembly · {r.assembly}</p>
                )}
                {r.detail && r.cat !== "property_changed" && !isUncertain(r) && r.cat !== "quantity_changed" && (
                  <p>{r.detail}</p>
                )}
                {r.facesBefore !== undefined && (
                  <p>
                    Faces · {r.facesBefore} → {r.facesAfter}
                  </p>
                )}
                {c.evidence && Object.keys(c.evidence).length > 0 && (
                  <details>
                    <summary>Comparison data</summary>
                    <pre>{JSON.stringify(c.evidence, null, 2)}</pre>
                  </details>
                )}
              </div>
            </details>
          </div>
        )}
      </li>
    );
  }

  if (!rows.length) return <p className="py-6 text-muted">No changes detected.</p>;
  return (
    <>
      <div className="list-heading">
        <span>
          {narrowed
            ? filtered.length + (filtered.length === 1 ? " match" : " matches")
            : design || verify
              ? [design && (design + (design === 1 ? " design change" : " design changes")),
                 verify && (verify + " to verify")].filter(Boolean).join(" · ")
              : "File details only"}
          {checked > 0 ? " · " + checked + " reviewed" : ""}
        </span>
        <button
          aria-expanded={search}
          onClick={() => {
            if (search) reset();
            setSearch(!search);
          }}
        >
          {search ? "Reset" : "Filter"}
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M1 5H4M8 5H15M1 11H9M13 11H15" />
            <circle cx="6" cy="5" r="2" />
            <circle cx="11" cy="11" r="2" />
          </svg>
        </button>
      </div>
      {search && (
        <div className="filters">
          <input
            type="search"
            placeholder="Find a part"
            aria-label="Find a change"
            value={query}
            onChange={(e) => { onClear(); setQuery(e.target.value); }}
          />
          <select aria-label="Review status" value={review} onChange={(e) => { onClear(); setReview(e.target.value); }}>
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="accepted">Accepted</option>
            <option value="investigate">Investigate</option>
          </select>
          {available.length > 1 && (
            <select aria-label="Change type" value={category}
              onChange={(e) => { onClear(); setCategory(e.target.value as Category | ""); }}>
              <option value="">All types</option>
              {available.map((c) => (
                <option key={c} value={c}>{LABEL[c][0].toUpperCase() + LABEL[c].slice(1)}</option>
              ))}
            </select>
          )}
        </div>
      )}
      {measured && <div className="measure-head"><span>Property</span><span>Before</span><span>After</span></div>}
      <ul className="changes" aria-label="Changes">
        {lists.flatMap(({ name, items, heading, open }) => [
          heading && (
            <li className="section-heading" key={name}>
              <button aria-expanded={open} onClick={() => {
                if (selectedSection === name) onClear();
                setExpanded((prev) => ({ ...prev, [name]: !open }));
              }}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                  <path d="m6 3 5 5-5 5" />
                </svg>
                {name === "Needs verification" && <i style={{ backgroundColor: colors.unresolved_identity }} />}
                {name}
                <span>{items.length}</span>
              </button>
            </li>
          ),
          ...(open ? items.map(renderGroup) : []),
        ])}
        {!filtered.length && (
          <li className="py-5 text-muted">
            No matching changes.{" "}
            <button className="link" onClick={reset}>
              Reset filters
            </button>
          </li>
        )}
      </ul>
    </>
  );
}
