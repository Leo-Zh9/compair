import type { Metadata } from "next";
import { CompareApp } from "@/components/app/CompareApp";
import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Compare two revisions",
  description:
    "What changed between two revisions of a STEP assembly, in 3D and in tables: real samples from open hardware, or two files of your own read in this browser.",
  alternates: { canonical: `${SITE_URL}compare/` },
};

export default function ComparePage() {
  return <CompareApp />;
}
