import "server-only";
import { schema } from "@compair/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type {
  BomDiffLine,
  BomLine,
  ChangeRow,
  ComparisonRow,
  Finding,
  GeometryInfo,
  GeometryPair,
  ImpactedRow,
  Occurrence,
  ProjectSummary,
  RevisionModel,
  RevisionRow,
  WhereUsedRow,
} from "./contracts";
import { db, pool } from "./db";

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export async function listProjects(): Promise<ProjectSummary[]> {
  const { rows } = await pool().query(`
    select p.id, p.slug, p.name, p.created_at,
           a.id as assembly_id, a.name as assembly_name,
           (select count(*) from revisions r where r.assembly_id = a.id) as revisions,
           (select max(seq) from revisions r where r.assembly_id = a.id) as latest_seq
    from projects p left join assemblies a on a.project_id = p.id
    order by p.name, a.name`);
  const out = new Map<number, ProjectSummary>();
  for (const r of rows) {
    const id = Number(r.id);
    let p = out.get(id);
    if (!p) {
      p = { id, slug: r.slug, name: r.name, createdAt: iso(r.created_at), assemblies: [] };
      out.set(id, p);
    }
    if (r.assembly_id !== null) {
      p.assemblies.push({
        id: Number(r.assembly_id),
        name: r.assembly_name,
        revisions: Number(r.revisions),
        latestSeq: n(r.latest_seq),
      });
    }
  }
  return [...out.values()];
}

export async function getProject(slug: string) {
  const [p] = await db().select().from(schema.projects).where(eq(schema.projects.slug, slug));
  return p ?? null;
}

export async function getAssembly(slug: string, assemblyId: number) {
  const [row] = await db()
    .select({ assembly: schema.assemblies, project: schema.projects })
    .from(schema.assemblies)
    .innerJoin(schema.projects, eq(schema.projects.id, schema.assemblies.projectId))
    .where(and(eq(schema.assemblies.id, assemblyId), eq(schema.projects.slug, slug)));
  return row ?? null;
}

export async function listRevisions(assemblyId: number): Promise<RevisionRow[]> {
  const rows = await db()
    .select({ r: schema.revisions, a: schema.artifacts })
    .from(schema.revisions)
    .innerJoin(schema.artifacts, eq(schema.artifacts.id, schema.revisions.sourceArtifactId))
    .where(eq(schema.revisions.assemblyId, assemblyId))
    .orderBy(desc(schema.revisions.seq));
  return rows.map(({ r, a }) => ({
    id: r.id,
    seq: r.seq,
    label: r.label,
    status: r.status as RevisionRow["status"],
    importError: r.importError,
    createdAt: r.createdAt.toISOString(),
    sourceName: a.originalName,
    sourceSha: a.sha256,
  }));
}

export async function listComparisons(assemblyId: number): Promise<ComparisonRow[]> {
  const { rows } = await pool().query(
    `select c.id, c.base_revision_id, c.head_revision_id, b.seq as base_seq, h.seq as head_seq,
            c.status, c.summary, c.created_at
     from comparisons c
     join revisions b on b.id = c.base_revision_id
     join revisions h on h.id = c.head_revision_id
     where h.assembly_id = $1
     order by h.seq desc, b.seq desc, c.id desc`,
    [assemblyId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    baseRevisionId: Number(r.base_revision_id),
    headRevisionId: Number(r.head_revision_id),
    baseSeq: r.base_seq,
    headSeq: r.head_seq,
    status: r.status,
    summary: r.summary,
    createdAt: iso(r.created_at),
  }));
}

export async function latestReadyRevision(assemblyId: number) {
  const [r] = await db()
    .select({ id: schema.revisions.id, seq: schema.revisions.seq })
    .from(schema.revisions)
    .where(and(eq(schema.revisions.assemblyId, assemblyId), eq(schema.revisions.status, "ready")))
    .orderBy(desc(schema.revisions.seq))
    .limit(1);
  return r ?? null;
}

function geometryFromRow(r: Record<string, unknown>): GeometryInfo {
  return {
    id: Number(r.id),
    meshSha: (r.mesh_sha as string | null) ?? null,
    volume: Number(r.volume),
    area: Number(r.area),
    faces: Number(r.faces),
    edges: Number(r.edges),
    solids: Number(r.solids),
    dims: r.dims as number[],
    bbox: r.bbox as number[],
    surfaceTypes: (r.surface_types as Record<string, number>) ?? {},
  };
}

const GEOMETRY_COLUMNS = `g.id, g.volume, g.area, g.faces, g.edges, g.solids, g.dims, g.bbox,
  g.props->'surface_types' as surface_types, a.sha256 as mesh_sha`;

