// What an SVG says about the colors and the visibility of its shapes, in attributes and in simple style sheets.
import { Color } from "three";
import { Unsupported } from "../unsupported.ts";
import type { Tag } from "../xml.ts";

type Rule = { rank: number; name: string; value: string; selector: string[] };
export type Look = { stroke: string; fill: string; color: string; visibility: string; marker: string };
export const plainLook: Look = { stroke: "none", fill: "black", color: "black", visibility: "visible", marker: "none" };
export type Styles = { rules: Map<string, Rule[]>; unread: number };

const looks = /^(?:stroke|fill|color|display|visibility|clip-path|mask|filter|marker(?:-start|-mid|-end)?)$/;
const places = /^(?:transform(?:-.*)?|translate|rotate|scale|zoom|offset(?:-.*)?|x|y|cx|cy|r|rx|ry|d|width|height)$/;
const inCss = "The SVG places or sizes shapes with CSS, which is not read. Save it as a plain SVG with attributes.";

const declared = (text: string, rank: number, selector: string[]): Rule[] => text.split(";").flatMap((one) => {
  const colon = one.indexOf(":");
  if (colon < 0) return [];
  const value = one.slice(colon + 1).trim(), bare = value.replace(/!\s*important$/i, "").trim();
  return [{ rank: rank + (bare === value ? 0 : 1e6), name: one.slice(0, colon).trim().toLowerCase(), value: bare, selector }];
});

// Only elements, classes and IDs can be looked up without a browser. Another selector, or a rule within an
// at-rule, is counted when it has colors, and refused when it can move or hide a shape.
export function stylesOf(sheets: string[]): Styles {
  const rules: Styles["rules"] = new Map();
  let unread = 0;
  const other = (text: string) => {
    const names = [...text.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:/g)].map(([, name]) => name.toLowerCase());
    if (names.some((name) => places.test(name) || /^(?:display|visibility)$/.test(name))) throw new Unsupported(inCss);
    if (names.some((name) => looks.test(name))) unread++;
  };
  for (const sheet of sheets) {
    const text = sheet.replace(/\/\*[\s\S]*?(?:\*\/|$)|<!--|-->/g, " ");
    for (let from = 0; ; ) {
      const open = text.indexOf("{", from);
      const head = text.slice(from, open < 0 ? undefined : open).split(";");
      unread += head.filter((one) => /^\s*@import\b/i.test(one)).length;
      if (open < 0) break;
      let end = open + 1;
      for (let depth = 1; end < text.length && depth; end++) depth += text[end] === "{" ? 1 : text[end] === "}" ? -1 : 0;
      const body = text.slice(open + 1, end - 1), selectors = head.at(-1)!.trim();
      from = end;
      if (/^@font-face\b/i.test(selectors)) continue;
      for (const selector of selectors.startsWith("@") ? [selectors] : selectors.split(",")) {
        const parts = /^(?:\*|[\w-]+)?(?:[.#][\w-]+)*$/.test(selector.trim()) ? selector.trim().match(/[.#]?[\w-]+|\*/g) : null;
        if (!parts) {
          other(body);
          continue;
        }
        const rank = parts.reduce((sum, part) => sum + (part[0] === "#" ? 1e4 : part[0] === "." ? 100 : part === "*" ? 0 : 1), 0);
        const key = parts.at(-1)!;
        if (!rules.has(key)) rules.set(key, []);
        rules.get(key)!.push(...declared(body, rank, parts));
      }
    }
  }
  return { rules, unread };
}

const shapes = /^(?:path|rect|circle|ellipse|line|polyline|polygon|use|image|svg|symbol)$/;
export function lookOf(tag: Tag, { rules }: Styles, parent: Look, root = false) {
  const classes = (tag.a.class ?? "").split(/\s+/).filter(Boolean).map((name) => "." + name);
  const keys = new Set(["*", tag.name, ...classes, ...(tag.a.id ? ["#" + tag.a.id] : [])]);
  const found = [...keys].flatMap((key) => rules.get(key) ?? []).filter(({ selector }) => selector.every((part) => keys.has(part)));
  const own: Record<string, string> = {}, css = [...found.sort((a, b) => a.rank - b.rank), ...declared(tag.a.style ?? "", 1e5, [])];
  for (const [name, value] of Object.entries(tag.a)) if (looks.test(name)) own[name] = value;
  for (const { name, value } of css.sort((a, b) => a.rank - b.rank)) {
    const size = /^(?:width|height)$/.test(name);
    if (places.test(name) && !(root && size) && !/^(?:none|auto|normal)$/.test(value) && (shapes.test(tag.name) || !/^(?:x|y|cx|cy|r|rx|ry|d|width|height)$/.test(name)))
      throw new Unsupported(inCss);
    if (looks.test(name) || (root && size)) own[name] = value;
  }
  const take = (name: keyof Look, value: string | undefined) => (!value || /^(?:inherit|unset)$/i.test(value) ? parent[name] : value);
  const color = take("color", own.color),
    paint = (name: "stroke" | "fill") => take(name, own[name]).replace(/^currentcolor$/i, color);
  const marker = [own.marker, own["marker-start"], own["marker-mid"], own["marker-end"]].filter(Boolean);
  const look: Look = {
    stroke: paint("stroke"), fill: paint("fill"), color, visibility: take("visibility", own.visibility),
    marker: marker.length ? marker.find((one) => one !== "none") ?? "none" : parent.marker,
  };
  return { look, own };
}

// The same color written in another way is the same one. What is no plain color is kept as it is written.
function colorOf(written: string) {
  const text = written.toLowerCase().split(/(?:icc|device)-/)[0].trim();
  if (text === "none" || text === "transparent") return "";
  const plain = /^#(?:[\da-f]{3}|[\da-f]{6})$|^rgb\(\s*\d+%?\s*,\s*\d+%?\s*,\s*\d+%?\s*\)$/.test(text) || Object.hasOwn(Color.NAMES, text);
  return plain ? "#" + new Color(text).getHexString() : text;
}

// Laser programs sort shapes by color. Empty for a shape that is not painted at all.
export function paintOf({ stroke, fill }: Look, line: boolean) {
  const [outline, inside] = [colorOf(stroke), line ? "" : colorOf(fill)];
  return [outline, inside && "filled " + inside].filter(Boolean).join(", ");
}
