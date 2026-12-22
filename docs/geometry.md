# Geometry

This guide describes the exact STEP CLI and geometry workers. The browser and non-STEP Action comparisons use a separate mesh or property engine described in the [format guide](formats.md).

Kernel: Open CASCADE 8.0 through OCP (`cadquery-ocp-novtk==8.0.1.1.0`). FreeCAD 26.3 generates the fixtures and runs the independent interference check.

## What a STEP file gives

Read with the XDE reader (`STEPCAFControl_Reader`), names, colours and product metadata on.

| Information | Extracted | Reliable across exports? |
|---|---|---|
| assembly hierarchy, part definitions vs placements | yes | yes for AP203/AP214/AP242 assemblies; a file flattened to one compound has no hierarchy to read |
| placement transforms | yes (4x4, mm) | values yes; the frame each exporter chooses is not (see re-framing in `revisions.md`) |
| product names and ids | yes (`ProductID`, `ProductName`) | no: exporters rename, renumber and use generic names |
| instance names | yes (NAUO names) | no: counters such as `:3` or `(3)` are renumbered freely |
| colours | yes (surface, generic, curve, per label or shape) | no: often reassigned on export |
| declared length unit | yes; geometry is normalised to mm | yes |
| B-rep geometry, volume, area, centroid, inertia, bounding box, topology counts | yes | geometry yes; exact B-rep bytes only within one exporter and version |
| native feature history, parametric constraints, materials, stable component ids | no | STEP does not carry them in the files I tested, and I do not assume them |

Native SolidWorks, CATIA, Inventor or Fusion files are not read. External references (assemblies split across files) are not followed.

## Per-part properties

Computed in the definition's own frame: volume, area, centroid, principal moments and axes, axis-aligned box and sorted dimensions, solid/shell/face/edge/vertex counts, a surface-type histogram, and a D2 shape distribution (32 quantiles of distances between 4,096 area-weighted surface samples, fixed seed). Volume and area use the default Gauss rule for analytic faces and adaptive integration (relative accuracy 1e-6) when any face is free-form. I added the adaptive rule because the default one gave a 0.9% volume error on a B-spline cylinder.

## Three identities

- File bytes: SHA-256 of the uploaded file. Identical files are one artifact.
- Kernel data: SHA-256 of the binary B-rep without triangulation. Equal hashes mean identical geometry; different hashes mean nothing, because two exports of the same part usually differ.
- Geometric equivalence: decided by the layered check below.

## Equivalence check

Result is `equivalent`, `different` or `inconclusive`, with the evidence.

