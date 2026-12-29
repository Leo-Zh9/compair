-- Functions, views and triggers that the ORM schema does not express.

ALTER TABLE "revisions" ADD CONSTRAINT "revisions_root_version"
  FOREIGN KEY ("root_version_id") REFERENCES "part_versions"("id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- 4x4 row-major matrix product.
CREATE FUNCTION mat4_mul(a float8[], b float8[]) RETURNS float8[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT array_agg(v ORDER BY r, c) FROM (
    SELECT r, c, sum(a[r * 4 + k + 1] * b[k * 4 + c + 1]) AS v
    FROM generate_series(0, 3) r, generate_series(0, 3) c, generate_series(0, 3) k
    GROUP BY r, c
  ) m
$$;
--> statement-breakpoint

-- Reject an edge whose child can already reach its parent in the same revision.
CREATE FUNCTION compair_reject_cycle() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    WITH RECURSIVE down(v) AS (
      SELECT NEW.child_version_id
      UNION
      SELECT ci.child_version_id FROM component_instances ci JOIN down ON ci.parent_version_id = down.v
      WHERE ci.revision_id = NEW.revision_id
    )
    SELECT 1 FROM down WHERE v = NEW.parent_version_id
  ) THEN
    RAISE EXCEPTION 'cyclic assembly relationship: % already contains %', NEW.child_version_id, NEW.parent_version_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER component_instances_no_cycle BEFORE INSERT OR UPDATE ON component_instances
  FOR EACH ROW EXECUTE FUNCTION compair_reject_cycle();
--> statement-breakpoint

-- Every root-to-node path of a revision with its world transform.
CREATE FUNCTION compair_occurrences(rev bigint)
RETURNS TABLE (path bigint[], version_id bigint, depth int, world float8[])
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE occ(path, version_id, depth, world) AS (
    SELECT ARRAY[]::bigint[], r.root_version_id, 0,
           ARRAY[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]::float8[]
    FROM revisions r WHERE r.id = rev
    UNION ALL
    SELECT occ.path || ci.id, ci.child_version_id, occ.depth + 1, mat4_mul(occ.world, ci.transform)
    FROM occ JOIN component_instances ci ON ci.parent_version_id = occ.version_id
    WHERE ci.revision_id = rev
  )
  SELECT * FROM occ
$$;
--> statement-breakpoint

-- Total quantity of every definition under the root (repeated sub-assemblies multiply).
CREATE FUNCTION compair_bom(rev bigint)
RETURNS TABLE (version_id bigint, part_id bigint, name text, kind text, quantity bigint)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE q(version_id, mult) AS (
    SELECT r.root_version_id, 1::bigint FROM revisions r WHERE r.id = rev
    UNION ALL
    SELECT ci.child_version_id, q.mult
    FROM q JOIN component_instances ci ON ci.parent_version_id = q.version_id
    WHERE ci.revision_id = rev
  )
  SELECT pv.id, pv.part_id, pv.name, pv.kind, sum(q.mult)
  FROM q JOIN part_versions pv ON pv.id = q.version_id
  WHERE pv.id <> (SELECT root_version_id FROM revisions WHERE id = rev)
  GROUP BY pv.id, pv.part_id, pv.name, pv.kind
$$;
--> statement-breakpoint

-- Every assembly that contains a definition, directly or transitively, with the
-- shortest depth and the number of distinct paths.
CREATE FUNCTION compair_where_used(rev bigint, target bigint)
RETURNS TABLE (version_id bigint, name text, min_depth int, paths bigint)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up(version_id, depth) AS (
    SELECT ci.parent_version_id, 1 FROM component_instances ci
    WHERE ci.revision_id = rev AND ci.child_version_id = target
    UNION ALL
    SELECT ci.parent_version_id, up.depth + 1
    FROM up JOIN component_instances ci ON ci.child_version_id = up.version_id
    WHERE ci.revision_id = rev
  )
  SELECT pv.id, pv.name, min(up.depth), count(*)
  FROM up JOIN part_versions pv ON pv.id = up.version_id
  GROUP BY pv.id, pv.name
$$;
--> statement-breakpoint

-- Assemblies in the head revision that contain a changed definition. This is
-- structural dependency: a parent is potentially affected, not known to be wrong.
CREATE FUNCTION compair_impacted(cmp bigint)
RETURNS TABLE (version_id bigint, name text, changes bigint, categories text[])
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE c AS (SELECT head_revision_id AS rev FROM comparisons WHERE id = cmp),
  seeds AS (
    SELECT cr.id AS change_id, cr.category::text AS category,
           CASE WHEN cr.level = 'definition' THEN cr.head_ref
                ELSE (SELECT parent_version_id FROM component_instances WHERE id = cr.head_ref) END AS v
    FROM change_records cr WHERE cr.comparison_id = cmp AND cr.head_ref IS NOT NULL
  ),
  up(change_id, category, v) AS (
    SELECT change_id, category, v FROM seeds WHERE v IS NOT NULL
    UNION
    SELECT up.change_id, up.category, ci.parent_version_id
    FROM up JOIN component_instances ci ON ci.child_version_id = up.v, c
    WHERE ci.revision_id = c.rev
  )
  SELECT pv.id, pv.name, count(DISTINCT up.change_id), array_agg(DISTINCT up.category ORDER BY up.category)
  FROM up JOIN part_versions pv ON pv.id = up.v
  WHERE pv.kind = 'assembly'
  GROUP BY pv.id, pv.name
$$;
--> statement-breakpoint

-- Current decision per change record, and whether a later revision of the same
-- assembly changed the same part again (the earlier decision is then stale).
CREATE VIEW v_review_status AS
WITH latest AS (
  SELECT DISTINCT ON (rd.change_record_id) rd.*
  FROM review_decisions rd
  ORDER BY rd.change_record_id, rd.id DESC
)
SELECT cr.id AS change_record_id, cr.comparison_id, cr.category, cr.name, cr.part_id,
       coalesce(l.decision, 'pending') AS decision, l.id AS decision_id, l.reviewer, l.note, l.created_at AS decided_at,
       EXISTS (
         SELECT 1 FROM change_records cr2
         JOIN comparisons c2 ON c2.id = cr2.comparison_id
         JOIN revisions h2 ON h2.id = c2.head_revision_id
         JOIN comparisons c1 ON c1.id = cr.comparison_id
         JOIN revisions h1 ON h1.id = c1.head_revision_id
         WHERE cr.part_id IS NOT NULL AND cr2.part_id = cr.part_id
           AND h2.assembly_id = h1.assembly_id AND h2.seq > h1.seq
       ) AS stale
FROM change_records cr LEFT JOIN latest l ON l.change_record_id = cr.id;
--> statement-breakpoint

-- Open work per assembly of a revision: unresolved identities and inconclusive geometry.
CREATE VIEW v_unresolved_by_assembly AS
SELECT c.id AS comparison_id, i.version_id AS assembly_version_id, i.name,
       count(*) FILTER (WHERE cr.category = 'unresolved_identity') AS unresolved_identity,
       count(*) FILTER (WHERE cr.category = 'geometry_inconclusive') AS geometry_inconclusive
FROM comparisons c
CROSS JOIN LATERAL compair_impacted(c.id) i
JOIN change_records cr ON cr.comparison_id = c.id AND cr.category::text = ANY (i.categories)
WHERE cr.category IN ('unresolved_identity', 'geometry_inconclusive')
GROUP BY c.id, i.version_id, i.name;
--> statement-breakpoint

CREATE VIEW v_job_queue AS
SELECT kind, state, count(*) AS jobs,
       min(run_after) FILTER (WHERE state = 'queued') AS oldest_queued,
       count(*) FILTER (WHERE state = 'running' AND lease_expires_at < now()) AS expired_leases
FROM analysis_jobs GROUP BY kind, state;
--> statement-breakpoint

-- Review history is append-only.
CREATE FUNCTION compair_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
--> statement-breakpoint
CREATE TRIGGER review_decisions_append_only BEFORE UPDATE OR DELETE ON review_decisions
  FOR EACH ROW EXECUTE FUNCTION compair_append_only();
--> statement-breakpoint

-- Job protocol shared by the Go service and the Python workers.
-- A claim hands out a fresh owner token; only that token can heartbeat, complete
-- or fail the job, so a worker whose lease was taken over cannot write.
CREATE FUNCTION compair_claim_job(kinds text[], worker text, lease_seconds int)
RETURNS SETOF analysis_jobs
LANGUAGE sql AS $$
  UPDATE analysis_jobs j
  SET state = 'running', owner_token = gen_random_uuid(), worker_id = worker,
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      attempts = j.attempts + 1, started_at = now()
  WHERE j.id = (
    SELECT id FROM analysis_jobs
    WHERE state = 'queued' AND run_after <= now() AND kind = ANY (kinds)
    ORDER BY priority DESC, run_after, id
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING j.*
$$;
--> statement-breakpoint

CREATE FUNCTION compair_heartbeat(job bigint, token uuid, lease_seconds int) RETURNS boolean
LANGUAGE sql AS $$
  WITH u AS (
    UPDATE analysis_jobs SET lease_expires_at = now() + make_interval(secs => lease_seconds)
    WHERE id = job AND owner_token = token AND state = 'running'
    RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM u)
$$;
--> statement-breakpoint

CREATE FUNCTION compair_complete_job(job bigint, token uuid, res jsonb) RETURNS boolean
LANGUAGE sql AS $$
  WITH u AS (
    UPDATE analysis_jobs SET state = 'succeeded', result = res, finished_at = now(), lease_expires_at = NULL
    WHERE id = job AND owner_token = token AND state = 'running'
    RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM u)
$$;
--> statement-breakpoint

CREATE FUNCTION compair_fail_job(job bigint, token uuid, err jsonb, retryable boolean) RETURNS text
LANGUAGE sql AS $$
  WITH u AS (
    UPDATE analysis_jobs SET
      state = CASE WHEN retryable AND attempts < max_attempts THEN 'queued'::job_state ELSE 'dead'::job_state END,
      error = err, owner_token = NULL, lease_expires_at = NULL,
      run_after = now() + make_interval(secs => 2 ^ attempts),
      finished_at = CASE WHEN retryable AND attempts < max_attempts THEN NULL ELSE now() END
    WHERE id = job AND owner_token = token AND state = 'running'
    RETURNING state::text
  ) SELECT coalesce((SELECT state FROM u), 'not_owner')
$$;
--> statement-breakpoint

-- Requeue jobs whose worker stopped renewing its lease. Clearing the token is what
-- locks the old worker out.
CREATE FUNCTION compair_reap_expired() RETURNS int
LANGUAGE sql AS $$
  WITH u AS (
    UPDATE analysis_jobs SET
      state = CASE WHEN attempts < max_attempts THEN 'queued'::job_state ELSE 'dead'::job_state END,
      owner_token = NULL, lease_expires_at = NULL,
      error = jsonb_build_object('code', 'lease_expired', 'worker', worker_id),
      finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END
    WHERE state = 'running' AND lease_expires_at < now()
    RETURNING 1
  ) SELECT count(*)::int FROM u
$$;
