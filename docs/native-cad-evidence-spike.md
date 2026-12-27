# Native CAD evidence (experimental)

This branch is parser plumbing for #322 and draft #360, not a precision claim or a release candidate. The normal importer, visual geometry, comparison verdict, and user-facing report remain unchanged. No production reader requests source bounds. The tests inject example annotations into the stock importer; testing the actual compiled experimental WASM through this path is a separate, required gate.

## Evidence contract

- The annotation describes the **imported kernel solid** in its placed coordinate frame, not the original file's independently verified exact B-rep and not a certificate of geometry equality. STEP/IGES use the importer’s millimetres; unitless BREP receives the selected display-unit scale.
- A measured annotation needs finite, ordered extrema, nonnegative finite maximum entity tolerance, and a positive bounded topology occurrence count. Kernel refusal statuses are preserved. Missing/malformed evidence never becomes a zero discrepancy.
- Only the original mesh object with the original position/index arrays and a unique occurrence can keep the evidence. Joined or reconstructed faces, incomplete source hierarchy, import warnings, memory pressure and undrawn faces cannot provide a usable measurement. Contradictory referenced mesh vertices also invalidate evidence; source entity tolerance is not a certified measurement uncertainty or a reason to excuse contradictory geometry.
- The evidence is removed on entry into mesh matching. Future consumers must explicitly bind the original occurrence to a validated match and pose. Exact signed axis permutations and translation can transform an AABB; general rotations and reflections cannot use that shortcut. The diagnostic extent discrepancy is not a change verdict or a proof of equality.

## Release gates before enabling any native evidence

1. Complete #360's independent native oracle against placed and repeated occurrences, default geometry parity, upstream tests, trim controls (#350/#358), browser resource refusal/recovery, and local-deviation witnesses (#361).
2. Run the actual patched WASM through this parser and worker, exercising native annotations, units, distinct occurrences, unavailable states, cancellation, and resource caps. Validate imported solids against expected source geometry, not only against themselves.
3. Separate approved bounds evidence from localized surface-change evidence. Equal bounds are never sufficient to establish unchanged geometry. Independently validate surface witnesses in both directions and report uncertainty/unsupported cases.
4. Specify accuracy criteria per format and run frozen controls, hard cases, independently licensed real models, and cross-platform browser regression gates before any production verdict changes. Record failures explicitly; never tune on a holdout and then report it as independent.
5. Resolve build reproducibility and distribution/licensing requirements, and obtain review before enabling the feature. The native CAD experiment does not certify other 3D formats.

## Actual-kernel parser gate

After compiling the experimental module in the separate #360 build, run (from `site/`):

```sh
node scripts/check-native-parser.mjs /path/to/occt-import-js.js
node scripts/check-native-parser.mjs node_modules/occt-import-js/dist/occt-import-js.js --stock
```

The standalone gate exercises 42 analytic box controls (three representations, near/far coordinates, prescribed edits/translations, mm/in unit choices) and three comparison-report/outlined-scene parity controls. It does not substitute for the larger assembly, trimmed-surface, resource, or browser checks. The stock negative-control mode requires explicit absence of measurements; normal mode requires actual measurement and must fail against the stock module.
