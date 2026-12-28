# Next Marketplace release

Review engineering revisions before merge.

The Action compares CAD exports, meshes, robot descriptions and basic DXF drawings. It reports shape, placement and quantity changes when the format preserves them, plus declared robot and drawing property changes.

## Available on main

- Exact STEP comparison and approximate comparison for other supported formats.
- Git LFS revisions, renamed files, additions and deletions.
- [One updated comment](https://github.com/Leo-Zh9/compair/pull/440#issuecomment-8148359895) with brief, standard or full detail. Read-only mode skips comments.
- A job summary and downloadable JSON report retained for 14 days.
- Report-only defaults with optional failure categories.

The [format guide](../../docs/formats.md) describes supported subsets and limits. The [README workflow](../../README.md#on-pull-requests) pins the tested multi-format implementation.

## Published versions

[v0.4.0](https://github.com/Leo-Zh9/compair/releases/tag/v0.4.0) is the earlier STEP-focused release. It added Git LFS support and JSON report artifacts. Its release notes describe that version.

A release containing the multi-format implementation has not been published. Verify the Marketplace listing and release category in the next release editor before publishing. GitHub release publication alone does not confirm a Marketplace listing.
