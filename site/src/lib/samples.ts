import sampleIndex from "../sample-index.json";
import type { SampleInfo } from "../types.ts";
import { DEFAULT_SAMPLE } from "./site.ts";

// Written by scripts/build_index.py from scripts/samples.json and datasets/manifest.json.
// Adding a sample: a line in samples.json, then scripts/build-samples.sh <name>.
export const SAMPLES = sampleIndex as unknown as SampleInfo[];

export const sampleByName = (name: string | null | undefined) =>
  SAMPLES.find((s) => s.name === name) ?? SAMPLES.find((s) => s.name === DEFAULT_SAMPLE) ?? SAMPLES[0];

export const short = (sha: string) => sha.slice(0, 7);
