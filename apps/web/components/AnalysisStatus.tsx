"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import type { RevisionStatus } from "@/lib/contracts";
import { useRevisionStream } from "@/lib/hooks";

const STAT_KEYS: [string, string][] = [
  ["mode", "Mode"],
  ["occurrences", "Occurrences"],
  ["candidate_pairs", "Candidate pairs"],
  ["cache_hits", "Cache hits"],
  ["cache_misses", "Cache misses"],
  ["total_ms", "Planning ms"],
];

export default function AnalysisStatus({
  revisionId,
  initialStatus,
  compareBase,
  style,
}: {
  style?: React.CSSProperties;
  revisionId: number;
  initialStatus: RevisionStatus;
  // Comparison links are compareBase + "/" + id.
  compareBase: string;
}) {
  const router = useRouter();
  const { snapshot, connected, lastEvent } = useRevisionStream(revisionId);
  const status = snapshot?.status ?? initialStatus;

  // Reload server data when the stream reports a status or comparison the page has not rendered.
  const seen = useRef({ status: initialStatus, comparison: null as number | null });
  useEffect(() => {
    if (!snapshot) return;
    const s = seen.current;
    if (s.comparison === null) s.comparison = snapshot.comparison_id;
    if (snapshot.status !== s.status || snapshot.comparison_id !== s.comparison) {
      s.status = snapshot.status;
      s.comparison = snapshot.comparison_id;
      router.refresh();
    }
  }, [snapshot, router]);

  const stats = snapshot?.analysis ?? null;
  return (
    <section className="panel" style={style}>
      <div className="panel-head">
        <h2>Analysis</h2>
        <span className="row" style={{ gap: 4 }}>
          <span className={`badge ${status}`}>{status}</span>
          <span className="small muted" title={lastEvent ?? undefined}>
            {connected ? "live" : "reconnecting"}
          </span>
        </span>
      </div>
      <div className="panel-body stack small scroll">
        {snapshot?.error != null && <div className="banner err">{JSON.stringify(snapshot.error)}</div>}
        {!snapshot && <div className="muted">Waiting for the analysis service…</div>}
        {snapshot && (
          <table>
            <thead>
              <tr>
                <th>Job</th>
                <th>State</th>
                <th className="num">Attempts</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.jobs.map((j) => (
                <tr key={j.id}>
                  <td>
                    {j.kind} <span className="muted">#{j.id}</span>
                  </td>
                  <td>
                    <span className={`badge ${j.state}`}>{j.state}</span>
                  </td>
                  <td className="num">{j.attempts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {snapshot && Object.keys(snapshot.findings).length > 0 && (
          <div className="kv">
            {["interference", "inconclusive", "contact"].map((k) => [
              <span key={`${k}-k`}>{k}</span>,
              <span key={`${k}-v`}>{snapshot.findings[k] ?? 0}</span>,
            ])}
          </div>
        )}
        {stats && (
          <div className="kv">
            {STAT_KEYS.filter(([k]) => stats[k] !== undefined).map(([k, l]) => [
              <span key={`${k}-k`}>{l}</span>,
              <span key={`${k}-v`}>{String(stats[k])}</span>,
            ])}
          </div>
        )}
        {snapshot?.comparison_id && (
          <div>
            Comparison with the previous revision: <Link href={`${compareBase}/${snapshot.comparison_id}`}>review #{snapshot.comparison_id}</Link>
          </div>
        )}
      </div>
    </section>
  );
}
