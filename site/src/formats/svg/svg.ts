// Read an SVG as a laser program does: outlines in millimeters, sorted by color. Scripts do not run, and nothing
// outside the file is opened. What cannot be read exactly is counted or refused.
import type { Drawing, Point } from "../entities.ts";
import { sheetPlace, type Sheet } from "../sheet.ts";
import { strokeDrawing, tooMany } from "../strokeDrawing.ts";
import { at, identity, moved, rectStroke, roundStroke, times, type Matrix, type Stroke } from "../strokes.ts";
import { isReal, isShare, lengthOf, numbersOf, strokesOf, transformOf } from "../svgPath.ts";
import { lookOf, paintOf, plainLook, stylesOf, type Look } from "./svgStyle.ts";
import { Unsupported } from "../unsupported.ts";
import { readXml, type Tag } from "../xml.ts";

type Box = { width: number; height: number };
type Where = { matrix: Matrix; look: Look; layer: string; hidden: boolean; box: Box; id: string; uses: Tag[] };

const silent = new Set(("defs style title desc metadata linearGradient radialGradient pattern marker clipPath mask filter symbol view " +
  "font font-face color-profile cursor solidcolor").split(" "));
const counted = new Map(Object.entries({
  script: "script", foreignObject: "embedded object", animate: "animation", animateTransform: "animation",
  animateMotion: "animation", animateColor: "animation", set: "animation",
}));
const effects = [["clip-path", "clip"], ["mask", "mask"], ["filter", "filter"]];
const maxWork = 200_000; // elements, with the copies that use makes
const maxUses = 32; // one within another

function viewBoxOf(text: string | undefined) {
  if (text === undefined) return undefined;
  const [x, y, width, height, ...more] = numbersOf(text, "viewBox");
  if (more.length || !(width > 0 && height > 0)) throw new Error("Invalid SVG. The viewBox cannot be read. Export the drawing again.");
  return { x, y, width, height };
}

// From the units inside a frame to those around it. An uneven scale is only made when the file asks for it.
function fitted({ width, height }: Box, tag: Tag): Matrix {
  const view = viewBoxOf(tag.a.viewBox);
  if (!view) return identity;
  const [, none, x = "Mid", y = "Mid", how] =
    /^\s*(?:(none)|x(Min|Mid|Max)Y(Min|Mid|Max))?(?:\s+(meet|slice))?\s*$/.exec(tag.a.preserveAspectRatio ?? "") ?? [];
  let [across, down] = [width / view.width, height / view.height];
  if (!none) across = down = how === "slice" ? Math.max(across, down) : Math.min(across, down);
  const share = { Min: 0, Mid: 0.5, Max: 1 } as Record<string, number>;
  return [across, 0, 0, down,
    (width - view.width * across) * (none ? 0 : share[x]) - view.x * across,
    (height - view.height * down) * (none ? 0 : share[y]) - view.y * down];
}

const wordsOf = (tag: Tag): string => tag.text + tag.children.map(wordsOf).join(" ");
const paired = (values: number[]) => Array.from({ length: values.length >> 1 }, (_, i): Point => [values[2 * i], values[2 * i + 1]]);

