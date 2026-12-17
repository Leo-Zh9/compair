# Public hardware files in GitHub pull requests

These examples show that some hardware teams publish design files through GitHub pull requests. They are evidence of a workflow, not Datum customers or endorsements.

- [SparkFun RTK Postcard PR #4](https://github.com/sparkfun/SparkFun_RTK_Postcard/pull/4), merged February 17, 2026: added STEP enclosure variants with two thicknesses for different board connections.
- [SparkFun Home Air Quality Monitor PR #11](https://github.com/sparkfun/Home_Air_Quality_Monitor/pull/11), merged December 15, 2023: combined Fusion 360 enclosure files with KiCad schematic and board updates.
- [Framework Laptop 12 PR #7](https://github.com/FrameworkComputer/Framework-Laptop-12/pull/7), merged December 30, 2025: added a mainboard `.stp` model to the public product repository.

## What this establishes

Hardware design files can be submitted and merged through GitHub PRs. These public examples do not show how common the practice is in private companies, whether reviewers inspected the geometry in each PR, or whether any team automates STEP comparison. We have not found public evidence that Datum's exact workflow is already common.

The first audience to test is small hardware companies and open hardware teams already using GitHub for design handoffs, especially teams that commit STEP exports and need to check assembly changes before a build or order. Teams using a CAD/PDM system as their only review path are not the initial target.

Before treating this segment as validated, ask working teams where their CAD source of truth lives, whether STEP files enter GitHub PRs today, who reviews those changes, and what information would change a build or merge decision.
