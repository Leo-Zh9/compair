import { OCCT_VERSION, VENDOR } from "@/lib/paths";
import { SAMPLES } from "@/lib/samples";
import { REPO_URL } from "@/lib/site";

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-6xl gap-8 px-6 py-12 text-sm text-muted md:grid-cols-[1fr_2fr]">
        <div className="space-y-2">
          <p className="font-mono text-base font-semibold text-fg">datum</p>
          <p>Built by Leo Zhang.</p>
          <p>
            <a className="link" href={REPO_URL}>
              Source on GitHub
            </a>{" "}
            · <a className="link" href={`${REPO_URL}/blob/main/LICENSE`}>MIT licence</a>
          </p>
        </div>
        <div className="space-y-3">
          <p>
            Sample models belong to their projects and are shown under their licences:{" "}
            {SAMPLES.map((s, k) => (
              <span key={s.name}>
                {k > 0 && (k === SAMPLES.length - 1 ? " and " : ", ")}
                <a className="link" href={s.repo_url}>
                  {s.project}
                </a>{" "}
                (<a className="link" href={s.license_url}>{s.license}</a>)
              </span>
            ))}
            . Each result links the exact files and commits.
          </p>
          <p>
            3D view: <a className="link" href="https://threejs.org">three.js</a> and{" "}
            <a className="link" href="https://github.com/pmndrs/react-three-fiber">React Three Fiber</a> (MIT). STEP reading
            in the browser: <a className="link" href="https://github.com/kovacsv/occt-import-js">occt-import-js</a> {OCCT_VERSION}{" "}
            and <a className="link" href="https://dev.opencascade.org">Open CASCADE</a> (LGPL-2.1), served unmodified as
            separate files with their{" "}
            <a className="link" href={`${VENDOR}license.occt-import-js.txt`}>licence</a> and{" "}
            <a className="link" href={`${VENDOR}license.occt.txt`}>Open CASCADE&apos;s</a>.
          </p>
        </div>
      </div>
    </footer>
  );
}
