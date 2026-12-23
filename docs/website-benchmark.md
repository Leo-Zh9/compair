# Website benchmark

The homepages of [Linear](https://linear.app), [Resend](https://resend.com), [Cursor](https://cursor.com), and [Lovable](https://lovable.dev) were reviewed as product-design references during the original design study. These observations describe that review.

## Patterns worth using

- **Say what the product does first.** Linear, Resend, and Cursor put a short product promise in the first screen.
- **Show the next action beside it.** Resend pairs its message with Get started and a setup prompt. Lovable puts its product input directly in the hero. Datum should make the sample the obvious next step and keep setup close by.
- **Earn trust with product evidence.** Use real interface states, honest examples, source attribution, and concrete outcomes. Keep public project revisions clearly separate from customer stories.
- **Keep navigation and choices small.** The strongest examples make the primary action easy to spot and leave deeper material below the fold.
- **Let motion explain the product.** Use it to follow a selected part or reveal a real state change. Keep it brief and respect reduced-motion settings.
- **Make setup part of the product.** Put the working install example, required permissions, and expected result next to the integration CTA.
- **Make each state legible.** Show progress, success, empty, and error states in plain language. Keep controls keyboard-accessible and focus visible.
- **Design for small screens.** Let examples stack cleanly, keep actions reachable, and prevent code or tables from forcing page-wide scrolling.
- **Respect access needs.** Use strong contrast, semantic headings, captions, and reduced-motion support.
- **Keep the first screen fast.** Load the promise and first action before large media; defer nonessential animation and imagery.

For Datum, make the first screen do one job: show the real product reviewing a clear hardware revision. Use the existing Changes, Parts, BOM and Report tabs for review. Keep GitHub setup and file selection in dialogs. Keep the layout black and white, omit feature-card grids, and keep the workflow code concise. The homepage shows two rendered revisions. The comparison route keeps the full reviewer within a fixed viewport.

Keep the supported-file boundaries visible. The browser and Action accept CAD exports, meshes, robot descriptions and basic drawings. Exact CLI and workbench checks use STEP. Native CAD requires exports. The [format guide](formats.md) lists supported subsets. Public project examples provide workflow evidence. They do not establish customer adoption.

Impeccable's `distill` and `critique` guidance shaped the current layout: remove repeated sections, keep one focal proof, use direct labels and limit page choices. No generic component grid or nested card system is needed here.

## Next improvements

1. Watch whether visitors compare their files or copy the GitHub workflow; keep the first screen focused on the stronger path.
2. Ask hardware and robotics teams already reviewing engineering files in GitHub to try the workflow. Use their setup questions and review tasks to choose the next change.
3. Use observed setup and review friction to prioritize changes. The site counts page views without cookies or file details.

## STEP scope

STEP is the name used for ISO 10303 product-data exchange. ISO 10303-21 specifies a clear-text exchange format for transferring product data between computer systems ([ISO catalogue entry](https://www.iso.org/standard/63141.html)). That makes STEP a practical neutral input when teams exchange CAD across tools. It does not make STEP the universal authoring format or review process: native CAD and PDM systems retain design history and workflow context that a STEP export may not contain. Onshape's [supported-file matrix](https://cad.onshape.com/help/Content/translation.htm) lists STEP, IGES, Parasolid, JT, STL, 3MF, and selected native CAD formats, illustrating the breadth of formats a multi-CAD workflow can encounter.

Datum should describe STEP as a widely supported exchange format and focus its initial team offer on hardware groups already versioning STEP exports in GitHub.
