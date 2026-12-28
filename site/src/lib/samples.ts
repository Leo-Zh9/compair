import sampleIndex from "../sample-index.json";
import type { SampleInfo } from "../types.ts";
import { DEFAULT_SAMPLE } from "./site.ts";

// Written by scripts/build_index.py from scripts/samples.json and datasets/manifest.json.
// Adding a sample: a line in samples.json, then scripts/build-samples.sh <name>.
const allSamples = sampleIndex as unknown as SampleInfo[];
// Old sample URLs remain valid even when they leave the showcase.
export const SAMPLES = ["jubilee-groovemount", "stealthburner-cw2", "voron-tap-r6-r8"]
  .map(name => allSamples.find(sample => sample.name === name)!);

export const exactSample = (name: string) => allSamples.find(s => s.name === name);

export const sampleByName = (name: string | null | undefined) =>
  allSamples.find((s) => s.name === name) ?? allSamples.find((s) => s.name === DEFAULT_SAMPLE) ?? allSamples[0];

export const short = (sha: string) => sha.slice(0, 7);
