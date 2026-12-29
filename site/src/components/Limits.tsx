// Format and comparison limits shown in the file picker and Report tab.

import { browserLimits } from "@/lib/browserLimits";

export function ExactLimits() {
  return (
    <ul className="prose-list">
      <li>
        Exact checks use STEP (AP203, AP214, AP242). No native SolidWorks, CATIA, Inventor or Fusion files, and no
        external references between files.
      </li>
      <li>
        Covers geometry, names, colours and assembly structure, not feature history, design parameters or material
        properties. Exported part identifiers can change between revisions.
      </li>
      <li>
        Identical parts without useful names are told apart only by position. If two swap places, no change is shown.
      </li>
      <li>
        Geometry is checked at points inside every face and by the overlap of both solids. Differences of about 0.001 mm
        or less are missed, and so can be a small change between these points, such as a dent in a free-form surface.
        A part pair that needs more than 4,000 exact distance queries is reported as inconclusive, never guessed.
      </li>
      <li>
        A rotation about a fixed centre can be left out of the moves. Symmetry is not checked, so such a turn can matter.
      </li>
      <li>
        Whether a part with changed geometry also moved is a heuristic: its centroid shifted by over 2% of its size.
      </li>
      <li>Colour changes are reported every time, and exporters change colours freely.</li>
    </ul>
  );
}

export function BrowserLimits({ formats }: { formats?: string[] }) {
  return (
    <ul className="prose-list">
      {browserLimits(formats).map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  );
}
