import sampleIndex from "../sample-index.json";
import type { SampleInfo } from "../types.ts";
import { DEFAULT_SAMPLE } from "./site.ts";

// Written by scripts/build-file-samples.ts from scripts/file-samples.json, and for the earlier samples
// by scripts/build_index.py from scripts/samples.json and datasets/manifest.json.
const allSamples = sampleIndex as unknown as SampleInfo[];

export const sampleByName = (name: string | null | undefined) =>
  allSamples.find((s) => s.name === name) ?? allSamples.find((s) => s.name === DEFAULT_SAMPLE) ?? allSamples[0];

export const short = (sha: string) => sha.slice(0, 7);
