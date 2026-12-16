import { OCCT_VERSION, VENDOR } from "@/lib/paths";
import { SAMPLES } from "@/lib/samples";

export function Footer() {
  return (
    <footer className="border-t border-line py-4 text-sm text-faint">
      <details className="disclosure">
        <summary className="w-fit">Model credits and licences</summary>
        <div className="space-y-2 pb-4 text-muted">
          {SAMPLES.map(s => (
            <p key={s.name}>{s.project} · {s.repo} · <a className="link" href={s.license_url}>{s.license}</a></p>
          ))}
          <p>The gantry animation uses a designed Datum sample. The walkthrough also includes the DoomCube frame (GPL-3.0). See About in each sample for source details.</p>
          <p>Rendered with Three.js and React Three Fiber (MIT). STEP import uses{" "}
            <a className="link" href={`${VENDOR}license.occt-import-js.txt`}>occt-import-js {OCCT_VERSION}</a> and{" "}
            <a className="link" href={`${VENDOR}license.occt.txt`}>Open CASCADE</a> (LGPL-2.1).</p>
        </div>
      </details>
    </footer>
  );
}
