# Results

Every run is kept, including the ones that exposed a bug. Each `raw-*.json` records the Go and OS versions, CPU count and timestamp; the worker's algorithm versions and tolerances are in Benchmarks B and C. Machine for all runs: Apple M5, 24 GB, macOS 26.6, Go 1.27.5, Python 3.12, Open CASCADE 8.0.1 (OCP), PostgreSQL 16.16 (Homebrew), FreeCAD 26.3. Records from before the project was called Compair have the present name and address in them; no measured value was changed.

## Benchmark A: matching (`benchmark-a/`)

| Run | What it was |
|---|---|
| `20261215T214146Z` | First run. Change precision 0.43 for the combined matcher. Two causes: default volume integration was 0.9% off on B-spline faces (every NURBS re-export looked "modified"), and an anonymised revision cascaded into adds and removes because nothing anchored the root. |
| `20261215T214401Z` | After those fixes. Invalid for `name_path`: it still used the placement signal, which the frozen definition does not allow. |
| `20261215T214443Z` | `name_path` restricted to names and parent names, as frozen. |
| `20261215T225053Z` | After the real-data changes (registration, world-space moves). Combined change precision fell to 0.745: counter-only names made every count change in a group of identical parts ambiguous, including ones where the survivors had not moved. |
| `20261215T225145Z` | Ambiguity only when a survivor moved. |
| `20261216T002103Z` | Current: rerun with the final code (equivalence version 4, sampled surface check capped). Same numbers as `225145Z`. |

## Benchmark B: incremental analysis (`benchmark-b/`)

| Run | What it was |
|---|---|
| `20261215T220037Z` | All workloads, 3 trials. Worker algorithm `interference` version 1, which rounded volumes to 6 significant figures in its output. Agreement compares baseline and incremental from the same worker, so the rounding affects both sides equally. These are the reported numbers. |
| `partial-rerun-20261216.log` | Rerun with the final code (full-precision output). Stopped at "No space left on device" during rack L trial 2; only stderr survives. The trials it finished give the same counts (3,080 → 156 pair checks, 3,017 cache hits on L). Its wall times are higher (17.8 s → 2.8 s on L) because other jobs were using the CPU. |

## Benchmark C: interference (`benchmark-c/`)

| Run | What it was |
|---|---|
| `20261215T220846Z` | 12 of 13 designed cases and 55 of 60 FreeCAD pairs "agreed". Every failure was the worker rounding volumes to 6 significant figures and then being compared at 1e-6. |
| `20261215T221338Z` | Current, full precision (interference algorithm version 2): 13 of 13 and 60 of 60. |

`freecad-gantry-c14.json` is FreeCAD's own pairwise check, written by `fixtures/generator/interference.py`. A first Benchmark C attempt was stopped before writing anything: the exhaustive method on rack L means 779,376 pairs per trial. The definition records that L is excluded from the exhaustive method.

## Benchmark D: database (`benchmark-d/`)

`20261215T220717Z`, with the `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` plan of every query in `plans-20261215T220717Z/`. Earlier attempts failed while building the workload, because `compair_bom_dag` left a temporary table behind and could not run twice in one transaction (fixed in migration `0006`).

## Real revision pairs (`real/`)

One Markdown report per pair from `compair diff`, and my reading of each in `real/README.md`.

## Recovery (`recovery/`)

Output of `scripts/recovery.sh` against the Compose stack.
