import Link from "next/link";
import { Brand } from "@/components/Brand";
import { Footer } from "@/components/Footer";
import { Orbit, Walkthrough } from "@/components/Films";
import { Integration } from "@/components/Integration";
import { RevisionExamples } from "@/components/RevisionExamples";
import { DEFAULT_SAMPLE, SITE_URL } from "@/lib/site";

export const metadata = {
  title: { absolute: "Datum — hardware change review" },
  alternates: { canonical: SITE_URL },
};

export default function Home() {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[1440px] flex-col px-5 sm:px-8 lg:px-12">
      <header className="flex h-[72px] items-center justify-between border-b border-line sm:h-20">
        <Brand />
        <nav className="flex items-center gap-3 sm:gap-6" aria-label="Main navigation">
          <Link href="#formats" className="hidden whitespace-nowrap text-sm font-medium text-muted transition-colors hover:text-white sm:inline">
            Formats
          </Link>
          <Link href="#github-action" className="whitespace-nowrap text-xs font-medium text-muted transition-colors hover:text-white sm:text-sm">
            GitHub setup
          </Link>
          <Walkthrough />
        </nav>
      </header>
      <main className="flex-1">
        <section className="grid min-h-[calc(100svh-5rem)] items-center gap-8 py-8 sm:py-12 lg:grid-cols-[.88fr_1.12fr] lg:gap-10 lg:py-14">
          <div className="relative z-10">
            <p className="flex items-center gap-3 text-[10px] font-medium tracking-[.2em] text-muted sm:text-xs">
              <span className="h-px w-8 bg-white" /> HARDWARE CHANGE REVIEW
            </p>
            <p className="mt-5 inline-flex items-center gap-2 border border-line-strong px-2.5 py-1.5 font-mono text-[10px] tracking-[.08em] text-muted">
              <span className="format-pip" aria-hidden="true" /> STEP / STP · SUPPORTED
            </p>
            <h1 className="mt-5 text-[clamp(3.25rem,5.3vw,5.8rem)] font-medium leading-[.92] tracking-[-.075em]">
              Review hardware<br />changes before<br />merge.
            </h1>
            <p className="mt-6 max-w-[28rem] text-base leading-relaxed text-muted sm:text-lg">
              See geometry, placement and quantity changes across an assembly, right in your GitHub pull request.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link href="/compare/?files=1" className="btn btn-lg btn-primary">
                Compare STEP files <span aria-hidden="true">→</span>
              </Link>
              <Link href={`/compare/?sample=${DEFAULT_SAMPLE}`} className="btn btn-lg btn-secondary">
                Open sample
              </Link>
            </div>
            <p className="mt-5 flex flex-wrap gap-x-2 gap-y-1 text-xs text-faint">
              <span>Browser comparisons stay on your device.</span>
              <span aria-hidden="true">·</span>
              <span>GitHub Actions runs in your repo.</span>
            </p>
          </div>
          <Orbit />
        </section>
        <section id="formats" className="scroll-mt-8 grid gap-8 border-t border-line py-12 sm:py-16 lg:grid-cols-[.72fr_1fr] lg:gap-16 lg:py-20" aria-labelledby="formats-title">
          <div className="max-w-lg">
            <p className="text-xs font-medium tracking-[.18em] text-muted">FORMAT SUPPORT</p>
            <h2 id="formats-title" className="mt-4 text-3xl font-medium leading-tight tracking-[-.055em] sm:text-4xl">
              Format support is only part of review.
            </h2>
            <p className="mt-4 max-w-md text-base leading-relaxed text-muted">
              STEP/STP works today. The next format or connector should match the files teams use and where they review changes.
            </p>
          </div>
          <dl className="divide-y divide-line border-y border-line">
            <div className="grid gap-1 py-4 sm:grid-cols-[8rem_1fr] sm:gap-5 sm:py-5">
              <dt className="font-mono text-[10px] tracking-[.14em] text-faint">SUPPORTED NOW</dt>
              <dd>
                <p className="font-medium text-white">STEP / STP</p>
                <p className="mt-1 text-sm text-muted">Assembly comparison in the browser and GitHub Action.</p>
              </dd>
            </div>
            <div className="grid gap-1 py-4 sm:grid-cols-[8rem_1fr] sm:gap-5 sm:py-5">
              <dt className="font-mono text-[10px] tracking-[.14em] text-faint">ALSO AVAILABLE</dt>
              <dd>
                <p className="font-medium text-white">STL with STEP</p>
                <p className="mt-1 text-sm text-muted">Print-to-design and reprint checks in the CLI and Action.</p>
              </dd>
            </div>
            <div className="grid gap-1 py-4 sm:grid-cols-[8rem_1fr] sm:gap-5 sm:py-5">
              <dt className="font-mono text-[10px] tracking-[.14em] text-faint">UNDER DISCOVERY</dt>
              <dd>
                <p className="font-medium text-white">Other CAD &amp; exchange formats</p>
                <p className="mt-1 text-sm text-muted">IGES, JT, Parasolid, 3MF, native CAD and PDM are not supported today. Priority follows real team demand.</p>
              </dd>
            </div>
          </dl>
        </section>
        <RevisionExamples />
        <Integration />
        <section className="workflow-line h-px w-full" aria-hidden="true" />
      </main>
      <Footer />
    </div>
  );
}
