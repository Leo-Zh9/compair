import { parsePreview } from "./githubPreview.ts";
import { STUDIO_SAMPLES } from "../components/studio/studioSamples.ts";

/** Why an address opens no review, without downloading anything. */
export function entryError(search: string, fragment: string): string | null {
  const q = new URLSearchParams(search);
  if (q.has("review") && q.get("review") !== "pair") return "Unknown review type.";
  if (q.has("preview")) {
    if (q.get("preview") !== "1" || q.has("sample") || q.has("files")) return "Invalid GitHub preview link.";
    try {
      parsePreview(new URLSearchParams(fragment.replace(/^#/, "")));
    } catch {
      return "Invalid GitHub preview link.";
    }
  }
  if (q.has("sample") && !STUDIO_SAMPLES.some(s => s.id === q.get("sample"))) return "This sample does not exist.";
  return null;
}
