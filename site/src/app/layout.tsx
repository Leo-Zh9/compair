import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { Tooltip } from "@/components/Tooltip";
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
// Focus rings show from the first Tab or arrow key to the next click. A page opened with the keyboard keeps them.
const FOCUS_SCRIPT = `(function(){var d=document.documentElement.dataset,k="compair:keyboard",s;try{s=sessionStorage}catch(e){s={}}
function keyboard(on){if(on){delete d.pointer;s[k]="1"}else{d.pointer="";delete s[k]}}
function key(e){if(/^(Tab|Arrow)/.test(e.key))keyboard(true)}
keyboard(s[k]);addEventListener("pointerdown",function(){keyboard(false)},true);addEventListener("keydown",key,true);addEventListener("keyup",key,true)})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: FOCUS_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-bg text-fg antialiased">{children}<Tooltip /></body>
    </html>
  );
}
