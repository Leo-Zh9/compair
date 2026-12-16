export const fmt = (v: number, digits = 1) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const int = (v: number) => v.toLocaleString("en-US");

export const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

export function colourHex(v: unknown) {
  if (!Array.isArray(v) || !v.length) return "none";
  return "#" + v.map((x) => Math.round(Number(x) * 255).toString(16).padStart(2, "0")).join("");
}
