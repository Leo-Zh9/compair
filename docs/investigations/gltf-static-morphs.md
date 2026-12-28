# Static morph-target geometry

Investigation for [#352](https://github.com/Leo-Zh9/compair/issues/352). The current reader refuses morph targets; this note does not change that behavior or claim support. DAE morphs and instanced extensions remain outside this investigation.

## Verified source case

Khronos's [SimpleMorph](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/SimpleMorph) at commit `6927e3f720516e33929f0361d564a2c075f4b3d2` is an animated glTF with the mesh's initial weights set to `[0.5, 0.5]`. The [embedded file](https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/SimpleMorph/glTF-Embedded/SimpleMorph.gltf) was fetched unchanged; its Git blob is `3b6efd8d07a672aabfb60abd00f704d81e5decfb` and SHA-256 is `0ff029b843d95d3f162a67c84e2d04c7fc76218e53a0cc8c85ca2323d5f82758`. The [model license](https://github.com/KhronosGroup/glTF-Sample-Assets/blob/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/SimpleMorph/LICENSE.md) is CC0-1.0 (metadata CC-BY-4.0).

Decoding the embedded buffer independently of Three gives these coordinates in meters:

| Vertex | Base | First delta | Second delta | Initial result |
|---|---|---|---|---|
| 0 | (0, 0, 0) | (0, 0, 0) | (0, 0, 0) | (0, 0, 0) |
| 1 | (1, 0, 0) | (0, 0, 0) | (0, 0, 0) | (1, 0, 0) |
| 2 | (0.5, 0.5, 0) | (-1, 1, 0) | (1, 1, 0) | (0.5, 1.5, 0) |

The original triangle therefore reaches 1500 mm along Y. An implementation must not substitute the undeformed triangle (500 mm). The animation sampler is not evaluated at frame zero; use the stored mesh or node weights.

## Why the current guard is needed

- The [glTF 2.0 morph target rules](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#morph-targets) define additive attribute deltas. A target that omits POSITION changes no vertex position, even if it changes normals.
- [Three r187 GLTFLoader.addMorphTargets](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/loaders/GLTFLoader.js#L2440-L2516) constructs an array for every target once any POSITION target exists. For a missing POSITION it places the base position accessor in the array, then sets `morphTargetsRelative = true`. If used as a delta, a normal-only target with weight 1 would move a base point (1, 0, 0) to (2, 0, 0). Source semantics require it to stay at (1, 0, 0).
- `site/src/formats/parts.ts` currently refuses meshes with morph influences. Removing that guard alone leaves unskinned geometry undeformed. `bones.ts` calls `getVertexPosition` for skinned meshes; that path would also need to avoid the omitted-attribute fallback.
- `instanceId` in `shapes.ts` keys shape grouping by geometry identity and world-transform scale/hand. Two nodes sharing base geometry with different weights need distinct deformed shape identities. Do not mutate a shared loader geometry in place.
- `checkGltf` in `unfold.ts` bounds node expansion and unbacked accessors. Morph work scales with expanded vertex count × active targets, rather than just vertices, so a separate pre-load aggregate and per-output budget is needed.

## Implementation boundaries and acceptance cases

Use the source primitive's declared target attributes, not the loader's substituted arrays. Resolve each mesh's initial weights, node override and missing-weight default (zero); require the same number and order of morph targets across every primitive of the mesh (reject a missing target array when another primitive has targets) and finite values without clamping valid signed or out-of-range weights. Use loader-decoded accessors (including sparse/interleaved values) only when they correspond to a declared POSITION. Validate counts, components, index ranges and finite results. Accumulate positions in double precision, apply skinning once to the morphed position, then apply the node's world matrix and convert meters to millimeters. Preserve the original topology. Rebase only for rendering as in the existing precision path; do not claim source precision lost at import.

| Case | Independent expected result |
|---|---|
| SimpleMorph, embedded glTF and GLB | Exact stored coordinates above; same geometry at equal rest weights; zero weights recover base. |
| Node override [1, 0] versus mesh [0.5, 0.5] | Third vertex moves from (0.5, 1.5, 0) to (-0.5, 1.5, 0); a second node keeps its own weight and placement. |
| Mixed POSITION and NORMAL-only targets | Changing only a normal weight leaves all geometric positions unchanged. Appearance is separate and non-compared target attributes are disclosed. |
| Sparse POSITION target, interleaved base | Absent sparse entries are zero deltas; independently decoded explicit entries are added exactly. |
| Signed weights, mirrored/nonuniform parent, far origin | Weighted local delta is transformed as a vector (no extra translation); reflected winding follows existing path; small finite displacement is not lost in Float32 world coordinates. |
| Morph and skin together | Weighted positional deltas precede joint matrices in bind space. A noncommuting transform fixture catches reversal and double application. |
| Multiple primitives and scenes | All primitives of a morph-bearing mesh use the same node weights by source index. A target may omit POSITION; that target adds no positional delta. A primitive missing its required target array is invalid. A non-default scene remains partial, with omission disclosed even where no differences are listed. |
| Animation-only edit | No claim of animation equality; disclose static-rest scope regardless of whether stored weights differ. |
| Invalid target count, accessor bounds, non-finite weights/deltas, excessive expanded work | Fixed actionable refusal or explicit incomplete result. No undeformed fallback, invented geometry or unbounded allocation. |

Check both imported vertices and the report/highlight against independent source measurements; repeat on desktop and low-memory browser with existing cancellation limits. Use unit conversion and Tolerance evidence from the existing release gate rather than calling the deformation a native CAD measurement. Until those cases pass, keep the refusal and format documentation unchanged. Fixture incorporation is a separate maintainer change because the repository protects `fixtures/`.

Verification for this note: source file and license checked at their pinned revision, known coordinates decoded from the embedded binary using Python's little-endian float reader, and the current importer and Three r187 source inspected. No production patch, geometry/render regression or full browser comparison has been run.
