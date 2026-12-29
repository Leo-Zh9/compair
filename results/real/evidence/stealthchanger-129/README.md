# StealthChanger #129: the backplate interferes with the shuttle

[StealthChanger#129](https://github.com/DraftShift/StealthChanger/issues/129) reports that the Stealthburner backplate at `8418f3d` interferes with the shuttle "in the recess between the top dowels" and needs 0.15 mm more clearance on the rounded corners. The maintainer closed it as fixed in [`1c3050c`](https://github.com/DraftShift/StealthChanger/commit/1c3050cfe53fa98924885a5075ad040a30844e1e) ("Fix a very small interference"). Licence: GPL-3.0.

## What `compair diff` finds

`../../stealthchanger-sb-backplate.md`: one part changed, the Backplate (16,048.2 → 16,033.3 mm³, 391 faces before and after, same bounding box), plus the root's version name. Nothing else among its 10 part occurrences is reported.

## What `compair analyze` cannot find

The shuttle is not in `CAD/Backplates/StealthBurner.step`, so `compair analyze` gives the same result on both revisions (8 overlaps between the backplate, its screws and the Tap sensor board; `../../stealthchanger-sb-backplate-head.analyze.md`). The interference in the issue is between two files.

## Checked against the shuttle

The shuttle is in `CAD/SC V1.1 Shuttle + extras.step` (same file at both commits; last changed at `aa89ef4`). Both are Fusion 360 exports and share an origin: placed as exported, the backplate sits on the shuttle's dowel bushings at 0.01 mm. `cross_check.py` runs compair's own narrow phase (`compair_geom.interference.check`) on the backplate and the shuttle body:

| Backplate | State | Common volume | Where |
|---|---|---:|---|
| `8418f3d` (before the fix) | interference | 0.046 mm³ | a sliver 0.32 × 0.84 × 4.2 mm at the +x rounded corner (x ≈ 13.0–13.3 mm, z ≈ 17–21 mm), and a matching sliver at the −x corner with no measurable volume |
| `1c3050c` (the fix) | contact | 0.0004 mm³ (below the 0.001 mm³ tolerance) | |

```bash
G=workers/geometry/.venv/bin
$G/compair-geom extract .data/datasets/stealthchanger-sb-backplate/base.step /tmp/x-base
$G/compair-geom extract .data/datasets/stealthchanger-sb-backplate/head.step /tmp/x-head
$G/compair-geom extract .data/datasets/stealthchanger-sb-backplate/shuttle.step /tmp/x-shuttle
$G/python results/real/evidence/stealthchanger-129/cross_check.py /tmp/x-base /tmp/x-shuttle
$G/python results/real/evidence/stealthchanger-129/cross_check.py /tmp/x-head /tmp/x-shuttle
```

So the CAD shows the overlap the user hit and the fix removes it, but only when the two files are put together; compair's single-file `analyze` does not do that.
