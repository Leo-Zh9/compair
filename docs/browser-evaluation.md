# Browser comparison evaluation

From `site/`, `npm run eval` runs the same code under Node on `../fixtures/controlled/*` and prints its findings next to `truth.json`. On the 18 controlled pairs:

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

## Earlier descriptor checks

These real-pair observations were recorded before surface sampling was added. They describe the earlier descriptor comparison. The source revision pairs remain in `.data/datasets`.

- Stealthburner: finds the latch, main body, guidler A and B and cable cover changes and the 192 mm model shift. The thumb screw shows as removed, with two unnamed solids added, instead of changed; the drive gear sub-assembly shows as 12 small part moves where `compair diff` reports one.
- Jubilee: finds the screws, inserts and fan shroud solids that moved, and also lists a heater block that `compair diff` does not; it misses the wedge plate itself (turned 180° in place, so its mass properties do not change).
- DoomCube: the BOM by geometry agrees on the additions (2020-280 extrusions 0 → 2, 2020-420 +2, the new screws); where screw counts changed it reports screws removed and added rather than pairing them.
