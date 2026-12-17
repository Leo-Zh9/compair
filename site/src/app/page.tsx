import Link from "next/link";
import { Brand } from "@/components/Brand";
import { Footer } from "@/components/Footer";
import { Orbit, Walkthrough } from "@/components/Films";
import { Integration } from "@/components/Integration";
import { DEFAULT_SAMPLE, SITE_URL } from "@/lib/site";

export const metadata = {
  title: { absolute: "Datum — STEP revision review" },
  alternates: { canonical: SITE_URL },
};

export default function Home() {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[1440px] flex-col px-5 sm:px-8 lg:px-12">
      <header className="flex h-[72px] items-center justify-between border-b border-line sm:h-20">
        <Brand />
        <Walkthrough />
      </header>
      <main className="flex-1">
        <section className="grid min-h-[calc(100svh-5rem)] items-center gap-8 py-8 sm:py-12 lg:grid-cols-[.88fr_1.12fr] lg:gap-10 lg:py-14">
          <div className="relative z-10">
            <p className="flex items-center gap-3 text-[10px] font-medium tracking-[.2em] text-muted sm:text-xs">
              <span className="h-px w-8 bg-white" /> STEP REVISION REVIEW
            </p>
            <h1 className="mt-6 text-[clamp(3.4rem,6.4vw,6.5rem)] font-medium leading-[.91] tracking-[-.075em]">
              Review STEP<br />changes before<br />merge.
            </h1>
            <p className="mt-6 max-w-[28rem] text-base leading-relaxed text-muted sm:text-lg">
              See geometry, placement and quantity changes together—in the review your team already uses.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link href="/compare/?files=1" className="btn btn-lg btn-primary">
                Compare files <span aria-hidden="true">→</span>
              </Link>
              <Link href={`/compare/?sample=${DEFAULT_SAMPLE}`} className="btn btn-lg btn-secondary">
                Open sample
              </Link>
            </div>
            <p className="mt-5 flex flex-wrap gap-x-2 gap-y-1 text-xs text-faint">
              <span>Local files stay in this browser.</span>
              <span aria-hidden="true">·</span>
              <span>Pull request reports stay in GitHub.</span>
            </p>
          </div>
          <Orbit />
        </section>
        <Integration />
        <section className="workflow-line h-px w-full" aria-hidden="true" />
      </main>
      <Footer />
    </div>
  );
}
