// Local import budgets. Public GitHub downloads and compressed 3MFs have separate limits.
export const maxParts = 5_000;
export const maxTriangles = 4_000_000;
export const standardBytes = 100 * 1024 * 1024;
export const binaryStlBytes = 84 + maxTriangles * 50;

// The CAD kernel needs about 1.5 s for each MB on a fast laptop. The time is for files that never end.
export const timeLimit = (bytes: number, cad: boolean) => 120_000 + (cad ? (6 * bytes) / 1000 : 0); // ms

export function sizeError(file: { name: string; size: number }) {
  if (file.size <= standardBytes) return "";
  if (!/\.stl$/i.test(file.name)) return "Choose files up to 100 MB each.";
  return file.size <= binaryStlBytes ? "" : "Choose a binary STL with at most 4 million triangles (about 200 MB).";
}
