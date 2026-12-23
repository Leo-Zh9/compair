import Link from "next/link";
import { SITE_NAME } from "@/lib/site";
import logo from "./logo.json";

// scripts/build-logo.mjs writes logo.json from media/mark.svg. The mark can have any proportions.
export function Brand() {
  return (
    <Link href="/" prefetch={false} className="inline-flex items-center gap-2 text-[22px] font-semibold tracking-[-.055em]" aria-label={SITE_NAME + " home"}>
      <svg viewBox={logo.viewBox} className="h-[23px] w-auto max-w-12 shrink-0 overflow-visible" aria-hidden="true" dangerouslySetInnerHTML={{ __html: logo.markup }} />
      {SITE_NAME}
    </Link>
  );
}
