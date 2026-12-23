import { LABEL, type BOMLine } from "../types.ts";

// Whether two bills of materials say the same, whatever their order.
export function sameLines(a: BOMLine[], b: BOMLine[]) {
  const text = (lines: BOMLine[]) => JSON.stringify(lines.map((l) => JSON.stringify([l.name, l.base_qty, l.head_qty])).sort());
  return text(a) === text(b);
}

const REASON: Record<string, string> = {
  ...LABEL,
  "instance added": "a part was added",
  "instance removed": "a part was removed",
  "instance moved": "a part was moved",
  "instance moved in": "a part came from another assembly",
  "instance moved out": "a part went to another assembly",
};

// A report says why an assembly is affected as "name: reason". The reason is in the words of the page.
export function because(text: string) {
  const [, name = "", reason] = /^(.*: )?(.*)$/s.exec(text)!;
  return name + (Object.hasOwn(REASON, reason) ? REASON[reason] : reason);
}
