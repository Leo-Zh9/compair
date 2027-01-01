import type { Entry } from "../entries.ts";
import { matchJoints, matchShapes } from "../robot.ts";
import { isMjcf, matchMjcf, mjcf } from "./mjcf.ts";

// An XML file can also hold a URDF.
export const entry: Entry = {
  robots: { xml: { read: mjcf, match: (a, b) => (isMjcf(a) || isMjcf(b) ? matchMjcf(a, b) : matchShapes(a, matchJoints(a, b))) } },
};