1. Identical kernel data → equivalent.
2. Mass-property screen: if volume, area or any principal moment differs by more than 1e-3 relative → different. Equal mass properties are never treated as proof.
3. Alignment candidates: identity; the principal-axis frame with 4 proper sign flips; when two principal moments are nearly equal (square or round parts), oriented-bounding-box frames with every ordering of the tied axes.
4. For each candidate, a boolean common: symmetric difference `V_a + V_b − 2·V_common`. Equivalent when it is below a skin tolerance (`lin_tol × mean area`) and face and edge counts agree. If counts differ, inconclusive.
5. Booleans cannot resolve exactly coincident faces from two separate topologies: on real parts they reported no overlap at all (`A − B` returned A's full volume). When mass properties agree to 1e-6 and the topology counts match, the check measures the surfaces instead: points on the faces (triangulation nodes, which lie on the surface), one closest-point rigid refinement (Kabsch), then the largest exact point-to-shape distance in both directions. Equivalent if it is at most `lin_tol`. This is sampled: at most 400 points per side, at least one per face while the part has fewer than 400 faces, every k-th face beyond that. A difference that avoids every sample point and keeps mass properties within 1e-6 would be missed. Each part pair gets a fixed budget of 4,000 exact distance queries; past that the result is inconclusive. The budget was 20 s of wall time at first, which made results depend on machine load (one CW2 run counted 22 of 51 parts agreeing on the model shift, another 31 of 52); counting queries makes it repeatable. The first version had no cap and spent over an hour on one part of the VzBoT AWD mounts.
6. Otherwise: different, if the candidate list was complete and no kernel call failed; inconclusive if it was not.

The transform that aligned the parts is kept in the evidence; position comparison uses it.

## Naming changed holes

When two parts are different, `holes.py` looks for the holes that explain it and records them in the evidence as added, removed, moved or resized. A hole is a full turn of concave cylindrical faces around an empty axis; coaxial faces of equal radius are one hole. Positions are compared in the part's own frame, after removing any plain translation between the two outlines.

A name needs all of these. Otherwise the evidence has no `holes` entry and the report keeps the measurements:

- At most 16 holes gained or lost, where a moved or resized hole counts as both.
- One reading: at most one move, not mixed with other edits. No changed hole shares its axis with another radius (counterbores), and no two holes trade sizes.
- Equal outline boxes, and equal ends along the axis for a hole that moved or changed size.
- In each hole's place, the two parts differ by exactly the volume of that hole and its drill point: to 0.01% between flat faces, 2% where the hole meets a curved face. A moved hole leaves the part's volume unchanged.
- With the changed holes cut out of both parts, every remaining face has a partner with the same centre and area.
- Nothing but a round bottom lies inside a changed hole (another wall beyond a gap does not count), nothing stands in its place in the part that lacks it, and a hole that moved or changed size keeps the same kind of bottom.
- A moved hole is not also what mirroring the part, or shifting a row of equal holes by its own spacing, would give.

A resized blind hole is named by its diameter, even when the angle of its drill point changed too.

Not named: parts with more than 1,000 faces, holes at the top of a dome, holes stored as free-form surfaces, holes that change depth, several moves at once, parts whose frame was also rotated, and most resized holes in curved walls.

## Tolerance policy

| Name | Value | Used for |
|---|---|---|
| `lin_tol` | 1e-4 mm | contact distance, surface deviation, skin tolerance |
| `prop_rel_tol` | 1e-3 | mass-property screen for "different" |
| `vol_abs_tol` | 1e-3 mm³ | a boolean common below this is contact, not interference |
| `gprop_eps` | 1e-6 | adaptive integration accuracy |
| surface samples | 400 per side | sampled surface deviation |
| equivalence budget | 4,000 distance queries per part pair (300 s wall-clock safety net) | longer checks become inconclusive |
| `hole_tol` | 1e-3 mm | same axis, end, radius or face centre when naming holes |
| hole face area, volume | 1e-6 relative, 0.01% of each hole (2% at curved faces) | nothing but the named holes changed |
| placement equality | 1e-3 mm, 1e-6 rad | same placement in a parent frame |
| world-space equality | 1e-3 mm, 1e-5 rad | moves after alignment and registration |

Every algorithm has a version in `workers/geometry/datum_geom/limits.py`; versions and tolerances are part of every cache key.

## Interference

- Broad phase: each part occurrence gets a conservative world AABB (its local box's 8 corners transformed); sweep-and-prune on x, then y and z overlap, with `lin_tol` margin.
- Narrow phase, in A's frame with B moved by A⁻¹B: minimum distance (`BRepExtrema_DistShapeShape`); above `lin_tol` → clear. Otherwise the boolean common volume: above `vol_abs_tol` → interference, else contact. Any kernel failure → inconclusive.
- States: clear, contact, interference, inconclusive. Contact is normal and is not reported as interference. An interference result is a geometric fact only: modelled threads and press fits overlap on purpose, and nothing here is a safety or manufacturability check.

Checks against independent answers (Benchmark C):
- 13 designed cases with analytic volumes (face, edge and point contact, sub-tolerance gaps and overlaps, exact and press fits, containment, coincident solids): 13 correct.
- The c14 gantry against FreeCAD's own `common` and `distToShape` on shapes built straight from the generator spec: 60 of 60 non-clear pairs agree on state and volume, no extra pairs either side. FreeCAD uses the same kernel, so this checks import, placement and classification, not Open CASCADE.

## Limitations seen so far

- The first version rounded volumes to 6 significant figures in the worker's output, which failed the 1e-6 comparison it was checked against. Fixed; results now carry full precision.
- Coincident-face booleans fail silently (see step 5). The same weakness could under-report the overlap of two parts that also share a coincident face.
- A part turned about its axis of mass symmetry is reported as a spin, not a move. Whether its shape is symmetric about that axis (a hex head is not) is not checked.
- Meshes are display artifacts (0.1 mm linear, 0.5 rad angular deflection). No analysis uses them except the D2 descriptor for match scoring.
- Parsing limits: 200 MB per file, 20,000 definitions, 200,000 placements, 600 s CPU per parse, 4 GB address space on Linux (macOS does not enforce `RLIMIT_AS`).
