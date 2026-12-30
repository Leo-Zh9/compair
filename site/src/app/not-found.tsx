import type { Metadata } from "next";
import { MissingPage } from "@/components/MissingPage";
import { SITE_NAME } from "@/lib/site";

export const metadata: Metadata = { title: "Page not found | " + SITE_NAME };

export default function NotFound() {
  return <MissingPage />;
}
