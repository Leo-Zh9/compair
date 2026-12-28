import { defaults, ext, extensions, kind, validate, type Settings, type Unit } from "../formats/settings.ts";

export type Preview = {
  repo: string;
  pr: string;
  run: string;
  base: string;
  head: string;
  files: { old: string; next: string }[];
  settings: Settings;
  index: number;
  total?: string; // CAD files in the pull request, if there are more than these. "5+" means at least 5
  note?: string; // names the others and is never part of a link
  omitted?: { path: string; reason: string }[]; // every file without a pair, also never part of a link
};

const showing = (shown: number, total: string) => `Showing ${shown} of ${total.replace(/(.+)\+/, "at least $1")} CAD files.`;

const isSha = (sha: unknown): sha is string => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha);

function validPath(path: string) {
  return !/[\x00-\x1f\x7f\\\uFFFD\p{Surrogate}]/u.test(path) &&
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
      ![pr, ...params.getAll("run")].every((id) => /^[1-9]\d*$/.test(id)) ||
      ![base, head].every(isSha) ||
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
  const total = get("total");
  const more = /^[1-9]\d{0,3}\+?$/.test(total) && parseInt(total) >= files.length + (total.endsWith("+") ? 0 : 1);
  return { repo, pr, run, base, head, files, settings, index, ...(more && { total, note: showing(files.length, total) }) };
}

export function previewParams(p: Preview) {
  // A directly resolved large PR is an in-memory listing, not a long share
  // fragment. Its link always names the exact selected pair and pinned commits.
  const single = p.files.length > 3;
  const files = single ? [p.files[p.index]] : p.files;
  const total = p.total ?? (single ? String(p.files.length) : undefined);
  const params = new URLSearchParams({
    repo: p.repo, pr: p.pr, ...(p.run && { run: p.run }), base: p.base, head: p.head,
    unit: p.settings.base, t: String(p.settings.tolerance), index: String(single ? 0 : p.index),
    ...(total && { total }),
  });
  for (const file of files) {
    params.append("old", file.old);
    params.append("new", file.next);
  }
  return params;
}

export function previewHref(p: Preview) {
  const route = kind(p.files[p.index].next) === "model" ? "/studio/" : "/compare/";
  return route + "?preview=1#" + previewParams(p).toString();
}

// A large listing shares only its selected pair. Smaller mixed previews
// retain every listed pair and use the shared pair reader.
export const pairPreview = (p: Preview) => p.files.length > 3
  ? kind(p.files[p.index].next) !== "model"
  : p.files.some(file => kind(file.next) !== "model");

export function studioPreviewHref(p: Preview) {
  const pair = pairPreview(p);
  return "/studio/?preview=1" + (pair ? "&review=pair" : "") + "#" + previewParams(p).toString();
}

const limit = 100 * 1024 * 1024;

async function body(response: Response, max: number) {
  const reader = response.body!.getReader();
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return chunks;
    size += value.byteLength;
    if (!(size <= Math.min(max, limit))) { // also stops when max is not a number
      await reader.cancel();
      throw new Error("This file exceeds the 100 MB preview limit.");
    }
    chunks.push(value.slice().buffer);
  }
}

