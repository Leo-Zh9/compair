// A binary DXF has the codes and values of a text one, packed. Here it becomes that text, which is then read like any other.
import { standardBytes } from "../limits.ts";
import { drawingText } from "../text.ts";

const mark = "AutoCAD Binary DXF";
const cutOff = () => new Error("Incomplete binary DXF. Export the drawing again.");

export const isBinary = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, mark.length)) === mark;

// What kind of value follows a code, from the first code of each range on
const kinds: [from: number, kind?: "text" | "double" | "int16" | "int32" | "int64" | "flag" | "data"][] = [
  [0, "text"], [10, "double"], [60, "int16"], [80], [90, "int32"], [100, "text"], [110, "double"], [150], [160, "int64"], [170, "int16"], [180],
  [210, "double"], [240], [270, "int16"], [290, "flag"], [300, "text"], [310, "data"], [320, "text"], [370, "int16"], [390, "text"], [400, "int16"],
  [410, "text"], [420, "int32"], [430, "text"], [440, "int32"], [460, "double"], [470, "text"], [482], [999, "text"], [1004, "data"], [1005, "text"],
  [1010, "double"], [1060, "int16"], [1071, "int32"], [1072],
];
const kindOf = Array.from({ length: 1073 }, (_, code) => kinds.filter(([from]) => from <= code).at(-1)![1]);

export function asText(bytes: Uint8Array) {
  if (String.fromCharCode(...bytes.subarray(mark.length, 22)) !== "\r\n\x1a\0") throw cutOff();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), wide = bytes[23] === 0 || (bytes[22] === 231 && bytes[23] === 3); // the first code is 0, or 999 for a comment. Up to release 12 a code takes one byte
  const out = new Uint8Array(Math.min(4 * bytes.length, standardBytes)); // no value gets longer than that as text
  let length = 0, at = 22;
  const write = (value: string | Uint8Array) => {
    for (let i = 0; i < value.length; i++) {
      const byte = typeof value === "string" ? value.charCodeAt(i) : value[i];
      if (byte < 32) out[length++] = 26; // marked until the letters are known, see below
      out[length++] = byte < 32 ? byte + 64 : byte;
    }
    out[length++] = 10;
    if (length > standardBytes) throw new Error("This binary DXF is too large. Written as text, it takes more than 100 MB. Export a part of the drawing.");
  };
  const take = (size: number) => {
    at += size;
    if (at > bytes.length) throw cutOff();
    return at - size;
  };
  const value = (code: number) => {
    switch (kindOf[code]) {
      case "text": {
        const end = bytes.indexOf(0, at);
        if (end < 0) throw cutOff();
        return bytes.subarray(take(end + 1 - at), end);
      }
      case "double": return String(view.getFloat64(take(8), true));
      case "int16": return String(view.getInt16(take(2), true));
      case "int32": return String(view.getInt32(take(4), true));
      case "int64": return String(view.getBigInt64(take(8), true));
      case "flag": return String(bytes[take(1)]);
      case "data": {
        const size = bytes[take(1)], from = take(size);
        return Array.from(bytes.subarray(from, from + size), (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
      }
      default: throw new Error("A value in this binary DXF cannot be read. Save the drawing as a text (ASCII) DXF.");
    }
  };
  for (;;) {
    let code = wide ? view.getUint16(take(2), true) : bytes[take(1)];
    if (!wide && code === 255) code = view.getUint16(take(2), true);
    const found = value(code);
    if (code === 0 && !found.length) throw cutOff(); // zeros in place of data
    write(String(code));
    write(found);
    if (code === 0 && found.length === 3 && typeof found !== "string" && String.fromCharCode(...found) === "EOF") break;
  }
  // In a text DXF a line break within a text is ^J, and a ^ has a space after it. In some code pages its byte is half a letter.
  return drawingText(out.subarray(0, length)).replace(/\^/g, "^ ").replace(/\x1a/g, "^");
}
