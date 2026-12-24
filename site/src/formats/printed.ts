import { byName, count } from "./remarks.ts";
import { areaOf } from "./spread.ts";
import { MADE_UP, normaliseName, type Parsed, type ParsedPart } from "../approx/diff.ts";
import type { Remark, Scene } from "../types.ts";

const nameOf = ({ path }: ParsedPart) => path.map(normaliseName).map((name) => (MADE_UP.test(name) ? "" : name)).join("\n");
const middleOf = ({ positions: p }: ParsedPart) => [0, 1, 2].map((k) => (p.reduce((sum, v, i) => (i % 3 === k ? sum + v : sum), 0) / (p.length / 3)).toFixed(1));
const describe = ({ parts }: Parsed) => parts.map((p) => ({ off: !!p.off, name: nameOf(p), spot: [...middleOf(p), areaOf(p).toPrecision(3)].join() }));
const repeated = (keys: string[]) => keys.filter((key, i, all) => i && all[i - 1] === key);

// The parts that a slicer has switched off. They stay in the view and the list. Only a 3MF has this setting.
// A file is counted before its parts can be joined to one.
export function notPrinted(a: Parsed, b: Parsed, has: [boolean, boolean]) {
  const [old, now] = [a, b].map(({ parts }, i) => ({ all: parts.length, off: parts.filter((p) => p.off).length, where: i ? "new" : "old" }));
  const say = ({ off, all }: typeof old) => (off ? `${off} of ${count(all, "part")}` : "none");
  const sides = [old, now].filter((_, i) => has[i]).sort((x, y) => Number(!x.off) - Number(!y.off));
  const which = say(old) === say(now) ? ` in both files: ${say(now)}` : ": " + sides.map((side) => `${say(side)} in the ${side.where} file`).join(", ");
  const total = (differs: boolean, doubt = ""): Remark =>
    ({ kind: "not_printed", text: `Set to not print${which}.${doubt} Such parts are still compared, shown and counted like the others.`, differs });
  return ({ pairs, base, head }: Scene): Remark[] => {
    if (!old.off && !now.off) return [];
    if (!has[0] || !has[1]) return [total(false)];
    const [before, after] = [a, b].map(describe);
    const twice = new Set([before, after].flatMap((all) => repeated(all.map((p) => p.name).sort())));
    const all = pairs.map(([i, j]) => ({ one: before[i], two: after[j], stood: !base[i].s, shown: head[j], switched: before[i].off !== after[j].off }));
    // Two copies at one place can be written in another order. Then one seems to be switched off and the other one on.
    const waiting = new Map<string, typeof all>();
    for (const pair of all.filter(({ switched }) => switched)) {
      const { one, two } = pair, here = waiting.get(one.spot) ?? [];
      const i = here.findIndex((other) => other.two.off !== two.off && (other.one.name === one.name || other.two.name === two.name));
      if (i < 0) waiting.set(one.spot, [...here, pair]);
      else pair.switched = here.splice(i, 1)[0].switched = false;
    }
    // A pair is certain when it stood still, or when nothing else has its name.
    const certain = all.filter(({ one, two, stood }) => stood || (one.name === two.name && !twice.has(one.name)));
    const known = new Set(certain.flatMap(({ one, two }) => [one, two]));
    const [came, went] = [after, before].map((parts) => parts.filter((p) => !known.has(p)));
    // A copy from elsewhere can stand where another one was, as in a row that went one place on.
    const others = new Set([...came, ...went].map((p) => p.name));
    const sure = certain.filter(({ one, two, switched }) => switched && !others.has(one.name) && !others.has(two.name));
    const said = ["no longer", "now"].flatMap((word, on): Remark[] => {
      const found = sure.filter(({ two }) => two.off === !on).map(({ shown }) => ({ name: shown.unnamed ? "" : shown.name, mm: 0 }));
      const parts = pairs.length > 1 && found.some(({ name }) => name) && { parts: byName(found) };
      return found.length ? [{ kind: "not_printed", text: `${count(found.length, "part")} ${found.length === 1 ? "is" : "are"} ${word} printed.`, differs: true, ...parts }] : [];
    });
    const settings = new Set(came.map((p) => p.off + p.name));
    const possible = sure.length < all.filter((pair) => pair.switched).length || went.some((p) => settings.has(!p.off + p.name));
    return [...said, total(old.off !== now.off, possible ? " For some parts, such as copies that moved, it is not known whether they were switched off or on." : "")];
  };
}
