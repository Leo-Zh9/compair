export const fmt = (v: number, digits = 1) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function colourHex(v: unknown) {
  if (typeof v === "string") return v;
  if (!Array.isArray(v) || !v.length) return "none";
  return "#" + v.map((x) => Math.round(Number(x) * 255).toString(16).padStart(2, "0")).join("");
}

// A small negative number that is rounded to zero has no sign.
const rounded = (n: number, digits: number) => n.toFixed(digits).replace(/^-(?=[0.]+$)/, "");

// Keep both sides at the same precision. Increase it if rounding would erase a change.
export function measurementPair(a: number[], b: number[], separator = "", minimum = 2) {
  const values = [...a, ...b];
  const turn = separator === " – " ? 360 : Infinity; // an arc that starts at 360° starts at 0°
  let precision = minimum;
  while (precision < 3 && values.some((n) => Number(n.toFixed(precision)) !== n)) precision++;
  while (precision < 16 && a.some((x, i) => b[i] != null && (x - b[i]) % turn &&
    !((Number(rounded(x, precision)) - Number(rounded(b[i], precision))) % turn))) {
    precision++;
  }
  const scientific = precision === 16 || values.some((n) => n && (Math.abs(n) < 1e-12 || Math.abs(n) >= 1e12));
  const format = (v: number[]) =>
    v.map((n) => scientific ? n.toExponential(16) : rounded(n, precision)).join(separator) || "—";
  return { before: format(a), after: format(b) };
}

export function propertyDisplay(field: string, before: unknown, after: unknown) {
  const box = /^((?:visual|collision)(?: \d+)?) geometry box size \(m\)$/.exec(field);
  const origin = /(origin|pose) xyz \(m\)$/.test(field);
  const plain = { field, before: String(before ?? "—"), after: String(after ?? "—") };
  const vector = box || origin;
  // A point of a drawing, or where an arc starts and ends
  const between = field.endsWith(" (mm)") ? ", " : field.endsWith(" (°)") ? " – " : "";
  if (between) {
    const [a, b] = [before, after].map((v) => (v == null ? [] : String(v).split(between).map(Number)));
    if (Math.max(a.length, b.length) === 2 && [...a, ...b].every(Number.isFinite)) return { field, ...measurementPair(a, b, between, 0) };
  }
  if (!vector && !/ \((kg|rad|m|mm|m\/s|rad\/s|N|N·m|kg·m²|°)\)$/.test(field)) return plain;
  function numbers(value: unknown) {
    if (value == null) return [];
    const parts = String(value).trim().split(/\s+/);
    if (parts.length !== (vector ? 3 : 1)) return null;
    const converted = parts.map((part) => {
      if (!vector) return Number(part);
      const [mantissa, exponent = "0"] = part.toLowerCase().split("e");
      return Number(mantissa + "e" + (Number(exponent) + 3));
    });
    return converted.every(Number.isFinite) ? converted : null;
  }
  const a = numbers(before), b = numbers(after);
  if (!a || !b) return plain;
  const label = box ? box[1] + " size (mm)" : field.replace(/(origin|pose) xyz \(m\)$/, "$1 XYZ (mm)")
    .replace(/^limit (upper|lower) /, "$1 limit ");
  return { field: label, ...measurementPair(a, b, box ? " x " : ", ", vector ? 0 : 2) };
}