async function read(repo: string, commit: string, path: string, signal: AbortSignal) {
  const name = path.split("/").at(-1)!;
  const encoded = [repo, commit, ...path.split("/").map(encodeURIComponent)].join("/");
  const load = async (url: string, max: number) => {
    const response = await fetch(url + encoded, {
      signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
    });
    if (!response.ok || !response.body) throw new Error("GitHub could not provide both public revisions.");
    return new File(await body(response, max), name);
  };
  const file = await load("https://raw.githubusercontent.com/", limit);
  if (!file.size) throw new Error("One revision is empty.");
  const pointer = file.size < 1024 ? await file.text() : "";
  if (!pointer.startsWith("version https://git-lfs.github.com/spec/v1")) return file;
  // The repository keeps this file in Git LFS. The pointer names its size, and another host has it.
  const size = Number(/^size ([1-9]\d*)$/m.exec(pointer)?.[1]);
  if (size > limit) throw new Error("This file exceeds the 100 MB preview limit.");
  try {
    if (!Number.isInteger(size)) throw new Error("The pointer has no valid size.");
    const stored = await load("https://media.githubusercontent.com/media/", size);
    if (stored.size !== size) throw new Error("The size differs from the pointer.");
    return stored;
  } catch (cause) {
    throw new Error(`GitHub could not provide ${name} from Git LFS. Choose the files instead.`, { cause });
  }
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

// Only the owner, the repository and the number are taken from the text.
export function pullLink(text: string) {
  const [, repo, pr] =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([a-z\d-]+\/[a-z\d_.-]+)\/pull\/([1-9]\d{0,9})(?:[/?#].*)?$/i.exec(text.trim()) ?? [];
  if (!repo || !validPath(repo)) throw new Error("Use a github.com pull request URL.");
  return { repo, pr };
}

const unreadable = "GitHub could not provide this pull request. Try again later or choose the files instead.";

async function ask(path: string, signal: AbortSignal, missing = unreadable) {
  let response: Response;
  try {
    response = await fetch("https://api.github.com/repos/" + path, {
      signal, credentials: "omit", referrerPolicy: "no-referrer",
    });
  } catch {
    throw new Error("Could not reach GitHub. Check your connection and try again.");
  }
  if (response.status === 404) throw new Error(missing);
  if (response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0"))
    throw new Error("You reached GitHub’s hourly limit for visitors. Try again later or choose the files instead.");
  if (!response.ok || !response.body) throw new Error(unreadable);
  try {
    return JSON.parse(await new Blob(await body(response, limit / 10)).text());
  } catch (cause) {
    throw new Error(unreadable, { cause }); // cut off, too long or no JSON
  }
}

const counted: Record<string, string> = {
  "unsupported path": "with an unsupported path", "file type changed": "with a changed file type",
};

// The first names, and the reasons of the rest.
function list(omitted: NonNullable<Preview["omitted"]>) {
  const names = omitted.slice(0, 3).map(({ path, reason }) => `${path.split("/").at(-1)} (${reason})`).join(", ");
  const rest = omitted.slice(3);
  const counts = [...new Set(rest.map((file) => file.reason))]
    .map((reason) => `${rest.filter((file) => file.reason === reason).length} ${counted[reason] ?? reason}`);
  return names + (rest.length ? ` and ${rest.length} more (${counts.join(", ")})` : "");
}

// What to say above the open file. In a preview from a comment the repository has chosen the unit.
// A browser report always covers the selected pair, not the pull request.
// A capped GitHub listing gives a lower bound, not a complete file count.
export function previewScope({ files, index, total }: Preview) {
  const pair = `Pair ${index + 1} of ${files.length} listed`;
  if (!total) return pair;
  const count = parseInt(total), omitted = count - files.length;
  if (total.endsWith("+")) return `${pair} · at least ${count} CAD ${count === 1 ? "file" : "files"} · ${omitted > 0 ? `at least ${omitted} not listed` : "list may be incomplete"}`;
  return `${pair} · ${count} CAD ${count === 1 ? "file" : "files"} · ${omitted} not listed`;
}

export function previewNote({ note, run, files, settings, index }: Preview) {
  const { old, next } = files[index];
  const unitless = !run && [old, next].some((path) => /\.(stl|obj|brep)$/i.test(path));
  return [note, unitless && `STL, OBJ and BREP are read in ${settings.base === "in" ? "inches" : settings.base}.`].filter(Boolean).join(" ");
}

export async function findPreview(text: string, signal: AbortSignal): Promise<Preview> {
  const { repo, pr } = pullLink(text);
  const request = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  const pull = await ask(`${repo}/pulls/${pr}`, request, "This pull request is private or does not exist. Choose its files instead.");
  const target = pull?.base?.sha, head = pull?.head?.sha;
  if (!isSha(target) || !isSha(head)) throw new Error(unreadable);
  // Like the Action, compare from the commit where the branch left its target.
  const diff = await ask(`${repo}/compare/${target}...${head}?per_page=1`, request);
  const base = diff?.merge_base_commit?.sha;
  if (!isSha(base) || !Array.isArray(diff.files)) throw new Error(unreadable);

  const files: Preview["files"] = [], omitted: NonNullable<Preview["omitted"]> = [];
  for (const file of diff.files.slice(0, 300)) {
    const next = file?.filename, old = file?.status === "renamed" ? file.previous_filename : next;
    if (typeof next !== "string" || typeof old !== "string") throw new Error(unreadable);
    const [before, after] = [old, next].map((path) => extensions.includes(ext(path)));
    if (!before && !after) continue;
    const added = !before || file.status === "added", removed = !after || file.status === "removed";
    const paired = file.status === "modified" || file.status === "renamed" || file.status === "changed";
    const reason = added ? "added" : removed ? "deleted"
      : !paired ? (file.status === "copied" ? "copied" : "not modified")
      : !validPath(old) || !validPath(next) ? "unsupported path"
      : kind(old) !== kind(next) ? "file type changed" : "";
    if (reason) omitted.push({ path: after ? next : old, reason });
    else files.push({ old, next });
  }
  const cut = diff.files.length < 300 ? "" : "GitHub lists only the first 300 changed files.";
  const say = (...sentences: string[]) => sentences.filter(Boolean).join(" ");
  if (!files.length)
    throw new Error(say(omitted.length
      ? `This pull request has no CAD file with two revisions to compare: ${list(omitted)}.`
      : "This pull request changes no supported CAD file.", cut));
  const total = files.length + omitted.length + (cut && "+");
  const note = say(
    omitted.length ? `${showing(files.length, total)} Not shown: ${list(omitted)}.` : "",
    cut,
  );
  // A large mixed listing opens a model in Studio instead of immediately
  // leaving the workbench for the separate drawing/robot report route.
  const index = files.length > 3 ? Math.max(0, files.findIndex(file => kind(file.next) === "model")) : 0;
  return {
    repo, pr, run: "", base, head, files, settings: defaults, index, note,
    ...(omitted.length && { omitted }), ...((omitted.length || cut) && { total }),
  };
}
