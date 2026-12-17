import type { Metadata } from "next";
import { CompareApp } from "@/components/app/CompareApp";
import { SITE_URL } from "@/lib/site";

export const metadata: Metadata = {
  title: { absolute: "Datum — CAD change review" },
  alternates: { canonical: SITE_URL },
};

export default function Home() {
  return <CompareApp home />;
}
