import type { Metadata } from "next";
import { CompareApp } from "@/components/app/CompareApp";
import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  description: "Open two revisions of a CAD, mesh or robot file, isolate individual parts and review quantity changes.",
  alternates: { canonical: `${SITE_URL}compare/` },
};

export default function ComparePage() {
  return <CompareApp />;
}
