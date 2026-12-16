import type { Metadata } from "next";
import Link from "next/link";
import { Counts } from "@/components/Counts";
import { Footer } from "@/components/Footer";
import { BrowserLimits, DatumLimits } from "@/components/Limits";
import { asset } from "@/lib/paths";
import { SAMPLES, short } from "@/lib/samples";
import { ACTION_EXAMPLE, CLI_EXAMPLES, REPO_URL, SITE_URL, TAP_FINDING } from "@/lib/site";

export const metadata: Metadata = {
  title: { absolute: "datum: what changed in my CAD?" },
  alternates: { canonical: SITE_URL },
};

const compareHref = (name: string) => `/compare/?sample=${name}`;

function Nav() {
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur">
      <nav className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-6" aria-label="Main">
        <Link href="/" className="font-mono text-base font-semibold tracking-tight">
          datum
        </Link>
        <ul className="hidden items-center gap-1 text-sm sm:flex">
          <li>
            <a className="btn btn-ghost" href="#samples">Samples</a>
          </li>
          <li>
            <a className="btn btn-ghost" href="#use">Use it</a>
          </li>
          <li>
            <a className="btn btn-ghost" href="#limits">Limits</a>
          </li>
          <li>
            <a className="btn btn-ghost" href={REPO_URL}>GitHub</a>
          </li>
        </ul>
        <Link href="/compare/" className="btn btn-primary ml-auto">
          Try it
        </Link>
      </nav>
    </header>
  );
}

function SectionHead({ id, title, children }: { id?: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="max-w-2xl space-y-2">
      <h2 id={id} className="scroll-mt-20 text-xl font-semibold tracking-tight">
        {title}
      </h2>
      {children && <p className="text-muted">{children}</p>}
    </div>
  );
}

function Code({ children, label }: { children: string; label: string }) {
  return (
    <pre
      className="overflow-x-auto rounded-md bg-raised p-4 text-xs leading-5 text-fg"
      tabIndex={0}
      aria-label={label}
    >
      <code>{children}</code>
    </pre>
  );
}

