import type { Entry } from "../entries.ts";
import { matchSdf, sdf } from "./sdf.ts";

export const entry: Entry = { robots: { sdf: { read: sdf, match: matchSdf } } };
