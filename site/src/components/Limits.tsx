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
        STEP review covers geometry, names, colours and assembly structure. Feature history, design parameters and
        material properties are excluded. Exported part identifiers can change between revisions.
      </li>
      <li>
        Identical parts with no useful names are told apart only by where they sit. Two identical bearings that swap
        places look exactly like no change.
      </li>
      <li>
        The exact geometry check measures points inside every face and the overlap of both solids. It misses differences
        of about 0.001 mm or less. It can also miss a small change inside one face, such as a dent in a free-form
        surface, that lies between these points. Each part pair gets a fixed budget of 4,000 exact distance queries;
        past that it is reported as inconclusive, never guessed.
      </li>
      <li>
        A part that only turned about its own axis of mass symmetry is counted as a spin and not listed as a move. Whether
        the shape really is symmetric about that axis (a hex head is not) is not checked.
      </li>
      <li>
        Parts whose geometry changed have no exact frame to compare, so whether they also moved is a heuristic (centroid
        shift over 2% of their size).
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
