"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { Brand } from "@/components/Brand";
import { openSetup, SetupDialog } from "@/components/Integration";
import { seen } from "@/lib/analytics";
import { asset, VENDOR } from "@/lib/paths";
import { Revision } from "@/components/Revision";
import { DEFAULT_SAMPLE, DOCS_URL, SITE_NAME, SOURCE_URL } from "@/lib/site";
import { previewParams } from "@/lib/githubPreview";
import { softwareData } from "@/lib/discovery";
import "./home.css";

const viewer = asset("/compare/");
const example = viewer + "?sample=" + DEFAULT_SAMPLE;
const preview = viewer + "?preview=1#" + previewParams({
  repo: "Leo-Zh9/compair", pr: "6", run: "50407352971",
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
  ["GLB / glTF / DAE", "Use models with embedded geometry. Textures of a DAE are not compared. Bones and animations are left out."],
  ["URDF / Xacro", "Check mass, joint limits and collision properties. Expand Xacro first and compare external meshes separately."],
  ["DXF", "Compare lines, circles, arcs, splines and lightweight polylines in ASCII model space."],
];

const answers: [string, string, [string, string][]?][] = [
  ["How do I compare two revisions?", "Choose Compare files, then drop in the old and new revisions. Select a change to focus the model. Swipe between versions, view them side by side or isolate a part."],
  ["What files can I use?", formats.map(([name, desc]) => name + " — " + desc).join("\n"), [["Format guide", DOCS_URL + "formats.md"]]],
  ["Can I use SolidWorks, Fusion or Onshape?", `Export both revisions as STEP using the same origin, units and configuration. ${SITE_NAME} reviews the exported geometry. Feature history, mates and constraints stay in your CAD tool.`],
  ["Are my files uploaded?", "Local comparisons run in your browser. Your files stay on your device. A link you copy holds a fingerprint of each file, so whoever has it can check whether a file they already own is the same one. The GitHub Action runs on your workflow runner. Public preview links fetch the two revisions from GitHub."],
  ["What do you measure?", "Anonymous page views, counted by Vercel: the page you open, the site that sent you, your approximate location, browser and device. An anonymous code, new every day, tells visitors apart. No cookies. Never your files, their names or the repository in a preview link."],
  ["How accurate is the comparison?", "The browser samples surfaces and can miss small edits. Its default threshold is 0.15 mm. The GitHub Action runs exact geometry checks on STEP pairs and flags inconclusive matches. Verify critical tolerances in your CAD tool."],
  ["How do I share a review?", "Copy link saves the camera, selected change and visible parts. For local comparisons, teammates need the same files. Your review decisions stay in your browser. Export Markdown or JSON from Report to share them."],
  ["Does it work with private repositories?", "Yes, without the link to the 3D view, which needs public files. Run the GitHub Action in your repository and read the report there. To see private files in 3D, compare them on this site. They stay on your device."],
  ["What are the size limits?", "Local comparisons support up to 5,000 parts and 4 million triangles per 3D revision. Files can be up to 100 MB each, or about 200 MB for binary STL. Large models need a desktop with enough free memory, and a very large STEP file can need more than a browser gives. For a faster review, export just the affected subassembly."],
  [`Is ${SITE_NAME} free?`, "Yes. It is open source, MIT licensed and needs no account. In private repositories, the GitHub Action uses your GitHub Actions minutes. The STEP reader, occt-import-js with Open CASCADE, is licensed under LGPL-2.1.", [
    ["Source", SOURCE_URL], ["Review guide", DOCS_URL + "github-review.md"], ["License", SOURCE_URL + "/blob/main/LICENSE"],
    ["STEP reader license", VENDOR + "license.occt.txt"],
  ]],
];

function Arrow({ diagonal = false }) {
  return <svg aria-hidden width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
    <path d={diagonal ? "M4 16 16 4M5 4h11v11" : "M2 10h15m-6-6 6 6-6 6"} />
  </svg>;
}

function Questions() {
  const [query, setQuery] = useState("");
  const hits = answers.filter(pair => query.toLowerCase().trim().split(/\s+/).every(term => pair.join(" ").toLowerCase().includes(term)));
  return (
    <section className="spread" id="faq" aria-labelledby="help-title">
      <div>
        <h2 id="help-title">FAQs</h2>
        <label className="find-answer">
          <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
            <circle cx="7.5" cy="7.5" r="5.5" /><path d="m12 12 4 4" />
          </svg>
          <input type="search" aria-label="Search questions and answers" placeholder="Search" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
      </div>
      <div className="answers">
        {hits.map(([q, a, links]) => <details key={q} open={!!query.trim()}>
          <summary>{q}</summary><p>{a}{links?.map(([name, href], i) => <Fragment key={href}>{i ? " · " : "\n"}<a href={href}>{name}</a></Fragment>)}</p>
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
    } else if (params.has("setup")) openSetup(setup);
    else seen("/");
    if (location.hash === "#formats" && formatsPanel.current) formatsPanel.current.open = true;
  }, []);
  return (
    <div className="home" onPointerMove={e => {
      if (e.pointerType !== "mouse" || !(e.target instanceof Element)) return;
      const el = e.target.closest<HTMLElement>(".pitch-links a, .spread .btn, .email");
      if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const rect = el.getBoundingClientRect();
      el.style.translate = ((e.clientX - rect.left) / rect.width - .5) * 10 + "px " +
        ((e.clientY - rect.top) / rect.height - .5) * 6 + "px";
    }} onPointerOut={e => {
      if (!(e.target instanceof Element)) return;
      const el = e.target.closest<HTMLElement>(".pitch-links a, .spread .btn, .email");
      if (el && !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) el.style.translate = "";
    }}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareData).replace(/</g, "\\u003c") }} />
      <header className="home-bar">
        <Brand />
        <nav aria-label="Main navigation">
          <a href="#formats" onClick={() => { if (formatsPanel.current) formatsPanel.current.open = true; }}>Formats</a>
          <a href="#github">GitHub</a>
          <a href="#faq">FAQs</a>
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
            <span className="extensions" aria-hidden>
              {[0, 1].map(i => <span key={i}>
                {["STEP", "STL", "OBJ", "3MF", "IGES", "GLB", "URDF", "DXF", "BREP", "glTF", "DAE", "Xacro"].map(ext => <span key={ext}>{ext}</span>)}
              </span>)}
            </span>
            <span className="all-formats" />
          </summary>
          <dl>{formats.map(([name, desc]) => <div key={name}><dt>{name}</dt><dd>{desc}</dd></div>)}</dl>
        </details>
        <section className="spread" id="github" aria-labelledby="git-title">
          <div>
            <h2 id="git-title">Review changes<br />on GitHub.</h2>
            <p>When a pull request changes a design file, {SITE_NAME} updates one comment with the measurements that changed.</p>
            <p>Add the workflow in a pull request. Keep the check optional so your team can merge while it runs.</p>
            <button className="btn btn-secondary btn-lg" onClick={() => openSetup(setup)}>GitHub setup <Arrow /></button>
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
          <a className="email" href="mailto:leo.zhang@outlook.com">leo.zhang@outlook.com <Arrow diagonal /></a>
        </section>
      </main>
      <SetupDialog setup={setup} />
    </div>
  );
}
