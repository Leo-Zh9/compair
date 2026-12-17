import Link from "next/link";

const examples = [
  {
    sample: "stealthburner-cw2",
    project: "Voron Stealthburner",
    title: "Latch reshaped",
    detail: "2,920.3 → 2,951.1 mm³ · six parts changed shape",
  },
  {
    sample: "jubilee-groovemount",
    project: "Jubilee",
    title: "Wedge plate rotated",
    detail: "The screws and inserts moved with the plate.",
  },
  {
    sample: "doomcube-frame",
    project: "DoomCube",
    title: "Frame crossbars added",
    detail: "2020-420 profiles: 9 → 11 · two new 2020-280 profiles",
  },
];

export function RevisionExamples() {
  return (
    <section className="border-t border-line py-12 sm:py-16 lg:py-20" aria-labelledby="revision-examples-title">
      <div className="grid gap-4 sm:grid-cols-[1fr_.72fr] sm:items-end sm:gap-10">
        <div>
          <p className="text-xs font-medium tracking-[.18em] text-muted">PUBLIC HARDWARE REVISIONS</p>
          <h2 id="revision-examples-title" className="mt-4 max-w-xl text-3xl font-medium leading-tight tracking-[-.055em] sm:text-4xl">
            Real changes, ready to inspect.
          </h2>
        </div>
        <p className="max-w-lg text-sm leading-relaxed text-muted sm:justify-self-end">
          Open a public revision in the same comparison view. Source and license details are included with each sample.
        </p>
      </div>

      <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {examples.map((example) => (
          <Link
            key={example.sample}
            href={`/compare/?sample=${example.sample}`}
            className="group flex min-h-52 flex-col justify-between border border-line p-5 transition-[border-color,background-color,transform] duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:bg-raised focus-visible:border-white sm:p-6"
          >
            <span className="text-xs font-medium tracking-[.12em] text-faint">{example.project.toUpperCase()}</span>
            <div className="my-8">
              <h3 className="text-xl font-medium tracking-[-.04em] text-white sm:text-2xl">{example.title}</h3>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">{example.detail}</p>
            </div>
            <span className="flex items-center justify-between text-sm font-medium text-white">
              Open comparison <span aria-hidden="true" className="transition-transform duration-200 group-hover:translate-x-1">→</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
