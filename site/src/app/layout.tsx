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

const THEME_INIT_SCRIPT = `(function(){var p=location.pathname,b=document.currentScript&&document.currentScript.getAttribute("data-base-path")||"";if(b){if(p===b)p="/";else if(p.indexOf(b+"/")===0)p=p.slice(b.length);else return;}if(p!=="/"&&p!=="/docs"&&p!=="/docs/"&&p!=="/studio"&&p.indexOf("/studio/")!==0&&p!=="/compare"&&p.indexOf("/compare/")!==0)return;var t="light";try{var r=localStorage.getItem("compair:prefs:v1");if(r&&JSON.parse(r).theme==="dark")t="dark";}catch(e){t="light";}var d=document.documentElement;d.dataset.studioTheme=t;d.style.backgroundColor=t==="dark"?"#050505":"#F4F3EE";d.style.colorScheme=t;})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script data-base-path={(process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "")} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
