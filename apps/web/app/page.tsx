import Link from "next/link";
import TopBar from "@/components/Crumbs";
import { CreateProjectForm } from "@/components/Forms";
import { listProjects } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const projects = await listProjects();
  return (
    <>
      <TopBar items={[{ label: "projects" }]} />
      <main className="page stack">
        <h1>Projects</h1>
        <section className="panel">
          <table>
            <thead>
              <tr>
                <th>Project</th>
                <th>Slug</th>
                <th>Assembly</th>
                <th className="num">Revisions</th>
                <th className="num">Latest</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {projects.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No projects yet.
                  </td>
                </tr>
              )}
              {projects.flatMap((p) => {
                const rows = p.assemblies.length > 0 ? p.assemblies : [null];
                return rows.map((a, i) => (
                  <tr key={`${p.id}:${a?.id ?? "none"}`}>
                    <td>{i === 0 && <Link href={`/p/${p.slug}`}>{p.name}</Link>}</td>
                    <td className="mono">{i === 0 && p.slug}</td>
                    <td>
                      {a ? (
                        <Link href={`/p/${p.slug}/a/${a.id}`}>{a.name}</Link>
                      ) : (
                        <span className="muted">no assemblies</span>
                      )}
                    </td>
                    <td className="num">{a?.revisions ?? ""}</td>
                    <td className="num">
                      {a?.latestSeq ? <Link href={`/p/${p.slug}/a/${a.id}/r/${a.latestSeq}`}>rev {a.latestSeq}</Link> : ""}
                    </td>
                    <td className="muted">{i === 0 && new Date(p.createdAt).toLocaleDateString()}</td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>New project</h2>
          </div>
          <div className="panel-body">
            <CreateProjectForm />
          </div>
        </section>
      </main>
    </>
  );
}
