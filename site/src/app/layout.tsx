import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import logo from "@/components/logo.json";
import { SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/site";
import "./globals.css";

const description =
  "See which parts moved, changed shape or changed in number between two CAD revisions, in your browser or on a GitHub pull request.";
const title = SITE_TITLE;
const image = `${SITE_URL}media/preview.png?v=${logo.hash}`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title,
  description,
  // a preview or shared view has details in its address
  referrer: "strict-origin",
  alternates: { canonical: SITE_URL },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: SITE_NAME,
    title,
    description,
    images: [{ url: image, width: 1200, height: 630, alt: SITE_NAME }],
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
