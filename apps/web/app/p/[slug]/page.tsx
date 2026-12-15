import Link from "next/link";
import { notFound } from "next/navigation";
import TopBar from "@/components/Crumbs";
import { CreateAssemblyForm } from "@/components/Forms";
import { getProject, listProjects } from "@/lib/data";

export default async function ProjectPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const project = await getProject(slug);
  if (!project) notFound();
  const summary = (await listProjects()).find((p) => p.id === project.id);
  const assemblies = summary?.assemblies ?? [];
  return (
    <>
      <TopBar items={[{ href: "/", label: "projects" }, { label: project.name }]} />
      <main className="page stack">
        <h1>{project.name}</h1>
        <section className="panel">
          <table>
            <thead>
              <tr>
                <th>Assembly</th>
                <th className="num">Revisions</th>
                <th className="num">Latest</th>
              </tr>
            </thead>
            <tbody>
              {assemblies.length === 0 && (
                <tr>
                  <td colSpan={3} className="muted">
                    No assemblies yet. Create one, then upload a STEP file as its first revision.
                  </td>
                </tr>
              )}
              {assemblies.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link href={`/p/${slug}/a/${a.id}`}>{a.name}</Link>
                  </td>
                  <td className="num">{a.revisions}</td>
                  <td className="num">
                    {a.latestSeq ? <Link href={`/p/${slug}/a/${a.id}/r/${a.latestSeq}`}>rev {a.latestSeq}</Link> : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>New assembly</h2>
          </div>
          <div className="panel-body">
            <CreateAssemblyForm slug={slug} />
          </div>
        </section>
      </main>
    </>
  );
}
