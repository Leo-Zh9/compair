# Native source bounds experiment (#322 / #357)

This is an **opt-in engineering spike**, not a production kernel replacement,
a CAD comparison algorithm, or a guarantee of complete geometry accuracy.
The default site build and pinned dependency remain unchanged.

## Why measure the source shape?

Stock `occt-import-js@0.0.23` exposes mesh vertices, triangle indices and face
ranges, not analytic measurements. On a cylinder of radius 160 mm with a
small seam rotation, the stock mesh misses the native +X extent by about
0.032 mm. Clips of 0.16 mm and 0.18 mm exceed a 0.15 mm surface threshold
in native placed coordinates but are underestimated by the mesh (#357).

The existing native worker already computes B-rep bounds with
`BRepBndLib::AddOptimal(shape, box, false, false)` (ignore triangulation).
However, testing the existing native equivalence function with the project's
pinned OCP 8.0.1.1 produced **10/10 inconclusive** results on the selected
known edits (three generated STEP/IGES/BREP clips and seven real small cuts);
one unchanged STEP re-export was equivalent. The global symmetric-difference
skin tolerance and alignment/boolean uncertainty can hide highly localized
material removal. Do not port that verdict logic unchanged.

## Probe contract

Apply the extension to an isolated checkout of the same kernel:

- importer tag 0.0.23, commit
  `c2148e54b456b571238d35cac037d304053d64b2`
- OCCT 7.6.1 submodule commit
  `d2abb6d844231cb8f29be6894440874a4700e4a5`
- upstream Emscripten version 3.1.69

When explicitly requested with `{ sourceBounds: true }`, each mesh carries
a `native_bounds` object. For a supported valid solid, it contains
`status: "measured"`, six native axis-aligned bounds in mesh coordinates
(min X/Y/Z, max X/Y/Z), the maximum source face/edge/vertex tolerance, and
the count of topology occurrences examined. It is attached to the **same**
source solid from which the importer enumerates render faces, not paired by
name, triangle count, or a second importer. Other statuses are
`unsupported`, `invalid`, `unbounded`, `budget`, `kernel_error` and
contain no measurement. Open shells and standalone face groups are
deliberately unsupported in this first spike.

The bounds are numerical native kernel results, **not a certified enclosure,
Hausdorff distance or proof of equivalence**. Source entity tolerance is
reported as context, not a certified error bound. A world-axis extent is
placement-dependent; compare it only in a known shared frame, and do not
infer a geometry edit from its difference alone. STEP/IGES use the importer
output unit (mm for the normal site configuration); BREP remains unitless and
requires the existing caller-supplied unit conversion.

The probe counts topology before measurement (20,000 occurrences per solid,
100,000 per file) and fails closed on invalid geometry/no finite bounds.
These limits do not guarantee kernel execution time; a future browser
integration must keep the existing terminating parse worker, byte and
memory budgets, cancellation, and explicit partial/inconclusive coverage.
An import can still omit data or import a wrong trim (#347): validating a
returned solid alone does not validate every source entity.

## Reproduce

From the repository root, with the geometry worker's pinned Python
environment and the site's installed packages:

```sh
python scripts/native-cad-probe/test_apply.py site/node_modules/occt-import-js
workers/geometry/.venv/bin/python scripts/native-cad-probe/oracle.py /tmp/cad-source-fixtures
node scripts/native-cad-probe/check.mjs \
  site/node_modules/occt-import-js/dist/occt-import-js.js \
  /tmp/cad-source-fixtures /tmp/cad-source-stock.json --stock
```

The generator creates native original solids (and an open face), independently
prescribes the extrema from construction, and asserts the extrema after native
export/read-back. Cases cover above/below-threshold curved clips, translation,
rotation, two solids, all three CAD representations, and unsupported open
geometry. The stock run is explicitly a negative control.

To compile the **experimental** WASM, use a machine with Git, CMake, and
Emscripten SDK 3.1.69 installed/activated. Clone the pinned importer and
submodule in a disposable directory; the OCCT official GitHub mirror may be
used for the same exact gitlink revision. Do not modify `site/node_modules`.

```sh
git clone --no-checkout https://github.com/kovacsv/occt-import-js.git /tmp/occt-probe
git -C /tmp/occt-probe checkout --detach c2148e54b456b571238d35cac037d304053d64b2
git -C /tmp/occt-probe config submodule.occt.url https://github.com/Open-Cascade-SAS/OCCT.git
git -C /tmp/occt-probe submodule update --init occt
python scripts/native-cad-probe/apply.py /tmp/occt-probe
emcmake cmake -S /tmp/occt-probe -B /tmp/occt-probe/build/wasm -DCMAKE_BUILD_TYPE=Release -DEMSCRIPTEN=1
cmake --build /tmp/occt-probe/build/wasm --parallel 2
node scripts/native-cad-probe/check.mjs \
  /tmp/occt-probe/build/wasm/Release/occt-import-js.js \
  /tmp/cad-source-fixtures /tmp/cad-source-probe.json
```

The Linux build commands were validated in the first experimental CI run
52052242711 using the exact pinned revisions. The patcher verifies the two pinned revisions and
the Git blob identity of every modified source file before writing. Source
only test mode is for copied npm source files; it does not constitute a
build-ready checkout. Preserve upstream licensing and corresponding source
availability before any distribution of a modified WASM. No binary is
committed or deployed by this experiment.

## Verified so far

- Patcher source hashes match the pinned upstream revision (CRLF-normalized
  npm files); 2/2 patcher tests pass, including refusal of tampered input.
- Original synthetic generator: 27/27 files and 28 solid bounds match
  prescribed native extrema under OCP 8.0.1.1. The same exports read back
  under independent OCP 7.8.1.1 with maximum extent error about
  4.61e-10 mm, not including any browser kernel.
- Stock importer: 27/27 import negative controls, visualization unchanged
  with the unrecognized opt-in parameter, no native measurement returned.
- Independent profiling on nine solids from the OCCT sample cohort (#342):
  source bounds median 16.8 ms and maximum 40.1 ms on the native worker;
  validity check maximum 12.9 ms. Two source files have no solids and were
  excluded from this deliberately solid-only profile. Source entity tolerances
  reached 0.0003003 mm. These are diagnostic native timings, not WASM/browser
  performance claims.
- **First patched WASM build passed:** GitHub Actions run 52052242711
  compiled the pinned importer/OCCT/SDK (about 26 minutes) and passed all
  27 generated native oracle files, including render parity with opt-in off
  and on. The WASM was not distributed. Upstream regression, assembly, trim
  controls and actual browser/resource checks remain separate gates.

Next stage: build the exact pinned patch in a separate authorized build
environment, verify that source-vs-mesh association is preserved for assembly
placements and representations, then design a structured native extent
measurement in the report. Only after that should we use native evidence for
threshold decisions; evidence must bind to the actual paired occurrence and
accepted alignment, and absence of such evidence must stay uncertain.

## Follow-up: controlled assembly occurrence validation

Before trying production wiring, additionally exercise the project's existing
controlled STEP corpus, including repeated part definitions, assemblies,
reparenting, and transformed occurrences. These cases are deliberately kept
out of the initial WASM compilation experiment until that build succeeds.

```sh
workers/geometry/.venv/bin/python scripts/native-cad-probe/assembly_oracle.py . /tmp/assembly-oracle.json
node scripts/native-cad-probe/check-assemblies.mjs \
  site/node_modules/occt-import-js/dist/occt-import-js.js \
  . /tmp/assembly-oracle.json /tmp/assembly-stock.json --stock
node scripts/native-cad-probe/check-assemblies.mjs \
  /tmp/occt-probe/build/wasm/Release/occt-import-js.js \
  . /tmp/assembly-oracle.json /tmp/assembly-patched.json
```

The test associates each render mesh with **exactly one** native placed solid
through a diagnostic 0.12 mm correspondence window, then asserts the attached
native bounds match that source occurrence within 1e-5 mm. The wider window is
only used for the test's independent correspondence; it is not a production
tolerance or an identity heuristic. Ambiguous correspondences fail rather than
silently assigning one. Rendering and hierarchy are compared exactly with
the probe disabled/enabled on the same binary. The default geometry SHA-256
is also recorded for comparison across builds (an unequal hash must be
investigated; it is not by itself proof of a geometric regression).

Local stock negative control: 36 files, 1,619 valid native solid occurrences
and 1,619 render meshes, all with unique one-to-one correspondence at the
diagnostic window. Max stock mesh extent error 0.048719 mm. OCP 8.0.1.1 and
7.8.1.1 read-backs agreed to 5.68e-14 mm in this cohort. This measures coverage
and occurrence association, not end-to-end edit-detection accuracy. The
patched WASM assembly test is still pending.

## Follow-up: local native surface candidates (#361)

Source bounds do not reveal all edits. The existing native face sampler
missed a thin clipped cylinder in a known common frame. Adding a projected
face-centre candidate to the diagnostic search found the prescribed local
deviation; diagonal clips specifically leave all six native extrema
unchanged. The centre of mass is **not generally on the face**: project to
the underlying surface, require a trimmed-interior UV classification,
verify the point on its own face and measure against the entire opposing
trimmed skin (not a solid interior or an arbitrarily chosen face).

```sh
workers/geometry/.venv/bin/python scripts/native-cad-probe/witness_cohort.py /tmp/local-witness
# Optional: add --pump-dir /path/to/prior-#357-pump-clip-cohort
for case in c01_reexport_same c02_reexport_ap242 c03_reexport_nurbs c10_rename_part; do
  timeout 90 workers/geometry/.venv/bin/python scripts/native-cad-probe/check_witness_controls.py \
    "$case" "/tmp/witness-$case.json"
done
```

With the optional four-case pump cohort: 18/18 above-threshold cases found
a projected-centre numerical candidate vs 5/18 for the existing sampled
routine, and 0/12 controls had above-threshold candidates. With no external
files: 15/15 vs 3/15, 0/11 controls. In the separate unchanged-geometry
re-export/AP242/NURBS/rename cohort, 180/180 independently paired native
solid occurrences had no above-threshold candidates, error, or exhausted
budget. These selected diagnostics are not a general accuracy metric.
The original 30-case profile had max candidate error ~1e-7 mm and median
21.7 ms preparation + candidate search; the max was 456.8 ms. Timing
depends on kernel work and excludes source import. No WASM timing claim.

The scripts deliberately use internal native worker routines and are not
production code. Kernel numerical distance is not certified: source tolerance,
closest-target-point validity, trimmed patch coverage, alignment uncertainty
and the solver's error must be characterized before a witness can support a
product verdict. A missing candidate never proves equality. Process timeout
is a hard external guard for the synthetic diagnostic; synchronous kernel
operations are not individually interruptible. See #361 for acceptance.

## Second-stage CI

The experimental workflow builds only on the draft source-probe branch.
It now records native source occurrence evidence for all 36 controlled
STEP assemblies (1,619 solids), strict opt-out geometry parity against the
pinned npm package, and the original upstream regression suite. The
second-stage run also fetches the exact separate #350 guard revision
(8bc5a0c6861c5c8f8fbf35c2fe0ae4ace4768ce5) in a disposable checkout:
the two known wrong-side trims must still be refused even when the native
annotation is requested, and five legitimate trims are checked against
native read-back. A native measurement on a mis-imported shape is not
certification that the source trim was represented correctly.

The actual browser probe uses Playwright and the project's existing parse
worker. It tests opt-in rendering parity, standalone STEP/IGES/BREP/open
face results, a 45-occurrence assembly, and a generated 512-solid STEP
memory stress fixture. It requires a real WASM heap-growth attempt and a
refusal from the existing worker under a restricted memory budget, then
tests synchronous worker cancellation and fresh-worker recovery.
The 512-solid fixture grew the stock Node WASM heap from 29,949,952 to
89,653,248 bytes in the local diagnostic; the real product model reader
refused the actual requested allocation at the initial heap limit. The
stock-to-stock default parity harness passed all 63 files (1,648 render
meshes). Local browser execution was unavailable because the installed
Chromium launcher had no executable; browser tests must run on CI.

Compiler objects are optionally cached via the pinned Emscripten driver's
`EM_COMPILER_WRAPPER=ccache`. The cache is scoped to exact upstream and
SDK pins and branch; results are always rebuilt and tested, not loaded
from an assumed-good binary. Four compile tasks are used on the hosted
runner. Save the object cache after compilation even if a later regression
fails. Only reports/logs are uploaded; no modified JS/WASM is published.

This is still a validation branch, not production integration or proof
of universal accuracy. Source evidence must stay associated with the
accepted part occurrence and frame; the current probe is limited to
valid solid bounds. #361 remains a separate numerical-witness experiment.
