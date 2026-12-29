# Controlled accuracy diagnostic

This is a repeatable, analytic benchmark of the production browser comparison entry point
(`site/src/formats/compare.ts`), run under Node, without the browser UI. It complements the
[assembly evaluation](browser-evaluation.md) and the [real revision reports](../results/real/README.md).
It does not test the native STEP CLI; its STEP results are specifically for the browser engine.

## Reproduce

Use Node 24. From the repository:

```sh
cd site
npm ci
npm run eval:accuracy -- --json /tmp/accuracy.json
# Run at the standard browser surface threshold, without changing the truth.
npm run eval:accuracy -- --tolerance 0.15 --json /tmp/accuracy-default.json
# Filter by format or exact case ID.
npm run eval:accuracy -- --format OBJ --format 3MF
npm run eval:accuracy -- --only OBJ/opening-0.5
# Explicit acceptance gate. Exits nonzero on any failed selected case.
npm run eval:accuracy -- --format OBJ --gate
# Test the harness/scorer (does not require all current engine defects to be fixed).
node --test scripts/accuracy.test.mjs
```

The default run is diagnostic, so it completes and records failing cases. The optional acceptance gate
fails on a wrong/missed/extra change, a false alarm, an inconclusive/error answer, an inaccurate or
missing numeric measurement, a partial or inconclusive review, or a missing or incorrect asserted
identity or before/after value. This is not a blanket release gate for all current formats.

The `--json` report (schema 3) records the revision, the Node version, the thresholds
(`threshold_mm`) and CAD precision tiers (`precision`) that the engine reported, and the installed
versions of the geometry libraries that the run loaded (`libraries`: three, three-mesh-bvh and, for
STEP, IGES or BREP cases, occt-import-js). Drawings use a fixed 0.0001 mm threshold and robot cases
have none. The committed result files below use earlier schemas without these three fields.

The first integrated precision and bounded-surface milestone met acceptance on 43 controlled
cases at their prescribed thresholds. The suite now also qualifies five COLLADA and expanded
Xacro cases (48 total). The normal site test command runs these qualified fixtures with `--gate` to retain that evidence in CI. The diagnostic command remains available
for alternate tolerances or new, not-yet-qualified cases. This gate does not certify every file,
source representation, or rendering path.

## Inputs and truth

`site/scripts/accuracy/cases.mjs` generates its own meshes, scene data, robot descriptions and drawing
entities, with neither the comparator nor its renderer used to calculate expected outcomes.

- A 10 mm cube grows along one face by a known amount: the maximum distance between its original
  and revised surfaces in the common source frame is the increase in side length. The same 0.02 mm
  edit is tested at several offsets up to 1,000 m.
- Translation of a whole cube by 0.5 mm leaves its shape unchanged and moves its center by 0.5 mm.
- A 200 × 200 mm open planar surface loses a square opening. Its closest distance to the remaining
  surface is maximized at the center of the opening: exactly half the opening width, not the width.
- Triangulation changes, equivalent unit conversion, identical file pairs and cross-encoding
  exports are negative controls; none has a physical modification.
- ASCII and binary STL are tested separately. The binary STL control shows the same encoded
  coordinates despite an attempted 0.02 mm edit at 1,000 m. That edit is **not** in the source
  and is correctly treated as a negative control. Binary vertex changes instead use the exact
  values representable in the input floats.
- glTF position accessors store 32-bit floats in meters, whereas the separate node translations
  use JSON numbers. Their truth accounts for the Float32 encoding of the vertices, and tests a
  small edit at a large node offset.
- DXF circle radii and URDF mass and joint limits use independently specified source properties.

The small included CAD fixtures in `fixtures/accuracy/` are the original 10 mm cube, a box grown to
10.02 × 10 × 10 mm, and a cube translated by 0.5 mm, exported as STEP, IGES and BREP.
The numeric truth is the analytic construction, not an Open CASCADE measurement.
They were generated with Python 3.12 and OCP 7.8.1.1, and are checked in so the benchmark itself
does not need Python or a CAD generator. To regenerate them with an OCP environment:

```sh
python site/scripts/accuracy/make-cad.py
```

Geometry is prescribed, but export timestamps and serialized identifiers can differ between generator versions.

## Scoring

