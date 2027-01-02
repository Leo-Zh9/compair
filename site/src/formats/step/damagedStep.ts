import { textOf } from "./stepText.ts";
import { Damaged } from "../unsupported.ts";

const codes = (text: string) => new TextEncoder().encode(text);
const [HASH, QUOTE, OPEN, CLOSE, COMMA, IS, SEMICOLON, SLASH, STAR, UNSET] = codes("#'(),=;/*$"), END = codes("end-iso-10303-21");

// What refers to shapes, their places, their units or the tree of the assembly, by the words in its type.
const SHAPE = /FACE|SHELL|SOLID|BREP|EDGE|VERTEX|LOOP|CURVE|PLANE|LINE|CIRCLE|ELLIPSE|HYPERBOLA|PARABOLA|VECTOR|PLACEMENT|TRANSFORMATION|SHAPE_REPRESENTATION|SHAPE_DEFINITION|DEFINITION_SHAPE|REPRESENTATION_RELATIONSHIP|REPRESENTATION_MAP|MAPPED|GEOMETRIC|LENGTH|CONVERSION|GLOBAL|USAGE|^PRODUCT(?:_DEFINITION(?:_FORMATION.*|_WITH.*)?)?$|^IFC(?:REL(?:AGGREGATES|CONTAINED|FILLS|NESTS|VOIDS)|SHAPEREPRESENTATION|PRODUCTDEFINITIONSHAPE|REPRESENTATIONMAP|BOOLEAN|.*PROFILEDEF|UNITASSIGNMENT)/;
const OTHER = /STYLE|(?<!RE)PRESENTATION|ANNOTATION|DRAUGHTING|TOLERANCE|DATUM|DIMENSION|CONSTRUCTIVE|IFCMATERIAL/;

// What an entity is written with outside its texts
const allowed = new Uint8Array(256);
for (const c of codes("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-+.,()#$*=;'\"/!&@")) allowed[c] = 1;
const upper = (c: number) => c >= 65 && c <= 90, lower = (c: number) => c >= 97 && c <= 122;

