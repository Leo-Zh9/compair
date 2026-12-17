"use client";

// Every change record as a sortable, filterable table. A row and the part it covers
// in 3D select each other.

import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import type { ColumnFiltersState, SortingState, VisibilityState } from "@tanstack/react-table";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fmt } from "@/lib/format";
import type { ChangeRow } from "@/lib/rows";
import { COLOR, LABEL, PRIORITY } from "@/types";
import type { Category } from "@/types";

const col = createColumnHelper<ChangeRow>();

const arrow = (a?: number, b?: number, digits = 1) =>
  a === undefined || b === undefined ? "" : `${digits ? fmt(a, digits) : a} → ${digits ? fmt(b, digits) : b}`;

export const swatchColor = (c: Category) => COLOR[c] ?? "#737373";

const columns = [
  col.accessor("part", {
    header: "Part",
    sortingFn: (a, b) => a.original.part.localeCompare(b.original.part),
    filterFn: (row, _id, value: string) => {
      const q = value.trim().toLowerCase();
      return !q || row.original.name.toLowerCase().includes(q);
    },
    cell: (c) => (
      <span className="block max-w-[9rem] truncate xl:max-w-[11rem]" title={c.row.original.name}>
        {c.getValue()}
      </span>
    ),
  }),
  col.accessor("rank", {
    id: "change",
    header: "Change",
    filterFn: (row, _id, value: Category[]) => value.includes(row.original.cat),
    cell: (c) => (
      <span className="flex items-center gap-2 whitespace-nowrap">
        <span className="swatch" style={{ background: swatchColor(c.row.original.cat) }} aria-hidden="true" />
        {LABEL[c.row.original.cat]}
      </span>
    ),
  }),
  col.accessor((r) => r.volBefore, {
    id: "volume",
    header: "Volume mm³",
    sortUndefined: "last",
    meta: { num: true },
    cell: (c) => arrow(c.row.original.volBefore, c.row.original.volAfter),
  }),
  col.accessor((r) => r.facesBefore, {
    id: "faces",
    header: "Faces",
    sortUndefined: "last",
    meta: { num: true },
    cell: (c) => arrow(c.row.original.facesBefore, c.row.original.facesAfter, 0),
  }),
  col.accessor((r) => r.movedMm, {
    id: "moved",
    header: "Moved by",
    sortUndefined: "last",
    meta: { num: true },
    cell: (c) => {
      const r = c.row.original;
      if (r.movedMm === undefined) return "";
      const turn = r.movedDeg !== undefined ? `${fmt(r.movedDeg, 1)}°` : r.turned ? "turned" : "";
      return `${fmt(r.movedMm, 3)} mm${turn ? `, ${turn}` : ""}`;
    },
  }),
  col.accessor("assembly", {
    header: "Assembly",
    sortingFn: (a, b) => a.original.assembly.localeCompare(b.original.assembly),
    cell: (c) => (
      <span className="block max-w-[14rem] truncate text-muted" title={c.getValue()}>
        {c.getValue() || "top level"}
      </span>
    ),
  }),
  col.accessor("detail", {
    header: "Detail",
    enableSorting: false,
    cell: (c) => <span className="block max-w-[20rem] truncate text-muted" title={c.getValue()}>{c.getValue()}</span>,
  }),
];

const DEFAULT_HIDDEN: Category[] = ["metadata_changed"];

export function defaultFilter(counts: Record<string, number>): Category[] {
  return PRIORITY.filter((c) => counts[c] && !DEFAULT_HIDDEN.includes(c));
}