There is one intentional modification (or none) per case. Detection requires the expected
category (and exact property field, if relevant). Extra or wrongly classified definitive changes
are counted separately. The scorer reports inconclusive categories, omitted geometry, and
uncertain remarks separately from false negatives; they are **not** credited as successful absence
or presence. Parser/engine failures are separate error outcomes. Rates use the full truth
positive/negative denominators, not just successfully completed comparisons.

The benchmark's mesh detection threshold is 0.001 mm by default (currently the minimum browser
setting). This setting does not alter ground truth when changed on the command line. The error
limit for physical distances is 0.001 mm; for scalar DXF/URDF values it is 1e-9 in the property's
declared unit. These are test criteria for known synthetic pairs, not product-wide accuracy promises.

- Measurement fidelity is evaluated separately from change detection. Surface estimates use
  report evidence `max_sample_mm` (maximum *observed sample*, not proof of maximum separation),
  movement uses `centroid_moved_mm`, and scalar properties use the absolute before/after difference.
- If a future engine supplies both `surface_lower_mm` and `surface_upper_mm`, the scorer checks
  enclosure of the independent truth (1e-6 mm comparison allowance) and that the interval width
  is no larger than twice the error limit. Missing, invalid or wide bounds do not meet the gate.
- Sample-only estimates may match known truth in these cases; that does not certify unsampled
  regions. The gate checks these particular classifications and measurements, not a universal
  mathematical proof.
- For fixtures with independently specified entity names, match the reported identity. For scalar
  properties and moves with independently specified before and after values, compare both endpoints
  using the measurement error limit. A correct magnitude alone is insufficient. Fixtures without
  such ground truth explicitly record the dimension as not asserted.
- Retain report coverage (limited, partial, inconclusive, or unreported) separately from detection and
  measurement. A valid measurement in a partial review stays valid, but the combined gate does not
  accept that review as complete. The browser gate requires a known method and explicit limited
  coverage: absent or malformed coverage, or a method inconsistent with a fixture, fails the
  gate even if the classification or measurement is correct. Limited coverage is still not proof
  of source-file equivalence. The recorded historical baseline files use the original scorer and must not be reinterpreted as
  results from the expanded gate.
- Results retain evidence, uncertainty, measured vs. expected values, per-unit measurement error,
  per-format classification counts and elapsed time. Error averages exclude absent measurements,
  whose counts are shown separately. Timing is diagnostic: no latency target is set.

## Baseline: browser engine at `2beb83edfb3c393806f65876b70b7bbc86aec145`

Run with Node 24.24.0 at the 0.001 mm mesh threshold.
[Machine-readable baseline](../results/accuracy/browser-2beb83e-0.001mm.json).

| Format | Cases | Detected correctly | Correct unchanged | Missed | Other outcomes | Numeric checks within limit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| OBJ | 14 | 7 | 3 | 4 | 0 | 5/11 |
| STL (ASCII) | 3 | 1 | 1 | 1 | 0 | 1/2 |
| STL (binary) | 2 | 1 | 1 | 0 | 0 | 1/1 |
| 3MF | 3 | 1 | 1 | 1 | 0 | 1/2 |
| glTF | 3 | 2 | 0 | 1 | 0 | 2/3 |
| GLB | 1 | 1 | 0 | 0 | 0 | 1/1 |
| glTF/GLB | 1 | 0 | 1 | 0 | 0 | — |
| OBJ/STL | 1 | 0 | 1 | 0 | 0 | — |
| STEP | 3 | 2 | 1 | 0 | 0 | 2/2 |
| IGES | 3 | 2 | 1 | 0 | 0 | 2/2 |
| BREP | 3 | 2 | 1 | 0 | 0 | 2/2 |
| DXF | 3 | 2 | 1 | 0 | 0 | 2/2 |
| URDF | 3 | 2 | 1 | 0 | 0 | 2/2 |
| Total | 43 | 23 | 13 | 7 | 0 | 21/30 |

Of 30 known modifications, 7 were unreported (23.3% in this synthetic set). All 13 negative
controls were correctly unchanged. The combined gate would accept 34 of the 43 cases.
There were 2 numeric errors outside the test limit, 7 missing measurements, and no false
positives, wrong categories, inconclusive outcomes or execution errors in this run.

