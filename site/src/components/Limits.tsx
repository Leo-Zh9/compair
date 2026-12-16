// What datum cannot see, and what the in-browser mode cannot see on top of that.
// Shown on the landing page and in the result's About tab.

export function DatumLimits() {
  return (
    <ul className="prose-list">
      <li>STEP only (AP203, AP214, AP242). No native SolidWorks, CATIA, Inventor or Fusion files, and no external references between files.</li>
      <li>
        STEP carries geometry, names, colours and the assembly structure. It does not carry feature history, parameters,
        materials or stable part ids, so changes to those are invisible.
      </li>
      <li>Identical parts with no useful names are told apart only by where they sit. Two identical bearings that swap places look exactly like no change.</li>
      <li>
        The exact geometry check uses booleans, and a sampled surface comparison (400 points per side) when booleans fail on
        coincident faces. A difference that avoids every sample and keeps volume, area and inertia within 1e-6 would be
        missed. Each part pair gets a fixed budget of 4,000 exact distance queries; past that it is reported as
        inconclusive, never guessed.
      </li>
      <li>
        A part that only turned about its own axis of symmetry is counted as a spin and not listed as a move. Whether the
        shape really is symmetric about that axis (a hex head is not) is not checked.
      </li>
      <li>Parts whose geometry changed have no exact frame to compare, so whether they also moved is a heuristic (centroid shift over 2% of their size).</li>
      <li>Colour changes are reported every time, and exporters change colours freely.</li>
    </ul>
  );
}

export function BrowserLimits() {
  return (
    <div className="space-y-3">
      <p className="text-muted">
        Your files are read with Open CASCADE compiled to WebAssembly (occt-import-js). It gives one triangle mesh per solid
        with its placement already applied. Compared with <code className="text-fg">datum diff</code>:
      </p>
      <ul className="prose-list">
        <li>
          <b>No exact geometry comparison.</b> Shapes are compared by mesh volume, area and second moments, within 0.2 to
          0.4%. I set that so a B-spline re-export of the same part does not show as a change. A change smaller than that
          is missed: on my test set, a hole moved 2 mm in a plate was not seen.
        </li>
        <li>
          <b>Mirrored or flipped parts.</b> A mirror image, or a part turned 180° about one of its own principal axes, has
          the same mass properties. A mirrored bracket shows as moved instead of reshaped. A flipped plate shows as
          unchanged.
        </li>
        <li>
          <b>No definitions or placements.</b> Every solid is its own mesh, so there is no re-origined part or re-framed
          sub-assembly to correct for, and a moved sub-assembly is reported as each of its parts moving. The reader
          flattens sub-assemblies below the first level.
        </li>
        <li>
          <b>Instance identity by name and position only.</b> Parts are paired by name with counters removed, then by
          shape, then by place. When the count of a part changes, only parts that stayed roughly in place are paired. The
          rest are reported as removed and added.
        </li>
        <li>
          <b>Whole-model moves</b> are recovered as a translation only. Moves under about 0.02 mm are not reported.
        </li>
        <li>
          <b>No interference check</b> and no coincident-geometry handling.
        </li>
      </ul>
    </div>
  );
}
