// Portable review v1 is uncompressed: a fixed header, a bounded canonical UTF-8
// manifest, and raw file bytes in order. There are no path entries or extraction.
// Checksums protect integrity, not authorship. The original files are not encrypted.
import { decisionDigest } from "./reviewDecisionStore.ts";
import { SNAPSHOT_MAX_BYTES, buildReviewSnapshot, check, fail, openReviewSnapshot, pending,
  snapshotCrypto, validateSnapshot, type ReviewSnapshotInput, type OpenedReviewSnapshot } from "./localReviewSnapshot.ts";

const MAGIC = new TextEncoder().encode("COMPAIR-REVIEW");
const VERSION = 1;
const LENGTH_OFFSET = MAGIC.length + 1;
const HASH_OFFSET = LENGTH_OFFSET + 4;
const HEADER_BYTES = HASH_OFFSET + 32;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_PACKAGE_BYTES = HEADER_BYTES + MAX_MANIFEST_BYTES + SNAPSHOT_MAX_BYTES;
export const PORTABLE_REVIEW_EXTENSION = ".compair";
export type PortableReviewExport = ReviewSnapshotInput & { includeOriginalFiles: true };
export type OpenedPortableReview = OpenedReviewSnapshot & { title: string; createdAt: number; bytes: number };

async function hashBytes(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const hex = await decisionDigest(bytes);
  check(hex !== null, "unavailable", "Could not verify the portable review.");
  return Uint8Array.from(hex.match(/../g)!, part => Number.parseInt(part,16));
}
function same(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte,index)=>byte===b[index]);
}

export async function exportPortableReview(input: PortableReviewExport, signal?: AbortSignal): Promise<Blob> {
  check(input.includeOriginalFiles === true, "invalid", "Explicit consent to include original files is required.");
  const {snapshot,blobs}=await buildReviewSnapshot(input,signal);
  // The parser canonicalizes known fields; use precisely the same encoding.
  const manifest=new TextEncoder().encode(JSON.stringify(validateSnapshot(snapshot)));
  check(manifest.length>0 && manifest.length<=MAX_MANIFEST_BYTES,"capacity","Portable review metadata is too large.");
  const header=new Uint8Array(HEADER_BYTES);
  header.set(MAGIC);
  header[MAGIC.length]=VERSION;
  new DataView(header.buffer).setUint32(LENGTH_OFFSET,manifest.length,false);
  header.set(await hashBytes(manifest),HASH_OFFSET);
  pending(signal);
  return new Blob([header,manifest,...blobs],{type:"application/octet-stream"});
}

// Does not write IndexedDB, localStorage, history, or the network. The caller
// must recompute the comparison and pass its actual scope to decisionsFor.
// Imported decisions are unauthenticated; present their provenance before applying them.
export async function openPortableReview(bundle: Blob, signal?: AbortSignal): Promise<OpenedPortableReview> {
  snapshotCrypto();
  pending(signal);
  check(bundle instanceof Blob && bundle.size>=HEADER_BYTES,"corrupt","Portable review is incomplete.");
  check(bundle.size<=MAX_PACKAGE_BYTES,"capacity","Portable review is too large.");
  const header=new Uint8Array(await bundle.slice(0,HEADER_BYTES).arrayBuffer());
  pending(signal);
  check(same(header.subarray(0,MAGIC.length),MAGIC),"corrupt","Not a portable review.");
  check(header[MAGIC.length]===VERSION,"version","Portable review version is unsupported.");
  const length=new DataView(header.buffer).getUint32(LENGTH_OFFSET,false);
  check(length>0 && length<=MAX_MANIFEST_BYTES && HEADER_BYTES+length<=bundle.size,
    "corrupt","Portable review metadata size is invalid.");
  const bytes=new Uint8Array(await bundle.slice(HEADER_BYTES,HEADER_BYTES+length).arrayBuffer());
  pending(signal);
  check(same(await hashBytes(bytes),header.subarray(HASH_OFFSET)),"corrupt","Portable review metadata changed.");
  pending(signal);
  let raw: unknown;
  try { raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)); }
  catch { fail("corrupt","Portable review metadata is invalid."); }
  const snapshot=validateSnapshot(raw);
  // Exact known schema and canonical serialization reject duplicate properties,
  // extra keys, alternate encodings and any data that is not retained.
  check(same(bytes,new TextEncoder().encode(JSON.stringify(snapshot))),"corrupt","Portable review metadata is not canonical.");
  check(HEADER_BYTES+length+snapshot.bytes===bundle.size,"corrupt","Portable review file length differs.");
  let offset=HEADER_BYTES+length;
  const blobs=snapshot.files.map(file=>{
    const blob=bundle.slice(offset,offset+file.size,file.type);
    offset+=file.size;
    return blob;
  });
  const opened=await openReviewSnapshot(snapshot,blobs,signal);
  pending(signal);
  return {title:snapshot.title,createdAt:snapshot.createdAt,bytes:snapshot.bytes,...opened};
}
