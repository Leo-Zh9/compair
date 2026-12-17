# Datum product story

## Position

Review CAD changes before merge.

Datum helps hardware teams understand a revision without inspecting an assembly part by part. It identifies changes to geometry, placement and quantities, then reports them where a team reviews work.

Start with small hardware teams that already put STEP exports in GitHub and review design changes in pull requests. The user is a mechanical engineer or hardware lead checking whether an assembly change is ready to build or order. STEP/STP assembly comparison is supported in the browser, CLI and Action. STL-to-STEP checks are available in the CLI and Action. Native CAD and PDM/PLM workflows are not supported yet. The product direction is CAD change review across formats; each new adapter needs to follow recurring team demand.

Public examples show STEP, OpenSCAD and CadQuery files moving through GitHub PRs. Job postings describe design release, ECO/BOM work and engineering-change coordination. See [public workflow evidence](workflow-evidence.md). These are workflow signals, not evidence that teams commonly run automated CAD diffs in PRs or that the market is validated.

## Reasons to choose it

| Team question | Datum's answer | Evidence to show |
|---|---|---|
| What actually changed? | An assembly-aware comparison of geometry, placements and quantities. | A real frame revision with added crossbars, moved fittings and revised fasteners. |
| Is this a real edit or export noise? | Matching and registration account for some renumbering, part frame changes and whole-model moves. | A real re-export case with its evidence and remaining uncertainty. |
| Which repeated parts and assemblies are affected? | Definition and placement relationships, affected assemblies and quantities. | One plate edit affecting two placements, followed by the quantity report. |
| How does this enter our review? | CLI reports and a GitHub Action with job summaries, a same-repository PR comment and an optional failure policy. | The workflow file, actual Action output and a configured check. |

Visual comparison already exists in other CAD products. Onshape documents comparisons between versions, workspaces and history points, including colour-coded geometry differences. The proposed differentiation is the combination of neutral STEP input, assembly semantics and Git-based review. Exclusivity and competitive superiority have not been established.

Onshape is the natural choice when its own CAD and PDM workflow is the source of record. Duro is a close adjacent alternative: its public PLM page describes revision comparison, ECO approvals and Git-style workflows. OpenBOM covers CAD integrations, BOMs, revision control and change management. Datum should win the narrower case where STEP exports already live in GitHub and engineers want geometry-aware reports on the pull request. Public product pages do not establish whether Duro or OpenBOM provide the same GitHub-native STEP check; compare them directly with design partners before making that claim.

