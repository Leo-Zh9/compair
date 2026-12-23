// Format and comparison limits shown in the file picker and Report tab.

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
        The exact geometry check uses booleans, and a sampled surface comparison (400 points per side) when booleans
        fail on coincident faces. A difference that avoids every sample and keeps volume, area and inertia within 1e-6
        would be missed. Each part pair gets a fixed budget of 4,000 exact distance queries; past that it is reported as
        inconclusive, never guessed.
      </li>
      <li>
        A part that only turned about its own axis of symmetry is counted as a spin and not listed as a move. Whether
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

export function BrowserLimits() {
  return (
    <ul className="prose-list">
      <li>
        STEP, IGES and BREP are converted to meshes. Export native CAD as STEP to retain assembly structure. Feature
        history and constraints are excluded.
      </li>
      <li>
        STL, OBJ and BREP default to millimeters. Check both units and coordinate frames before comparing different
        formats. A single mesh loses individual part identities.
      </li>
      <li>Use self-contained 3MF and static GLB, glTF or DAE files. A DAE must be untextured. External resources stay unopened.</li>
      <li>
        Surface samples can miss small changes. Tessellation, rotations and ambiguous part matches can cause false
        positives. Volume estimates require closed solids. Use exact STEP checks for critical geometry.
      </li>
      <li>
        URDF compares declared properties. Expand Xacro first. Referenced mesh contents and simulation behavior are
        excluded.
      </li>
      <li>ASCII DXF supports lines, circles, arcs, splines and lightweight polylines in model space. Texts, dimensions, leaders and filled areas are left out and counted. Blocks are replaced by what they place.</li>
    </ul>
  );
}