export async function loadRevisionModel(revisionId: number): Promise<RevisionModel> {
  const p = pool();
  const [occ, inst, geo, bom] = await Promise.all([
    p.query(
      `select o.path, o.version_id, o.depth, o.world, pv.name as def_name, pv.kind, pv.part_id, pv.geometry_id,
              ci.name as inst_name
       from compair_occurrences($1) o
       join part_versions pv on pv.id = o.version_id
       left join component_instances ci on ci.id = o.path[cardinality(o.path)]`,
      [revisionId],
    ),
    p.query(`select id, inst_key from component_instances where revision_id = $1`, [revisionId]),
    p.query(
      `select ${GEOMETRY_COLUMNS}
       from geometries g left join artifacts a on a.id = g.mesh_artifact_id
       where g.id in (select geometry_id from part_versions where revision_id = $1 and geometry_id is not null)`,
      [revisionId],
    ),
    p.query(`select * from compair_bom($1) order by name`, [revisionId]),
  ]);

  const instKey = new Map<number, string>(inst.rows.map((r) => [Number(r.id), r.inst_key]));
  const occurrences: Occurrence[] = occ.rows.map((r) => {
    const path = (r.path as string[]).map(Number);
    return {
      key: path.join("."),
      path,
      parentKey: path.length === 0 ? null : path.slice(0, -1).join("."),
      depth: r.depth,
      versionId: Number(r.version_id),
      partId: n(r.part_id),
      kind: r.kind,
      defName: r.def_name,
      instName: r.inst_name,
      keyPath: path.map((id) => instKey.get(id) ?? `#${id}`).join("/"),
      geometryId: n(r.geometry_id),
      world: r.world,
    };
  });
  const geometries: Record<number, GeometryInfo> = {};
  for (const r of geo.rows) geometries[Number(r.id)] = geometryFromRow(r);
  const bomLines: BomLine[] = bom.rows.map((r) => ({
    versionId: Number(r.version_id),
    partId: n(r.part_id),
    name: r.name,
    kind: r.kind,
    quantity: Number(r.quantity),
  }));
  return { revisionId, occurrences, geometries, bom: bomLines };
}

export async function loadFindings(revisionId: number, states: string[]): Promise<Finding[]> {
  const { rows } = await pool().query(
    `select f.id, f.a_path, f.b_path, f.a_version_id, f.b_version_id, a.name as a_name, b.name as b_name,
            f.state, f.common_volume, f.min_distance
     from interference_findings f
     join part_versions a on a.id = f.a_version_id
     join part_versions b on b.id = f.b_version_id
     where f.analysis_id = (select max(id) from revision_analyses where revision_id = $1)
       and f.state = any($2::text[])
     order by case f.state when 'interference' then 0 when 'inconclusive' then 1 else 2 end,
              f.common_volume desc nulls last, f.id`,
    [revisionId, states],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    aPath: r.a_path,
    bPath: r.b_path,
    aVersionId: Number(r.a_version_id),
    bVersionId: Number(r.b_version_id),
    aName: r.a_name,
    bName: r.b_name,
    state: r.state,
    commonVolume: n(r.common_volume),
    minDistance: n(r.min_distance),
  }));
}

export async function whereUsed(revisionId: number, versionId: number): Promise<WhereUsedRow[]> {
  const { rows } = await pool().query(
    `select version_id, name, min_depth, paths from compair_where_used($1, $2) order by min_depth, name`,
    [revisionId, versionId],
  );
  return rows.map((r) => ({
    versionId: Number(r.version_id),
    name: r.name,
    minDepth: Number(r.min_depth),
    paths: Number(r.paths),
  }));
}

export async function getRevisionBySeq(assemblyId: number, seq: number) {
  const [r] = await db()
    .select()
    .from(schema.revisions)
    .where(and(eq(schema.revisions.assemblyId, assemblyId), eq(schema.revisions.seq, seq)));
  return r ?? null;
}

export async function getComparison(comparisonId: number) {
  const [c] = await db().select().from(schema.comparisons).where(eq(schema.comparisons.id, comparisonId));
  if (!c) return null;
  const revs = await db()
    .select()
    .from(schema.revisions)
    .where(sql`${schema.revisions.id} in (${c.baseRevisionId}, ${c.headRevisionId})`);
  const base = revs.find((r) => r.id === c.baseRevisionId)!;
  const head = revs.find((r) => r.id === c.headRevisionId)!;
  return { comparison: c, base, head };
}

export async function loadMatchedInstances(comparisonId: number): Promise<[number, number][]> {
  const { rows } = await pool().query(
    `select base_ref, head_ref from matches
     where comparison_id = $1 and level = 'instance' and status in ('matched', 'confirmed', 'reparented')
       and base_ref is not null and head_ref is not null`,
    [comparisonId],
  );
  return rows.map(row => [Number(row.base_ref), Number(row.head_ref)]);
}

