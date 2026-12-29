import { DocsShell } from "./DocsShell";
import { pageMetadata } from "@/lib/discovery";
import { asset } from "@/lib/paths";
import { DEFAULT_SAMPLE, DOCS_URL, SITE_NAME, SOURCE_URL } from "@/lib/site";
import { browserFormats, formatLabel } from "@/formats/registry";
import "../home.css";
import "./docs.css";

export const metadata = pageMetadata("docs");

const sections = [
  ["local-review", "Compare local files"],
  ["formats", "Supported formats"],
  ["accuracy", "Units and accuracy"],
  ["github-review", "GitHub reviews"],
  ["sharing", "Share and export"],
  ["integration", "Integrations"],
] as const;

const families = [
  { label: "CAD exports", formats: browserFormats.filter(f => f.group === "cad"), note: "Part, placement, shape and quantity changes. Names and assemblies depend on the export." },
  { label: "3D meshes", formats: browserFormats.filter(f => f.group === "mesh"), note: "Static surfaces and placements. Use self-contained files. Textures, alternative poses and some slicer or format-specific features are not compared." },
  { label: "Robot descriptions", formats: browserFormats.filter(f => f.family === "robot"), note: "Links, joints and properties. Expand Xacro first; external mesh contents are not read." },
  { label: "2D drawings", formats: browserFormats.filter(f => f.family === "drawing"), note: "ASCII DXF model-space geometry. Text, dimensions and filled areas are not visualized; limitations are reported." },
];

export default function DocsPage() {
  return (
    <DocsShell>
      <main className="docs-layout" id="docs-main" tabIndex={-1}>
        <header className="docs-intro">
          <p className="docs-kicker">Documentation</p>
          <h1>Review engineering changes.</h1>
          <p>Compare revisions in your browser, inspect the differences, and share the evidence. {SITE_NAME} is free, open source, and needs no signup for local comparison.</p>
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
              <li><strong>Choose the original and revised files.</strong> The workbench accepts one base model and up to four CAD or mesh revisions, or one pair of robot descriptions or DXF drawings.</li>
              <li><strong>Check comparison settings.</strong> Confirm units for unitless files. Use the same export origin and units for both revisions.</li>
              <li><strong>Inspect the reported changes.</strong> Select a row to find a change, review both revisions, and mark it approved or flagged where available.</li>
            </ol>
            <p>Files are processed on your device. JavaScript is required; WebGL enables 3D viewing. The report remains useful when 3D viewing is unavailable.</p>
          </section>
          <section id="formats" aria-labelledby="formats-title">
            <h2 id="formats-title">Supported formats</h2>
            <p>Compare files from the same family: models with models, robots with robots, and drawings with drawings. Export self-contained files and unpack ordinary archives first.</p>
            <dl className="docs-formats">
              {families.map(({ label, formats, note }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd><div className="docs-extensions">{formats.map(formatLabel).join(" · ")}</div><p>{note}</p></dd>
                </div>
              ))}
            </dl>
            <p><a href={DOCS_URL + "formats.md"}>Full format limits and supported entities</a></p>
          </section>
          <section id="accuracy" aria-labelledby="accuracy-title">
            <h2 id="accuracy-title">Units and accuracy</h2>
            <p>STL and OBJ files do not declare units; BREP and DXF can require a fallback unit. Model comparisons request a 0.15 mm surface threshold by default; you can change it in comparison settings. Automatic CAD precision adapts tessellation to the files and available memory, not a guarantee of measurement accuracy.</p>
            <div className="docs-note">
              <strong>Check the evidence, not just the change count.</strong>
              <p>Browser comparisons use tessellated and sampled surfaces and can miss small edits. Partial or inconclusive coverage is not proof of unchanged geometry. Use the CLI or GitHub Action for exact STEP checks and verify critical manufacturing tolerances separately.</p>
            </div>
            <p><a href={DOCS_URL + "browser-evaluation.md"}>Comparison evaluation and known limits</a></p>
          </section>
          <section id="github-review" aria-labelledby="github-title">
            <h2 id="github-title">GitHub reviews</h2>
            <p>In Files and versions, choose Pull request and paste a public GitHub PR link. Studio lists modified and renamed pairs from the first 300 changed files. If the PR contains only drawings or robots, each pair opens in the drawing or robot view.</p>
            <p>Studio fetches the selected pair from GitHub. A shared preview pins the paths and commits. For lists longer than three pairs, the link opens just the selected pair. Use local files for private repositories.</p>
            <p>The optional GitHub Action runs on a workflow runner. It writes a summary and a JSON artifact, and can update its review comment where permissions allow. Private repositories may consume Actions minutes.</p>
            <p><a href={asset("/studio/?files=1")}>Open the workbench</a> · <a href={DOCS_URL + "github-review.md"}>Configure the GitHub Action</a></p>
          </section>
          <section id="sharing" aria-labelledby="sharing-title">
            <h2 id="sharing-title">Share and export</h2>
            <p>Export a Markdown or JSON report from the Share control. In the workbench, the report covers the base and the active revision, not all revisions together. Reports contain comparison results and may contain filenames or other source details; review what you share.</p>
            <p>Local file contents are not included in view links. Local workbench links reopen the file picker; teammates need their own copies. Two-file view links may contain file fingerprints, units, view state or an issue or pull request you linked. Public PR links include repository and revision details. Studio links to samples and public pull requests also include version names you typed, and our host receives them when such a link is opened.</p>
            <p>Review decisions stay on your device. Reopening the same files and settings can restore saved decisions; changing the comparison may require a new review.</p>
            <p>This site counts page views with Vercel Web Analytics, which sets no cookies. It records the page, the site you came from, browser and device type, and approximate location, but no file contents or file names.</p>
          </section>
          <section id="integration" aria-labelledby="integration-title">
            <h2 id="integration-title">Integrations</h2>
            <p>Run the comparisons locally in a terminal or integrate the GitHub Action into your repository when browser review is not enough.</p>
            <ul className="docs-links">
              <li><a href={DOCS_URL + "development.md"}>Command line and self-hosting</a></li>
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
