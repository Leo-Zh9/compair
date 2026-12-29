import "server-only";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

// Content-addressed blob storage. Keys look like "glb/<sha256>" or "step/<sha256>";
// a key's bytes never change once written.
export interface BlobStore {
  open(key: string): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  // Stores a local file under key unless the key already exists. Returns false if it did.
  putFile(key: string, file: string): Promise<boolean>;
}

const KEY = /^(step|glb|brep|extraction)\/[0-9a-f]{64}$/;

function checkKey(key: string) {
  if (!KEY.test(key)) throw new Error(`invalid blob key ${key}`);
}

class FileStore implements BlobStore {
  constructor(private dir: string) {}

  async open(key: string) {
    checkKey(key);
    const p = path.join(this.dir, key);
    try {
      const s = await stat(p);
      const body = Readable.toWeb(createReadStream(p)) as ReadableStream<Uint8Array>;
      return { body, size: s.size };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async putFile(key: string, file: string) {
    checkKey(key);
    const dest = path.join(this.dir, key);
    try {
      await stat(dest);
      return false;
    } catch {}
    await mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    await copyFile(file, tmp);
    await rename(tmp, dest).catch(async (e) => {
      await rm(tmp, { force: true });
      throw e;
    });
    return true;
  }
}

class S3Store implements BlobStore {
  private client: Promise<import("minio").Client>;

  constructor(private bucket: string, endpoint: string, secure: boolean) {
    const [host, port] = endpoint.split(":");
    this.client = import("minio").then(
      (m) =>
        new m.Client({
          endPoint: host,
          port: port ? Number(port) : secure ? 443 : 80,
          useSSL: secure,
          accessKey: process.env.S3_ACCESS_KEY ?? "",
          secretKey: process.env.S3_SECRET_KEY ?? "",
        }),
    );
  }

  async open(key: string) {
    checkKey(key);
    const c = await this.client;
    try {
      const s = await c.statObject(this.bucket, key);
      const stream = await c.getObject(this.bucket, key);
      return { body: Readable.toWeb(stream) as ReadableStream<Uint8Array>, size: s.size };
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "NotFound" || code === "NoSuchKey") return null;
      throw e;
    }
  }

  async putFile(key: string, file: string) {
    checkKey(key);
    const c = await this.client;
    try {
      await c.statObject(this.bucket, key);
      return false;
    } catch {}
    await c.fPutObject(this.bucket, key, file);
    return true;
  }
}

let store: BlobStore | undefined;

export function blobs(): BlobStore {
  if (store) return store;
  const raw = process.env.COMPAIR_STORAGE;
  if (!raw) throw new Error("COMPAIR_STORAGE is not set");
  const u = new URL(raw);
  if (u.protocol === "file:") {
    store = new FileStore(fileURLToPath(u));
  } else if (u.protocol === "s3:") {
    const endpoint = u.searchParams.get("endpoint") ?? "localhost:9000";
    store = new S3Store(u.hostname, endpoint, u.searchParams.get("secure") === "true");
  } else {
    throw new Error(`unsupported COMPAIR_STORAGE scheme ${u.protocol}`);
  }
  return store;
}
