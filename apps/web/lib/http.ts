import type { ApiError } from "./contracts";

export function apiError(status: number, code: string, message: string, headers?: HeadersInit) {
  return Response.json({ code, message } satisfies ApiError, { status, headers });
}

export function parseId(raw: string): number | null {
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

export async function readJson<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}
