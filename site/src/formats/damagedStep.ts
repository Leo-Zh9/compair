import { textOf } from "./stepText.ts";
import { Damaged } from "./unsupported.ts";

const codes = (text: string) => new TextEncoder().encode(text);
const [HASH, QUOTE, OPEN, COMMA, IS, SEMICOLON, SLASH, STAR] = codes("#'(,=;/*"), END = codes("end-iso-10303-21");

// What refers to shapes, their places, their units or the tree of the assembly, by the words in its type.
const SHAPE = /FACE|SHELL|SOLID|BREP|EDGE|VERTEX|LOOP|CURVE|PLANE|LINE|CIRCLE|ELLIPSE|HYPERBOLA|PARABOLA|VECTOR|PLACEMENT|TRANSFORMATION|SHAPE_REPRESENTATION|SHAPE_DEFINITION|DEFINITION_SHAPE|REPRESENTATION_RELATIONSHIP|REPRESENTATION_MAP|MAPPED|GEOMETRIC|LENGTH|CONVERSION|GLOBAL|USAGE|^PRODUCT(?:_DEFINITION(?:_FORMATION.*|_WITH.*)?)?$|^IFC(?:REL(?:AGGREGATES|CONTAINED|FILLS|NESTS|VOIDS)|SHAPEREPRESENTATION|PRODUCTDEFINITIONSHAPE|REPRESENTATIONMAP|BOOLEAN|.*PROFILEDEF|UNITASSIGNMENT)/;
const OTHER = /STYLE|(?<!RE)PRESENTATION|ANNOTATION|DRAUGHTING|TOLERANCE|DATUM|DIMENSION|CONSTRUCTIVE|IFCMATERIAL/;

// Where the blanks and comments end that begin here.
function skip(bytes: Uint8Array, i: number) {
  for (; i < bytes.length; i++) {
    if (bytes[i] === SLASH && bytes[i + 1] === STAR) for (i += 3; i < bytes.length && !(bytes[i - 1] === STAR && bytes[i] === SLASH); ) i++;
    else if (bytes[i] > 32) break;
  }
  return i;
}

// Some programs leave a color or a property without what it refers to, and everything else is there.
function shapesMissing(bytes: Uint8Array, missing: Set<number>) {
  for (const written of textOf(bytes).split(/;\s*(?:\/\*[^]*?\*\/\s*)*(?=#\d+\s*(?:=|\/\*))/)) {
    const entity = written.replace(/'[^']*'/g, "");
    if (!entity.match(/#\d+/g)?.some((ref) => missing.has(+ref.slice(1)))) continue;
    if (entity.toUpperCase().match(/[A-Z]\w*(?=\s*\()/g)?.some((type) => SHAPE.test(type) && !OTHER.test(type))) return true;
  }
  return false;
}

const numbers = (text: string) => [...text.replace(/'[^']*'/g, "").matchAll(/#0*(\d+)/g)].map(([, id]) => id);

// One line ties a part to its shape, and one gives a placement its place. Nothing names these lines, so when one is
// lost, no number is missing. What it was about is still there. The exact check has the same rules in damaged.py.
function untied(bytes: Uint8Array) {
  const text = textOf(bytes), tied = new Set<string>(), owners = new Set<string>(), whole = new Set<string>(), lost = new Set<string>();
  for (const [, line] of text.matchAll(/=\s*(?:SHAPE_DEFINITION|CONTEXT_DEPENDENT_SHAPE)_REPRESENTATION\s*\(([^;]*);/gi)) for (const id of numbers(line)) tied.add(id);
  for (const [, id] of text.matchAll(/#0*(\d+)\s*=\s*(?:PRODUCT_DEFINITION(?:_WITH_ASSOCIATED_DOCUMENTS)?|NEXT_ASSEMBLY_USAGE_OCCURRENCE)\s*\(/gi)) owners.add(id);
  for (const [, id, line] of text.matchAll(/#0*(\d+)\s*=\s*PRODUCT_DEFINITION_SHAPE\s*\(((?:[^';]|'[^']*')*);/gi)) {
    const owner = numbers(line).at(-1) ?? "";
    if (owners.has(owner)) (tied.has(id) ? whole : lost).add(owner);
  }
  if ([...lost].some((id) => !whole.has(id))) return true; // a part can have another one, for a property
  // Only what holds solids or surfaces. Triangles, sketches and the like can stand beside the part, and nothing names them.
  const shapes = new Set([...text.matchAll(/#0*(\d+)\s*=\s*(?:(?:ADVANCED|FACETED|ELEMENTARY)_BREP|(?:NON_)?MANIFOLD_SURFACE|GEOMETRICALLY_BOUNDED_SURFACE)_SHAPE_REPRESENTATION\s*\(/gi)].map(([, id]) => id));
  if (shapes.size) for (const [, id] of text.matchAll(/[(,]\s*#0*(\d+)/g)) if (shapes.delete(id) && !shapes.size) break;
  return shapes.size > 0;
}

// The CAD kernel drops what it cannot read in a STEP file and says that all is well, so a part would seem to be
// removed. Entities name each other by number. Where one is named that is nowhere in the file, something is lost.
// Then the file is refused. When no shape is lost, the text to show beside the result is returned.
// An IFC file is written in the same way, in other words.
export function damagedStep(bytes: Uint8Array, type: "STEP" | "IFC" = "STEP") {
  if (!/^\s*ISO-10303-21\s*;/i.test(new TextDecoder().decode(bytes.subarray(0, 100)))) return; // the kernel refuses it
  const known = new Set<number>(), missing = new Set<number>();
  let text = false, last = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c <= 32) continue;
    if (c === HASH) {
      let id = 0, end = i + 1;
      for (; bytes[end] >= 48 && bytes[end] < 58; end++) id = 10 * id + bytes[end] - 48;
      // A new entity also ends a text, because some programs do not double a quote in a name.
      if (last === SEMICOLON && bytes[skip(bytes, end)] === IS) known.add(id), missing.delete(id), text = false;
      else if (!text && end > i + 1 && (last === OPEN || last === COMMA) && !known.has(id)) missing.add(id);
      i = end - 1;
    } else if (c === QUOTE) text = !text;
    else if (!text && c === SLASH && bytes[i + 1] === STAR) {
      i = skip(bytes, i) - 1;
      continue;
    } else if (last === SEMICOLON && END.every((v, k) => (bytes[i + k] | 32) === v)) { // in small letters, as the kernel reads both
      if (bytes.subarray(0, i).includes(0) || (missing.size && shapesMissing(bytes, missing)) || (type === "STEP" && untied(bytes.subarray(0, i))))
        throw new Damaged("This " + type + " file is damaged, and parts may be missing from it. Download or export it again.");
      return missing.size ? "At least one " + type + " file is damaged. Data such as a color or a property is missing from it." : undefined;
    }
    last = c;
  }
  throw new Damaged("This " + type + " file is cut off. Its end is missing. Download or export it again.");
}
