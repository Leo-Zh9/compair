# Datum STEP Review v0.3.0

Review STEP revisions before merge.

Built for hardware teams that keep STEP exports in GitHub. Datum reports changes to part geometry, placement and quantities in the job summary and same-repository pull requests. Start with reports, then choose which changes should fail the check.

[Try a sample assembly](https://datum-diff.vercel.app/compare/?sample=gantry-review)

## Intended use

Teams already versioning STEP exports in GitHub can add one workflow without changing CAD tools. Native CAD feature history, hosted private-file sharing and enterprise deployment are outside this release claim.

Local validation passed for failure rules, report-only mode, no changes, renamed files, additions, deletions and invalid input. A clean GitHub runner installed and executed the Action successfully in https://github.com/Leo-Zh9/datum/actions/runs/49903069640.

## Release status

Published at https://github.com/Leo-Zh9/datum/releases/tag/v0.3.0

The tag points to tested commit 41e32419f106e1cb7918f76b06a5b3ad4010d916. The Marketplace publishing setting remains to be enabled in the release editor. Use Code review as the primary category and Continuous integration as the optional second category. The action description now meets GitHub's character limit.
