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
- STEP product id, when unique on both sides and backed by a second signal (similar name, geometry descriptors or children). An id alone is not trusted: exporters reuse `Part001` for unrelated parts.
- normalised name plus the names of its parent assemblies, when unique and not generic (`Part001`, `Link0012`, `body_17`, empty)

**Stage 2, scoring** of what is left, inside compatible groups (parts with parts, assemblies with assemblies). Weighted mean of: name similarity (token overlap and edit distance; generic names skipped), source id, geometry descriptor similarity (volume, area, dimensions, principal moments, face and edge counts, D2 distribution; never proof of identity) or child overlap for assemblies, parent overlap, quantity, and placement overlap (share of occurrences at the same world origin).

**Stage 3, assignment**: Hungarian assignment maximising total score above a minimum (0.5). A match is ambiguous when another candidate in the same row or column scores within 0.02. Ambiguous matches are reported as `unresolved_identity` with their candidates and are never used as if certain. Two passes: weak matches wait for the second pass, which has more context.

## Instance matching

Inside a group of identical children:
1. by instance name, when names identify (unique, not generic, not only a counter)
2. otherwise by placement: Hungarian assignment on translation plus rotation distance, after removing the shift the whole group shares (a re-framed parent)

Identical repeats are told apart by placement. If the count changed and every survivor stayed put, the vacated placement is the removed part. If a survivor also moved, "this one moved" and "another one was removed" both fit, and the pairing is marked ambiguous. When the same child leaves one parent and appears under another, the pair is reported as `hierarchy_changed`.

Exporter counters (`M3x25 SHCS:2`, `Bolt (3)`) are treated as no information: on the real Stealthburner pair they were renumbered between exports, and matching by them paired screws 25 mm apart.

## Change categories

| Category | Level | Meaning |
|---|---|---|
| added / removed | definition, instance | no counterpart |
| geometry_modified | definition | the equivalence check says different |
| geometry_inconclusive | definition | kernel data differs and the check could not decide |
| position_modified | instance | the parts below this placement moved in world space |
| quantity_changed | definition | total occurrence count differs (BOM) |
| metadata_changed | definition, instance | name, colour or instance name changed |
| hierarchy_changed | instance | moved to another parent assembly |
| unresolved_identity | definition, instance | ambiguous match, needs a person |

Each record keeps the base and head references, before and after values, and the evidence. Reports come as Markdown (CLI), JSON and CSV (service), with a BOM difference and the assemblies that contain a change.

## Positions are judged in world space

Comparing placement matrices edge by edge flagged 53 moves on a real pair where almost nothing moved. Three things cause that:

1. **Re-origined part geometry.** An exporter puts a part's geometry elsewhere in the part's own frame and compensates in the placement. The equivalence check returns the aligning transform M (base ≈ M·head), and the head placement is corrected by M⁻¹ before comparing.
2. **Re-framed sub-assemblies.** A placement changes while every part below it stays put. Such edges are counted (`reframed_placements`) and not listed. An assembly edge is reported as moved only when every part below it moved; a part edge only when its own placement or frame is the cause.
3. **The whole model moved.** Among parts whose frame is known (identical or proven equivalent geometry), the most common world transform G is taken as a coordinate change when it is held by at least 3 parts and at least twice the next group. It is reported once, and moves are judged relative to it. Relative position is what matters, so this is a choice of reference frame, not a guess.

Parts whose geometry changed have no exact frame correspondence. They count as moved only if their world centroid shifted by more than 2% of their size, which is a heuristic and is labelled as one in the code. Parts that only turned about their axis of mass symmetry, centre fixed, are counted as spins and not listed.

## What the controlled benchmark shows and does not

On the 16 standard controlled pairs the combined matcher gets every definition and instance right and every expected change, and so do the geometry-only matcher and, mostly, the name-based one. That set is too clean to separate them. The two difficult pairs, which need anonymous identical parts told apart, are where errors show:
- `d01`: two identical bearings swap places with no names. The result is geometrically identical to no change and is reported as no change; the ground truth says both moved.
- `d02`: one bearing is removed and its twin moves into its place. Reported as the other bearing removed: physically the same outcome, wrong by the generator's labels.

Real CAD pairs (`results/real/`) are where the re-framing, registration and counter-name handling above came from.