| Case | Truth | Reported |
| --- | --- | --- |
| OBJ grows 0.02 mm at 100 m | 0.02 mm | 0.0234375 mm |
| OBJ grows 0.02 mm at 1,000 m | 0.02 mm | No change |
| STL ASCII grows 0.02 mm at 1,000 m | 0.02 mm | No change |
| 3MF grows 0.02 mm at 1,000 m | 0.02 mm | No change |
| glTF grows 0.02 mm at 1,000 m node offset | ~0.02 mm (encoded) | No change |
| OBJ opening 0.02/0.1/0.5 mm wide | 0.01/0.05/0.25 mm deviation | No change |
| OBJ opening 2 mm wide | 1 mm deviation | 0.4296826 mm sampled |

Repeating at the standard 0.15 mm threshold accepted 33/43 cases (22 correct changed cases,
13 correct unchanged, 7 missed and 1 inconclusive); the 0.005 mm OBJ edit was then reported
only in a below-threshold remark and not localized. The seven completely missed changes were
unchanged by lowering the threshold. See the
[0.15 mm threshold run](../results/accuracy/browser-2beb83e-0.15mm.json).
This confirms that threshold reduction alone is not sufficient.

These results identify reproducible precision and coverage defects; they must not be
extrapolated to real-world files or used as a single product accuracy percentage.
That historical run did not include DAE, expanded Xacro, curved BREP/STEP geometry, topology
changes in solid models, multi-part identity ambiguity, animations, damaged input or end-to-end browser
rendering. Expand those independently; the existing assembly and browser scorecards cover other aspects.

## Integrated schema-2 run: browser engine at `1b6ac22cf90cf9af441f5b518b8fe2807f45a55f`

Run with Node v24.24.0 using result schema 2 (independent identity, direction and review-coverage
scoring). Historical `2beb83e` baseline artifacts above remain untouched and reflect the original
scorer.

- [0.001 mm threshold (`--gate`)](../results/accuracy/browser-1b6ac22-0.001mm.json): accepted **43/43** cases
  (30 true positives, 13 true negatives, 0 false positives, 0 false negatives, 0 wrong changes,
  0 inconclusive, 0 errors). Measurements: 30/30 `within_error`, 0 `outside_error`, 0 `wide_bounds`,
  0 `invalid_bounds`, 0 `unmeasured`. Asserted identity: 6/6 `match` (37 `not_asserted`). Asserted
  direction: 9/9 `match` (34 `not_asserted`). Coverage: 43 `limited`, 0 `partial`, 0 `inconclusive`,
  0 `unreported`. Mean/max absolute error: `mm` (n=28) 0.000011965 mm / 0.000102053 mm;
  `kg` (n=1) 6.551e-17 kg / 6.551e-17 kg; `rad` (n=1) 1.102e-16 rad / 1.102e-16 rad.
- [0.15 mm default threshold](../results/accuracy/browser-1b6ac22-0.15mm.json): accepted **38/43** cases
  (27 true positives, 13 true negatives, 0 false positives, 0 false negatives, 0 wrong changes,
  3 inconclusive, 0 errors). Measurements: 25 `within_error`, 0 `outside_error`, 2 `wide_bounds`,
  0 `invalid_bounds`, 3 `unmeasured`. Asserted identity: 6/6 `match`. Asserted direction: 9/9 `match`.
  Coverage: 43 `limited`, 0 `partial`, 0 `inconclusive`, 0 `unreported`. Mean/max absolute error on
  measured cases: `mm` (n=25) 0.000833503 mm / 0.010416667 mm; `kg` (n=1) 6.551e-17 kg / 6.551e-17 kg;
  `rad` (n=1) 1.102e-16 rad / 1.102e-16 rad.
  - The 3 `inconclusive` outcomes (`OBJ/grow-0.005`, `OBJ/opening-0.02`, `OBJ/opening-0.1`) are below
    the 0.15 mm threshold and surface `below_threshold` remarks rather than missed detections.
  - The 2 `wide_bounds` cases (`OBJ/opening-0.5`: `[0.22917, 0.25000]` mm; `OBJ/opening-2`:
    `[0.97917, 1.00000]` mm) detect the change and enclose truth, but exceed the strict `2 * 0.001 mm`
    bound width criterion at the 0.15 mm threshold.

What these runs establish: on these 43 synthetic controlled pairs under Node v24.24.0, the integrated
browser comparison engine detects and measures the prescribed edits within error limits at 0.001 mm
without false alarms or partial/inconclusive gaps, and surfaces `below_threshold` remarks that the
scorer classifies as `inconclusive` at 0.15 mm. What they do not establish: complete equivalence of
source files (`limited` coverage is not proof of equivalence), real-world or curved CAD accuracy,
native Go/OCP STEP engine accuracy, or formats and assertions marked `not_asserted`.

