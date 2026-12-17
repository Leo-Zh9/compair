import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

const description =
  "Review CAD, mesh and robot changes before merge. Datum compares geometry, part placement and quantities, then reports the result on GitHub pull requests.";
const title = "Datum — CAD change review";
const image = `${SITE_URL}media/preview.png`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: title, template: "%s · Datum" },
  description,
  alternates: { canonical: SITE_URL },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "Datum",
    title,
    description,
    images: [{ url: image, width: 1200, height: 630, alt: "The Clockwork2 assembly with its reshaped latch in orange." }],
  },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
