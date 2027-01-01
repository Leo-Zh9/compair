import { DocsShell } from "./DocsShell";
import { pageMetadata } from "@/lib/discovery";
import { asset } from "@/lib/paths";
import { DEFAULT_SAMPLE, DOCS_URL, SOURCE_URL } from "@/lib/site";
import { browserFormats } from "@/formats/registry";
import "../home.css";
import "./docs.css";

export const metadata = pageMetadata("docs");

const sections = [
  ["local-review", "Compare local files"],
  ["formats", "Supported formats"],
  ["accuracy", "Units and accuracy"],
  ["github-review", "GitHub reviews"],
  ["sharing", "Share and export"],
  ["counted", "What is counted"],
  ["integration", "Integrations"],
] as const;

const families = [
  ["CAD exports", browserFormats.filter(f => f.group === "cad")],
  ["3D meshes", browserFormats.filter(f => f.group === "mesh")],
  ["Robot descriptions", browserFormats.filter(f => f.family === "robot")],
  ["2D drawings", browserFormats.filter(f => f.family === "drawing")],
  ["Circuit boards", browserFormats.filter(f => f.family.endsWith("board"))],
  ["Schematics", browserFormats.filter(f => f.family.endsWith("schematic"))],
  ["Chip layouts", browserFormats.filter(f => f.family === "layout")],
] as const;

