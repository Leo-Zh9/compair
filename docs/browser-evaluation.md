# Browser comparison evaluation

From `site/`, `npm run eval` runs the same code under Node on `../fixtures/controlled/*` and prints its findings next to `truth.json`. The 18 pairs were made with FreeCAD and stand in [fixtures/controlled](../fixtures/controlled):

| Pair | Truth | In-browser result |
|---|---|---|
| c01, c02, c03 re-exports (AP214, AP242, all B-splines) | no change | no change |
| c04 rail longer, c05 extra hole | geometry changed | geometry changed (both carriage plates / rails) |
| c06 bearing removed, c07 screw added | removed / added | same (c06 shows 2 removed: the carriage is used twice) |
| c08 carriage moved, c09 motor turned | one placement moved | every part under it reported as moved (15 and 12 parts) |
| c10 screw renamed | metadata | 12 renames, no false moves or quantity changes |
| c11 screw moved into the leg assembly | re-parented | moved and re-parented, plus 3 more added (it now sits in all 4 legs) |
| c12 names anonymised, foot pad resized | renames + geometry | renames + geometry changed foot pads |
| c13 combined (motor, rail, leg, chain) | 4 changes | all 4 |
| c14 rail pushed 5 mm | moved | moved |
| c15 bracket mirrored | geometry changed | geometry changed, as a mirror image, on both brackets |
| c16 hole shifted 2 mm | geometry changed | detected on both carriage plates by sampling surfaces |
| d01 identical bearings swapped | moved (unknowable) | renames reported, swap remains indistinguishable |
| d02 bearing removed, twin moved | removed + moved | renames and removals reported, replacement remains indistinguishable |

## Small openings in meshes

Sampling can step over a small hole in a large flat face. Two further checks look for that:

- When neither part has more than 256 triangles, and the two counts multiplied are at most 8,192, the largest distance between the surfaces is narrowed down to a lower and an upper bound.
- Larger flat parts, up to 10,000 triangles together, are checked for openings with right angles when both lie in the same plane along the axes.

Both stop after a fixed amount of work. When the threshold then lies between the two bounds, the report says that the part is not verified. The bounds are for the triangles in the files, not for the design they were made from. In the report they are `surface_lower_mm` and `surface_upper_mm`.

## Limits

- The browser compares triangles and samples their surfaces, so it can miss small edits. The exact STEP checks are in the `compair` command and the GitHub Action.
- Identical parts without useful names cannot be told apart when they swap places (d01, d02).
- The pairs here are generated. They do not show how many changes are missed in files from other programs.
