// Local import budgets. Public GitHub downloads and compressed 3MFs have separate limits.
export const maxParts = 5_000;
export const maxTriangles = 4_000_000;
export const standardBytes = 100 * 1024 * 1024;
export const binaryStlBytes = 84 + maxTriangles * 50;

// The CAD kernel needs about 1.5 s for each MB on a fast laptop. The time is for files that never end.
export const timeLimit = (bytes: number, cad: boolean) => 120_000 + (cad ? (6 * bytes) / 1000 : 0); // ms

// Two CAD kernels can work at the same time, but need the memory of both files: about 50 MB for each MB of a file.
// A phone closes a page that takes too much, so larger pairs are read one after the other. Safari and Firefox do
// not say how much memory there is, and an iPad says that it is a Mac. Small files gain nothing.
export function together(bytes: number, { cores, memory, touch, touches }: { cores: number; memory?: number; touch: boolean; touches: number }) {
  const small = touch || (memory === undefined ? touches > 1 : memory < 8);
  return cores >= 4 && bytes >= 1e6 && bytes <= (small ? 6e6 : 24e6);
}

// Whether to read them before the click on Compare. Nobody may click, so it has to save some seconds, and the browser
// has to say that there is much memory.
export const beforeClick = (bytes: number, device: Parameters<typeof together>[1]) =>
  bytes >= 4e6 && !device.touch && (device.memory ?? 0) >= 8 && together(bytes, device);

// How long to wait for the second reader once the first file is read, which took `spent` ms. It started at the same time.
export const patience = (spent: number, ratio: number) => 5_000 + 3 * spent * ratio;

export const buffersOf = ({ parts }: { parts: { positions: Float32Array; index: Uint32Array }[] }) =>
  [...new Set(parts.flatMap((p) => [p.positions.buffer, p.index.buffer]))];

export function sizeError(file: { name: string; size: number }) {
  if (file.size <= standardBytes) return "";
  if (!/\.stl$/i.test(file.name)) return "Choose files up to 100 MB each.";
  return file.size <= binaryStlBytes ? "" : "Choose a binary STL with at most 4 million triangles (about 200 MB).";
}
