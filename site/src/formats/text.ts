import { checkText } from "./damaged.ts";

// The letters of a drawing or a robot description. Programs write them in more ways than UTF-8.
const start = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes.subarray(0, 65536));
function decode(bytes: Uint8Array, encoding = "utf-8") {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return undefined; // other letters, or an encoding that the browser does not know
  }
}

const pages: Record<string, string> = { ansi_874: "windows-874", ansi_932: "shift_jis", ansi_936: "gbk", ansi_949: "euc-kr", ansi_950: "big5" };

// Before 2007 a DXF names the code page of its letters, and writes others as \U+00FC. A page that is not known
// reads as the Western one, which has a letter for every byte, so that no difference is lost.
export function drawingText(bytes: Uint8Array) {
  const page = /\$DWGCODEPAGE\s+3\s+(\S+)/i.exec(start(bytes))?.[1].toLowerCase() ?? "";
  const text = decode(bytes) ?? decode(bytes, pages[page] ?? page.replace(/^ansi_/, "windows-")) ?? decode(bytes, "windows-1252")!;
  return text.replace(/\\U\+([\dA-F]{4})/gi, (written, hex) => (parseInt(hex, 16) < 128 ? written : String.fromCharCode(parseInt(hex, 16))));
}

// A mesh in UTF-16 begins with a mark. Any other letters are only in names, and what cannot be read of them is replaced.
export function meshText(bytes: Uint8Array) {
  const mark = bytes[0] << 8 | bytes[1];
  return new TextDecoder(mark === 0xfffe ? "utf-16le" : mark === 0xfeff ? "utf-16be" : "utf-8").decode(bytes);
}

// KiCad writes UTF-8 only.
export function kicadText(bytes: Uint8Array) {
  const text = decode(bytes);
  if (text === undefined) throw new Error("The letters of this KiCad file cannot be read. Save it again in KiCad.");
  return checkText(text, "KiCad");
}

export function xmlText(bytes: Uint8Array) {
  const head = start(bytes);
  let named = /^[^>]*\sencoding\s*=\s*["']([^"']+)/.exec(head)?.[1];
  // Some programs name UTF-16 and write UTF-8. A name that can be read byte by byte is not in UTF-16.
  if (/utf-?16|ucs|unicode/i.test(named ?? "")) named = undefined;
  if (head.startsWith("\xff\xfe")) named = "utf-16le";
  if (head.startsWith("\xfe\xff")) named = "utf-16be";
  const text = decode(bytes, named) ?? decode(bytes);
  if (text === undefined) throw new Error("The letters of this file cannot be read. Save it as UTF-8.");
  return text;
}
