import Link from "next/link";
import { SITE_NAME } from "@/lib/site";

export function Brand() {
  return (
    <Link href="/" prefetch={false} className="inline-flex items-center gap-2 text-[22px] font-semibold tracking-[-.055em]" aria-label={SITE_NAME + " home"}>
      <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" aria-hidden="true">
        <path stroke="currentColor" strokeWidth="2" d="M1 1h13v13H1z" />
        <path fill="currentColor" d="M9 9h15v15H9z" />
      </svg>
      {SITE_NAME}
    </Link>
  );
}
