import Link from "next/link";
import { notFound } from "next/navigation";
import { ComparePicker, LiveStatus, UploadForm } from "@/components/AssemblyClient";
import TopBar from "@/components/Crumbs";
import { getAssembly, listComparisons, listRevisions } from "@/lib/data";
import { parseId } from "@/lib/http";

function errorText(e: unknown) {
  if (!e) return "";
  if (typeof e === "string") return e;
  const o = e as { message?: string; code?: string };
  return [o.code, o.message].filter(Boolean).join(": ") || JSON.stringify(e);
}

export default async function AssemblyPage({ params }: { params: Promise<{ slug: string; assemblyId: string }> }) {
  const { slug, assemblyId: raw } = await params;
  const assemblyId = parseId(raw);
  const found = assemblyId ? await getAssembly(slug, assemblyId) : null;
  if (!found || !assemblyId) notFound();
  const { assembly, project } = found;
  const [revisions, comparisons] = await Promise.all([listRevisions(assemblyId), listComparisons(assemblyId)]);
  const nextSeq = (revisions[0]?.seq ?? 0) + 1;
  const compared = new Set(comparisons.map((c) => c.headRevisionId));
  const awaiting = (r: (typeof revisions)[number]) =>
    r.status === "ready" && !compared.has(r.id) && revisions.some((p) => p.seq < r.seq && p.status === "ready");
  const base = `/p/${slug}/a/${assemblyId}`;

  return (
    <>
      <TopBar items={[{ href: "/", label: "projects" }, { href: `/p/${slug}`, label: project.name }, { label: assembly.name }]} />
      <main className="page stack">
        <h1>{assembly.name}</h1>
        <section className="panel">
          <div className="panel-head">
            <h2>Revisions</h2>
          </div>
          <table>
            <thead>
              <tr>
                <th className="num">Seq</th>
                <th>Label</th>
                <th>Status</th>
                <th>Source file</th>
                <th>Created</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {revisions.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No revisions yet. Upload a STEP file below.
                  </td>
                </tr>
              )}
              {revisions.map((r) => (
                <tr key={r.id}>
                  <td className="num">{r.seq}</td>
                  <td>{r.label}</td>
                  <td className="wrap">
                    <LiveStatus revisionId={r.id} status={r.status} awaitingComparison={awaiting(r)} />
                    {r.status === "failed" && <div className="error small">{errorText(r.importError)}</div>}
                  </td>
                  <td className="mono" title={r.sourceSha}>
                    {r.sourceName ?? r.sourceSha.slice(0, 12)}
                  </td>
                  <td className="muted">{new Date(r.createdAt).toLocaleString()}</td>
                  <td>
                    <Link href={`${base}/r/${r.seq}`}>workbench</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Upload revision</h2>
          </div>
          <div className="panel-body">
            <UploadForm assemblyId={assemblyId} nextSeq={nextSeq} />
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Compare</h2>
          </div>
          <div className="panel-body stack">
            <ComparePicker key={revisions.length} slug={slug} assemblyId={assemblyId} revisions={revisions} />
            <table>
              <thead>
                <tr>
                  <th>Comparison</th>
                  <th>Base → head</th>
                  <th>Changes</th>
                  <th className="num">Impacted assemblies</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {comparisons.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      No comparisons yet.
                    </td>
                  </tr>
                )}
                {comparisons.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link href={`${base}/compare/${c.id}`}>#{c.id}</Link>
                    </td>
                    <td>
                      rev {c.baseSeq} → rev {c.headSeq}
                    </td>
                    <td className="wrap small">
                      {Object.entries(c.summary?.counts ?? {})
                        .map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`)
                        .join(" · ") || "none"}
                    </td>
                    <td className="num">{c.summary?.impacted ?? "–"}</td>
                    <td className="muted">{new Date(c.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </>
  );
}
