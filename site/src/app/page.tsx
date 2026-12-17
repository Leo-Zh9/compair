import Link from "next/link";
import { Brand } from "@/components/Brand";
import { Footer } from "@/components/Footer";
import { Orbit, Walkthrough } from "@/components/Films";
import { Integration } from "@/components/Integration";
import { DEFAULT_SAMPLE, SITE_URL } from "@/lib/site";

export const metadata = {
  title: { absolute: "Datum — STEP pull request review" },
  alternates: { canonical: SITE_URL },
};

export default function Home() {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[1440px] flex-col px-5 sm:px-8 lg:px-12">
      <header className="flex h-[72px] items-center border-b border-line sm:h-20">
        <Brand />
      </header>
      <main className="flex-1">
        <section className="grid min-h-[calc(100svh-5rem)] items-center gap-8 py-8 sm:py-12 lg:grid-cols-[.88fr_1.12fr] lg:gap-10 lg:py-14">
          <div className="relative z-10">
            <p className="text-xs font-medium tracking-[.18em] text-muted">FOR HARDWARE TEAMS USING GITHUB</p>
            <h1 className="mt-6 max-w-[12ch] text-[clamp(3.25rem,5.3vw,5.8rem)] font-medium leading-[.92] tracking-[-.075em]">
              Review STEP changes before merge.
            </h1>
            <p className="mt-6 max-w-[28rem] text-base leading-relaxed text-muted sm:text-lg">
              Datum compares two assembly revisions and posts geometry, part and placement changes on your pull request.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
              <Link href={`/compare/?sample=${DEFAULT_SAMPLE}`} className="btn btn-lg btn-primary">
                Try the sample <span aria-hidden="true">→</span>
              </Link>
              <Walkthrough />
            </div>
            <p className="mt-5 max-w-[30rem] text-xs leading-relaxed text-faint">
              STEP/STP assembly review. STL-to-STEP print checks in the CLI and Action. No native CAD support yet.
            </p>
          </div>
          <Orbit />
        </section>
        <Integration />
      </main>
      <Footer />
    </div>
  );
}
