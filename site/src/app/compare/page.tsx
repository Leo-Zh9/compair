import type { Metadata } from "next";
import { ReviewEntry } from "@/components/studio/ReviewEntry";
import { pageMetadata } from "@/lib/discovery";

export const metadata: Metadata = pageMetadata("compare");

export default function ComparePage() {
  return <ReviewEntry />;
}
