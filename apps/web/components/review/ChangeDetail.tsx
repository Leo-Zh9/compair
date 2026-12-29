"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  DECISIONS,
  type ApiError,
  type ChangeRow,
  type CreateDecisionRequest,
  type DecisionHistoryResponse,
  type DecisionRecord,
  type GeometryInfo,
  type GeometryPair,
} from "@/lib/contracts";
import { useJson, useLocalStorage } from "@/lib/hooks";
import { fmt } from "@/lib/model";
import { postJson } from "../Forms";
import { WhereUsed } from "../Properties";
import { Category, DecisionBadge } from "./ChangeTable";

function pct(b: number, h: number) {
  if (b === 0) return h === 0 ? "0%" : "new";
  const d = ((h - b) / Math.abs(b)) * 100;
  return `${d > 0 ? "+" : ""}${d.toFixed(1)}%`;
}

export function GeometryCompare({ base, head }: { base: GeometryInfo | null; head: GeometryInfo | null }) {
  const rows: [string, (g: GeometryInfo) => number | string, boolean][] = [
    ["Volume mm³", (g) => g.volume, true],
    ["Surface area mm²", (g) => g.area, true],
    ["Dimensions mm", (g) => g.dims.map((d) => fmt(d)).join(" × "), false],
    ["Faces", (g) => g.faces, true],
    ["Edges", (g) => g.edges, true],
    ["Solids", (g) => g.solids, true],
    [
      "Surfaces",
      (g) =>
        Object.entries(g.surfaceTypes)
          .map(([k, v]) => `${k} ${v}`)
          .join(", "),
      false,
    ],
  ];
  return (
    <table className="small">
      <thead>
        <tr>
          <th>Property</th>
          <th className="num">Base</th>
          <th className="num">Head</th>
          <th className="num">Change</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, get, numeric]) => {
          const b = base ? get(base) : null;
          const h = head ? get(head) : null;
          const differs = b !== h;
          return (
            <tr key={label}>
              <td>{label}</td>
              <td className="num">{typeof b === "number" ? fmt(b) : (b ?? "–")}</td>
              <td className="num" style={{ fontWeight: differs ? 600 : undefined }}>
                {typeof h === "number" ? fmt(h) : (h ?? "–")}
              </td>
              <td className="num">
                {numeric && typeof b === "number" && typeof h === "number" ? (
                  <span className={h > b ? "diff-up" : h < b ? "diff-down" : "muted"}>{pct(b, h)}</span>
                ) : differs ? (
                  "changed"
                ) : (
                  <span className="muted">same</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function History({ changeId, reloadKey }: { changeId: number; reloadKey: unknown }) {
  const res = useJson<DecisionHistoryResponse>(`/api/changes/${changeId}/decisions`, reloadKey);
  if (res.status === "error") return <div className="error small">{res.error.message}</div>;
  const list: DecisionRecord[] = res.data?.changeRecordId === changeId ? res.data.decisions : [];
  if (!res.data) return <div className="muted small">Loading…</div>;
  if (list.length === 0) return <div className="muted small">No decisions recorded. The change is pending.</div>;
  return (
    <table className="small">
      <thead>
        <tr>
          <th className="num">#</th>
          <th>Decision</th>
          <th>Reviewer</th>
          <th>When</th>
          <th>Note</th>
          <th className="num">Supersedes</th>
        </tr>
      </thead>
      <tbody>
        {[...list].reverse().map((d) => (
          <tr key={d.id}>
            <td className="num">{d.id}</td>
            <td>
              <DecisionBadge d={d.decision} />
            </td>
            <td>{d.reviewer}</td>
            <td className="muted">{new Date(d.createdAt).toLocaleString()}</td>
            <td className="wrap">{d.note || <span className="muted">–</span>}</td>
            <td className="num">{d.supersedesId ?? "–"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DecisionForm({ change, acceptBlocked, onSaved }: { change: ChangeRow; acceptBlocked: string | null; onSaved: () => void }) {
  const router = useRouter();
  const [reviewer, setReviewer] = useLocalStorage("compair.reviewer");
  const [decision, setDecision] = useState<ChangeRow["decision"]>("accepted");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<(ApiError & { status: number }) | null>(null);
  const chosen = acceptBlocked && decision === "accepted" ? "requires_investigation" : decision;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await postJson<CreateDecisionRequest, DecisionRecord>(`/api/changes/${change.id}/decisions`, {
      decision: chosen,
      note,
      reviewer,
      supersedesId: change.decisionId,
    });
    setBusy(false);
    if (!r.ok) return setError({ ...r.error, status: r.status });
    setNote("");
    onSaved();
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="stack">
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label className="field">
          Decision
          <select value={chosen} onChange={(e) => setDecision(e.target.value as ChangeRow["decision"])}>
            {DECISIONS.map((d) => (
              <option key={d} value={d} disabled={d === "accepted" && acceptBlocked !== null}>
                {d.replace("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Reviewer
          <input type="text" value={reviewer} onChange={(e) => setReviewer(e.target.value)} placeholder="your name" required />
        </label>
        <button className="primary" disabled={busy || !reviewer.trim()}>
          Record decision
        </button>
      </div>
      <label className="field">
        Note
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this decision" />
      </label>
      {acceptBlocked && <div className="small muted">{acceptBlocked}</div>}
      {error && (
        <div className="banner err small row">
          <span>
            {error.status} <span className="mono">{error.code}</span>: {error.message}
          </span>
          {error.status === 409 && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                onSaved();
                router.refresh();
              }}
            >
              Reload
            </button>
          )}
        </div>
      )}
    </form>
  );
}

export default function ChangeDetail({
  change,
  geometry,
  headRevisionId,
  baseRevisionId,
  whereUsedVersion,
  acceptBlocked,
}: {
  change: ChangeRow | null;
  geometry: GeometryPair | undefined;
  headRevisionId: number;
  baseRevisionId: number;
  whereUsedVersion: { side: "base" | "head"; versionId: number } | null;
  acceptBlocked: string | null;
}) {
  const [reloadKey, setReloadKey] = useState(0);
  if (!change) {
    return (
      <section className="panel" style={{ flex: "1.2 1 0" }}>
        <div className="panel-head">
          <h2>Change</h2>
        </div>
        <div className="panel-body muted">Select a change in the table or click a coloured component in the 3D view.</div>
      </section>
    );
  }
  return (
    <section className="panel" style={{ flex: "1.2 1 0", display: "flex", flexDirection: "column" }}>
      <div className="panel-head">
        <h2>
          Change #{change.id} <span style={{ textTransform: "none", color: "var(--text)" }}>{change.name}</span>
        </h2>
        <span className="row">
          <Category c={change.category} />
          {change.stale && <span className="badge stale">stale</span>}
        </span>
      </div>
      <div className="panel-body scroll stack">
        {change.stale && (
          <div className="banner small">A later revision of this assembly changed the same part again. This decision may be out of date.</div>
        )}
        {geometry && (
          <div>
            <h3>Geometry properties</h3>
            <GeometryCompare base={geometry.base} head={geometry.head} />
          </div>
        )}
        {!geometry && (change.before != null || change.after != null) && (
          <div className="kv">
            <span>Before</span>
            <span className="mono">{JSON.stringify(change.before)}</span>
            <span>After</span>
            <span className="mono">{JSON.stringify(change.after)}</span>
          </div>
        )}
        <div>
          <h3>Where used ({whereUsedVersion?.side ?? "head"} revision)</h3>
          {whereUsedVersion ? (
            <WhereUsed
              revisionId={whereUsedVersion.side === "head" ? headRevisionId : baseRevisionId}
              versionId={whereUsedVersion.versionId}
            />
          ) : (
            <div className="muted small">–</div>
          )}
          <div className="note">Containing a changed part makes an assembly structurally dependent on the change. It does not mean the assembly is wrong.</div>
        </div>
        <div>
          <h3>Review</h3>
          <div className="row small" style={{ marginBottom: 6 }}>
            Current: <DecisionBadge d={change.decision} />
            {change.reviewer && (
              <span className="muted">
                by {change.reviewer}
                {change.decidedAt && `, ${new Date(change.decidedAt).toLocaleString()}`}
              </span>
            )}
          </div>
          <DecisionForm key={change.id} change={change} acceptBlocked={acceptBlocked} onSaved={() => setReloadKey((k) => k + 1)} />
        </div>
        <div>
          <h3>Decision history</h3>
          <History changeId={change.id} reloadKey={`${reloadKey}:${change.decisionId}`} />
        </div>
      </div>
    </section>
  );
}
