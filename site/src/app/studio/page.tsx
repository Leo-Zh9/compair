import type { Metadata } from "next";
import { StudioApp } from "@/components/studio/StudioApp";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = {
  title: `${SITE_NAME} — 3D CAD Comparison`,
  description: "Compare 3D CAD and mesh revisions locally in your browser or on a GitHub pull request.",
};

export default function StudioPage() {
  return <StudioApp />;
}
