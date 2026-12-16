import { legendCounts } from "@/lib/legend";

export function Counts({ counts, className = "" }: { counts: Record<string, number>; className?: string }) {
  const items = legendCounts(counts);
  if (!items.length) return <p className={`text-sm text-muted ${className}`}>No geometry or position changes</p>;
  return (
    <ul className={`flex flex-wrap gap-x-4 gap-y-1 text-sm ${className}`}>
      {items.map((l) => (
        <li key={l.key} className="flex items-center gap-2">
          <span className="swatch" style={{ background: l.color }} aria-hidden="true" />
          <span className="font-mono tabular-nums text-fg">{l.n}</span>
          <span className="text-muted">{l.label}</span>
        </li>
      ))}
    </ul>
  );
}
