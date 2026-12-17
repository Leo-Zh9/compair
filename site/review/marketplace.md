# Datum STEP Review v0.4.0

Review STEP revisions before merge.

Built for hardware teams that keep STEP exports in GitHub. Datum reports geometry, placement and quantity changes in the job summary and same-repository pull requests. It reads Git LFS revisions and attaches a structured JSON report to the run. Start in report-only mode, then choose which changes should fail the check.

[Try a sample assembly](https://datum-diff.vercel.app/compare/?sample=gantry-review)

## Intended use

Teams already versioning STEP exports in GitHub can add one workflow without changing CAD tools. Native CAD feature history, hosted private-file sharing and enterprise deployment are outside this release claim.

Local validation covers Git LFS pointer hydration, JSON report metadata, failure rules, report-only mode, no changes, renamed files, additions, deletions and invalid input. A fresh GitHub runner run is required for this release.

## Release status

Release notes: Git LFS support, a downloadable JSON report and cached setup dependencies.

The Marketplace publishing setting remains to be enabled in the release editor. Use Code review as the primary category and Continuous integration as the optional second category. The action description meets GitHub's character limit.
