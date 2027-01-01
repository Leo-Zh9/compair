import type { DecisionScope } from "./reviewDecisionStore.ts";
import type { Unit } from "../formats/settings.ts";
import type { LocalOptions } from "../components/studio/localComparison.ts";
import type { VariantRevision } from "../components/studio/StudioViewport";

/** What a comparison found. It holds only for the reader that made it. */
export interface Finished {
  reader: string;
  digests: (string | null)[];
  results: VariantRevision[];
  scopes: (DecisionScope | null)[];
  earlierKeys: string[];
}
export interface KeptComparison {
  key: string; // of the entry in the recent list
  base: File;
  baseUnit: Unit;
  heads: { file: File; unit: Unit }[];
  options: LocalOptions;
  finished?: Finished;
}
interface Size { key: string; at: number; bytes: number }

// The files of recent comparisons stay in this browser, so that one click opens them again.
const DB = "compair-recent-files", FILES = "files", SIZES = "sizes", MOST = 600e6;

const settled = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function stores<T>(mode: IDBTransactionMode, work: (files: IDBObjectStore, sizes: IDBObjectStore) => Promise<T>): Promise<T> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore(FILES, { keyPath: "key" });
    open.result.createObjectStore(SIZES, { keyPath: "key" });
  };
  const db = await settled(open);
  try {
    const change = db.transaction([FILES, SIZES], mode);
    const done = new Promise<void>((resolve, reject) => {
      change.oncomplete = () => resolve();
      change.onabort = () => reject(change.error);
    });
    done.catch(() => {}); // told below, unless the work itself fails
    const value = await work(change.objectStore(FILES), change.objectStore(SIZES));
    await done;
    return value;
  } finally {
    db.close();
  }
}

const weigh = ({ base, heads, finished }: KeptComparison) => {
  let bytes = base.size + heads.reduce((sum, { file }) => sum + file.size, 0);
  const counted = new Set<ArrayBufferLike>();
  for (const { scene } of finished?.results ?? []) for (const mesh of scene.meshes) for (const list of Object.values(mesh)) {
    if (!ArrayBuffer.isView(list) || counted.has(list.buffer)) continue;
    counted.add(list.buffer);
    bytes += list.buffer.byteLength;
  }
  return bytes;
};

/** Keeps a comparison while the list names it. The oldest ones make room for it, and those that the list no longer names go. */
export async function keepComparison(kept: KeptComparison, list: () => readonly string[]) {
  let entry = kept;
  if (weigh(entry) > MOST / 2) entry = { ...kept, finished: undefined };
  const bytes = weigh(entry);
  await stores("readwrite", async (files, sizes) => {
    const others = ((await settled(sizes.getAll())) as Size[]).filter(({ key }) => key !== kept.key).sort((a, b) => b.at - a.at);
    const listed = list(); // it can have changed since, also in another tab
    let room = MOST - bytes;
    for (const { key, bytes } of others) if (!listed.includes(key) || (room -= bytes) < 0) {
      files.delete(key);
      sizes.delete(key);
    }
    if (bytes > MOST || !listed.includes(kept.key)) return;
    files.put(entry);
    sizes.put({ key: kept.key, at: Date.now(), bytes } satisfies Size);
  });
}

export const keptKeys = () => stores("readonly", async (_, sizes) => (await settled(sizes.getAllKeys())) as string[]);
export const keptComparison = (key: string) => stores("readonly", async (files) => (await settled(files.get(key))) as KeptComparison | undefined);
/** Removes the files of comparisons that the list no longer names. */
export const forgetUnlisted = (list: () => readonly string[]) => stores("readwrite", async (files, sizes) => {
  for (const key of (await settled(sizes.getAllKeys())) as string[]) if (!list().includes(key)) {
    files.delete(key);
    sizes.delete(key);
  }
});
export const forgetComparison = (key: string) => stores("readwrite", async (files, sizes) => { files.delete(key); sizes.delete(key); });
export const forgetComparisons = () => stores("readwrite", async (files, sizes) => { files.clear(); sizes.clear(); });
