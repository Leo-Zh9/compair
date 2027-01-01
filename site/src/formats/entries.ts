import type { Document } from "./records.ts";
import type { Parsed } from "../approx/diff.ts";
import type { Run } from "./compare.ts";
import type { Drawing } from "./entities.ts";
import type { Sheet } from "./sheet.ts";
import * as readers from "./readers.ts";

// What read.ts in the folder of a type gives to the comparison. Models, robots and drawings go by extension.
export type Entry = {
  models?: Record<string, (bytes: Uint8Array, scale: number) => Parsed>;
  robots?: Record<string, { read: (text: string) => Document; match: (a: Document, b: Document) => Document }>;
  drawings?: Record<string, (bytes: Uint8Array) => (sheet?: Sheet, placeless?: boolean, page?: number) => Drawing>;
  pairs?: Record<string, (run: Run) => ReturnType<Run>>; // by family. It is called once for each comparison, so what it keeps is not seen by the next one
};

const entries: Entry[] = Object.values(readers).map(({ entry }) => entry);
export const modelReaders: NonNullable<Entry["models"]> = Object.assign({}, ...entries.map((entry) => entry.models));
export const robotReaders: NonNullable<Entry["robots"]> = Object.assign({}, ...entries.map((entry) => entry.robots));
export const drawingReaders: NonNullable<Entry["drawings"]> = Object.assign({}, ...entries.map((entry) => entry.drawings));
export const pairReaders: NonNullable<Entry["pairs"]> = Object.assign({}, ...entries.map((entry) => entry.pairs));
