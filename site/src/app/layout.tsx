import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { pageMetadata } from "@/lib/discovery";
import "./globals.css";

export const metadata: Metadata = {
  ...pageMetadata("home"),
  // A preview or shared view has details in its address.
  referrer: "strict-origin",
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

const THEME_INIT_SCRIPT = `(function(){try{var p=location.pathname;if(p!=="/"&&p!=="/studio"&&p.indexOf("/studio/")!==0)return;var r=localStorage.getItem("compair:prefs:v1");var t=r&&JSON.parse(r).theme==="dark"?"dark":"light";var d=document.documentElement;d.dataset.studioTheme=t;d.style.backgroundColor=t==="dark"?"#111317":"#F4F3EE";d.style.colorScheme=t;}catch(e){}})();`;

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
