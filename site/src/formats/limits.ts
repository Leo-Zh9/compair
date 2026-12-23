// Local import budgets. Public GitHub downloads and compressed 3MFs have separate limits.
export const maxParts = 5_000;
export const maxTriangles = 4_000_000;
export const standardBytes = 100 * 1024 * 1024;
export const binaryStlBytes = 84 + maxTriangles * 50;

export function sizeError(file: { name: string; size: number }) {
  if (file.size <= standardBytes) return "";
  if (!/\.stl$/i.test(file.name)) return "Choose files up to 100 MB each.";
  return file.size <= binaryStlBytes ? "" : "Choose a binary STL with at most 4 million triangles (about 200 MB).";
}

// Two CAD kernels can work at the same time, but need the memory of both files: about 50 MB for each MB of a file.
// A phone closes a page that takes too much, so larger pairs are read one after the other.
export function together(bytes: number, { cores, memory = 8, touch }: { cores: number; memory?: number; touch: boolean }) {
  return cores >= 4 && bytes <= (touch || memory < 8 ? 6e6 : 24e6);
}

export const buffersOf = ({ parts }: { parts: { positions: Float32Array; index: Uint32Array }[] }) =>
  [...new Set(parts.flatMap((p) => [p.positions.buffer, p.index.buffer]))];