// A letter inside a number that is no exponent. Words such as AXIS2_PLACEMENT_3D hold digits too.
const digit = (c: number) => c >= 48 && c <= 57;
function inNumber(bytes: Uint8Array, i: number) {
  if ((bytes[i] | 32) === 101 || !digit(bytes[i - 1])) return false; // e
  let from = i - 1;
  while (digit(bytes[from - 1]) || bytes[from - 1] === 46) from--;
  return [OPEN, COMMA, HASH, 43, 45].includes(bytes[from - 1]); // + and -
}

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
  // The group in (?=…) keeps each comment as it was found. Tried again in every length, each one would double the time.
  const split = textOf(bytes).split(/;\s*(?:(?=(\/\*[^]*?\*\/\s*))\1)*(?=#\d+\s*(?:=|\/\*))/);
  for (const written of split.filter((_, i) => i % 2 === 0)) { // split() puts the group between the entities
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
  for (const id of whole) lost.delete(id); // a part can have another one, for a property
  if (lost.size) {
    // Some programs list a part that has no shape. Then no assembly holds it, and no shape is left over.
    const bodies = new Set<string>();
    for (const [, id, line] of text.matchAll(/#0*(\d+)\s*=\s*NEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\(((?:[^';]|'[^']*')*);/gi)) if ([id, ...numbers(line)].some((n) => lost.has(n))) return true;
    const left = new Set([...text.matchAll(/#0*(\d+)\s*=\s*(?!CONTEXT_DEPENDENT_)\w*SHAPE_REPRESENTATION\s*\(/gi)].map(([, id]) => id).filter((id) => !tied.has(id)));
    for (const [, line] of text.matchAll(/=\s*SHAPE_REPRESENTATION_RELATIONSHIP\s*\(((?:[^';]|'[^']*')*);/gi)) if (numbers(line).some((id) => tied.has(id))) for (const id of numbers(line)) left.delete(id);
    for (const [, id] of text.matchAll(/#0*(\d+)\s*=\s*(?:MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP|SHELL_BASED_SURFACE_MODEL|TESSELLATED_(?:SOLID|SHELL))\s*\(/gi)) bodies.add(id);
    for (const [, line] of text.matchAll(/=\s*\w*SHAPE_REPRESENTATION\s*\(((?:[^';]|'[^']*')*);/gi)) for (const id of numbers(line)) bodies.delete(id);
    if (left.size || bodies.size) return true;
  }
  // Only what holds solids or surfaces. Triangles, sketches and the like can stand beside the part, and nothing names them.
  const shapes = new Set([...text.matchAll(/#0*(\d+)\s*=\s*(?:(?:ADVANCED|FACETED|ELEMENTARY)_BREP|(?:NON_)?MANIFOLD_SURFACE|GEOMETRICALLY_BOUNDED_SURFACE)_SHAPE_REPRESENTATION\s*\(/gi)].map(([, id]) => id));
  if (shapes.size) for (const [, id] of text.matchAll(/[(,]\s*#0*(\d+)/g)) if (shapes.delete(id) && !shapes.size) break;
  return shapes.size > 0;
}

// The CAD kernel drops what it cannot read in a STEP file and says that all is well, so a part would seem to be
// removed. Entities name each other by number. Where one is named that is nowhere in the file, something is lost.
// An entity that is not written by the grammar of the format, or stands there twice, says the same. Then the file is
// refused. When no shape is lost, the text to show beside the result is returned. An IFC file is written in the same
// way, in other words.
export function damagedStep(bytes: Uint8Array, type: "STEP" | "IFC" = "STEP") {
  const first = skip(bytes, 0);
  if (!/^\s*ISO-10303-21\s*;/i.test(new TextDecoder().decode(bytes.subarray(first, first + 100)))) return; // the kernel refuses it
  const known = new Set<number>(), missing = new Set<number>();
  let text = false, last = 0;
  let broken = false, odd = false, depth = NaN, unclear = false; // of this entity. No depth: it is none. Unclear: where its texts end
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c <= 32) continue;
    if (c === HASH) {
      let id = 0, end = i + 1;
      for (; bytes[end] >= 48 && bytes[end] < 58; end++) id = 10 * id + bytes[end] - 48;
      // A new entity also ends a text, because some programs do not double a quote in a name.
      if (last === SEMICOLON && bytes[skip(bytes, end)] === IS) {
        if (known.has(id) && !text) broken = true;
        known.add(id), missing.delete(id), text = false;
        odd = unclear = false, depth = 0;
      } else if (!text) {
        if (end === i + 1 || (last !== OPEN && last !== COMMA)) odd = true;
        else if (!known.has(id)) missing.add(id);
      }
      i = end - 1;
    } else if (c === QUOTE) {
      if (text && bytes[i + 1] === QUOTE) i++;
      else {
        const beside = text ? bytes[skip(bytes, i + 1)] : last;
        if (beside !== COMMA && beside !== (text ? CLOSE : OPEN)) unclear = true;
        text = !text;
      }
    } else if (!text && c === SLASH && bytes[i + 1] === STAR) {
      i = skip(bytes, i) - 1;
      continue;
    } else if (last === SEMICOLON && END.every((v, k) => (bytes[i + k] | 32) === v)) { // in small letters, as the kernel reads both
      if (bytes.subarray(0, i).includes(0) || broken || (missing.size && shapesMissing(bytes, missing)) || (type === "STEP" && untied(bytes.subarray(0, i))))
        throw new Damaged("This " + type + " file is damaged, and parts may be missing from it. Download or export it again.");
      return missing.size ? "At least one " + type + " file is damaged. Data such as a color or a property is missing from it." : undefined;
    } else if (!text) {
      if (c === OPEN) depth++;
      else if (c === CLOSE) depth--;
      else if (c === SEMICOLON) {
        if (!unclear && (depth || (depth === 0 && odd))) broken = true;
        depth = NaN;
      } else if (!allowed[c] || (c === IS && depth) || ((c === STAR || c === UNSET) && last !== OPEN && last !== COMMA)
        || (upper(c) && lower(bytes[i - 1])) || (lower(c) && upper(bytes[i - 1])) || ((upper(c) || lower(c)) && inNumber(bytes, i))) odd = true;
    }
    last = c;
  }
  throw new Damaged("This " + type + " file is cut off. Its end is missing. Download or export it again.");
}
