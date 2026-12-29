# Architecture

Compair has three entry points. The public reviewer and multi-format Action share one engine. The exact STEP CLI and self-hosted workbench share the Go and Python pipeline.

| Entry point | Runtime | Data and review state |
| --- | --- | --- |
| Public reviewer, `site/` | Static Next.js app and browser worker | Files and decisions stay on the device |
| GitHub Action, `action.yml` | GitHub runner | Reads Git revisions, writes a job summary, one PR comment and a JSON artifact |
| Exact CLI and workbench | Go, Python/Open CASCADE, optional service stack | CLI files and cache, or PostgreSQL and object storage for the workbench |

## Public reviewer and Action

`site/src/formats/compare.ts` dispatches models, robot descriptions and drawings. Model importers convert coordinates to millimeters and preserve available node transforms and component paths. The mesh comparator pairs parts, checks descriptors and samples matched surfaces in both directions. URDF and basic DXF use property comparisons. External resources stay unopened.

`site/scripts/parse-worker.ts` runs local comparisons in a cancellable browser worker. `site/scripts/review.mjs` compares local files with the same engine. The Action takes the two versions of a file out of Git and Git LFS, so the tools need no repository. It routes STEP pairs to the exact CLI and other supported formats to this shared engine.

The Action keeps one report comment on same-repository pull requests. Fork pull requests use the job summary and artifact. Optional failure categories control the check. The default author uses the workflow token. Repositories can supply a GitHub App installation token and slug for a custom author. See the [format guide](formats.md) and [GitHub review guide](github-review.md).

## Self-hosted STEP stack

```
browser ── Next.js (apps/web) ──────────────┐
             projects, uploads, review,      │ SQL (Drizzle, SQL functions)
             BOM and where-used queries      ▼
                                        PostgreSQL ◄── Go service (services/api)
             SSE and reports ──► Go ──┘     ▲  ▲         jobs: persist, compare, analyze
                                            │  │         outbox relay ──► Kafka ──► consumers
                                            │  └── Python geometry workers (workers/geometry)
                                            │        jobs: extract, equivalence, geometry_batch
S3-compatible object storage ◄──────────────┘        Open CASCADE through OCP
  step/<sha>, brep/<sha>, glb/<sha>, extraction/<sha>
```

## Service boundaries

| Component | Owns | Does not |
|---|---|---|
| Next.js app | projects, assemblies, uploads, review decisions, BOM and where-used pages, 3D workbench | touch geometry |
| Go service | job orchestration, matching, change classification, analysis planning and cache keys, outbox relay, consumers, SSE, report export, metrics | parse CAD |
| Python workers | STEP parsing, B-rep artifacts, tessellation, geometry properties, equivalence checks, interference checks | write domain tables (only artifacts, analysis results and job state) |
| PostgreSQL | every authoritative fact: revisions, identities, matches, changes, decisions, jobs, results, outbox | |

The service uses REST and the job table. Workers claim jobs through PostgreSQL.

## Pipeline for one upload

1. `POST /api/assemblies/{id}/revisions` (Next.js): checks size and the STEP header, stores the bytes at `step/<sha256>`, then in one transaction inserts the artifact, the revision (`importing`), an `extract` job and a `revision.uploaded` outbox row.
2. `extract` (Python): parses in a child process with CPU and memory limits, stores `brep/`, `glb/` and `extraction/` artifacts, then completes the job and enqueues `persist` in one transaction.
3. `persist` (Go): writes geometries, part versions and placement edges. If an earlier revision of the assembly is still importing it waits, so revisions are compared in order. First revision: new part identities, then `analyze`. Later revisions: `compare`.
4. `compare` (Go): matches against the previous revision. Exact geometry checks it needs go to an `equivalence` job, which re-enqueues `compare` once the results are cached. Then it writes matches, change records and part identities, emits `changes.identified` and `review.required`, and enqueues `analyze`.
5. `analyze` (Go): plans the interference analysis incrementally (see below). Misses go to a `geometry_batch` job, which re-enqueues `analyze`; the second pass finds every result cached and writes the findings and `analysis.completed`.

## Data model

Stable identities are separate from immutable per-revision rows.

| Table | Kind | Notes |
|---|---|---|
| `projects`, `assemblies` | identity | |
| `revisions` | immutable | unique `(assembly_id, seq)` |
| `artifacts` | immutable | content-addressed, unique `(kind, sha256)` |
| `geometries` | immutable | one row per distinct B-rep, shared by every revision that uses it |
| `parts` | identity | logical part across revisions |
| `part_versions` | immutable | a definition in one revision; `part_id` links it to its identity |
| `component_instances` | immutable | placement edges; both ends must be in the same revision (composite foreign keys); a trigger rejects cycles |
| `comparisons`, `matches`, `change_records` | immutable | every match stores its evidence; two partial unique indexes enforce one-to-one matching |
| `review_decisions` | append-only | a trigger rejects updates and deletes; `supersedes_id` chains history, and a unique index on it makes concurrent reviewers race safely |
| `analysis_jobs` | state | claim, lease, owner token, attempts; partial index on queued jobs |
| `analysis_results` | cache | unique `cache_key`; never overwritten |
| `revision_analyses`, `interference_findings` | immutable | results for one revision and one job |
| `outbox`, `processed_events`, `revision_activity` | events | |

