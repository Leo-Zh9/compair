// A WebAssembly module asks for a fifth more memory at a time. A step that would pass `limit` is refused, and the browser
// can refuse one too. The module then goes on without the memory: parts or triangles are missing, and it does not say so.
export function watched<T>(read: () => T, limit = Infinity, over?: () => string) {
  const { prototype } = WebAssembly.Memory, { grow } = prototype;
  let short = false, stopped: string | undefined;
  prototype.grow = function (pages) {
    if (this.buffer.byteLength + pages * 65536 > limit) throw new RangeError((stopped ??= over!()));
    try {
      const before = grow.call(this, pages);
      short = false; // it asked for less, and that was there
      return before;
    } catch (error) {
      short = true;
      throw error;
    }
  };
  try {
    const result = read();
    return { result, short, stopped };
  } catch (error) {
    if (stopped === undefined && !short) throw error;
    return { short, stopped };
  } finally {
    prototype.grow = grow;
  }
}
