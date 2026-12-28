# Added file summaries (#175)

Added files have no revision to compare against. The current comparison plan skips them, and the final report emits one Added row. Calling the diff engine with the same file twice would be unnecessary work and could suggest the file had been verified unchanged.

`added_copies.py` is a bounded trial of a narrower part of the requested summary: Git blob identity. It finds an added regular blob whose bytes match a regular file present with that same blob ID in both revisions. It checks actual commit objects, ignores Git replacement objects and does not fetch missing objects or prompt for credentials. It chooses the first matching original in bytewise path order. A path that already existed in the base, even as a link, cannot count as an addition. Deleted originals, same-commit new/new duplicates, links, and ordinary Git LFS pointers are excluded. The pointer check uses the Git LFS small-pointer size convention (less than 1024 bytes): malformed or oversized pointer-like blobs can still count as identical Git blobs. This is byte identity within Git, not a verified equivalence of external files or geometry.

A shared deadline and a bounded tree listing prevent optional inspection from dominating the review. If Git cannot resolve the objects or the listing exceeds its limit, the result is omitted. The trial is not called by the Action, adds no report fields, and performs no geometry inspection or browser-link generation.

## Before enabling added-file metadata

- Do optional inspection after comparisons and print work finish. A geometry summary can reuse the existing supported-format extraction, not fake an old revision. No inferred geometry changes, policy effect, or failed check when optional metadata is unavailable.
- Report axis-aligned world bounds based on referenced, visible geometry and transforms. Label the unit as declared, assumed or unknown; do not guess from raw values. Distinguish STEP occurrences from unique definitions, and mesh objects or connected components from assembly parts.
- Add optional, typed metadata to an Added record without changing its existing state. Keep the deletion row unchanged. Render one line with dimensions, a truthful count, units, and a separately supported single-file viewer link if available. Escape arbitrary Git paths and only claim an exact blob copy, not geometric equivalence.
- Do not expose private geometry, token material, or paths to a new public preview service. A private GitHub blob link is not a 3D viewer. A single-model preview needs its own supported route and access policy.
- Bound work and fall back to plain Added on damaged, unsupported, missing, large, or timed-out inputs and failed optional engine setup. Test rotated assemblies and multiple occurrences, unitless and explicitly scaled meshes, unused vertices, incomplete coverage, malicious and non-UTF-8 path names, Git links, LFS, and comparisons-plus-additions scheduling. Verify that the final policy result is identical with the feature disabled.

Run the Git fixture test from `.github/actions/revision-report`:

```sh
python3 -m unittest test_added_copies
```

The fixture tests byte identity only. Single-file geometry and links remain to be implemented before the issue can close.