Drizzle owns the tables (`db/src/schema.ts`). Functions, views and triggers are hand-written SQL migrations (`db/migrations/0001_functions.sql`, `0005`, `0006`). Migrations run from a one-shot container or `make migrate`; nothing synchronises the schema automatically.

SQL functions:
- `compair_occurrences(rev)`: every root-to-node path with its world transform (recursive CTE)
- `compair_bom(rev)`: quantities by path expansion; `compair_bom_dag(rev)`: the same quantities by a topological roll-up that visits each edge once
- `compair_where_used(rev, version)`: every assembly containing a definition, with depth and path count
- `compair_impacted(comparison)`: assemblies in the head revision that contain a change. This is structural dependency: an assembly that contains a changed part may need review; it is not known to be wrong.
- views `v_review_status` (current decision and a stale flag when a later revision changed the same part), `v_unresolved_by_assembly`, `v_job_queue`

## Jobs

- `compair_claim_job` picks the next queued job with `FOR UPDATE SKIP LOCKED`, gives it a fresh owner token and a lease.
- Workers renew the lease (`compair_heartbeat`). Completion, the follow-up job and outbox rows commit in one transaction and only if the token still owns the job (`compair_complete_job`).
- `compair_reap_expired` (run by the Go service every 10 s) requeues jobs whose lease ran out and clears their token, which locks the old worker out.
- Failures retry with exponential backoff up to `max_attempts`, then the job is `dead` and an `analysis.failed` event is written. Parse errors are permanent and mark the revision `failed` with a structured error.
- Analysis results are keyed by their inputs, so a late write from any worker can only insert the same answer (`ON CONFLICT DO NOTHING`).

`scripts/recovery.sh` checks this: it freezes the worker holding an extract job, lets the lease expire, and confirms that the other worker redoes the job and that the frozen worker's late completion is refused (`results/recovery/`).

## Incremental analysis

Every unit of work has a key made from all of its inputs (`services/api/internal/analysis`):

| Unit | Key inputs | Survives |
|---|---|---|
| part properties | B-rep hash, algorithm version | renames, moves |
| interference pair | both B-rep hashes, relative placement A⁻¹B, algorithm version, tolerances | renames, moving the whole sub-assembly |
| assembly summary | Merkle content hash of the sub-tree, pair keys below it | renames |

Baseline mode computes every distinct unit once. Incremental mode reads the cache first and, given the previous revision, reuses its candidate pairs between occurrences that did not move or change, running the broad phase only for occurrences that did. Inconclusive kernel results are never cached.

## Events

The outbox relay publishes in batches with `SKIP LOCKED` and marks rows published only after Kafka acknowledges them, so delivery is at least once. Records are keyed by revision id: one revision's events stay in order on one partition. Every event carries a stable UUID and a schema version. Consumers record each event id in `processed_events` in the same transaction as their own write and skip ids they have seen; offsets are committed after the handler succeeds. Delivery across PostgreSQL and Kafka is at least once.

Consumers: `revision-activity` (durable activity feed) and one SSE fan-out group per API instance. The SSE endpoint sends a full snapshot from PostgreSQL on connect and after every event, so a reconnecting browser restores state without replaying deltas.

## Monitoring

Prometheus metrics (`/metrics` on the Go service, `:9101` on each worker): CAD import latency, job queue depth by kind and state, job duration and outcome, analysis cache hits and misses, inconclusive geometry operations, outbox lag and pending count, consumer lag per partition, HTTP and query latency. Logs are JSON with job, kind, revision and attempt; file contents are never logged.

## Deployment

- `docker compose up` runs PostgreSQL, Kafka (KRaft), SeaweedFS (S3 API), migrations, the Go service, two workers, the web app and Prometheus. `scripts/smoke.sh` pushes a controlled pair through it and checks the report against ground truth.
- `Jenkinsfile`: build, migrations from zero, unit tests, fixture reproducibility, ground-truth and agreement checks (`scripts/ci-checks.sh`), images, and a stack smoke test on main.
- `deploy/k8s`: kustomize manifests with separate API and worker deployments, probes, resource limits, ConfigMap and Secret, and a CPU-based autoscaler for workers. Run on a local k3d cluster: smoke test passed, workers autoscaled to 4 under load, and a force-killed worker's job was redone after its lease expired (`results/k8s/`).
- `action.yml`: a GitHub Action that reports supported CAD, mesh, robot and drawing changes. STEP pairs use the exact pipeline.