## Qualification expansion and corpus audit

The original 43 cases reran on main at 5fae875ff22c1e30a1cc376bcf7a59f480346a70
with Node 24.24.0: 43/43 accepted at their prescribed 0.001 mm threshold
and 38/43 at 0.15 mm. There were only six identity assertions and nine
before/after assertions; every report had limited coverage. The old gate
accepted an otherwise correct classification even if its coverage was absent
or malformed. The browser-only gate now rejects those reports, as well as
partial/inconclusive coverage and an incorrect method for the fixture.
Classification and measurement remain separately visible; this does not
retroactively rescore older artifacts.

Five independently prescribed cases were defined before evaluating the new
fixtures (source at 5807bbf3f302755e7ea1035e72b9aba179c1ac04):

| Case | Ground truth |
| --- | --- |
| DAE decimal vertices grow at 1,000 m | One named part grows from 10 to 10.02 mm along x; symmetric surface separation 0.02 mm |
| DAE unit conversion and alternate triangulation | Same source geometry, no physical change |
| DAE nested shared geometry | Only target instance moves 0.5 mm; centers [35,5,5] → [35.5,5,5]; fixed instance unchanged |
| URDF to expanded Xacro | Named joint upper limit changes 1 → 1.001 rad |
| URDF to expanded Xacro numeric spelling | Equivalent declarations; no change |

These five matched their prescribed truth without changing comparator code.
The updated gate at 63e7de110834f8f5ca2fc6c78f1caf8dcc96a9c5 accepted
**48/48** at prescribed thresholds:
33 true positives, 15 true negatives, 33 numeric checks within the specified
error bounds, 9/9 asserted identities and 11/11 asserted directions. All 48
reports stated limited coverage; none is evidence of complete model equivalence.
At the 0.15 mm diagnostic threshold,
43/48 were accepted; the same three below-threshold inconclusive cases and
two wide-bound cases remained outside the gate. All five additions passed both
runs. Reproduce the full machine-readable evidence at that code revision:

```sh
cd site
node scripts/accuracy/run.mjs --gate --json /tmp/accuracy-48-0.001mm.json
node scripts/accuracy/run.mjs --tolerance 0.15 --json /tmp/accuracy-48-0.15mm.json
node --test scripts/accuracy.test.mjs
```

The same 48 cases gave the same counts at
a89a2c3d7e03bc9a3de24262235fab0679b9855e:
[0.001 mm threshold](../results/accuracy/browser-a89a2c3-0.001mm.json) and
[0.15 mm threshold](../results/accuracy/browser-a89a2c3-0.15mm.json). These are diagnostic results at the tested code revision, not evidence of
deployment, production accuracy percentages or improvement in the underlying
comparison algorithm.

The evidence is still uneven. OBJ contributes 14 of 48 cases. The STEP/IGES/BREP
numeric cases remain box-based; they do not qualify curved or trimmed surfaces,
native topology or assembly occurrence matching. 3MF cases lack nested build
items, disabled prints and multi-plate truth. glTF/GLB cover simple positions and
encoding, not all pose, scene and extension limits. COLLADA now covers simple
decimal geometry, unit conversion and a shared instance, not diverse exporters
or complex mesh primitives/skins. DXF is circle-based, and robot examples
exercise mass/limits, not all joint, inertia, frame or external-resource
semantics. Partial/inconclusive, damage and deliberate refusal tests elsewhere
remain separate; this gate is not a substitute for them. The 18 STEP assembly
pairs in fixtures/controlled, separate CI quality scorer and fresh randomized
pairs provide additional distinct evidence, not more qualified rows in this
numeric diagnostic.

### Real sample evidence and its limits

At the audited main revision, the six bundled sample reports were precomputed
native STEP reports rendered as derived meshes; they were not fresh runs of
the current browser comparison engine. Five have pinned public upstream paths,
commits and design licences in each sample's SOURCE.txt and LICENSE.txt.
The demo also includes its own source STEP files. The upstream source pairs
are not all checked into the browser sample bundle. Source identities and
licences are preserved rather than redistributing new copies.