export default function Home() {
  return (
    <>
      <a
        href="#main"
        className="sr-only z-30 rounded-md bg-fg px-3 py-2 text-bg focus:not-sr-only focus:fixed focus:left-4 focus:top-3"
      >
        Skip to content
      </a>
      <Nav />
      <main id="main">
        {/* hero */}
        <section className="mx-auto max-w-6xl px-6 pb-16 pt-16 sm:pt-24">
          <div className="max-w-3xl space-y-6">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
              See what changed between two revisions of a STEP assembly.
            </h1>
            <p className="max-w-2xl text-lg text-muted">
              datum reads two exports of the same assembly and lists the parts that were added, removed, reshaped or moved,
              and how the bill of materials changed. I built it for open-hardware maintainers and builders who keep STEP
              files in git, where a text diff of the file tells you nothing.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Link href="/compare/" className="btn btn-primary btn-lg">
                Try it
              </Link>
              <Link href="/compare/?files=1" className="btn btn-secondary btn-lg">
                <span aria-hidden="true" className="font-mono">+</span> Compare your own files
              </Link>
            </div>
            <p className="text-sm text-faint">
              Opens a real result first. Your own files are read in this browser and never uploaded.
            </p>
          </div>
          <Link
            href={compareHref("stealthburner-cw2")}
            className="group mt-12 block overflow-hidden rounded-lg border border-line"
            aria-label="Open the Stealthburner result"
          >
            {/* fixed aspect ratio, so nothing below moves when it loads */}
            <img
              src={asset("/images/hero-stealthburner.jpg")}
              alt="The Voron Stealthburner Clockwork2 in 3D: the reshaped latch highlighted in yellow, other reshaped parts in orange and moved parts in blue."
              width={1600}
              height={800}
              className="aspect-[2/1] w-full object-cover transition-opacity group-hover:opacity-90"
              fetchPriority="high"
            />
          </Link>
        </section>

        {/* samples */}
        <section className="border-t border-line">
          <div className="mx-auto max-w-6xl space-y-10 px-6 py-16">
            <SectionHead id="samples" title="Tested on real revisions">
              Pinned commit pairs from public repositories, computed ahead of time with the full tool. Open one to see the
              parts in 3D and every change in a table.
            </SectionHead>
            <ul className="grid gap-x-8 gap-y-12 md:grid-cols-3">
              {SAMPLES.map((s) => (
                <li key={s.name}>
                  <Link href={compareHref(s.name)} className="group flex h-full flex-col gap-4 border-t border-line-strong pt-5 transition-colors hover:border-fg">
                    <div className="space-y-2">
                      <p className="text-sm text-faint">{s.project}</p>
                      <h3 className="text-lg font-medium leading-snug group-hover:underline group-hover:underline-offset-4">
                        {s.title}
                      </h3>
                      <p className="text-sm text-muted">{s.hook}</p>
                    </div>
                    <Counts counts={s.counts} />
                    <p className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3 text-xs text-faint">
                      <span className="truncate font-mono">
                        {short(s.base.commit)} → {short(s.head.commit)} · {s.license}
                      </span>
                      <span className="text-sm font-medium text-fg">Open result →</span>
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* proof point */}
        <section className="border-t border-line">
          <div className="mx-auto grid max-w-6xl gap-6 px-6 py-16 md:grid-cols-[1fr_2fr] md:gap-12">
            <h2 className="text-xl font-semibold tracking-tight">{TAP_FINDING.title}</h2>
            <div className="max-w-2xl space-y-4">
              <p className="text-lg text-muted">{TAP_FINDING.text}</p>
              <p className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                <a className="link font-medium" href={TAP_FINDING.url}>
                  {TAP_FINDING.linkText} ↗
                </a>
                <a className="link text-muted" href={TAP_FINDING.evidenceUrl}>
                  Measurements and section images ↗
                </a>
              </p>
            </div>
          </div>
        </section>

        {/* how it works */}
        <section className="border-t border-line">
          <div className="mx-auto grid max-w-6xl gap-6 px-6 py-16 md:grid-cols-[1fr_2fr] md:gap-12">
            <h2 className="text-xl font-semibold tracking-tight">How it works</h2>
            <ol className="max-w-2xl space-y-4 text-muted">
              <li>
                <span className="font-medium text-fg">Read.</span> Each STEP file is read with Open CASCADE: part
                definitions, placements, names, exact geometry.
              </li>
              <li>
                <span className="font-medium text-fg">Match.</span> Parts are paired by geometry, names and position,
                because exporters rename and renumber freely.
              </li>
              <li>
                <span className="font-medium text-fg">Compare.</span> Exact geometry check per pair, positions in world
                space, then a BOM difference.
              </li>
            </ol>
          </div>
        </section>

        {/* use it */}
        <section className="border-t border-line">
          <div className="mx-auto max-w-6xl space-y-10 px-6 py-16">
            <SectionHead id="use" title="Use it on your repository">
              The full tool is a Go command and a Python geometry worker. The samples on this site are its output,
              unchanged.
            </SectionHead>
            <div className="grid gap-12 lg:grid-cols-2">
              <div className="min-w-0 space-y-4">
                <h3 className="text-lg font-medium">Command line</h3>
                <p className="text-sm text-muted">
                  Clone{" "}
                  <a className="link" href={REPO_URL}>
                    Leo-Zh9/datum
                  </a>{" "}
                  and run <code className="text-fg">make setup</code> (Go 1.27, uv and Node 24). Then compare two files, or
                  one file between two commits:
                </p>
                <Code label="datum command line examples">{CLI_EXAMPLES}</Code>
              </div>
              <div className="min-w-0 space-y-4">
                <h3 className="text-lg font-medium">GitHub Action</h3>
                <p className="text-sm text-muted">
                  On a pull request it posts one comment, and keeps it up to date, with the report for every STEP file the
                  pull request changes, renames included. It runs on the free GitHub-hosted runners in about a minute for a
                  small assembly. Pull requests from forks get a read-only token, so there the report goes to the job
                  summary instead.
                </p>
                <Code label="GitHub Action workflow">{ACTION_EXAMPLE}</Code>
              </div>
            </div>
          </div>
        </section>

        {/* limits */}
        <section className="border-t border-line">
          <div className="mx-auto grid max-w-6xl gap-6 px-6 py-16 md:grid-cols-[1fr_2fr] md:gap-12">
            <h2 id="limits" className="scroll-mt-20 text-xl font-semibold tracking-tight">
              Limits
            </h2>
            <div className="max-w-2xl divide-y divide-line border-y border-line">
              <details className="disclosure">
                <summary>What datum cannot see</summary>
                <div className="pb-6 text-sm">
                  <DatumLimits />
                </div>
              </details>
              <details className="disclosure">
                <summary>What the in-browser mode cannot see</summary>
                <div className="pb-6 text-sm">
                  <BrowserLimits />
                </div>
              </details>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
