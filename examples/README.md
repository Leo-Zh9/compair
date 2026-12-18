# CAD review samples

The [review workflow](../.github/workflows/cad-report.yml) runs on pull requests that change supported files. It updates one comment on the pull request and keeps a JSON report for 14 days.

- `bench-arm/arm.urdf` describes a robot arm with a 200 mm forearm. Compare it with [the longer version](../site/public/examples/arm-v2.urdf) to review mass, collision geometry and joint limits.
- `bench-arm/mount.stl` is a 100 × 60 × 8 mm plate with one 8 mm through hole. Use millimetres when comparing revisions.
- `gantry.step` is a two-axis gantry from the [fixture generator](../fixtures/generator). The manual workflow uses two revisions of this assembly to test exact STEP comparison.