| Sample | Stored review rows | Limit of this snapshot |
| --- | ---: | --- |
| Stealthburner CW2 | 70 | Contains the documented latch geometry change; other reported changes are not exhaustively independently labelled |
| StealthChanger backplate | 2 | Contains Backplate geometry and metadata changes; the independently documented clearance evidence is narrower than a full source comparison |
| Jubilee groovemount | 11 | One undrawn part and explicit left-out remark; two faces missing in the 3D view |
| Voron Tap r6–r8 | 181 | Five unresolved-identity rows; cannot certify those identities |
| DoomCube frame | 102 | Includes added/removed and quantity records; per-definition labels are not independent ground truth |
| Gantry demonstration | 9 | Designed pair rather than an independent upstream revision |

All six raw bundled report JSONs omit the modern browser coverage field;
the loader labels these precomputed native samples as exact mode. Exact
method does not establish that every occurrence was paired or every face
drawn. Retain these snapshots as demonstrations and known-change evidence,
not browser scorecard successes or an independently labelled validation set.
The reports linked in [real revision evidence](../results/real/README.md)
likewise describe observed native results and known examples, not an exhaustive
review oracle.

Future corpus additions should freeze source files, licensing, expected
affected entities, directions, measurements and explicit inconclusive/refusal
truth before evaluation. Prioritize curved/trimmed CAD, multiple or repeated
occurrences, multi-plate 3MF and omitted/unsupported data so both detection
and honest coverage can be measured. For real revisions, use independent
design intent or manual/kernel corroboration for each asserted fact, and mark
the unlabelled rest rather than treating an existing comparator report as truth.

## Curved, topology, assembly, conversion and adverse cases

The suite has 68 qualified cases and, scored apart, 29 pairs that cannot be answered in full.
The truth of each comes from how `cases.mjs` builds it.

- Curved: a cylinder and a sphere whose corners all lie on the true surface grow in radius, so the
  surfaces move apart by exactly that much. STEP solids of revolution come from `turned.mjs`, and a
  DXF arc grows. Other triangles for the same cylinder are no change.
- Topology: a square hole of 2 mm through the 10 mm cube and a cavity of 2 mm are both 4 mm from
  the cube. A removed face is 5 mm, and a split into two bodies 4.5 mm.
- Assemblies: a bracket and three equal pins. A part is added or removed, one pin moves, one grows,
  and the same parts in another order are no change. An added or removed part is listed together
  with its count.
- Conversion: the same cube across OBJ, 3MF, STL, GLB, DAE and STEP, and with an edit of 0.02 mm.
  A plain 3MF beside another format is partial, because its colors and settings are not compared.

The pairs that cannot be answered in full are never counted as detections or as correct absence:

- 16 damaged, unexpanded or external inputs, which have to be refused. A damaged file is compared
  with itself, so equal bytes cannot pass as unchanged.
- 10 pairs with a limit that has to be said: moved or removed OBJ lines, points and curves, glTF and
  DAE lines, a 3MF beam lattice, a URDF transmission, another glTF scene and an open mesh. The first
  8 read as "No changes detected" before these cases were added.
- 3 changes that are found, but whose number is not certified. The split cube and the STEP solid
  against an edited STL have the sampled distance right to 0.001 mm, with an upper bound above
  17 mm. A STEP rounding that grows from 2 to 3 mm moves 0.4142 mm and is reported as 0.4605 mm:
  the browser measures its own triangles, which may be off by the stated deflection of 0.1 mm
  (0.4242 mm at `high` precision, 0.4187 mm at `ultra`). No report says that this one number is
  less exact than the others.

With Node 24.24.0, all 68 cases and all 29 pairs passed at the prescribed threshold. At 0.15 mm,
62/68 and 28/29 did: three edits below the threshold are inconclusive, three numbers have wide
bounds, and the sampled distance of the removed face is off by more than 0.001 mm.

```sh
cd site
node scripts/accuracy/run.mjs --gate --json /tmp/accuracy.json
node scripts/accuracy/run.mjs --tolerance 0.15 --json /tmp/accuracy-default.json
```

Not covered: free-form and trimmed CAD surfaces, STEP, IGES or BREP assemblies and wireframe curves,
3MF plates and build transforms of nested components, skins and morphs, native STEP results, and
rendering in a real browser. No real revision pair is added. Those need licensed pairs, frozen with
their source, licence and expected changes before they are compared.
