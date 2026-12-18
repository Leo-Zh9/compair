"use client";

import type { Part, VisibilityAction } from "@/lib/visibility";

export function PartsPanel({
  parts,
  hidden,
  selected,
  onSelect,
  onVisibility,
  filter,
  setFilter,
  query,
  setQuery,
}: {
  parts: Part[];
  query: string;
  setQuery: (value: string) => void;
  filter: string;
  setFilter: (value: string) => void;
  hidden: Set<number>;
  selected: number[];
  onSelect: (id: number) => void;
  onVisibility: (action: VisibilityAction, ids: number[]) => void;
}) {
  const q = query.trim().toLowerCase();
  const matches = parts.filter(
    (p) =>
      p.search.includes(q) &&
      (filter === "hidden"
        ? hidden.has(p.id)
        : filter === "unchanged"
          ? !p.changed
          : filter === "changed"
            ? p.changed
            : true),
  );
  const ids = matches.map((p) => p.id);
  const active = new Set(selected);
  return (
    <>
      <div className="part-tools">
        <div className="flex gap-2">
          <input
            type="search"
            aria-label="Find parts or assemblies"
            placeholder="Find parts or assemblies"
            className="h-9 min-w-0 flex-1 rounded-md border border-line-strong bg-bg px-3 text-sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            aria-label="Filter parts"
            className="rounded-md border border-line-strong bg-bg px-2 text-sm"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All parts</option>
            <option value="changed">Changed</option>
            <option value="unchanged">Unchanged</option>
            <option value="hidden">Hidden ({hidden.size})</option>
          </select>
        </div>
        <div className="part-actions">
          <span className="mr-auto text-muted" role="status">
            {matches.length} / {parts.length}
          </span>
          <button
            className="link disabled:opacity-40"
            disabled={!ids.some((i) => !hidden.has(i))}
            onClick={() => onVisibility("hide", ids)}
          >
            Hide matches
          </button>
          <button
            className="link disabled:opacity-40"
            disabled={!ids.some((i) => hidden.has(i))}
            onClick={() => onVisibility("show", ids)}
          >
            Show matches
          </button>
          <button
            className="link disabled:opacity-40"
            disabled={!ids.length}
            onClick={() => onVisibility("isolate", ids)}
          >
            Isolate matches
          </button>
        </div>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        {matches.map((p) => {
          const off = hidden.has(p.id);
          const label = p.name || p.path || `Part ${p.id + 1}`;
          return (
            <li
              key={p.id}
              className={`flex items-center gap-2 border-b border-line px-1 ${active.has(p.id) ? "bg-hover" : "hover:bg-raised"}`}
            >
              <button
                className="min-w-0 flex-1 cursor-pointer py-2 text-left"
                aria-pressed={active.has(p.id)}
                onClick={() => onSelect(p.id)}
                title={p.path}
              >
                <span className={`block wrap-anywhere text-sm ${off ? "text-faint" : ""}`}>{label}</span>
                {((p.path && p.path !== label) || p.head === undefined || p.base === undefined) && (
                  <span className="block wrap-anywhere font-mono text-xs text-faint">
                    {p.head === undefined ? "Old · " : p.base === undefined ? "New · " : ""}
                    {p.path || p.id + 1}
                  </span>
                )}
              </button>
              <button
                className="btn btn-ghost"
                aria-label={`${off ? "Show" : "Hide"} ${label}`}
                onClick={() => onVisibility(off ? "show" : "hide", [p.id])}
              >
                {off ? "Show" : "Hide"}
              </button>
            </li>
          );
        })}
        {!matches.length && (
          <li className="p-6 text-sm text-muted">
            {filter === "hidden" && !hidden.size ? "No hidden parts." : "No matching parts."}
          </li>
        )}
      </ul>
    </>
  );
}
