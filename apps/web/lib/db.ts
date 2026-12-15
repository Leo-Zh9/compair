import "server-only";
import { connect } from "@datum/db";

type Conn = ReturnType<typeof connect>;

// One pool per server process; dev hot reload would otherwise open a new pool per edit.
const g = globalThis as unknown as { __datumDb?: Conn };

export function conn(): Conn {
  if (!g.__datumDb) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    g.__datumDb = connect(process.env.DATABASE_URL);
  }
  return g.__datumDb;
}

export const pool = () => conn().pool;
export const db = () => conn().db;

export function pgCode(err: unknown): string | undefined {
  let e: unknown = err;
  // drizzle wraps driver errors; the pg error is the cause.
  for (let i = 0; i < 3 && e && typeof e === "object"; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}
