import type { Entry } from "../entries.ts";
import { xmlText } from "../text.ts";
import { lightburnReader } from "./lightburn.ts";

const read = (bytes: Uint8Array) => lightburnReader(xmlText(bytes));
export const entry: Entry = { drawings: { lbrn2: read, lbrn: read } };
