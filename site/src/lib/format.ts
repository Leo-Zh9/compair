export const fmt = (v: number, digits = 1) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const int = (v: number) => v.toLocaleString("en-US");

export const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

export function colourHex(v: unknown) {
  if (!Array.isArray(v) || !v.length) return "none";
  return "#" + v.map((x) => Math.round(Number(x) * 255).toString(16).padStart(2, "0")).join("");
}

// Keep both sides at the same precision. Increase it if rounding would erase a change.
export function measurementPair(a: number[], b: number[], separator = "", minimum = 2) {
  const values = [...a, ...b];
  let precision = minimum;
  while (precision < 3 && values.some((n) => Number(n.toFixed(precision)) !== n)) precision++;
  while (precision < 16 && a.some((x, i) => b[i] != null && x !== b[i] && x.toFixed(precision) === b[i].toFixed(precision))) {
    precision++;
  }
  const scientific = precision === 16 || values.some((n) => n && (Math.abs(n) < 1e-12 || Math.abs(n) >= 1e12));
  const format = (v: number[]) =>
    v.map((n) => scientific ? n.toExponential(16) : n.toFixed(precision)).join(separator) || "—";
  return { before: format(a), after: format(b) };
}

export function propertyDisplay(field: string, before: unknown, after: unknown) {
  const box = /^((?:visual|collision)(?: \d+)?) geometry box size \(m\)$/.exec(field);
  const origin = field.endsWith("origin xyz (m)");
  const plain = { field, before: String(before ?? "—"), after: String(after ?? "—") };
  const vector = box || origin;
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
  const label = box ? box[1] + " size (mm)" : field.replace("origin xyz (m)", "origin XYZ (mm)")
    .replace(/^limit (upper|lower) /, "$1 limit ");
  return { field: label, ...measurementPair(a, b, box ? " x " : ", ", vector ? 0 : 2) };
}
