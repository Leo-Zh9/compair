import { kind, validate, type Settings, type Unit } from "../formats/settings.ts";

export type Preview = {
  repo: string;
  pr: string;
  run: string;
  base: string;
  head: string;
  files: { old: string; next: string }[];
  settings: Settings;
  index: number;
};

function validPath(path: string) {
  return !/[\x00-\x1f\x7f\\\uFFFD]/.test(path) &&
    path.split("/").every((p) => p && p !== "." && p !== "..");
}

// The fragment names GitHub objects. Never treat its contents as a fetch URL.
export function parsePreview(params: URLSearchParams): Preview {
  const get = (key: string) => params.get(key) ?? "";
  const repo = get("repo"), pr = get("pr"), run = get("run");
  const base = get("base"), head = get("head");
  const old = params.getAll("old"), next = params.getAll("new");
  const index = Number(get("index") || 0);
  if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo) || !validPath(repo) ||
      ![pr, run].every((id) => /^[1-9]\d*$/.test(id)) ||
      ![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha)) ||
      !old.length || old.length > 3 || old.length !== next.length ||
      !Number.isInteger(index) || index < 0 || index >= old.length) {
    throw new Error("Invalid GitHub preview.");
  }
  const files = old.map((path, i) => {
    if (!validPath(path) || !validPath(next[i]) || kind(path) !== kind(next[i]))
      throw new Error("Invalid revision pair.");
    return { old: path, next: next[i] };
  });
  const unit = get("unit") as Unit;
  const settings = { base: unit, head: unit, tolerance: Number(get("t")) };
  validate(settings);
  return { repo, pr, run, base, head, files, settings, index };
}

export function previewParams(p: Preview) {
  const params = new URLSearchParams({
    repo: p.repo, pr: p.pr, run: p.run, base: p.base, head: p.head,
    unit: p.settings.base, t: String(p.settings.tolerance), index: String(p.index),
  });
  for (const file of p.files) {
    params.append("old", file.old);
    params.append("new", file.next);
  }
  return params;
}

const limit = 100 * 1024 * 1024;

async function read(repo: string, commit: string, path: string, signal: AbortSignal) {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(`https://raw.githubusercontent.com/${repo}/${commit}/${encoded}`, {
    signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
  });
  if (!response.ok || !response.body) throw new Error("GitHub could not provide both public revisions.");
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("This file exceeds the 100 MB preview limit.");
    }
    chunks.push(value.slice().buffer);
  }
  if (!size) throw new Error("One revision is empty.");
  const file = new File(chunks, path.split("/").at(-1)!);
  if (size < 1024 && (await file.text()).startsWith("version https://git-lfs.github.com/spec/v1"))
    throw new Error("Download both Git LFS revisions to compare locally.");
  return file;
}

export async function fetchPreview(p: Preview, signal: AbortSignal) {
  const pair = p.files[p.index];
  const controller = new AbortController();
  const request = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(45000)]);
  try {
    return await Promise.all([read(p.repo, p.base, pair.old, request), read(p.repo, p.head, pair.next, request)]);
  } finally {
    controller.abort();
  }
}