export function svgReader(text: string) {
  const root = readXml(text, "svg", "This file is not an SVG drawing. Choose an SVG, or give the file its right extension.");
  const byId = new Map<string, Tag>(), sheets: string[] = [];
  const index = (tag: Tag) => {
    if (tag.a.id && !byId.has(tag.a.id)) byId.set(tag.a.id, tag);
    if (tag.name === "style") sheets.push(tag.text);
    tag.children.forEach(index);
  };
  index(root);
  const styles = stylesOf(sheets);
  if (root.a.transform) throw new Unsupported("The SVG turns or scales its whole page. Save it as a plain SVG.");

  const { look: top, own } = lookOf(root, styles, plainLook, true), view = viewBoxOf(root.a.viewBox);
  const [width, height] = [own.width ?? root.a.width, own.height ?? root.a.height].map((size) => (isShare(size) ? undefined : size));
  // A side without a size follows from the other one. Without both, a unit of the viewBox is a pixel.
  const ratio = view ? view.width / view.height : 1, unsized = { width: view?.width ?? 0, height: view?.height ?? 0 };
  const box: Box = {
    width: width !== undefined ? lengthOf(width, 0) : height !== undefined ? lengthOf(height, 0) * ratio : unsized.width,
    height: height !== undefined ? lengthOf(height, 0) : width !== undefined ? lengthOf(width, 0) / ratio : unsized.height,
  };
  if (view && !(box.width > 0 && box.height > 0)) throw new Unsupported("The SVG has a page without a size.");
  const real = isReal(width ?? height) && isReal(height ?? width);
  const perInch = !real && /<!--\s*Generator: Adobe Illustrator/.test(text.slice(0, 5000)) ? 72 : 96, scale = 25.4 / perInch;

  return (sheet?: Sheet, placeless = false, page = +(box.height * scale).toFixed(6)): Drawing => {
    const drawing = strokeDrawing(placeless);
    let work = 0, n = 0;
    if (styles.unread) drawing.skip("style rule", styles.unread);
    if (text.includes("<?xml-stylesheet")) drawing.skip("outside style sheet");

    function draw(tag: Tag, where: Where) {
      if (++work > maxWork) throw new Error(tooMany);
      const { name, a } = tag;
      if (silent.has(name)) return;
      const other = counted.get(name);
      if (other) return drawing.skip(other);
      const { look, own } = lookOf(tag, styles, where.look);
      const layer = a["inkscape:groupmode"] === "layer" && a["inkscape:label"] ? a["inkscape:label"].trim() : where.layer;
      const matrix = times(where.matrix, transformOf(a.transform)), { box } = where;
      const inside: Where = { ...where, matrix, look, layer, hidden: where.hidden || own.display === "none" };
      const number = ++n, id = where.id + (a.id || "#" + number);
      const x = (key: string, otherwise = 0) => lengthOf(a[key], box.width, otherwise),
        y = (key: string, otherwise = 0) => lengthOf(a[key], box.height, otherwise);
      const size = (value: number) => {
        if (value < 0) throw new Error("Invalid SVG. A shape has a negative size. Export the drawing again.");
        return value;
      };
      if (!inside.hidden) for (const [key, noun] of effects) if (own[key] && own[key] !== "none") drawing.skip(noun);

      if (["svg", "g", "a"].includes(name)) {
        if (name === "svg") frame(tag, inside, [x("x"), y("y")], { width: x("width", box.width), height: y("height", box.height) });
        else tag.children.forEach((child) => draw(child, inside));
        return;
      }
      if (name === "use") {
        const link = a.href ?? "";
        if (!link.startsWith("#")) throw new Unsupported("The SVG uses shapes from another file. Save it with all shapes in one file.");
        const target = byId.get(link.slice(1));
        if (!target) throw new Error("Invalid SVG. It uses a shape that is missing. Export the drawing again.");
        if (where.uses.includes(target) || where.uses.length >= maxUses) throw new Error("Invalid SVG. A shape is placed inside itself, or too deep. Export the drawing again.");
        const placed: Where = { ...inside, id: id + "/", uses: [...where.uses, target] };
        const corner: Point = [x("x"), y("y")];
        if (target.name !== "symbol" && target.name !== "svg") return draw(target, { ...placed, matrix: times(matrix, [1, 0, 0, 1, ...corner]) });
        const { look, own } = lookOf(target, styles, placed.look);
        const hidden = placed.hidden || own.display === "none";
        return frame(target, { ...placed, look, hidden }, corner, { width: x("width", box.width), height: y("height", box.height) });
      }

      const invisible = inside.hidden || /^(?:hidden|collapse)$/.test(look.visibility);
      if (name === "text" || name === "flowRoot" || name === "image") {
        if (invisible) return drawing.skip("hidden object");
        const first = [tag, ...tag.children].find((one) => one.a.x !== undefined || one.a.y !== undefined) ?? tag;
        const [left, above] = [lengthOf(first.a.x?.trim().split(/[\s,]+/)[0], box.width), lengthOf(first.a.y?.trim().split(/[\s,]+/)[0], box.height)];
        const [w, h] = name === "image" ? [x("width"), y("height")] : [0, 0];
        const spots = ([[left, above], [left + w, above], [left, above + h]] as Point[]).map((p) => at(matrix, p));
        const said = name === "image" ? a.href ?? "" : wordsOf(tag).replace(/\s+/g, " ").trim();
        return drawing.leave(name === "image" ? "image" : "text", layer, said, spots);
      }

      const strokes = ((): Stroke[] => {
        if (name === "path") return strokesOf(a.d ?? "");
        if (name === "line") return [{ from: [x("x1"), y("y1")], segments: [{ to: [x("x2"), y("y2")] }], closed: false }];
        if (name === "polyline" || name === "polygon") {
          const values = numbersOf(a.points ?? "", "list of points"), [from, ...rest] = paired(values);
          if (values.length % 2) throw new Error("Invalid SVG. A list of points cannot be read. Export the drawing again.");
          return from ? [{ from, segments: rest.map((to) => ({ to })), closed: name === "polygon" }] : [];
        }
        if (name === "circle" || name === "ellipse") {
          const r = a.r === undefined ? 0 : size(lengthOf(a.r, Math.hypot(box.width, box.height) / Math.SQRT2));
          const [rx, ry] = name === "circle" ? [r, r] : [size(x("rx", y("ry"))), size(y("ry", x("rx")))];
          return [roundStroke([x("cx"), y("cy")], rx, ry)];
        }
        if (name === "rect") {
          const [w, h] = [size(x("width")), size(y("height"))];
          const [rx, ry] = [size(x("rx", y("ry"))), size(y("ry", x("rx")))];
          const [left, top] = [x("x"), y("y")];
          if (!w || !h) return [{ from: [left, top], segments: [], closed: false }];
          return [rectStroke(left, top, w, h, Math.min(rx, w / 2), Math.min(ry, h / 2))];
        }
        throw new Unsupported("The SVG has an element that is not supported. Save it as a plain SVG with paths.");
      })();
      const paint = paintOf(look, name === "line");
      if (invisible || !paint) return drawing.skip("hidden object");
      if (look.marker !== "none" && /^(?:path|line|polyline|polygon)$/.test(name)) drawing.skip("line marker");
      // The color is always part of the name, because it decides how a shape is cut.
      drawing.add(name, id, layer ? `${layer} (${paint})` : paint, strokes.map((stroke) => moved(stroke, matrix)));
    }
    function frame(tag: Tag, where: Where, [x, y]: Point, size: Box) {
      const own = { width: lengthOf(tag.a.width, where.box.width, size.width), height: lengthOf(tag.a.height, where.box.height, size.height) };
      const box = tag.name === "symbol" || where.uses.length ? size : own, view = viewBoxOf(tag.a.viewBox);
      const matrix = [[1, 0, 0, 1, x, y], fitted(box, tag)].reduce(times, where.matrix);
      for (const child of tag.children) draw(child, { ...where, matrix, box: view ?? box });
    }

    // An SVG counts downward from the upper left corner of its page, and a drawing upward.
    const upright: Matrix = [scale, 0, 0, -scale, 0, page];
    const matrix = [...(sheet ? [sheetPlace(sheet).matrix] : []), upright, fitted(box, root)].reduce(times);
    const where: Where = { matrix, look: top, layer: "", hidden: own.display === "none", box: view ?? box, id: "", uses: [] };
    for (const child of root.children) draw(child, where);
    return {
      ...drawing.done("SVG outlines in millimeters, counted from the lower left corner of the page. Shapes match by geometry, then by ID, then by position. The preview uses a fixed stroke width. Line widths, dashes, opacity and fonts are not compared."),
      page,
      ...(!real && { perInch }),
    };
  };
}
