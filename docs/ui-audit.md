# Reviewer audit

The audit covered the live site, the static production build and the review workflow at 320 × 568, 390 × 844, 834 × 1112, 844 × 390, 1280 × 720 and 1440 × 900.

## Findings and changes

| Finding | Change |
| --- | --- |
| Incompatible files could be submitted together | Check file families, sizes and empty inputs before comparison |
| A failed import cleared the current review | Preserve the view and decisions until a new comparison succeeds |
| A pair dropped on one revision slot lost the second file | Fill both slots and order the files by modification time |
| Users could not stop an active comparison | Cancel the worker when the dialog closes |
| Reviewing a change required opening a disclosure | Put the decision control beside the selected change |
| Shape colors could be confused with selection | Match the selected row border and caption marker to the change category |
| Comparison controls were separated from the model | Group modes above the canvas and add a draggable before-and-after divider |
| The tablet layout left a narrow, tall model area | Stack the canvas and review panel on portrait tablets |
| The mobile expand control took a separate row | Move it into the review title bar |
| Setup opened a large YAML block | Offer copy and download, with a collapsed workflow preview |
| The README described an older demo | Update the screenshot, formats, entry points and setup guide |

## Verification

Automated tests cover file pairing and validation alongside format and visibility checks. The browser regression checks compatible and incompatible pairs, replacement and removal, swapping revisions, exports, failed imports, cancellation, comparison modes and responsive bounds.

The keyboard-accessible slider controls the same comparison as the draggable divider. Review tabs support arrow keys. The layout stays within one viewport, with scrolling inside the review panel. Reduced-motion preferences disable the introductory sweep and animated camera transitions.

The public reviewer keeps files and review decisions on the device. View links contain file fingerprints and view settings. Exports include decisions.
