"use client";

import { useEffect, useRef, useState } from "react";
import { Brand } from "@/components/Brand";
import { SetupDialog } from "@/components/Integration";
import { asset } from "@/lib/paths";
import { sampleByName } from "@/lib/samples";
import { DEFAULT_SAMPLE } from "@/lib/site";
import { previewParams } from "@/lib/githubPreview";
import "./home.css";

const sample = sampleByName(DEFAULT_SAMPLE);
const viewer = asset("/compare/");
const example = viewer + "?sample=" + sample.name;
const preview = viewer + "?preview=1#" + previewParams({
  repo: "Leo-Zh9/datum", pr: "6", run: "50407352971",
  base: "eafaae95b8683f4c4f6de52fd16fd4733c3cc0c1",
  head: "3bc2b97023d2e77eac808e07f5aa520f11a2f36c",
  files: ["arm.urdf", "mount.stl"].map(name => {
    const path = "examples/bench-arm/" + name;
    return { old: path, next: path };
  }),
  settings: { base: "mm", head: "mm", tolerance: 0.15 }, index: 0,
});

const formats = [
  ["STEP / STP", "Compare parts, shapes, placement and assembly quantities."],
  ["IGES / IGS / BREP", "Inspect solids and surfaces. Check the units for BREP."],
  ["STL / OBJ / 3MF", "Compare meshes with each other or with a CAD export. Check STL and OBJ units."],
  ["GLB / glTF / DAE", "Use static models with embedded geometry and no textures."],
  ["URDF / Xacro", "Check mass, joint limits and collision properties. Expand Xacro first and compare external meshes separately."],
  ["DXF", "Compare lines, circles, arcs and straight lightweight polylines in ASCII model space."],
];

const answers = [
  ["How do I compare two revisions?", "Choose Compare files, then drop in the old and new revisions. Select a change to focus the model. Swipe between versions, view them side by side or isolate a part."],
  ["What files can I use?", formats.map(([name, desc]) => name + " — " + desc).join("\n")],
  ["Can I use SolidWorks, Fusion or Onshape?", "Export both revisions as STEP using the same origin, units and configuration. Datam reviews the exported geometry. Feature history, mates and constraints stay in your CAD tool."],
  ["Are my files uploaded?", "Local comparisons run in your browser. Your files stay on your device. The GitHub Action runs on your workflow runner. Public preview links fetch the two revisions from GitHub."],
  ["How accurate is the comparison?", "The browser samples surfaces and can miss small edits. Its default threshold is 0.15 mm. The GitHub Action runs exact geometry checks on STEP pairs and flags inconclusive matches. Verify critical tolerances in your CAD tool."],
  ["How do I share a review?", "Copy link saves the camera, selected change and visible parts. For local comparisons, teammates need the same files. Your review decisions stay in your browser. Export Markdown or JSON from Report to share them."],
  ["Does it work with private repositories?", "Yes. Run the GitHub Action in your repository and read the report there. For a private 3D review, open the two files locally. Automatic web previews require public files."],
  ["What are the size limits?", "The browser accepts up to 100 MB per file. Mesh imports support up to 2,000 parts and three million triangles per revision."],
];

function Arrow({ diagonal = false }) {
  return <svg aria-hidden width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
    <path d={diagonal ? "M4 16 16 4M5 4h11v11" : "M2 10h15m-6-6 6 6-6 6"} />
  </svg>;
}

function Revision() {
  const [after, setAfter] = useState(true);
  return (
    <figure className="assembly">
      <div className="drawing" data-after={after}>
        <img src={asset("/media/jubilee-base.webp")} alt="" width="1440" height="1440" fetchPriority="low" />
        <img src={asset("/media/jubilee-head.webp")} alt="" width="1440" height="1440" fetchPriority="high" />
        <svg className="leader" viewBox="0 0 100 100" aria-hidden="true">
          <path d={after ? "M68 45V30L78 20H98" : "M62 63V36L78 20H98"} />
          <circle cx={after ? 68 : 62} cy={after ? 45 : 63} r="1.2" />
        </svg>
        <div className="callout" aria-live="polite">
          Hotend fan
          <span>{after ? "Moved 26 mm · 180°" : "Original position"}</span>
        </div>
      </div>
      <figcaption className="revision-toggle" role="group" aria-label="Jubilee extruder revision">
        <button aria-pressed={!after} onClick={() => setAfter(false)}>Before</button>
        <button aria-pressed={after} onClick={() => setAfter(true)}>After</button>
      </figcaption>
    </figure>
  );
}

