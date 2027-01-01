// The DWG reader outside the browser. It is loaded only when a DWG is read.
export async function dwgReader() {
  const { convertDwgToDxf } = await import("dwgdxf");
  return (bytes) => convertDwgToDxf(bytes, { failsafe: true });
}
