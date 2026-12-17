# Public evidence for CAD review workflows

Checked December 17, 2026. These sources show that CAD and engineering changes can move through GitHub pull requests, and that larger hardware teams formalize design release and engineering-change work. They do **not** establish that automated CAD diffing in pull requests is common or that Datum has already measured time savings.

## Public pull requests

| Public example | What changed in the PR | What it supports |
|---|---|---|
| [SparkFun RTK Postcard #4](https://github.com/sparkfun/SparkFun_RTK_Postcard/pull/4), merged Feb 17, 2026 | Added two STEP enclosure variants for different board-connection setups. | STEP files can be reviewed and merged as part of a product handoff. |
| [SparkFun KiCad Libraries #189](https://github.com/sparkfun/SparkFun-KiCad-Libraries/pull/189), merged Apr 11, 2025 | Added STEP connector models and updated matching KiCad footprints. | Mechanical 3D models and electrical library files can change together in a PR. |
| [Framework Laptop 12 #7](https://github.com/FrameworkComputer/Framework-Laptop-12/pull/7), merged Dec 30, 2025 | Added a mainboard `.stp` model to the public product repository. | A hardware company publishes a neutral CAD model through GitHub. |
| [Gredice Arbi #223](https://github.com/gredice/arbi/pull/223), merged Oct 14, 2026 | Changed OpenSCAD assembly sources, BOM records, assembly docs and fit evidence for a camera pod. | A small hardware project reviews parametric CAD and manufacturing context together. |
| [OpenSensor #257](https://github.com/walkthru-earth/opensensor-space-firmware/pull/257), merged Dec 17, 2026 | Added CadQuery Python model sources, parameters, part definitions and a design specification for an enclosure. | Some teams keep code-generated CAD and design changes in the same repository. |

These are public, mostly open-hardware examples. They are selected examples, not a measure of prevalence, and they do not tell us how private companies review CAD internally. The pull requests show files and handoffs, not use of Datum-like geometry checks.

## Roles and operational signals

| Official posting | Reported work | Relevance and limit |
|---|---|---|
| [Samsara · Senior Manager, Engineering Program Management](https://www.samsara.com/company/careers/roles/8375354?gh_jid=8375354) | Mentions PLM for BOM and ECO management; asks the program team to report usage, hours saved, cycle time and quality outcomes. | Engineering changes are managed work, and time saved is measurable. The role does not say the team uses GitHub for CAD review. |
| [Samsara · Senior Supply Chain Program Manager](https://www.samsara.com/company/careers/roles/8393540?gh_jid=8393540) | Calls for managing engineering changes, inventory disposition and production cutovers. | Design changes can cause downstream coordination work. Datum does not manage inventory or cutovers. |
| [Astranis · Harness Design Engineer](https://job-boards.greenhouse.io/astranis/jobs/4006970006) | Calls for 3D CAD, drawings, configuration management and a design-release process. | Release quality matters in a hardware team. It does not identify a GitHub workflow. |
| [Anduril · PLM Administrator](https://boards.greenhouse.io/andurilindustries/jobs/5278611007?gh_jid=5278611007) | Describes design changes propagating to BOM, planning, work instructions, quality and supplier systems. | Large teams invest in change propagation. Their PLM stack is not Datum's initial market. |
| [Anduril · Senior PLM Software Engineer](https://boards.greenhouse.io/andurilindustries/jobs/5267493007?gh_jid=5267493007) | Describes automating EBOM-to-MBOM and model-definition handoffs into manufacturing and quality systems. | Manual handoffs are a recognized systems problem. This is evidence for enterprise PLM work, not GitHub PR geometry comparison. |

Job listings change or expire. The quotes describe the role at the time checked; they are not customer interviews or proof that Datum fits those companies' existing systems.

## The job Datum could help with

The testable task is the review just before a design handoff: open two assembly revisions, find which shapes or placements changed, check part-count effects, then explain the result to the person deciding whether to merge or build. Datum can prepare that comparison and put a concise summary in a GitHub PR. The likely time reduction is less manual model-to-model inspection and less repeated change-list writing.

That saving remains a hypothesis. Measure it with engineers doing the same representative review both ways. Record review time, missed changes, false alarms, setup time and whether the report changed a merge or build decision. Do not market a time-saved figure until those trials show it.

## Market boundary

The first group to interview is small hardware companies and open-hardware teams that already put STEP exports in GitHub and review design PRs there. Teams whose source of truth is an established CAD/PDM or PLM approval flow are a different integration problem. Public evidence has not yet established that the GitHub-plus-STEP group is large enough to be a standalone market.

Datum currently compares STEP/STP assemblies in the browser, CLI and GitHub Action. CLI and Action also check STL prints against STEP designs. The product direction can cover more CAD workflows, but the next format should be selected from repeated team requests and validated source files, not announced as supported early. Neutral formats and code-based CAD such as CadQuery or OpenSCAD represent different adapter paths; native CAD history and PDM connectors are a later scope.

Reddit search endpoints returned 403/429 responses during this review, so this document makes no Reddit-derived claims. Search access should be retried before drawing a conclusion from community discussions.
