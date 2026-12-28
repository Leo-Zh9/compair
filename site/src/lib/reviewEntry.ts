import { kind } from "../formats/settings.ts";
import { parsePreview, pairPreview } from "./githubPreview.ts";
import { STUDIO_SAMPLES } from "../components/studio/studioSamples.ts";

export type ReviewEntry = { mode: "studio" | "pair" } | { mode: "error"; message: string };

// The two viewers have distinct public view-state schemas. Old camera, part,
// and file-pair links must be interpreted by the reviewer that wrote them.
const pairState = ["view", "tab", "change", "part", "only", "held", "pos", "solid", "unlinked", "baseCam", "headCam", "wipeCam", "overlayCam", "rev", "pair", "units", "source", "setup"];
const nativeState = ["layout", "mode", "fade", "sync", "v", "sel", "names"];

/** Resolve the Studio URL without downloading files or selecting a different pair. */
export function resolveReviewEntry(search: string, fragment: string, oldSampleExists: (name: string) => boolean): ReviewEntry {
  const q = new URLSearchParams(search);
  const h = new URLSearchParams(fragment.replace(/^#/, ""));
  const pair = q.get("review") === "pair";
  const legacy = pairState.some(key => q.has(key) || h.has(key));
  if (q.has("review") && !pair) return { mode: "error", message: "Unknown review type." };
  if (q.has("preview")) {
    if (q.get("preview") !== "1" || q.has("sample") || q.has("files")) return { mode: "error", message: "Invalid GitHub preview link." };
    try {
      const preview = parsePreview(h);
      if (pair || legacy) return { mode: "pair" };
      // Previously shared native view state on a selected model remains native.
      if (kind(preview.files[preview.index].next) === "model" && nativeState.some(key => q.has(key))) return { mode: "studio" };
      return { mode: pairPreview(preview) ? "pair" : "studio" };
    } catch {
      return { mode: "error", message: "Invalid GitHub preview link." };
    }
  }
  if (q.has("sample")) {
    const sample = q.get("sample")!;
    const native = STUDIO_SAMPLES.some(s => s.id === sample);
    const old = oldSampleExists(sample);
    if (!native && !old) return { mode: "error", message: "This sample does not exist." };
    if (pair || legacy || !native) return old ? { mode: "pair" } : { mode: "error", message: "This sample has no two-file review." };
  }
  return { mode: pair || legacy ? "pair" : "studio" };
}
