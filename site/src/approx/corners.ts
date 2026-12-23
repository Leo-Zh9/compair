// Corners of triangles are compared by place, because many formats write them for each triangle on
// their own. The number of a corner is made from its three coordinates as they are stored.
export const mix = (h: number, n: number) => {
  h = Math.imul(h ^ n, 0x9e3779b1);
  return h ^ (h >>> 15);
};

export function cornerNumbers(positions: Float32Array, seed = 7) {
  const bits = new Int32Array(positions.buffer, positions.byteOffset, positions.length);
  const numbers = new Int32Array(positions.length / 3);
  for (let i = 0, k = 0; i < numbers.length; i++) {
    let h = seed;
    for (let axis = 0; axis < 3; axis++, k++) h = mix(h, bits[k] === -0x80000000 ? 0 : bits[k]); // -0 is 0
    numbers[i] = h;
  }
  return numbers;
}
