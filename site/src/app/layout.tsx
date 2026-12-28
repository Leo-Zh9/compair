import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { pageMetadata } from "@/lib/discovery";
import { themeInitScript } from "@/lib/themeInit";
import "./globals.css";
import "./visual-tokens.css";

export const metadata: Metadata = {
  ...pageMetadata("home"),
  // A preview or shared view has details in its address.
  referrer: "strict-origin",
};

const THEME_INIT_SCRIPT = themeInitScript(process.env.NEXT_PUBLIC_BASE_PATH ?? "");

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
