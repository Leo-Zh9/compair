"use client";

import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import type { SortingState } from "@tanstack/react-table";
import { useId, useState } from "react";
import { because, sameLines } from "@/lib/bom";
import type { BOMLine, Report } from "@/types";

const col = createColumnHelper<BOMLine>();

function bomColumns(first: string) {
  return [
    col.accessor("name", {
      header: first,
      sortingFn: (a, b) => a.original.name.localeCompare(b.original.name),
      cell: (c) => (
        <span className="block wrap-anywhere whitespace-normal" title={c.getValue()}>
          {c.getValue()}
          {c.row.original.kind === "assembly" && <span className="text-muted"> (assembly)</span>}
        </span>
      ),
    }),
    col.accessor("base_qty", { header: "Before", meta: { num: true } }),
    col.accessor("head_qty", { header: "After", meta: { num: true } }),
    col.accessor("delta", {
      header: "Δ",
      meta: { num: true },
      cell: (c) => {
        const d = c.getValue();
        return <span className={d === 0 ? "text-faint" : "text-fg"}>{d > 0 ? `+${d}` : d === 0 ? "0" : `−${-d}`}</span>;
      },
    }),
  ];
}

function BomTable({ lines, first, caption }: { lines: BOMLine[]; first: string; caption: string }) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const table = useReactTable({
    data: lines,
    columns: bomColumns(first),
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-sm">
        <caption className="sr-only">{caption}. Click a column header to sort.</caption>
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => {
                const num = (h.column.columnDef.meta as { num?: boolean } | undefined)?.num;
                const sorted = h.column.getIsSorted();
                return (
                  <th
                    key={h.id}
                    scope="col"
                    aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                    className={`border-b border-line px-2 text-xs font-medium text-muted first:pl-0 last:pr-0 ${num ? "w-13 text-right" : "text-left"}`}
                  >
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
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => {
                const num = (cell.column.columnDef.meta as { num?: boolean } | undefined)?.num;
                return (
                  <td
                    key={cell.id}
                    className={`h-9 border-b border-line px-2 first:pl-0 last:pr-0 ${num ? "num text-xs" : ""}`}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BomPanel({ report }: { report: Report }) {
  const [showAll, setShowAll] = useState(false);
  const allId = useId();
  const geom = report.geometry_bom ?? [];
  const changed = report.bom.filter((l) => l.delta !== 0);
  const defLines = showAll ? report.bom : changed;
  const single = sameLines(geom, changed); // parts counted by shape and by name agree
  const exact = report.mode === "exact";
  const impacted = report.impacted_assemblies ?? [];

  return (
    <div className="space-y-10 px-4 py-6 sm:px-6">
      {!single && (
        <section className="space-y-3">
          <h3 className="font-medium">By identical geometry</h3>
          <p className="text-sm text-muted">
            Parts grouped by identical geometry: what you would buy or print. A part whose shape changed counts in its new
            shape&apos;s group. Only lines whose quantity changed.
          </p>
          {geom.length ? (
            <BomTable lines={geom} first="Part" caption="Bill of materials difference by identical geometry" />
          ) : (
            <p className="text-sm">No quantity changed by geometry.</p>
          )}
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-medium">{single ? "Quantities" : exact ? "Per definition" : "Per part name"}</h3>
          <label htmlFor={allId} className="flex cursor-pointer items-center gap-2 text-sm text-muted hover:text-fg">
            <input
              id={allId}
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
              className="size-4 accent-white"
            />
            Show all {report.bom.length} lines
          </label>
        </div>
        {!single && (
          <p className="text-sm text-muted">
            {exact
              ? "Per matched definition. Exporters such as Fusion 360 give every placed screw its own definition, which splits this table into one-off lines."
              : "Per part name, with exporter counters removed; renamed parts that were paired are one line."}
          </p>
        )}
        {defLines.length ? (
          <BomTable
            lines={defLines}
            first={single ? "Part" : exact ? "Definition" : "Name"}
            caption={single ? "Bill of materials difference" : exact ? "Bill of materials difference per definition" : "Bill of materials difference per part name"}
          />
        ) : (
          <p className="text-sm">No quantity changed.</p>
        )}
      </section>

      {impacted.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-medium">Assemblies with a change</h3>
          <p className="text-sm text-muted">
            {exact
              ? "Assemblies that contain a changed part or placement. This is structural: it says what to review, not that the assembly is wrong."
              : "Top-level components containing a change. Assembly detail depends on the source format."}
          </p>
          <ul className="space-y-3 text-sm">
            {impacted.map((a) => (
              <li key={a.head + a.name}>
                <p className="font-medium">{a.name}</p>
                <p className="text-muted">{a.because.map(because).join("; ")}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