function Questions() {
  const [query, setQuery] = useState("");
  const hits = answers.filter(pair => query.toLowerCase().trim().split(/\s+/).every(term => pair.join(" ").toLowerCase().includes(term)));
  return (
    <section className="spread" id="faq" aria-labelledby="help-title">
      <div>
        <h2 id="help-title">Questions</h2>
        <label className="find-answer">
          <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
            <circle cx="7.5" cy="7.5" r="5.5" /><path d="m12 12 4 4" />
          </svg>
          <input type="search" aria-label="Search questions and answers" placeholder="Search answers" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
      </div>
      <div className="answers">
        {hits.map(([q, a]) => <details key={q} open={!!query.trim()}>
          <summary>{q}</summary><p>{a}</p>
        </details>)}
        {!hits.length && <p role="status">No matches. <button onClick={() => setQuery("")}>Clear search</button> or <a href="#contact">get in touch</a>.</p>}
      </div>
    </section>
  );
}

export default function Home() {
  const setup = useRef<HTMLDialogElement>(null);
  const formatsPanel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    // Preserve existing root links, including private view state in the fragment.
    if (["sample", "view", "change", "files", "preview"].some(key => params.has(key))) {
      location.replace(viewer + location.search + location.hash);
    } else if (params.has("setup")) setup.current?.showModal();
    if (location.hash === "#formats" && formatsPanel.current) formatsPanel.current.open = true;
  }, []);
  return (
    <div className="home">
      <header className="home-bar">
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#formats" onClick={() => { if (formatsPanel.current) formatsPanel.current.open = true; }}>Formats</a>
          <a href="#github">GitHub</a>
          <a href="#faq">FAQ</a>
          <a href="#contact">Contact</a>
        </nav>
      </header>
      <main>
        <section className="pitch">
          <div className="pitch-copy">
            <h1>Review CAD<br />changes in 3D.</h1>
            <p>See which parts moved or changed shape. Compare two revisions in your browser or in a GitHub pull request.</p>
            <div className="pitch-links">
              <a className="btn btn-primary btn-lg" href={viewer + "?files=1"}>Compare files <Arrow /></a>
              <a href={example}>Explore sample <Arrow diagonal /></a>
            </div>
          </div>
          <Revision />
        </section>
        <details className="formats" id="formats" ref={formatsPanel}>
          <summary>
            <span>Supported formats</span>
            <span className="extensions" aria-hidden>{["STEP", "STL", "OBJ", "3MF", "GLB", "URDF", "DXF"].map(ext => <span key={ext}>{ext}</span>)}</span>
            <span className="all-formats" />
          </summary>
          <dl>{formats.map(([name, desc]) => <div key={name}><dt>{name}</dt><dd>{desc}</dd></div>)}</dl>
        </details>
        <section className="spread" id="github" aria-labelledby="git-title">
          <div>
            <h2 id="git-title">Review changes<br />on GitHub.</h2>
            <p>When a pull request changes a design file, Datam updates one comment with the measurements that changed.</p>
            <p>Save the workflow on your default branch. Keep the check optional so your team can merge while it runs.</p>
            <button className="btn btn-secondary btn-lg" onClick={() => setup.current?.showModal()}>GitHub setup <Arrow /></button>
          </div>
          <div className="pr-example">
            <div className="pr-heading">
              <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.5" fill="none" aria-hidden>
                <circle cx="4" cy="4" r="2"/><circle cx="4" cy="14" r="2"/><circle cx="14" cy="14" r="2"/>
                <path d="M4 6v6m10 0V7q0-3-3-3H9m3-3L9 4l3 3"/>
              </svg>
              <span>Robot arm</span><span>PR #6</span>
            </div>
            <table>
              <caption>Selected changes in arm.urdf</caption>
              <thead><tr><th>Change</th><th>Before</th><th>After</th></tr></thead>
              <tbody>
                <tr><th>Forearm length</th><td>200 mm</td><td>280 mm</td></tr>
                <tr><th>Forearm mass</th><td>0.60 kg</td><td>0.82 kg</td></tr>
                <tr><th>Elbow upper limit</th><td>1.57 rad</td><td>1.20 rad</td></tr>
              </tbody>
            </table>
            <a href={preview}>Open 3D review <Arrow diagonal /></a>
          </div>
        </section>
        <Questions />
        <section className="spread" id="contact" aria-labelledby="contact-title">
          <h2 id="contact-title">Get in touch.</h2>
          <div>
            <p>Ask a question, request a file format or report a problem. GitHub issues are public, so leave out private designs and project details.</p>
            <a className="btn btn-secondary btn-lg" href="https://github.com/Leo-Zh9/datum/issues/new">Contact via GitHub <Arrow diagonal /></a>
          </div>
        </section>
      </main>
      <footer>
        <Brand />
        <small>Rendered from <a href={"https://github.com/" + sample.repo}>Machine Agency’s Jubilee</a> · <a href={sample.license_url}>CC BY 4.0</a> · Materials and highlights added</small>
      </footer>
      <SetupDialog setup={setup} />
    </div>
  );
}