Sources reviewed: [Onshape compare](https://cad.onshape.com/help/Content/Document/compare.htm), [Onshape supported formats](https://cad.onshape.com/help/Content/translation.htm), [Onshape PDM](https://www.onshape.com/en/features/data-management), [Duro PLM](https://durolabs.co/product-lifecycle-management/), [OpenBOM product tour](https://www.openbom.com/product-tour).

## Beyond STEP

The larger market is the change-review workflow around engineering data, not a checklist of file extensions. Onshape already compares revisions inside its own CAD history. Duro and OpenBOM cover broader product-data, BOM, and lifecycle workflows. A generic format-count claim would not distinguish Datum from those products.

Onshape's supported-file matrix lists STEP alongside IGES, Parasolid, JT, STL, 3MF, and selected native CAD formats. The non-STEP opportunity falls into three different jobs:

| Path | What it could solve | Product cost to validate |
|---|---|---|
| Other neutral CAD formats, such as IGES, JT or Parasolid | More teams can supply export files without changing CAD tools. | Assembly structure, units, colours, topology and identifiers vary by format and exporter. |
| Manufacturing meshes, including 3MF | Compare the released design with a print or manufactured revision. Datum already offers STL-to-STEP checks in the CLI and Action. | Mesh comparison has different semantics from the STEP assembly diff; avoid implying identical reports. |
| Native CAD or PDM connectors | Reduce export steps and preserve revision identity and workflow context. | Vendor APIs, permissions, versioning, licensing and support vary. |

Validate the native CAD system, PDM source of truth, export friction, review destination and recurring file types with hardware teams before choosing an adapter. An official export or platform connector may be a better first step than a native-file reader. Keep the review output consistent—geometry, placement, quantity and affected assemblies—where the source format makes those signals available.

Prioritize one non-STEP workflow only after repeated team requests identify it. The product opportunity is a reliable change review that travels through the team's existing release process, with STEP as the first path into that market.

## Adoption

1. Try a precomputed public sample, then compare two STEP exports in the browser. No account is needed. Precomputed samples use the full geometry pipeline; local browser comparisons use an approximate mesh diff and can miss small edits or mirror changes.
2. For a team already using GitHub, add one workflow file with full history and Git LFS enabled. Datum reads LFS objects from both revisions, runs on the GitHub Actions runner, posts a report on same-repository pull requests and attaches a structured JSON report to the run. CAD files are not uploaded to Datum. Start in report-only mode; an administrator can add a merge rule later.
3. For other automation, use the CLI and JSON/CSV reports. Local CLI installation still requires Go, Python geometry dependencies and setup; the GitHub Action is the lowest-friction team path.

The GitHub Action installs its dependencies and builds the CLI on a runner. Measure repeated clean runs before advertising setup or execution times. A cold run still has dependency setup time; cache or prebuilt binaries can reduce it after usage data shows this matters.

The full workbench is a separate self-hosted stack with PostgreSQL, Kafka, storage and workers. Its deployment and operational requirements make it a later path. A production hosted team service, native CAD plugins and enterprise controls are outside the current release claim.

The public sample view link preserves selection, visibility and view settings. It does not share private local files, annotations, approvals or the complete workbench review history. Browser Markdown and JSON downloads support local reviews; the Action JSON artifact supports PR-based teams.

## Social film

Keep the film for X/Twitter. The landing page should show the interactive product directly. Use one engineering decision as the thread: can this revision be merged?

- 0–4 seconds establishes a hardware revision awaiting review and the new frame crossbars.
- 4–11 seconds compares old and new assembly views at the same scale and selects an added extrusion.
- 11–18 seconds shows a placement change, removed fasteners and resulting quantity changes. Each shot answers a review question.
- 18–26 seconds shows how a team adopts the check: CAD path, workflow, job summary and same-repository PR comment. Record a real successful Action run before this sequence is published.
- 26–32 seconds ends with a concrete next action to compare files or add the check.

Bulk visibility supports the review. It does not need its own chapter. Use only public sample geometry with its source and licence visible. Interference, STL reprint analysis and performance benchmarks belong in deeper demonstrations unless customer evidence makes one the primary buying reason.

## Camera and sound

Keep the old and new geometry at the same scale, angle and lighting. Frame the new feature so it is visible before any rotation. Use camera movement inside the 3D scene. Move in response to selection, retain assembly context, and allow a deliberate reading hold. Avoid zooming into a screen crop that hides the relationship between the selected row and part. Keep controls and captions away from the viewport edge.

Use an original, sparse electronic track around 116 BPM, with a deep bass line, dry percussion and restrained texture. Put transitions on musical phrases and interaction sounds on actual actions. Music supports the review sequence. It should leave room for optional narration and readable captions.

## Release state

The current 38-second film is retained under `site/social/` for the owner's X/Twitter post and is excluded from the website build. A replacement should use the DoomCube revision and the shot plan above.

The site is deployed at https://datum-diff.vercel.app/. Datum STEP Review v0.4.0 is published from commit bf5b9a0359d052165ad8b746124775d476532e16. Its installation and JSON report passed on a clean GitHub runner: https://github.com/Leo-Zh9/datum/actions/runs/49982393396. The Marketplace publishing checkbox still needs to be enabled from the GitHub release editor.
