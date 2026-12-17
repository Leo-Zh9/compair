import type { Metadata } from "next";
import { CompareApp } from "@/components/app/CompareApp";
import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Compare two revisions",
  description: "Compare CAD, mesh and robot revisions, isolate individual parts and review quantity changes.",
  alternates: { canonical: `${SITE_URL}compare/` },
};

export default function ComparePage() {
  return <CompareApp />;
}