export function ChangesTable({
  rows,
  counts,
  cats,
  setCats,
  query,
  setQuery,
  selected,
  onSelect,
  scrollKey,
}: {
  rows: ChangeRow[];
  counts: Record<string, number>;
  cats: Category[];
  setCats: (c: Category[]) => void;
  query: string;
  setQuery: (q: string) => void;
  selected: number | null;
  onSelect: (i: number) => void;
  scrollKey: number; // changes when the selected row should be scrolled into view
}) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const searchId = useId();

  // a column with nothing in it for this result is left out
  const columnVisibility = useMemo<VisibilityState>(
    () => ({
      volume: rows.some((r) => r.volBefore !== undefined),
      faces: rows.some((r) => r.facesBefore !== undefined),
      moved: rows.some((r) => r.movedMm !== undefined),
      detail: rows.some((r) => r.detail),
    }),
    [rows],
  );
  const columnFilters = useMemo<ColumnFiltersState>(
    () => [
      { id: "change", value: cats },
      { id: "part", value: query },
    ],
    [cats, query],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, columnVisibility, columnFilters },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getRowId: (r) => String(r.i),
  });
  const visible = table.getRowModel().rows;
  const selectedVisible = visible.some((r) => r.original.i === selected);

  // keep the selected row in view, scrolling the table only, never the page
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected === null || !wrap.current) return;
    const el = wrap.current;
    const tr = el.querySelector<HTMLElement>(`tr[data-i="${selected}"]`);
    if (!tr) return;
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const top = tr.getBoundingClientRect().top - el.getBoundingClientRect().top;
    if (top < head || top + tr.offsetHeight > el.clientHeight) el.scrollTop += top - head;
  }, [scrollKey, selected]);

  const present = PRIORITY.filter((c) => counts[c]);
  const toggle = (c: Category) => setCats(cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c]);

  const moveFocus = (e: React.KeyboardEvent<HTMLTableRowElement>, k: number) => {
    const next = e.key === "ArrowDown" ? k + 1 : e.key === "ArrowUp" ? k - 1 : e.key === "Home" ? 0 : e.key === "End" ? visible.length - 1 : -1;
    if (next < 0 || next >= visible.length) return;
    e.preventDefault();
    wrap.current?.querySelector<HTMLElement>(`tr[data-k="${next}"]`)?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-3 px-4 pb-3 sm:px-6">
        <fieldset>
          <legend className="sr-only">Show change types</legend>
          <div className="flex flex-wrap gap-1.5">
            {present.map((c) => {
              const on = cats.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(c)}
                  className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors ${
                    on ? "border-line-strong bg-hover text-fg" : "border-line text-faint hover:text-fg"
                  }`}
                >
                  <span
                    className="swatch"
                    style={{ background: on ? swatchColor(c) : "transparent", boxShadow: `inset 0 0 0 1.5px ${swatchColor(c)}` }}
                    aria-hidden="true"
                  />
                  {LABEL[c]}
                  <span className="font-mono tabular-nums text-muted">{counts[c]}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="flex items-center gap-3">
          <label htmlFor={searchId} className="sr-only">
            Filter by part name
          </label>
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by part name"
            className="h-8 w-full max-w-64 rounded-md border border-line-strong bg-bg px-2.5 text-sm text-fg placeholder:text-faint hover:border-muted focus:border-fg focus:outline-none"
          />
          <p className="ml-auto whitespace-nowrap text-xs text-faint" aria-live="polite">
            <span className="font-mono tabular-nums">{visible.length}</span> of{" "}
            <span className="font-mono tabular-nums">{rows.length}</span>
          </p>
        </div>
      </div>

      <div ref={wrap} className="relative max-h-[70svh] min-h-0 flex-1 overflow-auto border-t border-line lg:max-h-none" tabIndex={-1}>
        <table className="w-full border-separate border-spacing-0 text-sm">
          <caption className="sr-only">
            Changes. Click a column header to sort. Select a row to show the part in 3D; the arrow keys move between rows.
          </caption>
          <thead className="sticky top-0 z-10 bg-bg">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((h, k) => {
                  const num = (h.column.columnDef.meta as { num?: boolean } | undefined)?.num;
                  const sorted = h.column.getIsSorted();
                  return (
                    <th
                      key={h.id}
                      scope="col"
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={`border-b border-line px-2 py-0 text-xs font-medium text-muted first:pl-4 last:pr-4 sm:first:pl-6 sm:last:pr-6 ${
                        num ? "text-right" : "text-left"
                      } ${k === 0 ? "sticky left-0 z-10 bg-bg" : ""}`}
                    >
                      {h.column.getCanSort() ? (
                        <button
                          type="button"
                          onClick={h.column.getToggleSortingHandler()}
                          className={`inline-flex h-9 items-center gap-1 whitespace-nowrap hover:text-fg ${num ? "flex-row-reverse" : ""}`}
                        >
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          <span aria-hidden="true" className={`w-3 font-mono ${sorted ? "text-fg" : "text-transparent"}`}>
                            {sorted === "desc" ? "↓" : "↑"}
                          </span>
                        </button>
                      ) : (
                        <span className="inline-flex h-9 items-center whitespace-nowrap">
                          {flexRender(h.column.columnDef.header, h.getContext())}
                        </span>
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {visible.map((row, k) => {
              const r = row.original;
              const sel = r.i === selected;
              // one tab stop for the table body: the selected row, else the first; arrows move between rows
              const stop = selectedVisible ? sel : k === 0;
              return (
                <tr
                  key={row.id}
                  data-i={r.i}
                  data-k={k}
                  tabIndex={stop ? 0 : -1}
                  aria-selected={sel}
                  onClick={() => onSelect(r.i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelect(r.i);
                    } else moveFocus(e, k);
                  }}
                  className={`group cursor-pointer outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fg ${
                    sel ? "bg-hover" : "hover:bg-raised"
                  } ${r.in3d ? "" : "text-muted"}`}
                >
                  {row.getVisibleCells().map((cell, j) => {
                    const num = (cell.column.columnDef.meta as { num?: boolean } | undefined)?.num;
                    return (
                      <td
                        key={cell.id}
                        className={`h-10 border-b border-line px-2 first:pl-4 last:pr-4 sm:first:pl-6 sm:last:pr-6 ${
                          num ? "num text-xs" : ""
                        } ${
                          j === 0
                            ? `sticky left-0 z-[1] ${sel ? "bg-hover" : "bg-bg group-hover:bg-raised"} ${
                                sel ? "shadow-[inset_3px_0_0_var(--color-selected)]" : ""
                              }`
                            : ""
                        }`}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!visible.length && (
          <p className="px-6 py-8 text-sm text-muted">
            {rows.length ? "No changes match. Turn on more change types above, or clear the name filter." : "No changes found."}
          </p>
        )}
      </div>
    </div>
  );
}
