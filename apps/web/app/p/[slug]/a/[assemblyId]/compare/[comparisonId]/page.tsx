import Link from "next/link";
import { notFound } from "next/navigation";
import TopBar from "@/components/Crumbs";
import ReviewClient from "@/components/review/ReviewClient";
import StoreProvider from "@/components/StoreProvider";
import {
  getAssembly,
  getComparison,
  latestReadyRevision,
  listComparisons,
  loadBomDiff,
  loadChanges,
  loadFindings,
  loadGeometryPairs,
  loadImpacted,
  loadMatchedInstances,
  loadRevisionModel,
} from "@/lib/data";
import { parseId } from "@/lib/http";
import { decodeSel } from "@/lib/model";
import type { Selection } from "@/lib/store";

function parseSel(raw: string | undefined): Selection | null {
  const m = raw?.match(/^([bh]):(.*)$/);
  if (!m) return null;
  const key = decodeSel(m[2]);
  return key === null ? null : { side: m[1] === "b" ? "base" : "head", key };
}

export default async function ComparePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; assemblyId: string; comparisonId: string }>;
  searchParams: Promise<{ sel?: string; change?: string }>;
}) {
  const { slug, assemblyId: rawA, comparisonId: rawC } = await params;
  const sp = await searchParams;
  const assemblyId = parseId(rawA);
  const comparisonId = parseId(rawC);
  const found = assemblyId ? await getAssembly(slug, assemblyId) : null;
  const cmp = comparisonId ? await getComparison(comparisonId) : null;
  if (!found || !assemblyId || !comparisonId || !cmp || cmp.head.assemblyId !== assemblyId) notFound();
  const { assembly, project } = found;
  const { base, head, comparison } = cmp;

  const [baseModel, headModel, changes, pairs, geometryPairs, bomDiff, impacted, findings, latest, comparisons] = await Promise.all([
    loadRevisionModel(base.id),
    loadRevisionModel(head.id),
    loadChanges(comparisonId),
    loadMatchedInstances(comparisonId),
    loadGeometryPairs(comparisonId),
    loadBomDiff(base.id, head.id),
    loadImpacted(comparisonId),
    loadFindings(head.id, ["interference", "inconclusive", "contact"]),
    latestReadyRevision(assemblyId),
    listComparisons(assemblyId),
  ]);

  const newer = latest && latest.id !== head.id ? latest : null;
  const newerComparison = newer ? comparisons.find((c) => c.headRevisionId === newer.id) : undefined;
  const acceptBlocked = newer
    ? `A newer revision exists (rev ${newer.seq}). Changes here cannot be accepted; review the comparison that ends at rev ${newer.seq}.`
    : null;
  const changeParam = sp.change ? parseId(sp.change) : null;
  const selectedChangeId = changeParam && changes.some((c) => c.id === changeParam) ? changeParam : null;
  const base_ = `/p/${slug}/a/${assemblyId}`;
  const counts = Object.entries((comparison.summary as { counts?: Record<string, number> })?.counts ?? {});
  const decided = changes.filter((c) => c.decision !== "pending").length;

  return (
    <>
      <TopBar
        items={[
          { href: "/", label: "projects" },
          { href: `/p/${slug}`, label: project.name },
          { href: base_, label: assembly.name },
          { label: `compare #${comparison.id}` },
        ]}
      >
        <a className="small" href={`/api/comparisons/${comparison.id}/report`} style={{ color: "#e5e9ee" }}>
          Export JSON
        </a>
        <a className="small" href={`/api/comparisons/${comparison.id}/report?format=csv`} style={{ color: "#e5e9ee" }}>
          Export CSV
        </a>
      </TopBar>
      <main className="workbench">
        <div className="wb-head">
          <h1 style={{ margin: 0 }}>
            <Link href={`${base_}/r/${base.seq}`}>rev {base.seq}</Link> <span className="muted">{base.label}</span> →{" "}
            <Link href={`${base_}/r/${head.seq}`}>rev {head.seq}</Link> <span className="muted">{head.label}</span>
          </h1>
          <span className="small muted">
            {changes.length} changes · {decided} decided · {counts.map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ")}
          </span>
          {newer && (
            <span className="banner small">
              A newer revision exists (rev {newer.seq}).{" "}
              {newerComparison ? <Link href={`${base_}/compare/${newerComparison.id}`}>Review comparison #{newerComparison.id}</Link> : "Accepting is disabled here."}
            </span>
          )}
        </div>
        <StoreProvider
          key={comparison.id}
          preloaded={{ comparisonId: comparison.id, revisionId: head.id, selectedChangeId, selection: parseSel(sp.sel) }}
        >
          <ReviewClient
            base={baseModel}
            head={headModel}
            changes={changes}
            pairs={pairs}
            geometryPairs={geometryPairs}
            bomDiff={bomDiff}
            impacted={impacted}
            findings={findings}
            acceptBlocked={acceptBlocked}
          />
        </StoreProvider>
      </main>
    </>
  );
}
