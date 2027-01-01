// What /studio/ and /compare/ show before their scripts run, and all that a reader without them gets.

import Link from "next/link";
import { browserFormats, formatLabel } from "@/formats/registry";

export function WorkbenchIntro() {
  return (
    <div className="grid gap-1">
      <h1 className="text-lg font-semibold">CAD revision workbench</h1>
      <p>
        Compare a base CAD or mesh model with up to four revisions in 3D, or two robot descriptions, drawings (DXF, SVG, LightBurn, DWG, Gerber), boards or schematics from KiCad or Eagle, or GDSII layouts.
        Review shape, placement and quantity changes.
      </p>
      <p>Supported formats: {browserFormats.map(formatLabel).join(", ")}. Beta types are still being tested.</p>
      <p>Local files are compared on your device and are not uploaded. Comparison can miss small edits, so verify critical tolerances separately.</p>
      <p>Comparing needs JavaScript, and 3D viewing needs WebGL.</p>
      <p>
        <Link href="/docs/" prefetch={false} className="underline">Documentation</Link>
        {" · "}
        <Link href="/docs/#accuracy" prefetch={false} className="underline">Units and accuracy</Link>
      </p>
    </div>
  );
}
