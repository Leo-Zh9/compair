"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { COLOR, LABEL, PRIORITY, type Category, type Report, type Scene } from "@/types";
import type { ChangeRow } from "@/lib/rows";
import { delta, displayName, groupsFor, isUncertain, type Decision, type Decisions } from "@/lib/review";
import { fmt } from "@/lib/format";

export function ChangeList({
  rows,
  scene,
  report,
  focus,
  selected,
  onSelect,
  scrollKey,
  decisions,
  decide,
  cats,
  setCats,
  query,
  setQuery,
}: {
  rows: ChangeRow[];
  scene: Scene;
  report: Report;
  focus?: string;
  selected: number | null;
  onSelect: (i: number) => void;
  scrollKey: number;
  decisions: Decisions;
  decide: (i: number, d?: Decision) => void;
  cats: Category[];
  setCats: (c: Category[]) => void;
  query: string;
  setQuery: (q: string) => void;
}) {
  const [search, setSearch] = useState(!!query);
  const [review, setReview] = useState("");
  const active = useRef<HTMLLIElement>(null);
  const groups = useMemo(() => groupsFor(rows, scene, report, focus), [rows, scene, report, focus]);
  const filtered = groups
    .map((group) =>
      group.filter(
        (r) =>
          cats.includes(r.cat) &&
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
    const y = element.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (y < 0 || y + element.offsetHeight > list.clientHeight) list.scrollTop += y;
  }, [scrollKey, selected, review]);
  useEffect(() => {
    if (scrollKey) setReview("");
  }, [scrollKey]);
  const records = filtered.reduce((n, g) => n + g.length, 0);
  const checked = filtered.flat().filter((r) => !!decisions[r.i]).length;
  const metadata = report.counts.metadata_changed ?? 0;
  const available = PRIORITY.filter((c) => report.counts[c]);
  const reset = () => {
    setCats(available.filter((c) => c !== "metadata_changed" || available.length === 1));
    setQuery("");
    setReview("");
  };
  const narrowed = query || review || available.some((c) => c !== "metadata_changed" && !cats.includes(c));
  if (!rows.length) return <p className="py-6 text-muted">No changes detected.</p>;
  return (
    <>
      <div className="list-heading">
        <span>
          {records} {records === 1 ? "change" : "changes"}
          {checked > 0 ? " · " + checked + " reviewed" : ""}
        </span>
        <button
          aria-expanded={search}
          onClick={() => {
            if (search) reset();
            setSearch(!search);
          }}
        >
          {search ? "Clear and close" : "Filter"}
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
            onChange={(e) => setQuery(e.target.value)}
          />
          <select aria-label="Review status" value={review} onChange={(e) => setReview(e.target.value)}>
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="accepted">Accepted</option>
            <option value="investigate">Investigate</option>
          </select>
          <div>
            {available.map((c) => (
              <button
                key={c}
                aria-pressed={cats.includes(c)}
                onClick={() => setCats(cats.includes(c) ? cats.filter((k) => k !== c) : [...cats, c])}
              >
                <i style={{ background: COLOR[c] }} />
                {LABEL[c]} {report.counts[c]}
              </button>
            ))}
          </div>
        </div>
      )}
      <ul className="changes" aria-label="Changes">
        {filtered.map((group) => {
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
              style={current ? { borderLeftColor: COLOR[r.cat] } : undefined}
              ref={current ? active : null}
            >
              <button className="change" aria-pressed={!!current} onClick={() => onSelect(r.i)}>
                <i style={{ background: COLOR[r.cat] }} />
                <strong>
                  {displayName(r.part)}
                  {!current && decisions[r.i] && (
                    <small> · {decisions[r.i] === "accepted" ? "Accepted" : "Investigate"}</small>
                  )}
                </strong>
                <span style={{ color: current ? COLOR[r.cat] : undefined }}>{label}</span>
              </button>
              {current && (
                <div className="evidence" key={r.i}>
                  {multi && repeated && (
                    <div className="placements">
                      Placement{" "}
                      {group.map((p, i) => (
                        <button key={p.i} aria-pressed={p.i === r.i} onClick={() => p.i !== r.i && onSelect(p.i)}>
                          {i + 1}
                        </button>
                      ))}
                    </div>
                  )}
                  {focus === "6mm belt cover (1)" && r.part.includes("belt cover") && (
                    <p>Center carriage shown transparent</p>
                  )}
                  {focus === "Latch" && r.part === "Latch" && <p>STEP changed · released STL unchanged</p>}
                  {c.category === "property_changed" && label !== r.detail && <p className="wrap-anywhere">{r.detail}</p>}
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
                  <label className="review-state">
                    <span className="sr-only">Review on this device</span>
                    <select
                      value={decisions[r.i] ?? ""}
                      onChange={(e) => decide(r.i, (e.target.value as Decision) || undefined)}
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
                            <button key={p.i} aria-pressed={p.i === r.i} onClick={() => p.i !== r.i && onSelect(p.i)}>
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
        })}
        {!filtered.length && (
          <li className="py-5 text-muted">
            No matching changes.{" "}
            <button className="link" onClick={reset}>
              Reset filters
            </button>
          </li>
        )}
        {!!metadata && !narrowed && available.length > 1 && (
          <li>
            <button
              className="meta"
              aria-expanded={cats.includes("metadata_changed")}
              onClick={() =>
                setCats(
                  cats.includes("metadata_changed")
                    ? cats.filter((c) => c !== "metadata_changed")
                    : [...cats, "metadata_changed"],
                )
              }
            >
              {cats.includes("metadata_changed") ? "Hide" : "Show"} metadata ({metadata})
            </button>
          </li>
        )}
      </ul>
    </>
  );
}
