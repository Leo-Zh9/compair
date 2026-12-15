"use client";
import type { Finding, GeometryInfo, RevisionModel, WhereUsedResponse } from "@/lib/contracts";
import { useJson } from "@/lib/hooks";
import { fmt, keyPathNames, label, pathNames, ROOT, type ModelIndex } from "@/lib/model";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";

export function GeometryProps({ g }: { g: GeometryInfo }) {
  return (
    <div className="kv">
      <span>Volume</span>
      <span>{fmt(g.volume)} mm³</span>
      <span>Surface area</span>
      <span>{fmt(g.area)} mm²</span>
      <span>Dimensions</span>
      <span>{g.dims.map((d) => fmt(d)).join(" × ")} mm</span>
      <span>Faces / edges</span>
      <span>
        {g.faces} / {g.edges}
      </span>
      <span>Solids</span>
      <span>{g.solids}</span>
      <span>Surfaces</span>
      <span>
        {Object.entries(g.surfaceTypes)
          .map(([k, v]) => `${k} ${v}`)
          .join(", ") || "–"}
      </span>
    </div>
  );
}

export function WhereUsed({ revisionId, versionId }: { revisionId: number; versionId: number | null }) {
  const res = useJson<WhereUsedResponse>(versionId === null ? null : `/api/revisions/${revisionId}/where-used?version=${versionId}`);
  if (versionId === null) return null;
  if (res.status === "error") return <div className="error small">{res.error.message}</div>;
  if (!res.data || res.data.versionId !== versionId) return <div className="muted small">Loading…</div>;
  if (res.data.rows.length === 0) return <div className="muted small">Not used inside any assembly (root).</div>;
  return (
    <table className="small">
      <thead>
        <tr>
          <th>Used in</th>
          <th className="num">Depth</th>
          <th className="num">Paths</th>
        </tr>
      </thead>
      <tbody>
        {res.data.rows.map((r) => (
          <tr key={r.versionId}>
            <td>{r.name}</td>
            <td className="num">{r.minDepth}</td>
            <td className="num">{r.paths}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function FindingRows({
  findings,
  idx,
  onPick,
  selectedId,
  relativeTo,
}: {
  findings: Finding[];
  idx: ModelIndex;
  onPick?: (f: Finding) => void;
  selectedId?: number | null;
  // When set, show only the other component of each pair (the panel is narrow).
  relativeTo?: string;
}) {
  const inside = (p: string) => relativeTo !== undefined && (p === relativeTo || p.startsWith(relativeTo + "/"));
  return (
    <table className="small">
      <thead>
        <tr>
          <th>State</th>
          {relativeTo !== undefined ? (
            <th>With</th>
          ) : (
            <>
              <th>Component A</th>
              <th>Component B</th>
            </>
          )}
          <th className="num">Overlap mm³</th>
          <th className="num">Gap mm</th>
        </tr>
      </thead>
      <tbody>
        {findings.map((f) => {
          const other = inside(f.aPath) ? f.bPath : f.aPath;
          return (
            <tr key={f.id} className={`clickable finding-${f.state}${selectedId === f.id ? " sel" : ""}`} onClick={() => onPick?.(f)}>
              <td>{f.state}</td>
              {relativeTo !== undefined ? (
                <td className="wrap" title={other}>
                  {keyPathNames(idx, other)}
                </td>
              ) : (
                <>
                  <td className="wrap" title={f.aPath}>
                    {keyPathNames(idx, f.aPath)}
                  </td>
                  <td className="wrap" title={f.bPath}>
                    {keyPathNames(idx, f.bPath)}
                  </td>
                </>
              )}
              <td className="num">{fmt(f.commonVolume, 3)}</td>
              <td className="num">{fmt(f.minDistance, 3)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function Properties({ model, idx, findings }: { model: RevisionModel; idx: ModelIndex; findings: Finding[] }) {
  const dispatch = useAppDispatch();
  const selection = useWorkbench((s) => s.selection);
  const marked = useWorkbench((s) => s.markedPair);
  const occ = selection ? idx.byKey.get(selection.key) : undefined;

  if (!occ) {
    return (
      <section className="panel" style={{ flex: "3 1 0" }}>
        <div className="panel-head">
          <h2>Properties</h2>
        </div>
        <div className="panel-body muted">Select a component in the structure or the 3D view.</div>
      </section>
    );
  }

  const g = occ.geometryId !== null ? model.geometries[occ.geometryId] : undefined;
  const mine = findings.filter((f) => {
    if (occ.key === ROOT) return false;
    const under = (p: string) => p === occ.keyPath || p.startsWith(occ.keyPath + "/");
    return under(f.aPath) || under(f.bPath);
  });
  const w = occ.world;
  const markedKeys = marked ? marked.join("|") : null;

  return (
    <section className="panel" style={{ flex: "3 1 0" }}>
      <div className="panel-head">
        <h2>Properties</h2>
        <span className="badge">{occ.kind}</span>
      </div>
      <div className="panel-body scroll stack">
        <div className="kv">
          <span>Definition</span>
          <span>{occ.defName}</span>
          <span>Instance</span>
          <span>{occ.instName ?? "–"}</span>
          <span>Path</span>
          <span>{pathNames(idx, occ.key) || "(root)"}</span>
          <span>Instance keys</span>
          <span className="mono">{occ.keyPath || "–"}</span>
          <span>Position</span>
          <span>
            {fmt(w[3])}, {fmt(w[7])}, {fmt(w[11])} mm
          </span>
        </div>
        {g && (
          <div>
            <h3>Geometry</h3>
            <GeometryProps g={g} />
          </div>
        )}
        <div>
          <h3>Where used</h3>
          <WhereUsed revisionId={model.revisionId} versionId={occ.key === ROOT ? null : occ.versionId} />
        </div>
        <div>
          <h3>Interference findings ({mine.length})</h3>
          {mine.length === 0 ? (
            <div className="muted small">No interference, contact or inconclusive findings for {label(occ)}.</div>
          ) : (
            <FindingRows
              findings={mine}
              idx={idx}
              relativeTo={occ.keyPath}
              selectedId={mine.find((f) => markedKeys === [f.aPath, f.bPath].map((p) => idx.byKeyPath.get(p)?.key).join("|"))?.id ?? null}
              onPick={(f) => {
                const a = idx.byKeyPath.get(f.aPath)?.key;
                const b = idx.byKeyPath.get(f.bPath)?.key;
                if (a !== undefined && b !== undefined) dispatch(actions.markPair([a, b]));
              }}
            />
          )}
          <div className="note">Overlap can be intended, for example press fits or modelled thread engagement.</div>
        </div>
      </div>
    </section>
  );
}
