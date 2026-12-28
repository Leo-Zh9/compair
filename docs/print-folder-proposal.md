# Checking prints against the CAD of one revision

Design investigation for [#153](https://github.com/Leo-Zh9/compair/issues/153). The goal is to check a local STL inventory against the STEP definitions from the same revision, without changing the existing two-revision workflow.

## What can be reused

`datum prints -stl DIR -out FOLDER REV1 REV2` stages a snapshot for `reprint` in the Action (`services/api/cmd/datum/reprint.go`). It is not a user-facing single-revision inventory command. Comparing a STEP revision to itself does not visit the unchanged CAD definitions. Do not replace the existing staging contract.

`Runner.MatchPrints` in `services/api/internal/geomexec/geomexec.go` already streams candidate pairs and caches completed allowlisted worker results by algorithm, B-rep identity and STL blob identity. Its parent-side timeout defaults to 30 seconds per pair. The worker in `workers/geometry/datum_geom/stl_match.py` uses a 0.15 mm threshold, 400 STL and 400 STEP surface samples, 120 vertex samples, at most 2,000 exact-distance queries and a 10-second checking budget once prepared geometry exists. It tries proper rigid alignments and a separate mirror check. These are sampled distances at tested alignments, not exact global Hausdorff distances or proof of every possible orientation. Neither the sampling budget nor the parent deadline bounds an arbitrary input directory by itself.

## First command

Use a separate command (working name `datum check-prints -unit mm -time-limit 5m -format json CAD.step prints/`) to preserve `datum prints` for the Action. Require an explicit millimetre assumption for STL; STL carries no unit metadata. Reject unsupported units/scaling. Accept ordinary local single-body closed meshes and STEP part definitions only. Closed edge balance does **not** establish a single body: two disconnected watertight shells can satisfy it. Require a validated connectivity and manifold check rather than the existing closed flag alone; include duplicate and overlapping shells in that validation.

Extract the CAD once, enumerate reachable printable definitions deterministically, and retain all named part IDs and quantities even when definitions share a B-rep identity. Snapshot and hash each selected file before comparison, never follow symlinks or escape the selected directory; don't hash an original file then parse mutable bytes from that filename. Bound directory entries, triangles, individual and aggregate snapshot bytes, candidate pairs, memory and end-to-end time. No network, LFS retrieval, scaling or new formats. Quantities are assembly occurrences, not counts of manufactured pieces: one STL can serve a repeated definition.

Compare each eligible distinct (B-rep, snapshot hash) pair only once. Prefilters may rank work but cannot prove nonmatch merely from a size or volume difference, especially on coarse tessellation. If a budget skips a plausible pair, preserve that omission in the report. A closest candidate is only the smallest measured sampled deviation among completed, proper-pose comparable checks, not a global nearest neighbor. If rankings are incomplete or distances cannot be compared, say so.

## Result contract

Every discovered STL gets a row with relative path, snapshot digest, units, explicit state, reason if applicable, candidate IDs, names and measured deviations. Use the same evidence for JSON and readable text.

- **Sampled match:** a checked proper alignment met 0.15 mm. Record sample counts/budget and maximum observed deviation. List every passing definition, not an arbitrary winner.
- **Same size, not proven:** size-based evidence or worker uncertainty is not verification. Mirror evidence is separate and never a positive proper alignment.
- **No sampled match:** all eligible candidates were checked and none met the threshold. Include closest measured comparable candidate if one exists, note heuristic alignment and sampling limits.
- **Not checked:** unsupported, corrupt, timeout, missing or insufficient evidence. A partially completed ranking can preserve measured candidates but cannot claim none match.

For each part report sampled match found, no sampled match after complete candidate coverage, or unknown. An empty folder shows zero checked rather than a success badge. Record checked/eligible counts and termination reason at the top. Do not conflate URI, filename or geometry digest with part identity. Validate worker states and distances (finite, nonnegative, present where required); a matched verdict above 0.15 mm or a malformed result becomes not checked rather than zero. Include a schema version and retain existing revision report output unchanged. No new exit-policy gate in this first command.

## Acceptance gates

- Generate an independent STEP cuboid and matching binary/ASCII STL at translated and rotated poses. Include two part definitions with identical geometry: both names and quantities should survive one reused check. Include a chiral part, its mirrored copy, a same-size nonmatch and coarse tessellation. Measure sampled deviations, not exact equivalence.
- Reject open/corrupt/truncated/oversized meshes, disconnected bodies (including two closed cubes), duplicate or overlapping shells and nonmanifold edges, unsupported units and extensions, path escape and a file modified after selection. Check the hash of actual snapshot bytes and verify cache identity changes with normalization or algorithm versions.
- Force per-pair and total deadlines. Earlier completed checks survive, outstanding candidates and unknown part coverage remain explicit, and no global closest candidate is fabricated. Test finite-value validation and unknown worker states. Validate the same fixtures in text and JSON; ensure old staging and `reprint` tests still pass.
- Run real geometry fixtures as well as a deterministic budget/error fake. Do not weaken the existing threshold or call samples exact just to get a passing result.

The original worker test suite includes coarse tessellation, rotation, mirroring, open meshes and budget exhaustion. This proposal does not implement a new command or certify whole-folder matching. A supported unit/body contract and the coverage/timeout semantics above must be settled before building it.
