# Real revision pairs

`compair diff` on seven revision pairs from public hardware repositories (`datasets/manifest.json`), run with the final code. One report per pair; `run.log` has the time each took on the M5. There is no ground truth for these except the Stealthburner and StealthChanger pairs, so the reading below is mine, checked against each upstream commit message.

| Pair | Upstream label | compair, in short | My reading |
|---|---|---|---|
| stealthburner-cw2 | Addressed a number of RC1 issues | the whole model moved by (−126.9, −130.9, −60.8) mm; 6 parts with changed geometry, including **Latch** (2,920.3 → 2,951.1 mm³); 15 small moves (0.07–1 mm, sub-degree) | The latch change is the one a user found by hand in Voron-Stealthburner#24. The model-wide shift (31 of 52 matched parts agree on it), 37 re-framed placements and 1 spin are reported once and not listed as moves. `stealthburner-cw2-reprint.md` adds the STL side: the latch STL already had the new shape at RC1, and the guidler STLs still had the old shape after the STEP changed. |
| voron-tap-r1-r2 | reducing chamfer on Tap_center | 4 parts changed (Center optical 14,480 → 14,288 mm³, Front_Body, Belt, Center-right), 32 removals (optical switch and PCB models), a magnet added, 4 inconclusive threaded inserts | No part in either export is named Tap_Center; the changed centre body is `Center optical v1`, which is my reading of the label, not confirmed. The removals are real: r2's export leaves out the switch and PCB models. |
| vzbot-panels | fixed top cover top panel holes | 1 part changed: the top panel, same volume and face count | Moved holes keep volume and face count; the boolean check still separates them. Matches the label exactly. |
| vzbot-awd-mounts | corrected holes for nuts on the idler/motor mounts | 2 mounts changed (+73 and +68 mm³, new faces), 14 T-nut placements removed, 3 parts undecided, and a GT2 pulley reported as changed with identical volume and face count | The mounts match the label. The pulley is probably a false positive: a 20-tooth pulley is rotationally symmetric, which is exactly where alignment is hardest. I have not verified it. |
| doomcube-frame | Added bottom extrusions | by geometry: 2020-420 extrusions 9 → 11, two new 2020-280 extrusions, new screws | Matches the label. The per-definition BOM is noisy because Fusion 360 exports placed screws as separate definitions; the by-geometry table is the readable one. |
| jubilee-groovemount | flipping wedge plate orientation | wedge plate turned 180° in place; the screws and inserts on it moved with it; the fan shroud turned 180°; nothing undecided | Matches the label. |
| stealthchanger-sb-backplate | Fix a very small interference (issue #129) | 1 part changed: the **Backplate** (16,048.2 → 16,033.3 mm³, same face count and bounding box); nothing else among its 10 part occurrences | Matches StealthChanger#129, which asked for 0.15 mm more clearance at the corners where the backplate meets the shuttle. `analyze` cannot show the interference because the shuttle is in another file; checked against that file, the old backplate overlaps the shuttle body by 0.046 mm³ and the fixed one only touches it (`evidence/stealthchanger-129/`). |

## What real data changed in the code

Every item below came from one of these files, not from the controlled fixtures:
- Coincident booleans: on re-exported parts, `BRepAlgoAPI_Common` of two identical solids returned no overlap, so 7 unchanged CW2 parts were reported as modified. Added the sampled surface check with a rigid refinement (`docs/geometry.md`).
- Re-origined geometry, re-framed placements, a moved model: 53 "moves" on CW2 became 15 once positions were judged in world space after alignment and registration (`docs/revisions.md`).
- Exporter counters: `M3x25 SHCS:2` and `:1` swapped between exports; counter-only names no longer identify instances.
- Unbounded sampling: the first surface check ran for over an hour on one AWD part; now 400 points per side and a budget of 4,000 distance queries per pair. A first version of that budget counted seconds instead, so results changed with machine load; counting queries made two runs identical.
- `Infinity` in JSON: a timed-out check produced a value JSON cannot hold and failed the whole report; non-finite values are now null.
- Fusion 360 definitions: added the BOM grouped by identical geometry.
- STEP default names: `NAUO51`-style instance names count as generic.

## Still noisy

- Colour changes: exporters reassign colours, and every one is reported as a metadata change.
- Inconclusive geometry: 3 parts on AWD, 4 on Tap. The report lists the parts it could not decide; why each one failed is in the JSON evidence and not summarised here.
- Parts whose geometry changed have no exact frame correspondence; whether they moved is judged by a centroid heuristic.