export async function loadChanges(comparisonId: number): Promise<ChangeRow[]> {
  const { rows } = await pool().query(
    `select cr.id, cr.category, cr.level, cr.base_ref, cr.head_ref, cr.part_id, cr.name, cr.field,
            cr.before, cr.after, cr.evidence, cr.analysis_status,
            s.decision, s.decision_id, s.reviewer, s.note, s.decided_at, s.stale,
            m.method as m_method, m.stage as m_stage, m.score as m_score, m.status as m_status, m.evidence as m_evidence
     from change_records cr join v_review_status s on s.change_record_id = cr.id
     left join lateral (
       select method, stage, score, status, evidence from matches m
       where m.comparison_id = cr.comparison_id and m.level = cr.level
         and (m.head_ref = cr.head_ref or (cr.head_ref is null and m.head_ref is null and m.base_ref = cr.base_ref))
       order by m.id desc limit 1
     ) m on true
     where cr.comparison_id = $1
     order by array_position(enum_range(null::change_category), cr.category), cr.name, cr.id`,
    [comparisonId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    category: r.category,
    level: r.level,
    baseRef: n(r.base_ref),
    headRef: n(r.head_ref),
    partId: n(r.part_id),
    name: r.name,
    field: r.field,
    before: r.before,
    after: r.after,
    evidence: r.evidence,
    analysisStatus: r.analysis_status,
    decision: r.decision,
    decisionId: n(r.decision_id),
    reviewer: r.reviewer,
    note: r.note,
    decidedAt: r.decided_at ? iso(r.decided_at) : null,
    stale: r.stale,
    match:
      r.m_method === null
        ? null
        : { method: r.m_method, stage: r.m_stage, score: Number(r.m_score), status: r.m_status, evidence: r.m_evidence },
  }));
}

export async function loadGeometryPairs(comparisonId: number): Promise<GeometryPair[]> {
  const { rows } = await pool().query(
    `select cr.id as change_id, bg.id as b_id, hg.id as h_id
     from change_records cr
     left join part_versions bv on bv.id = cr.base_ref
     left join part_versions hv on hv.id = cr.head_ref
     left join geometries bg on bg.id = bv.geometry_id
     left join geometries hg on hg.id = hv.geometry_id
     where cr.comparison_id = $1 and cr.level = 'definition'
       and cr.category in ('geometry_modified', 'geometry_inconclusive')`,
    [comparisonId],
  );
  const ids = [...new Set(rows.flatMap((r) => [r.b_id, r.h_id]).filter((v) => v !== null).map(Number))];
  if (ids.length === 0) return [];
  const geo = await pool().query(
    `select ${GEOMETRY_COLUMNS} from geometries g left join artifacts a on a.id = g.mesh_artifact_id
     where g.id = any($1::bigint[])`,
    [ids],
  );
  const byId = new Map(geo.rows.map((r) => [Number(r.id), geometryFromRow(r)]));
  return rows.map((r) => ({
    changeId: Number(r.change_id),
    base: r.b_id === null ? null : (byId.get(Number(r.b_id)) ?? null),
    head: r.h_id === null ? null : (byId.get(Number(r.h_id)) ?? null),
  }));
}

export async function loadBomDiff(baseRevisionId: number, headRevisionId: number): Promise<BomDiffLine[]> {
  const { rows } = await pool().query(
    `select coalesce(h.part_id, b.part_id) as part_id, coalesce(h.name, b.name) as name, coalesce(h.kind, b.kind) as kind,
            coalesce(b.quantity, 0) as base_qty, coalesce(h.quantity, 0) as head_qty, b.name as base_name, h.name as head_name
     from compair_bom($1) b full join compair_bom($2) h on h.part_id = b.part_id
     where coalesce(b.quantity, 0) <> coalesce(h.quantity, 0) or b.name is distinct from h.name
     order by 2`,
    [baseRevisionId, headRevisionId],
  );
  return rows.map((r) => ({
    partId: n(r.part_id),
    name: r.name,
    kind: r.kind,
    baseQty: Number(r.base_qty),
    headQty: Number(r.head_qty),
    baseName: r.base_name,
    headName: r.head_name,
  }));
}

export async function loadImpacted(comparisonId: number): Promise<ImpactedRow[]> {
  const { rows } = await pool().query(
    `select version_id, name, changes, categories from compair_impacted($1) order by changes desc, name`,
    [comparisonId],
  );
  return rows.map((r) => ({
    versionId: Number(r.version_id),
    name: r.name,
    changes: Number(r.changes),
    categories: r.categories,
  }));
}

export async function listDecisions(changeRecordId: number) {
  return db()
    .select()
    .from(schema.reviewDecisions)
    .where(eq(schema.reviewDecisions.changeRecordId, changeRecordId))
    .orderBy(asc(schema.reviewDecisions.id));
}
