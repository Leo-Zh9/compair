import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

const description =
  "Compare two revisions of a STEP assembly: which parts were added, removed, reshaped or moved, and how the bill of materials changed. Real samples from open hardware, or your own files in the browser.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "datum: what changed in my CAD?", template: "%s · datum" },
  description,
  alternates: { canonical: SITE_URL },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "datum",
    title: "What changed in my CAD?",
    description:
      "datum compares two exports of a STEP assembly and shows which parts were added, removed, reshaped or moved. Try it on real revisions from open hardware, or on your own files in the browser.",
    images: [
      {
        url: `${SITE_URL}media/preview.png`,
        width: 1200,
        height: 630,
        alt: "A Voron Stealthburner extruder in 3D with the reshaped latch highlighted, next to the list of changes.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "What changed in my CAD?",
    description: "Compare two exports of a STEP assembly: added, removed, reshaped and moved parts, and the BOM difference.",
    images: [`${SITE_URL}media/preview.png`],
  },
};

export const viewport: Viewport = {
  themeColor: "#0a0a0a",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
