import { inject, pageview, type BeforeSendEvent } from "@vercel/analytics";
import { OLD_SITE_URLS, SITE_URL } from "./site.ts";

// Every page name that can leave the browser. Only a sample, or a state with its own address in the
// address bar, is a page. A click, a window or an error that leaves the address alone is not: the plan
// has no custom events, and page views must not stand in for them.
export const pages = [
  "/",
  "/setup",
  "/docs",
  "/compare/files",
  "/compare/own-files",
  "/compare/pull-request",
  "/compare/sample/doomcube-frame",
  "/compare/sample/gantry-review",
  "/compare/sample/jubilee-groovemount",
  "/compare/sample/robot-arm",
  "/compare/sample/stealthburner-cw2",
  "/compare/sample/stealthchanger-sb-backplate",
  "/compare/sample/voron-tap-r6-r8",
  "/studio/files",
  "/studio/own-files",
  "/studio/pull-request",
  "/studio/sample/doomcube-frame",
  "/studio/sample/gantry-3way",
  "/studio/sample/gantry-review",
  "/studio/sample/jubilee-groovemount",
  "/studio/sample/robot-arm",
  "/studio/sample/stealthburner-cw2",
  "/studio/sample/stealthchanger-sb-backplate",
  "/studio/sample/voron-tap-r6-r8",
] as const;
export type Page = (typeof pages)[number];

// The script reads the address bar, where previews carry repository names. Only the name of a
// known page is kept, and an address that is not one is not sent.
export function onlyPage(event: BeforeSendEvent): BeforeSendEvent | null {
  if (event.type !== "pageview" || !URL.canParse(event.url)) return null;
  const { pathname } = new URL(event.url);
  const page = pages.find((name) => name === pathname);
  return page ? { type: "pageview", url: new URL(page, SITE_URL).href } : null;
}

// The script also sends document.referrer, which onlyPage never sees. GitHub gives the whole
// address of a public pull request there. This keeps the name of the site or app.
function shortenReferrer() {
  if (!document.referrer) return true;
  try {
    const { protocol, host } = new URL(document.referrer);
    const value = host && `${protocol}//${host}/`;
    Object.defineProperty(document, "referrer", { value });
    return document.referrer === value;
  } catch {
    return false;
  }
}

// Called when a page opens. One that repeats with no other in between counts once.
let last: Page | undefined;
export function seen(page: Page) {
  if (![SITE_URL, ...OLD_SITE_URLS].includes(location.origin + "/") || page === last) return;
  if (!last) {
    if (!shortenReferrer()) return;
    // Vercel sets the address of the script, on this site, when it builds.
    inject(
      { mode: "production", disableAutoTrack: true, beforeSend: onlyPage },
      process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG,
    );
  }
  last = page;
  pageview({ route: page, path: page });
}
