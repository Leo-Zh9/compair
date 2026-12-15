"use client";
import { useRouter } from "next/navigation";

export default function RevisionSwitcher({
  base,
  current,
  revisions,
}: {
  base: string;
  current: number;
  revisions: { seq: number; label: string; status: string }[];
}) {
  const router = useRouter();
  return (
    <label className="row small" style={{ gap: 4 }}>
      revision
      <select value={current} onChange={(e) => router.push(`${base}/r/${e.target.value}`)} style={{ color: "#1c2128" }}>
        {revisions.map((r) => (
          <option key={r.seq} value={r.seq}>
            {r.seq} · {r.label}
            {r.status !== "ready" ? ` (${r.status})` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
