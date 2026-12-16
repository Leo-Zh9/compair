import Link from "next/link";
import { Brand } from "@/components/Brand";
import { Footer } from "@/components/Footer";
import { Orbit, Walkthrough } from "@/components/Films";
import { DEFAULT_SAMPLE, SITE_URL } from "@/lib/site";

export const metadata = {
  title: { absolute: "Datum — 3D CAD review" },
  alternates: { canonical: SITE_URL },
};

export default function Home() {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[1320px] flex-col px-6 sm:px-12 lg:px-16">
      <header className="flex h-20 items-center justify-between sm:h-24">
        <Brand />
        <Walkthrough />
      </header>
      <main className="grid flex-1 items-center gap-5 py-8 md:grid-cols-[1fr_1.08fr] md:gap-0 md:py-12">
        <section className="relative z-10">
          <h1 className="text-[clamp(3.1rem,6.1vw,5.4rem)] font-semibold leading-[1.01] tracking-[-.065em]">
            Review CAD<br />changes in 3D.
          </h1>
          <p className="mt-6 max-w-[25rem] text-[17px] leading-[1.55] tracking-[-.015em] text-muted sm:text-[19px]">
            Compare two STEP files. Check part geometry, placement and quantities before you approve a revision.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-5 sm:gap-7">
            <Link href="/compare/?files=1" className="btn btn-lg btn-primary">
              Compare files <span aria-hidden="true">→</span>
            </Link>
            <Link href={`/compare/?sample=${DEFAULT_SAMPLE}`} className="text-base font-medium hover:underline">
              Open sample
            </Link>
          </div>
          <p className="mt-4 text-sm text-faint">Your files stay in this browser.</p>
        </section>
        <Orbit />
      </main>
      <Footer />
    </div>
  );
}
