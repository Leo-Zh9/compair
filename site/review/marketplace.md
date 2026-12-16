# Datum STEP Review v0.3.0

Review STEP revisions before merge.

Built for hardware teams that keep STEP exports in GitHub. Datum reports changes to part geometry, placement and quantities in the job summary and same-repository pull requests. Start with reports, then choose which changes should fail the check.

[Try a sample assembly](https://datum-diff.vercel.app/compare/?sample=gantry-review)

## Intended use

Teams already versioning STEP exports in GitHub can add one workflow without changing CAD tools. Native CAD feature history, hosted private-file sharing and enterprise deployment are outside this release claim.

Local validation passed for failure rules, report-only mode, no changes, renamed files, additions, deletions and invalid input. A successful production runner installation remains to be verified after repository access is restored.

## Draft status

Saved at https://github.com/Leo-Zh9/datum/releases/edit/untagged-8ea0be77642feec69048

The proposed tag is `v0.3.0`, targeting `main`. Saving the draft created no tag. The Marketplace checkbox is clear. GitHub rejected the listing metadata because the description in the remote `action.yml` exceeds its character limit. Push the shortened local description before selecting Code review and Continuous integration and publishing.
