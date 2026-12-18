export const fmt = (v: number, digits = 1) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const int = (v: number) => v.toLocaleString("en-US");

export const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

export function colourHex(v: unknown) {
  if (!Array.isArray(v) || !v.length) return "none";
  return "#" + v.map((x) => Math.round(Number(x) * 255).toString(16).padStart(2, "0")).join("");
}

// URDF box sizes are in metres. Pose vectors, axes and mesh scales are not dimensions.
export function propertyDisplay(field: string, before: unknown, after: unknown) {
  const box = /^((?:visual|collision)(?: \d+)?) geometry box size \(m\)$/.exec(field);
  const plain = { field, before: String(before ?? "—"), after: String(after ?? "—") };
  if (!box) return plain;

  function size(value: unknown) {
    if (value == null) return "—";
    const parts = String(value).trim().split(/\s+/);
    if (parts.length !== 3) return null;
    const mm = parts.map((part) => {
      const [mantissa, exponent = "0"] = part.toLowerCase().split("e");
      return Number(mantissa + "e" + (Number(exponent) + 3));
    });
    return mm.every(Number.isFinite) ? mm.join(" x ") : null;
  }

  const a = size(before), b = size(after);
  return a && b ? { field: box[1] + " size (mm)", before: a, after: b } : plain;
}
