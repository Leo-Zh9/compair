import { BrowserLimits, DatumLimits } from "@/components/Limits";
import { fmt } from "@/lib/format";
import { asset } from "@/lib/paths";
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
        {sample && <p className="text-muted">{sample.summary}</p>}
        {all && <p className="font-mono text-xs text-muted">All records: {all}.</p>}
        <p className="text-muted">
          {exact
            ? "This sample uses exact geometry checks."
            : "Compared in this browser from triangle meshes. See the in-browser limits below."}
        </p>
        {reg && (
          <p className="text-muted">
            The whole model sits {fmt(Math.hypot(...(reg.translation_mm as [number, number, number])), 0)} mm elsewhere in
            the new file ({reg.translation_mm.map((v) => fmt(v)).join(", ")} mm
            {reg.rotation_deg ? `, turned ${fmt(reg.rotation_deg)}°` : ""}): {reg.agreeing_occurrences} of {reg.of_occurrences}{" "}
            {exact ? "matched parts with known frames" : "uniquely named parts with unchanged shape"} moved by exactly that.
            Datum aligns the two exports before measuring individual moves.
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
            {sample.project}, {sample.repo}, licensed {sample.license} ({a(sample.license_url, "licence")}).
          </p>
          <p className="flex flex-wrap gap-x-4 gap-y-2">
            {a(asset(`/samples/${sample.name}/SOURCE.txt`), "Source files and attribution")}
            {a(asset(`/samples/${sample.name}/LICENSE.txt`), "Full licence text")}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-faint">Old</dt>
            <dd className="min-w-0 wrap-anywhere font-mono text-xs leading-5">
              {`${sample.base.path} @ ${short(sample.base.commit)}`}
            </dd>
            <dt className="text-faint">New</dt>
            <dd className="min-w-0 wrap-anywhere font-mono text-xs leading-5">
              {`${sample.head.path} @ ${short(sample.head.commit)}`}
            </dd>
          </dl>
          <p className="text-muted">
            {sample.source === "demo" ? "Designed for demonstration. These are generated revisions of a gantry assembly, compared with the same pipeline as the public hardware samples." : "The meshes are derived from the STEP revisions above."}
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
