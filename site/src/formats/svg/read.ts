import type { Entry } from "../entries.ts";
import { xmlText } from "../text.ts";
import { svgReader } from "./svg.ts";

export const entry: Entry = { drawings: { svg: (bytes) => svgReader(xmlText(bytes)) } };
