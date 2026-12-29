import "server-only";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export class UploadError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const MAGIC = "ISO-10303-21;";
const PREFIX_BYTES = 64 * 1024;

// The magic must open the file (after an optional UTF-8 BOM and whitespace) and the
// HEADER section must follow within the first 64 KiB.
export function checkStepPrefix(prefix: Uint8Array) {
  let i = 0;
  if (prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf) i = 3;
  while (i < prefix.length && (prefix[i] === 0x20 || (prefix[i] >= 0x09 && prefix[i] <= 0x0d))) i++;
  const text = Buffer.from(prefix.subarray(i)).toString("latin1");
  if (!text.startsWith(MAGIC)) {
    throw new UploadError(400, "not_step", `not a STEP file: it must start with ${MAGIC}`);
  }
  if (!text.includes("HEADER;")) {
    throw new UploadError(400, "missing_header", "STEP file has no HEADER; section near the start");
  }
}

export interface SpooledUpload {
  file: string;
  sha256: string;
  bytes: number;
  cleanup: () => Promise<void>;
}

// Streams the body to a temporary file while hashing it, so a 200 MB upload is never
// held in memory. Rejects as soon as the size limit or the STEP prefix check fails.
export async function spool(body: ReadableStream<Uint8Array>, limit: number): Promise<SpooledUpload> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "compair-upload-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  const file = path.join(dir, "upload.step");
  const out = createWriteStream(file);
  // Write errors surface through the end() callback below.
  out.on("error", () => {});
  const hash = createHash("sha256");
  const prefix: Buffer[] = [];
  let prefixLen = 0;
  let checked = false;
  let bytes = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        throw new UploadError(413, "too_large", `file exceeds the upload limit of ${limit} bytes`);
      }
      if (!checked) {
        prefix.push(Buffer.from(value));
        prefixLen += value.byteLength;
        if (prefixLen >= PREFIX_BYTES) {
          checkStepPrefix(Buffer.concat(prefix).subarray(0, PREFIX_BYTES));
          checked = true;
        }
      }
      hash.update(value);
      if (!out.write(value)) {
        await new Promise<void>((resolve, reject) => {
          out.once("drain", () => resolve());
          out.once("error", reject);
        });
      }
    }
    if (bytes === 0) throw new UploadError(400, "empty", "the uploaded file is empty");
    if (!checked) checkStepPrefix(Buffer.concat(prefix));
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    return { file, sha256: hash.digest("hex"), bytes, cleanup };
  } catch (e) {
    reader.cancel().catch(() => {});
    out.destroy();
    await cleanup();
    throw e;
  }
}
