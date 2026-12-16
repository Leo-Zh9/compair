import { BrowserLimits, DatumLimits } from "@/components/Limits";
import { fmt } from "@/lib/format";
import { short } from "@/lib/samples";
import { LABEL, PRIORITY } from "@/types";
import type { Report, SampleInfo } from "@/types";

// Everything the result's first view leaves out: the story, the counts of every
// record, the frame the exporter moved, the source and licence, and the limits.
export function AboutPanel({
  report,
  sample,
  title,
  notes,
  openBrowserLimits = false,
}: {
  report: Report;
  sample?: SampleInfo;
  title: string;
  notes: string[];
  openBrowserLimits?: boolean;
}) {
  const exact = report.mode === "exact";
  const all = PRIORITY.filter((c) => report.counts[c]).map((c) => `${report.counts[c]} ${LABEL[c]}`).join(" · ");
  const reg = report.registration;
  const spins = report.symmetric_spins;
  const a = (href: string, text: string) => (
    <a className="link" href={href} rel="noopener">
      {text}
    </a>
  );

  return (
    <div className="space-y-8 px-4 py-6 text-sm sm:px-6">
      <section className="space-y-3">
        <h3 className="text-base font-medium">{title}</h3>
        {sample?.story && <p className="text-base text-fg">{sample.story}</p>}
        {sample && <p className="text-muted">{sample.summary}</p>}
        {all && <p className="font-mono text-xs text-muted">All records: {all}.</p>}
        <p className="text-muted">
          {exact
            ? "Computed ahead of time with datum diff, using exact geometry checks."
            : "Compared in this browser from triangle meshes. See the in-browser limits below."}
        </p>
        {reg && (
          <p className="text-muted">
            The whole model sits {fmt(Math.hypot(...(reg.translation_mm as [number, number, number])), 0)} mm elsewhere in
            the new file ({reg.translation_mm.map((v) => fmt(v)).join(", ")} mm
            {reg.rotation_deg ? `, turned ${fmt(reg.rotation_deg)}°` : ""}): {reg.agreeing_occurrences} of {reg.of_occurrences}{" "}
            {exact ? "matched parts with known frames" : "uniquely named parts with unchanged shape"} moved by exactly that.
            That is the exporter&apos;s coordinate change, so I report it once. Moves are relative to it, and the 3D view
            draws the new revision in the old one&apos;s frame.
          </p>
        )}
        {report.reframed_placements > 0 && (
          <p className="text-muted">
            {report.reframed_placements} placements changed only because the exporter moved a part or sub-assembly frame.
            Nothing moved in world space, so they are not listed.
          </p>
        )}
        {spins > 0 && (
          <p className="text-muted">
            {spins} part{spins > 1 ? "s" : ""} only turned about {spins > 1 ? "their" : "its"} own axis of symmetry, centre
            fixed, and {spins > 1 ? "are" : "is"} not listed as moves.
          </p>
        )}
        {notes.map((n) => (
          <p key={n} className="text-muted">
            {n}
          </p>
        ))}
        {!exact && (
          <p className="text-muted">
            Each solid is compared on its own, so a moved sub-assembly shows as each of its parts moving. Mirrored parts,
            small reshapes and parts flipped in place can be missed.
          </p>
        )}
      </section>

      {sample && (
        <section className="space-y-3">
          <h3 className="text-base font-medium">Source and licence</h3>
          <p className="text-muted">
            {sample.project}, {a(sample.repo_url, sample.repo)}, licensed {sample.license} ({a(sample.license_url, "licence")}).
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-faint">Old</dt>
            <dd className="min-w-0 truncate font-mono text-xs leading-5">
              {a(sample.base.url, `${sample.base.path} @ ${short(sample.base.commit)}`)}
            </dd>
            <dt className="text-faint">New</dt>
            <dd className="min-w-0 truncate font-mono text-xs leading-5">
              {a(sample.head.url, `${sample.head.path} @ ${short(sample.head.commit)}`)}
            </dd>
          </dl>
          <p className="text-muted">
            Upstream commit message: “{sample.upstream_label}”.
            {sample.issue && <> See {a(sample.issue.url, sample.issue.label)}.</>}
          </p>
          <p className="text-faint">
            The meshes shown are tessellations of the original STEP files made by datum; the files themselves are linked
            above.
          </p>
        </section>
      )}

      <section className="divide-y divide-line border-y border-line">
        <details className="disclosure" open={!exact || openBrowserLimits}>
          <summary>What the in-browser mode cannot see</summary>
          <div className="pb-5">
            <BrowserLimits />
          </div>
        </details>
        <details className="disclosure">
          <summary>Limits of datum</summary>
          <div className="pb-5">
            <DatumLimits />
          </div>
        </details>
      </section>
    </div>
  );
}
