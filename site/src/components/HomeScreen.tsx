"use client";

import Link from "next/link";
import { useState } from "react";
import { Brand } from "@/components/Brand";
import { Integration } from "@/components/Integration";
import { ProductDemo } from "@/components/ProductDemo";

type Tab = "review" | "setup" | "formats";

export function HomeScreen() {
  const [tab, setTab] = useState<Tab>("review");
  const tabs: { id: Tab; label: string }[] = [
    { id: "review", label: "Review" },
    { id: "setup", label: "Setup" },
    { id: "formats", label: "Formats" },
  ];

  return (
    <div className="flex h-svh w-full flex-col overflow-hidden px-4 sm:px-8 lg:px-12">
      <header className="mx-auto flex h-14 w-full max-w-[1440px] shrink-0 items-center justify-between border-b border-line sm:h-16">
        <Brand />
        <div className="flex items-center gap-2 sm:gap-5">
          <nav aria-label="Product information" className="seg text-xs max-[440px]:[&_button]:px-1 sm:text-sm">
            {tabs.map((item) => (
              <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>
                {item.label}
              </button>
            ))}
          </nav>
          <Link href="/compare/?files=1" className="btn btn-primary min-h-8 px-2 text-xs sm:min-h-9 sm:px-3 sm:text-sm">
            Try files <span aria-hidden="true">→</span>
          </Link>
        </div>
      </header>
      <main className="mx-auto min-h-0 w-full max-w-[1440px] flex-1 py-2 sm:py-6 lg:py-8">
        {tab === "review" && (
          <section key="review" className="tab-panel grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] items-center gap-2 sm:gap-4 lg:grid-cols-[.78fr_1.22fr] lg:grid-rows-1 lg:gap-12">
            <div className="max-w-xl">
              <p className="text-[10px] font-medium tracking-[.18em] text-muted sm:text-xs">HARDWARE TEAMS · GITHUB PRS</p>
              <h1 className="mt-3 max-w-[11ch] text-[clamp(2.35rem,5.2vw,5rem)] font-medium leading-[.94] tracking-[-.075em] sm:mt-5">
                Know what changed before you merge.
              </h1>
              <p className="mt-3 max-w-[27rem] text-sm leading-relaxed text-muted sm:mt-5 sm:text-base">
                Compare STEP assemblies. Review geometry, placement and quantity changes in one view and on the pull request.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 sm:mt-7">
                <Link href="/compare/?sample=doomcube-frame" className="btn btn-primary">
                  Explore the live review <span aria-hidden="true">→</span>
                </Link>
                <span className="text-xs text-faint">STEP / STP · GitHub Actions</span>
              </div>
            </div>
            <ProductDemo />
          </section>
        )}
        {tab === "setup" && (
          <section key="setup" className="tab-panel mx-auto flex h-full w-full max-w-4xl items-center">
            <Integration />
          </section>
        )}
        {tab === "formats" && (
          <section key="formats" className="tab-panel mx-auto flex h-full w-full max-w-4xl items-center">
            <div className="w-full">
              <p className="text-xs font-medium tracking-[.18em] text-muted">FORMAT SUPPORT</p>
              <h1 className="mt-4 max-w-[14ch] text-4xl font-medium leading-[.98] tracking-[-.065em] sm:text-6xl">
                Start with STEP. Expand where teams need it.
              </h1>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted sm:text-lg">
                STEP/STP assembly comparison works in the browser and GitHub Action. The CLI and Action also check STL prints against STEP designs. Native CAD files are not read yet.
              </p>
              <div className="mt-8 grid max-w-2xl gap-4 border-y border-line py-4 text-sm sm:grid-cols-2 sm:gap-8">
                <div><span className="block text-faint">Today</span><span className="mt-1 block">STEP assemblies · STL-to-STEP checks</span></div>
                <div><span className="block text-faint">Direction</span><span className="mt-1 block">CAD change review across formats</span></div>
              </div>
              <p className="mt-5 max-w-2xl text-sm text-muted">The next adapter should follow repeated team requests and the source files they already review.</p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
