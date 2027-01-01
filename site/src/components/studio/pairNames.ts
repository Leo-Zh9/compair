import { browserFormats } from "../../formats/registry.ts";

const endings = browserFormats.filter((format) => !format.fullNames).flatMap((format) => format.extensions);
const EXTENSION = new RegExp(`\\.(${[...endings, "brp"].join("|")})$`, "i");

/** What the files are called until someone names them. */
export const BEFORE = "Before";
export const versionLabel = (index: number, count: number) => count > 1 ? `Version ${index + 1}` : "After";

/** Two file names in short: what they share once, then how they differ. */
export function pairNames(base: string, head: string): { name: string; detail: string } {
  const [old, now] = [base, head].map((name) => name.replace(EXTENSION, "").trim());
  if (old.toLowerCase() === now.toLowerCase()) return { name: old, detail: "old → new" };
  const [a, b] = [old, now].map((name) => name.split(/(?<=[-_ ])/));
  let shared = 0;
  while (shared < Math.min(a.length, b.length) - 1 && a[shared].toLowerCase() === b[shared].toLowerCase()) shared++;
  const name = a.slice(0, shared).join("").replace(/[-_ ]+$/, "");
  return name ? { name, detail: `${a.slice(shared).join("")} → ${b.slice(shared).join("")}` } : { name: old, detail: `→ ${now}` };
}
