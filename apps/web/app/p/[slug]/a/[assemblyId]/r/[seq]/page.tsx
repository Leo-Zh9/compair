import Link from "next/link";
import { notFound } from "next/navigation";
import TopBar from "@/components/Crumbs";
import RevisionSwitcher from "@/components/RevisionSwitcher";
import StoreProvider from "@/components/StoreProvider";
import WorkbenchClient from "@/components/WorkbenchClient";
import type { RevisionStatus } from "@/lib/contracts";
import { getAssembly, getRevisionBySeq, listRevisions, loadFindings, loadRevisionModel } from "@/lib/data";
import { parseId } from "@/lib/http";
import { decodeSel } from "@/lib/model";

export default async function RevisionPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; assemblyId: string; seq: string }>;
  searchParams: Promise<{ sel?: string; render?: string; tree?: string; bench?: string }>;
}) {
  const { slug, assemblyId: rawA, seq: rawSeq } = await params;
  const { sel, render, tree, bench } = await searchParams;
  const assemblyId = parseId(rawA);
  const seq = parseId(rawSeq);
  const found = assemblyId ? await getAssembly(slug, assemblyId) : null;
  if (!found || !assemblyId || !seq) notFound();
  const revision = await getRevisionBySeq(assemblyId, seq);
  if (!revision) notFound();
  const { assembly, project } = found;

  const ready = revision.status === "ready";
  const [model, findings, revisions] = await Promise.all([
    ready ? loadRevisionModel(revision.id) : null,
    ready ? loadFindings(revision.id, ["interference", "inconclusive", "contact"]) : [],
    listRevisions(assemblyId),
  ]);
  const selKey = decodeSel(sel);
  const base = `/p/${slug}/a/${assemblyId}`;

  return (
    <>
      <TopBar
        items={[
          { href: "/", label: "projects" },
          { href: `/p/${slug}`, label: project.name },
          { href: base, label: assembly.name },
          { label: `rev ${revision.seq}` },
        ]}
      >
        <RevisionSwitcher base={base} current={revision.seq} revisions={revisions.map((r) => ({ seq: r.seq, label: r.label, status: r.status }))} />
      </TopBar>
      <main className="workbench">
        <div className="wb-head">
          <h1 style={{ margin: 0 }}>
            {assembly.name} · rev {revision.seq} <span className="muted">{revision.label}</span>
          </h1>
          <span className="small muted">imported {revision.createdAt.toLocaleString()}</span>
          {revision.declaredUnits && <span className="small muted">units: {revision.declaredUnits.join(", ")}</span>}
          <Link className="small" href={base}>
            all revisions
          </Link>
        </div>
        <StoreProvider
          key={revision.id}
          preloaded={{ revisionId: revision.id, selection: selKey !== null && model?.occurrences.some((o) => o.key === selKey) ? { side: "head", key: selKey } : null }}
        >
          <WorkbenchClient
            revisionId={revision.id}
            model={model}
            findings={findings}
            status={revision.status as RevisionStatus}
            compareBase={`${base}/compare`}
            benchQuery={{ render, tree, bench }}
          />
        </StoreProvider>
      </main>
    </>
  );
}
