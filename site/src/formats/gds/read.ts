import type { Entry } from "../entries.ts";
import { records } from "../records.ts";
import { compareCounts, remark } from "../remarks.ts";
import { gds } from "./gds.ts";
import { compareLayouts } from "./gdsChanges.ts";
import { drawLayouts } from "./gdsDraw.ts";

export const entry: Entry = {
  pairs: {
    layout: (run) => run(({ bytes }) => gds(bytes), (a, b) => {
      const result = records(...drawLayouts(a, b, compareLayouts(a, b))), left = compareCounts(a.left, b.left);
      if (left) remark(result.report, left);
      result.scene.flat = true;
      return result;
    }),
  },
};
