# Evidence

These measurements cover the exact STEP engine and the [self-hosted workbench](architecture.md#removed-self-hosted-workbench), which was removed. Entries 3 to 5 and part of entry 2 ran on it. Their code links go to the [last commit that has it](https://github.com/Leo-Zh9/compair/tree/a1bb0ac7137be5aea0e7ced140ae585774e17172/), where the commands still work. The [browser evaluation](browser-evaluation.md) covers the sampled engine.

Each entry: what it does, how, where the code is, what it was compared against, the measured result, the workload, how to reproduce it, and its limits. Numbers come from the files in `results/`; nothing here is estimated.

## 1. Comparison of STEP revisions that survives real exports

- Capability: given two STEP exports of an assembly, reports added, removed, reshaped, moved, re-parented and renamed components, BOM changes (per definition and per identical geometry) and the assemblies that contain each change.
- Mechanism: assembly-aware STEP import (Open CASCADE XDE) separating definitions from placements; three-stage matching (exact evidence, scored candidates, Hungarian assignment with ambiguity detection); a layered geometric equivalence check (mass-property screen, aligned boolean symmetric difference, sampled surface deviation with Kabsch refinement for coincident solids); world-space position comparison with revision registration.
- Code: `workers/geometry/compair_geom/{step_import,equivalence}.py`, `services/api/internal/{match,diff}`. Commits `ace80a7`, `8ffc483`.
- Baseline: matching by STEP product ids only, and by names plus assembly path.
- Result, controlled: 16 FreeCAD revision pairs with ground truth. Combined matcher: 224/224 definitions, 494/494 instances, change precision and recall 1.000. Product ids only: 209/224, 455/494, change precision 0.153, recall 0.579. Names and path: 212/224, 460/494, 0.258, 0.658.
- Result, real: 6 public revision pairs. On Voron Stealthburner Clockwork2 it reports the latch change a user found by diffing the STEP files in Voron-Stealthburner#24 (and `reprint` shows the released STL already had it), and reduces 53 apparent moves (a model-wide coordinate shift, re-framed sub-assemblies, renumbered screws) to 15 sub-millimetre ones. The other five reports agree with their upstream commit messages (`results/real/README.md`).
- Reproduce: `make bench-a`; `make datasets && services/api/bin/compair diff .data/datasets/stealthburner-cw2/{base,head}.step`.
- Limits: the controlled set is too clean to separate the geometry-based matchers; real pairs have no ground truth except CW2; identical anonymous parts that swap places are indistinguishable (3 of 61 wrong on the difficult pairs); the surface check is sampled and time-boxed; colour changes are noisy.

## 2. Incremental geometry analysis

- Capability: re-analyses a revised assembly (part properties, broad and narrow phase interference, assembly roll-ups) and reuses every result whose inputs did not change.
- Mechanism: content-addressed cache keys built from every input: B-rep hash, relative placement A⁻¹B (so a moved sub-assembly keeps its internal checks), algorithm version and tolerances; Merkle content hashes for assemblies; candidate pairs carried over from the previous revision for occurrences that did not move; PostgreSQL as the cache with `ON CONFLICT DO NOTHING`.
- Code: `services/api/internal/analysis`, `services/api/internal/jobs/handlers.go`. Commits `58f340e`, `73577c0`.
- Baseline: full recomputation (broad phase, every distinct unit computed once, no cache reads).
- Result: on 1,249 part occurrences with 5% of plates reshaped, exact pair checks drop from 3,080 to 156 and wall time from 10.5 s to 1.4 s; moving one whole bay of rack M needs 4 checks instead of 646; renaming needs none (7 ms). Incremental output equalled full recomputation in every trial of every workload (0 mismatches). Run `20261215T220037Z`; a rerun with the final code stopped when the disk filled, and the trials it finished match these counts (`results/benchmark-b/partial-rerun-20261216.log`).
- Interference broad phase: sweep-and-prune checks 832 of 41,616 pairs on rack M with zero missed intersections (narrow phase 21.1 s → 1.9 s); 13/13 analytic cases; 60/60 gantry pairs agree with FreeCAD.
- Workload: generated rack assemblies, 61 to 1,249 part occurrences, 3 trials each (`results/benchmark-b`, `benchmark-c`).
- Reproduce: `make workloads bench-c`. `make bench-b` needs the [last commit with the workbench](https://github.com/Leo-Zh9/compair/tree/a1bb0ac7137be5aea0e7ced140ae585774e17172/).
- Limits: synthetic workloads; at small sizes the worker's start-up dominates wall time (an empty worker call takes about 0.6 s); inconclusive kernel results are never cached and are recomputed every time.

## 3. Dependency queries in PostgreSQL

- Capability: BOM, where-used, impacted-assembly and revision-comparison queries over revision-specific assembly graphs with shared sub-assemblies.
- Mechanism: recursive CTEs (`compair_occurrences`, `compair_bom`, `compair_where_used`, `compair_impacted`) and a PL/pgSQL topological roll-up (`compair_bom_dag`) that visits each placement edge once instead of every path; composite foreign keys that keep both ends of an edge in one revision; a cycle-rejecting trigger; partial unique indexes enforcing one-to-one matching and a linear, append-only review history.
- Code: [`db/migrations/`](https://github.com/Leo-Zh9/compair/tree/a1bb0ac7137be5aea0e7ced140ae585774e17172/db/migrations) `0001_functions.sql`, `0005`, `0006` and [`db/src/schema.ts`](https://github.com/Leo-Zh9/compair/blob/a1bb0ac7137be5aea0e7ced140ae585774e17172/db/src/schema.ts). Commit `4daab43`.
- Baseline: the path-expanding recursive CTE.
- Result: on 531,433 occurrences (147 definitions, 861 edges), the roll-up returns identical rows in 11.9 ms vs 485 ms, and a two-revision BOM comparison takes 11.8 ms vs 817 ms. On 421 occurrences the roll-up is slower (2.3 ms vs 0.2 ms). An extra composite index sped up only large where-used (74 → 54 ms) and was not added.
- Reproduce: `make bench-d` at the [last commit with the workbench](https://github.com/Leo-Zh9/compair/tree/a1bb0ac7137be5aea0e7ced140ae585774e17172/) (plans saved in `results/benchmark-d/plans-*`).
- Limits: synthetic graphs; the PL/pgSQL function's internal statements do not appear in its plan, so rows examined are not comparable between the two, only time and buffers.

## 4. Durable distributed pipeline

- Capability: uploads flow through extraction, persistence, comparison and analysis jobs across Go and Python workers, with live progress in the browser.
- Mechanism: job queue in PostgreSQL (`SKIP LOCKED` claims, leases, owner tokens, bounded retries with backoff, dead jobs, a reaper); completion, follow-up job and outbox event in one transaction; outbox relay to Kafka keyed by revision; consumers idempotent by event id; SSE that sends a full snapshot on every connect.
- Code: [`db/migrations/0001_functions.sql`](https://github.com/Leo-Zh9/compair/blob/a1bb0ac7137be5aea0e7ced140ae585774e17172/db/migrations/0001_functions.sql) (job functions), `workers/geometry/compair_geom/worker.py`, `services/api/internal/{jobs,events,api}`. Commit `de6e6a2`.
- Result: [`scripts/recovery.sh`](https://github.com/Leo-Zh9/compair/blob/a1bb0ac7137be5aea0e7ced140ae585774e17172/scripts/recovery.sh) against the Compose stack: a worker frozen mid-extraction loses its lease, the other worker redoes the job (attempt 2), and the frozen worker's late completion is refused; one persist, revision ready, 71 placements as in the file (its log was not committed). [`scripts/smoke.sh`](https://github.com/Leo-Zh9/compair/blob/a1bb0ac7137be5aea0e7ced140ae585774e17172/scripts/smoke.sh) pushes a controlled pair through upload, Kafka and the report, and matches ground truth.
- Kubernetes (local k3d, one node): the same smoke test passed; the worker autoscaler scaled to 4 pods under load; a force-killed worker pod's job was redone by another pod after its lease expired, 75 s (`results/k8s/run-20261216.md`).
- Limits: one Kafka broker; at-least-once delivery, no exactly-once claim; Kubernetes only on a local single-node cluster.

## 5. Engineering workbench

- Capability: assembly tree, 3D viewport, change review with append-only decisions and optimistic concurrency, BOM and impact tabs, JSON/CSV export.
- Mechanism: Next.js 16, Redux Toolkit only for shared interaction state, React Three Fiber with one `InstancedMesh` per distinct geometry, virtualised tree, URL-held selection.
- Code: [`apps/web`](https://github.com/Leo-Zh9/compair/tree/a1bb0ac7137be5aea0e7ced140ae585774e17172/apps/web). Commits `73782d5`, `546a5a0`.
- Baseline: one mesh per occurrence and a non-virtualised tree.
- Result (1,249 occurrences, headless Chrome 158 on the M5 GPU, 5 runs): JS heap at load 29.5 vs 57.8 MiB; CPU per frame 0.22 vs 2.07 ms; 63 vs 1,346 tree rows in the DOM; initial load 487 vs 512 ms. Frame rate capped at 60 fps for both, so it does not separate them.
- Reproduce: [`apps/web/scripts/benchmark-e/run.mjs`](https://github.com/Leo-Zh9/compair/blob/a1bb0ac7137be5aea0e7ced140ae585774e17172/apps/web/scripts/benchmark-e/run.mjs) (see `results/benchmark-e/summary-*.md`).
- Limits: localhost serving, so no network latency; the whole occurrence tree loads with the page.

## Main results

1. Revision comparison that holds up on real STEP exports (entry 1): it finds the change a user had to find by hand, and the handling of re-framing, registration, renumbering and coincident geometry came from real files, not from my own fixtures.
2. Incremental geometry analysis with measured savings and zero disagreement (entry 2).
3. PostgreSQL dependency traversal: a 41× faster BOM roll-up with identical results, measured with saved plans (entry 3).