export default function DocsPage() {
  return (
    <DocsShell>
      <main className="docs-layout" id="docs-main" tabIndex={-1}>
        <header className="docs-intro">
          <h1>Documentation</h1>
          <p>How to compare two versions of a 3D model, drawing or circuit board, and what the result can miss. Free, open source, no signup.</p>
          <div className="docs-actions">
            <a className="home-btn home-btn-primary" href={asset("/studio/?files=1")}>Compare files</a>
            <a className="home-btn home-btn-secondary" href={asset("/studio/?sample=" + DEFAULT_SAMPLE)}>Explore sample</a>
          </div>
        </header>
        <nav className="docs-contents" aria-label="On this page">
          <p>On this page</p>
          <ul>{sections.map(([id, label]) => <li key={id}><a href={"#" + id}>{label}</a></li>)}</ul>
        </nav>
        <article className="docs-article">
          <section id="local-review" aria-labelledby="local-title">
            <h2 id="local-title">Compare local files</h2>
            <ol className="docs-steps">
              <li><strong>Choose the original and revised files.</strong> One base model and up to four CAD or mesh revisions, or one pair of robot descriptions, drawings, boards, schematics or GDSII layouts.</li>
              <li><strong>Check the settings.</strong> Set units for unitless files. Export both revisions with the same origin and units.</li>
              <li><strong>Inspect the changes.</strong> Select a row to see it in both revisions, then approve or flag it where available.</li>
            </ol>
            <p>Files you open are not uploaded. A file can have up to 100 MB, 5,000 parts and four million triangles. Comparing needs JavaScript. The 3D view needs WebGL, the report does not.</p>
          </section>
          <section id="formats" aria-labelledby="formats-title">
            <h2 id="formats-title">Supported formats</h2>
            <p>Compare models with models, robots with robots and drawings with drawings. Export self-contained files and unpack archives first. <span className="docs-beta">Beta</span> types are still being tested, so also check important results yourself.</p>
            {families.map(([label, formats]) => (
              <div className="docs-formats" key={label}>
                <h3>{label}</h3>
                <dl>
                  {formats.map(({ name, extensions, beta, about }) => (
                    <div key={name}>
                      <dt>{name}{beta && <> <span className="docs-beta">Beta</span></>}<code>{extensions.map(extension => "." + extension).join(" ")}</code></dt>
                      <dd>{about}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
            <p><a href={DOCS_URL + "formats.md"}>Full format limits and supported entities</a></p>
          </section>
          <section id="accuracy" aria-labelledby="accuracy-title">
            <h2 id="accuracy-title">Units and accuracy</h2>
            <p>STL, OBJ, PLY and BREP files have no unit. DXF and DWG files can lack one. The surface threshold for models is 0.15 mm unless you change it in the comparison settings. Automatic CAD precision adapts to the files and available memory and does not guarantee measurement accuracy.</p>
            <div className="docs-note">
              <strong>A short list of changes does not prove that nothing else changed.</strong>
              <p>The browser samples surfaces and can miss small edits. Partial coverage means that something was not compared, inconclusive coverage that a result is not certain. Use the CLI or GitHub Action for exact STEP checks, and verify critical tolerances separately.</p>
            </div>
            <p><a href={DOCS_URL + "browser-evaluation.md"}>Comparison evaluation and known limits</a></p>
          </section>
          <section id="github-review" aria-labelledby="github-title">
            <h2 id="github-title">GitHub reviews</h2>
            <p>Choose New comparison, then Pull request, and paste the link of a public pull request. Studio lists modified and renamed pairs from the first 300 changed files.</p>
            <p>Studio fetches the selected pair from GitHub. A shared link pins the paths and commits. With more than three pairs, it opens only the selected one. For private repositories, use local files.</p>
            <p>The optional GitHub Action writes a summary and a JSON artifact, and updates its review comment where permissions allow. In a private repository, runs use your Actions minutes. The README lists the types that it reviews.</p>
            <p><a href={asset("/studio/?files=1")}>Open Studio</a> · <a href={DOCS_URL + "github-review.md"}>Configure the GitHub Action</a></p>
          </section>
          <section id="sharing" aria-labelledby="sharing-title">
            <h2 id="sharing-title">Share and export</h2>
            <p>Export a Markdown or JSON report from Share. It covers the base and the revision that is open, not all revisions. Reports can contain file names and other source details, so check what you share.</p>
            <p>View links do not include the contents of local files, so teammates need their own copies. Links to local files contain a fingerprint of each file (SHA-256), the units, the surface threshold, the CAD precision, the view and an issue or pull request you linked. Whoever has the link can check whether a file they already own is the same one. Public PR links include the repository and revisions. Studio links to samples and public pull requests also include version names you typed, which our host receives when the link is opened.</p>
            <p>Recent comparisons of your own files are kept in this browser, files included, so that they open again. Remove one of them or clear the list to delete them; the oldest go when newer ones need the room. They are not uploaded.</p>
            <p>Review decisions stay on your device. They come back when the same files and settings give the same report.</p>
          </section>
          <section id="counted" aria-labelledby="counted-title">
            <h2 id="counted-title">What is counted</h2>
            <p>This site counts page views with Vercel Web Analytics, without cookies. It records the page, the site you came from, browser and device type, and approximate location. It does not record file contents or names.</p>
            <p>The site also counts finished comparisons of your own files, samples and public pull requests. A comparison counts after you click, scroll or press a key, and a sample after you do so on the model or its changes, once per browser tab and day. The counter stores only the kind, the day and a number: no file or repository names, IP addresses, identifiers or cookies. The IP address and browser type are used only to filter out automated requests. The tab remembers what it counted until it closes, and that list is not sent.</p>
            <p>The GitHub Action, the command line tool and <code>review.mjs</code> add one to the same counter for each finished run. They send only the word <code>action</code> or <code>command-line</code>. Set the environment variable <code>DO_NOT_TRACK=1</code> to turn that off.</p>
          </section>
          <section id="integration" aria-labelledby="integration-title">
            <h2 id="integration-title">Integrations</h2>
            <p>When browser review is not enough, compare in a terminal or on every pull request.</p>
            <ul className="docs-links">
              <li><a href={DOCS_URL + "integrations/step-cli.md"}>Command line tool</a></li>
              <li><a href={DOCS_URL + "github-review.md"}>GitHub Action setup and outputs</a></li>
              <li><a href={SOURCE_URL}>Source code and contributions</a></li>
            </ul>
          </section>
        </article>
      </main>
      <footer className="home-footer"><div className="home-footer-inner"><nav aria-label="Footer links">
        <a href={asset("/")}>Home</a><a href={asset("/studio/?files=1")}>Compare</a><a href={SOURCE_URL}>GitHub</a><a href={SOURCE_URL + "/blob/main/LICENSE"}>MIT License</a>
      </nav></div></footer>
    </DocsShell>
  );
}
