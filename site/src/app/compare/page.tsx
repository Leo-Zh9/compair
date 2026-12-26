import type { Metadata } from "next";
import { CompareApp } from "@/components/app/CompareApp";
import { pageMetadata } from "@/lib/discovery";

export const metadata: Metadata = pageMetadata("compare");

export default function ComparePage() {
  return <CompareApp />;
}
