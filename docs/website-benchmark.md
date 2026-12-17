# Website benchmark

I inspected the current public homepages of [Linear](https://linear.app), [Resend](https://resend.com), [Cursor](https://cursor.com), and [Lovable](https://lovable.dev) as product-design references. These are pattern observations, not a popularity ranking.

## Patterns worth using

- **Say what the product does first.** Linear, Resend, and Cursor put a short product promise in the first screen.
- **Show the next action beside it.** Resend pairs its message with Get started and a setup prompt. Lovable puts its product input directly in the hero. Datum already offers a local comparison and an interactive sample; the public revision cards make another useful step visible.
- **Earn trust with product evidence.** Use real interface states, honest examples, source attribution, and concrete outcomes. Keep public project revisions clearly separate from customer stories.
- **Keep navigation and choices small.** The strongest examples make the primary action easy to spot and leave deeper material below the fold.
- **Let motion explain the product.** Use it to follow a selected part or reveal a real state change. Keep it brief and respect reduced-motion settings.
- **Make setup part of the product.** Put the working install example, required permissions, and expected result next to the integration CTA.
- **Make each state legible.** Show progress, success, empty, and error states in plain language. Keep controls keyboard-accessible and focus visible.
- **Design for small screens.** Let examples stack cleanly, keep actions reachable, and prevent code or tables from forcing page-wide scrolling.
- **Respect access needs.** Use strong contrast, semantic headings, captions, and reduced-motion support.
- **Keep the first screen fast.** Load the promise and first action before large media; defer nonessential animation and imagery.

For Datum, keep the monochrome system and the assembly demo. Place public revision evidence before the GitHub setup, preserve a direct path to try the sample, and keep limitations and file handling plain. Avoid invented customer logos, unsupported accuracy claims, and decorative motion that does not explain a change.

Use a broad hardware-change promise with a narrow support statement. The page names STEP/STP as supported, STL-to-STEP checks as available, and other exchange formats, native CAD and PDM as under discovery. That lets the product speak to the review problem without implying those inputs already work.

## Next improvements

1. Make the interactive sample as easy to start as the cinematic demo.
2. Shape the short walkthrough around one merge decision, with a real report visible in the sequence.
3. Ask hardware teams already using STEP and GitHub to try the workflow. Use their setup questions and review tasks to choose the next change.
4. Track a small set of privacy-conscious signals—sample opens, local comparisons started, and workflow copies—before changing the page based on clicks.

## STEP scope

STEP is the name used for ISO 10303 product-data exchange. ISO 10303-21 specifies a clear-text exchange format for transferring product data between computer systems ([ISO catalogue entry](https://www.iso.org/standard/63141.html)). That makes STEP a practical neutral input when teams exchange CAD across tools. It does not make STEP the universal authoring format or review process: native CAD and PDM systems retain design history and workflow context that a STEP export may not contain. Onshape's [supported-file matrix](https://cad.onshape.com/help/Content/translation.htm) lists STEP, IGES, Parasolid, JT, STL, 3MF, and selected native CAD formats, illustrating the breadth of formats a multi-CAD workflow can encounter.

Datum should describe STEP as a widely supported exchange format and focus its initial team offer on hardware groups already versioning STEP exports in GitHub.
