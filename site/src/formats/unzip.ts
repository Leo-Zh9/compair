import { unzipSync, type UnzipFileInfo } from "fflate";

// CRC-32, four bytes at a time: each table moves a byte one place further than the one before it.
const one = Int32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
const further = (table: Int32Array) => table.map((n) => one[n & 255] ^ (n >>> 8));
const two = further(one), three = further(two), four = further(three);
function crc32(data: Uint8Array) {
  let crc = -1, i = 0;
  for (; i + 4 <= data.length; i += 4) {
    crc ^= data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24);
    crc = four[crc & 255] ^ three[(crc >>> 8) & 255] ^ two[(crc >>> 16) & 255] ^ one[crc >>> 24];
  }
  for (; i < data.length; i++) crc = one[(crc ^ data[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

// The wanted files of a zip. The library does not look at the checksum and the size that the zip states for each of
// them, so a damaged file could pass for an edited one. The name stands in front of each file and in the directory.
export function unzip(bytes: Uint8Array, wanted: (file: UnzipFileInfo) => boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), word = (at: number) => view.getUint32(at, true);
  const stated = new Map<string, { crc: number; size: number }>();
  let at = 0, renamed = false;
  const files = unzipSync(bytes, {
    filter(file) { // is called for each entry of the directory at the end of the zip, in its order
      at ||= directory();
      const crc = word(at + 16), want = wanted(file), start = word(at + 42), length = view.getUint16(at + 28, true);
      for (let i = 0; i < length && start < 0xffffffff; i++) renamed ||= bytes[at + 46 + i] !== bytes[start + 30 + i];
      at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      if (want) stated.set(file.name, { crc, size: file.originalSize });
      return want;
    },
  });
  function directory() {
    let end = bytes.length - 22;
    while (word(end) !== 0x06054b50) end--;
    const wide = end >= 20 && word(end - 20) === 0x07064b50 ? Number(view.getBigUint64(end - 12, true)) : -1;
    return wide >= 0 && word(wide) === 0x06064b50 ? Number(view.getBigUint64(wide + 48, true)) : word(end + 16);
  }
  const more = at > 0 && word(at) === 0x02014b50; // the directory goes on after the last file that it counts
  if (renamed || more) throw new Error("damaged");
  for (const [name, { crc, size }] of stated)
    if (files[name].length !== size || (crc && crc32(files[name]) !== crc)) throw new Error("damaged"); // 0: not stated
  return files;
}
