# Printable change evidence benchmark

The shortlist describes differences between released files, not which items an
individual has printed or whether a part is safe to manufacture. A changed
print file, a changed STEP part and a matching surface sample are separate facts.

## Frozen source cases

Both source pairs are from [Voron-Stealthburner](https://github.com/VoronDesign/Voron-Stealthburner),
GPL-3.0, listed in `datasets/manifest.json`. Obtain the original licensed files
from the pinned commits; do not redistribute them under the repository's MIT
license. Record the Git tree/blob identifiers, resolved file SHA-256 and byte
length, and the reader/version for every actual run. A Git LFS pointer is not
resolved model evidence. The old reports listed below are historical observations,
not new ground truth or current matcher results.

| Pair | Base | Head | STEP path | Print folder |
| --- | --- | --- | --- | --- |
| CW2 RC1 changes | `e6cc7d7b1d68a9c1707e0b089f6d283f2d530d41` | `5a2a1fd0f86acc9204232f64b62abddbb71ca22a` | `CAD/Clockwork2.stp` | `STLs/Clockwork2` |
| CW2.5 motor plate fix | `a1eaf59227c28a801826228ff8093e977f67e36a` | `1572a42e6df5d2f0ddf04a2145be4dc9c3693723` | `CAD/Stealthburner_CW2.5_Assembly.step` | `STLs/Clockwork2.5` |

Use `results/real/stealthburner-cw2-reprint.md`, `stealthburner-cw2-final.stl-vs-step.json`,
`stealthburner-cw25-fix.md` and `stealthburner-cw25.stl-vs-step.json` in that
folder to select cases, never to label a new test as passing. Recheck both sides.

| Candidate | Prior observation and required distinction |
| --- | --- |
| CW2 latch | Unchanged STL; old STEP may have lagged. Compare both old/new STEP and STL before calling this catch-up. |
| CW2 guidler B | Final CW2 recorded 0.568 mm reverse deviation despite near-identical volume and area. Size alone cannot decide. |
| CW2 main body / motor plate | Recorded forward deviations 0.805 / 0.417 mm; inspect printability features rather than assuming wrong geometry. |
| CW2.5 motor plate | STEP change recorded; verify actual released print revisions independently. |
| CW2.5 guidler A | Duplicate-face area +9.858% in historical JSON; a size filter may omit it, despite sampled surface agreement. |
| CW2.5 cable cover | A merged body is not the same identity as one STEP part. |
| CW2.5 four chain anchors | Historical nearest STEP candidate was 7.97–21.8% off in volume; report missing correspondence, not a confirmed stale print. |

Also keep controlled cases in `services/api/cmd/compair/main_test.go` and
`workers/geometry/tests/test_stl_match.py`: same-volume moved holes, proper
rotation versus reflection, unchanged bytes/rename, unread or open files,
partial face sampling, stale size-only candidate, ambiguous identity,
multiple STEP files, and timeout. Add independently generated split/merged,
duplicate-face and alternative-variant examples before broadening the matcher.

## Acceptance and known limits

Score matches, not-proven, mirror, no-match, not-checked, unknown identity,
changed/unchanged print bytes, and candidates absent from the size filter
separately. Report unsupported, excluded and incomplete coverage. A false
statement of unchanged geometry or approval is an error, not a successful match.
Do not tune thresholds after seeing the held-out source cases.

The present size filter uses 2% relative volume and 3% relative area. Only
changed candidates go to the surface matcher; output `matched` means no checked
point exceeded 0.15 mm, not exact equality. The current worker algorithm 1 uses
400 samples per side, 120 vertex samples, 2,000 exact-distance queries, a
10-second per-pair budget, and a 4-million triangle cap. The Go matcher has a
five-minute cumulative budget. Distinguish a measured mismatch from a timeout,
missing geometry, incomplete sampling, or size-only result. Keep the existing
human-readable report and advisory nature. No archive parser in this stage.
