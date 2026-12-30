# Revisions: matching and change classification

This guide describes definition and placement matching in the exact STEP engine. The browser and non-STEP Action comparisons pair mesh occurrences or structured properties. See the [architecture](architecture.md) for both paths.

A revised CAD export can rename, renumber, re-origin and re-order everything, so nothing in the file is trusted as identity on its own. Code: `services/api/internal/match`, `internal/diff`.

## Two levels

- definitions: reusable parts and sub-assemblies, matched first
- instances: placement edges (one placement of a definition inside a parent), matched inside each matched pair of parent definitions, only between edges whose children are the same matched definition

## Definition matching

**Stage 1, exact evidence**
- the two roots (they are the compared product)
- identical B-rep hash for parts, or identical Merkle content hash for sub-assemblies, when unique on both sides
- the same hash at the same places, for equal parts that are saved as several definitions. Their names may differ in a counter only
- STEP product id, when unique on both sides and backed by a second signal (similar name, geometry descriptors or children). An id alone is not trusted: exporters reuse `Part001` for unrelated parts.
- normalised name plus the names of its parent assemblies, when unique and not generic (`Part001`, `Link0012`, `body_17`, empty)

**Stage 2, scoring** of what is left, inside compatible groups (parts with parts, assemblies with assemblies). Weighted mean of: name similarity (token overlap and edit distance; generic names skipped), source id, geometry descriptor similarity (volume, area, dimensions, principal moments, face and edge counts, D2 distribution; never proof of identity) or child overlap for assemblies, parent overlap, quantity, and placement overlap (share of occurrences at the same world origin). A part that is there once also counts as in the same place when its box overlaps the other by more than 90% and the geometry descriptors are similar, because an exporter can move the origin of a part.

**Stage 3, assignment**: Hungarian assignment maximising total score above a minimum (0.5). A match is ambiguous when another candidate in the same row or column scores within 0.02. Ambiguous matches are reported as `unresolved_identity` with their candidates and are never used as if certain. Two passes: weak matches wait for the second pass, which has more context.

## Instance matching

Inside a group of identical children:
1. by instance name, when names identify (unique, not generic, not only a counter)
2. otherwise by place: Hungarian assignment on the distance between the centres of mass. How the parts are turned decides only between places that are equally near, because a bearing turns on its shaft but two bearings do not change places. When the group fits better after its mean shift is removed (a parent with a new origin), that fit is used. When it fits clearly better at its places in the whole model (a parent with new axes), that one is used

Identical repeats are told apart by placement. If the count changed and every survivor stayed put, the vacated placement is the removed part. A part that turned about its centre stayed put too. If a survivor also moved, "this one moved" and "another one was removed" both fit, and the pairing is marked ambiguous. When the same child leaves one parent and appears under another, the pair is reported as `hierarchy_changed`.

Exporter counters (`M3x25 SHCS:2`, `Bolt (3)`) are treated as no information: on the real Stealthburner pair they were renumbered between exports, and matching by them paired screws 25 mm apart.

## Change categories

| Category | Level | Meaning |
|---|---|---|
| added / removed | definition, instance | no counterpart |
| geometry_modified | definition | the equivalence check says different |
| geometry_inconclusive | definition | kernel data differs and the check could not decide |
| position_modified | instance, definition | the parts below this placement moved or turned in world space; for a file that is one part, the part itself |
| quantity_changed | definition | total occurrence count differs (BOM) |
| metadata_changed | definition, instance | name, colour or instance name changed |
| hierarchy_changed | instance | moved to another parent assembly |
| unresolved_identity | definition, instance | ambiguous match, needs a person |

Each record keeps the base and head references, before and after values, and the evidence. Reports come as Markdown, JSON or CSV, with a BOM difference and the assemblies that contain a change.

## Positions are judged in world space

Comparing placement matrices edge by edge flagged 53 moves on a real pair where almost nothing moved. Three things cause that:

1. **Re-origined part geometry.** An exporter puts a part's geometry elsewhere in the part's own frame and compensates in the placement. The equivalence check returns the aligning transform M (base ≈ M·head), and the head placement is corrected by M⁻¹ before comparing.
2. **Re-framed sub-assemblies.** A placement changes while every part below it stays put. Such edges are counted (`reframed_placements`) and not listed. An assembly edge is reported as moved only when every part below it moved; a part edge when its own placement or frame is the cause.
3. **The whole model moved.** Among parts whose frame is known (identical or proven equivalent geometry), the most common world transform G is taken as a coordinate change when it is held by at least 3 parts and at least twice the next group, and by more than twice as many kinds of part as stayed where they were. Screws that move with the holes in an edited cover are therefore a change, not a shift. G is reported once, and moves are judged relative to it. Relative position is what matters, so this is a choice of reference frame, not a guess. A part or sub-assembly that the model left behind is reported as moved although its own placement is the same before and after. The highest placement with nothing below it that stayed gets the one change. `stayed_in_place` in its evidence says that it is where it was.

In a file with rounded positions the parts scatter around G. Up to 0.05 mm of scatter is allowed when looking for G, which is taken from the part in the middle. The parts must have moved more than twice as far as they scatter. Whether a part moved relative to G is still judged at 0.001 mm, so a rounded file can list small moves that come from rounding.

The reported distance, `world_translation_mm`, is how far the centre of mass of the part moved. The origin of the part's coordinate system can be far from the part, and a turn then swings it a long way: a spring that turned 71° in place would read 96 mm. A sub-assembly is measured at the common centre of mass of its parts, with the movement of a part in it that has no move of its own. If every part has one or was edited, the common centre is compared before and after. The angle is then that of the rotation that all parts share, edited ones too. If they turned differently, it is that of the placement, unless the placement turned and no part went with it. Then only its axes are new, and the rotation of most of the volume counts, or the smaller turn if there is no most. An edited part is measured from its old centre to its new one, so the edit is included. A part without a solid uses the middle of its bounding box. `translation_mm` and the positions before and after are still those of the origin, inside the parent, so they can differ from the distance.

Parts whose geometry changed have no exact frame correspondence. They count as moved only if their world centroid shifted by more than 2% of their size, which is a heuristic and is labelled as one in the code. Parts that only turned about their axis of mass symmetry, centre fixed, are counted as spins and not listed.

The angle of such a part leaves out any turn about that axis, also when it moved: a bolt that sits 30 mm further along reads 0°, one that also leans 20° reads 20°, and one that points the other way reads 180°. Both ends count as the same when the centre of mass is in the middle of the part, as in a dowel pin. Only the moments of inertia are looked at, so a bolt with a hex head and a flange with a ring of holes are round here too. A modelled thread makes these moments differ a little, by up to 1e-4 of the largest. Such a screw reads 0° only when it and its equal copies went further than they are wide, were told apart by their places, and point the same ways as before in another order. Any other turn of it is listed. A sub-assembly keeps the angle of its own placement when its round parts went along.

A file that is one part has no placement. The part then counts as placed at the origin of the file, so its move or turn is found from the alignment M. The record has level `definition` and no positions before and after. One part never counts as a shift of the whole model, also in an assembly with only that part.

When the only part of a file is the same shape after a turn, two edits fit: the part was turned, or a feature moved. A plate with one hole looks the same when it is turned over and when the hole moves to the mirrored place. The change is then listed as a turn with `same_shape_after_turn` in its evidence, and the report says that it can also be a feature that moved. A tilted part gets neither: its bounding box has other lengths along the axes of the file (by more than 0.01 mm), and a feature that moves inside the outline does not change those. One that sticks out, such as a tab that moves to the next side, does change them, and is then listed as a turn only.

## What the controlled benchmark shows and does not

On the 16 standard controlled pairs the combined matcher gets every definition and instance right and every expected change, and so do the geometry-only matcher and, mostly, the name-based one. That set is too clean to separate them. The two difficult pairs, which need anonymous identical parts told apart, are where errors show:
- `d01`: two identical bearings swap places with no names. The result is geometrically identical to no change and is reported as no change; the ground truth says both moved.
- `d02`: one bearing is removed and its twin moves into its place. Reported as the other bearing removed: physically the same outcome, wrong by the generator's labels.

Real CAD pairs (`results/real/`) are where the re-framing, registration and counter-name handling above came from.
