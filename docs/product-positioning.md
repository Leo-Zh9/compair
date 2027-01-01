# Product story

## Position

Review CAD changes before merge.

Compair helps hardware teams understand a revision without inspecting an assembly part by part. It identifies changes to geometry, placement and quantities, then reports them where a team reviews work.

Start with small hardware teams that already put STEP exports in GitHub and review design changes in pull requests. The user is a mechanical engineer or hardware lead checking whether an assembly change is ready to build or order. The browser and Action also accept neutral CAD, common meshes, robot descriptions, drawings, GDSII layouts, and boards and schematics from KiCad and Eagle. The `compair` command and the Action provide exact STEP checks. Native CAD requires exports. See the [format guide](formats.md) for supported subsets. Direct vendor and PDM/PLM integrations require further work.

Public examples show STEP, OpenSCAD and CadQuery files moving through GitHub PRs. Job postings describe design release, ECO/BOM work and engineering-change coordination. See [public workflow evidence](workflow-evidence.md). These are workflow signals, not evidence that teams commonly run automated CAD diffs in PRs or that the market is validated.

## Reasons to choose it

| Team question | Answer | Evidence to show |
|---|---|---|
| What actually changed? | An assembly-aware comparison of geometry, placements and quantities. | A real frame revision with added crossbars, moved fittings and revised fasteners. |
| Is this a real edit or export noise? | Matching and registration account for some renumbering, part frame changes and whole-model moves. | A real re-export case with its evidence and remaining uncertainty. |
| Which repeated parts and assemblies are affected? | Definition and placement relationships, affected assemblies and quantities. | One plate edit affecting two placements, followed by the quantity report. |
| How does this enter our review? | CLI reports and a GitHub Action with job summaries, a same-repository PR comment and an optional failure policy. | The workflow file, actual Action output and a configured check. |

Visual comparison already exists in other CAD products. Onshape documents comparisons between versions, workspaces and history points, including colour-coded geometry differences. The proposed differentiation is the combination of neutral STEP input, assembly semantics and Git-based review. Exclusivity and competitive superiority have not been established.

Onshape is the natural choice when its own CAD and PDM workflow is the source of record. Duro is a close adjacent alternative: its public PLM page describes revision comparison, ECO approvals and Git-style workflows. OpenBOM covers CAD integrations, BOMs, revision control and change management. Compair should win the narrower case where STEP exports already live in GitHub and engineers want geometry-aware reports on the pull request. Public product pages do not establish whether Duro or OpenBOM provide the same GitHub-native STEP check; test them side by side with design partners before making that claim.

Sources reviewed: [Onshape compare](https://cad.onshape.com/help/Content/Document/compare.htm), [Onshape supported formats](https://cad.onshape.com/help/Content/translation.htm), [Onshape PDM](https://www.onshape.com/en/features/data-management), [Duro PLM](https://durolabs.co/product-lifecycle-management/), [OpenBOM product tour](https://www.openbom.com/product-tour).

## Format coverage

The browser and Action support neutral CAD, manufacturing meshes, static scene formats, Rhino 3DM (Beta), IFC (Beta), URDF, expanded Xacro, Gazebo SDF, basic DXF, SVG, LightBurn and DWG (Beta), KiCad and Eagle boards and schematics, Gerber, Excellon drill files and GDSII layouts. Exact STEP comparison remains available in the CLI and Action. The [format guide](formats.md) defines the boundaries.

| Workflow | Current support | Next evidence to collect |
| --- | --- | --- |
| Hardware revisions | Shape, placement and quantity review when export structure allows it | Time spent finding the changed part and verifying repeated placements |
| Printed parts | STL/OBJ/3MF comparison, mixed-format surfaces and exact CLI reprint checks | Whether release meshes match the intended CAD revision |
| Robot descriptions | Declared mass, inertia, joint limits, geometry references and primitives | Which property edits cause review or simulation regressions |
| Drawings | Basic DXF entity properties | Demand for specific drawing entities and stable entity identity |
| Circuit boards | Footprints, tracks, vias, zones and outline of KiCad and Eagle boards | Which changes reviewers check first, and whether copper fills matter |
| Schematics | Symbols, fields, labels and connections on each sheet of a KiCad schematic, or on all sheets of an Eagle one | Whether reviewers need the connections between sheets |
| Chip layouts | Shapes, texts and placed cells of GDSII files, for each cell and layer | Which changes reviewers check first, and the demand for OASIS |
| Native CAD and PDM | Export-based workflow | Repeated export friction before building a vendor connector |

Choose extensions around recurring review tasks. Preserve one comparison report and one review workflow as input coverage grows.

## Adoption

1. Try a precomputed public sample, then compare two supported revisions in the browser. No account is needed. Precomputed samples use the full geometry pipeline; local browser comparisons use an approximate mesh diff and can miss small edits or mirror changes.
2. For a team already using GitHub, add one workflow file with full history and Git LFS enabled. The Action reads LFS objects from both revisions, runs on the GitHub Actions runner, posts a report on same-repository pull requests and attaches a structured JSON report to the run. CAD files are not uploaded to a server of the project. Start in report-only mode; an administrator can add a merge rule later.
3. For other automation, use the Node command for Markdown reports, the Action JSON artifact, or the Go CLI for exact STEP checks and JSON/CSV reports. Exact CLI installation requires Go and Python geometry dependencies.

The GitHub Action installs the exact STEP dependencies and builds the CLI on a runner. Non-STEP files also use the Node comparison engine. Measure repeated clean runs before advertising setup or execution times. A cold run still has dependency setup time; cache or prebuilt binaries can reduce it after usage data shows this matters.

There is no server to run. A hosted team service, native CAD plugins and enterprise controls are outside the current release claim.

The public sample view link preserves selection, visibility and view settings. It does not share private local files, annotations, approvals or review history. Browser Markdown and JSON downloads support local reviews; the Action JSON artifact supports PR-based teams.

## Release state

The site is deployed at https://compair-cad.vercel.app/. The earlier v0.4.0 release covers STEP review, Git LFS and JSON artifacts. Main contains the multi-format implementation and the README pins a tested commit. A multi-format release and its Marketplace listing require separate publication. The v0.4.0 clean-run evidence remains at https://github.com/Leo-Zh9/compair/actions/runs/49982393396.
