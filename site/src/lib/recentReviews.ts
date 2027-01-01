import { kind } from "../formats/settings.ts";
import { parsePreview, previewParams, type Preview } from "./githubPreview.ts";

export type RecentReview = {
  key: string;
  title: string;
  files: string[];
  viewedAt: number;
} & ({ kind: "local" } | { kind: "pr"; params: string });

const storageKey = "compair:recent-reviews:v1";
const maximum = 12;

export function localReview(base: File, revisions: File[]): RecentReview {
  const files = [base, ...revisions];
  return {
    kind: "local",
    key: JSON.stringify(files.map(({ name, size, lastModified }) => [name, size, lastModified])),
    title: base.name,
    files: revisions.map((file) => file.name),
    viewedAt: Date.now(),
  };
}

export function pullRequestReview(preview: Preview): RecentReview {
  const { next } = preview.files[preview.index];
  return {
    kind: "pr",
    key: JSON.stringify([preview.repo.toLowerCase(), preview.pr, preview.base, preview.head, next]),
    title: `${preview.repo} #${preview.pr}`,
    files: [next],
    params: previewParams(preview).toString(),
    viewedAt: Date.now(),
  };
}

function isReview(value: unknown): value is RecentReview {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<RecentReview>;
  if (typeof r.key !== "string" || r.key.length > 20_000 ||
      typeof r.title !== "string" || r.title.length > 4096 ||
      !Array.isArray(r.files) || r.files.length < 1 || r.files.length > 4 ||
      !r.files.every((name) => typeof name === "string" && name.length <= 4096) ||
      typeof r.viewedAt !== "number" || !Number.isFinite(r.viewedAt) || r.viewedAt <= 0 ||
      r.viewedAt > 8.64e15) return false;
  if (r.kind === "local") {
    try {
      const baseKind = kind(r.title);
      return r.files.every((file) => kind(file) === baseKind);
    } catch {
      return false;
    }
  }
  if (r.kind !== "pr" || typeof r.params !== "string" || r.params.length > 24_000) return false;
  try {
    parsePreview(new URLSearchParams(r.params));
    return true;
  } catch {
    return false;
  }
}

export function readRecentReviews(): RecentReview[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(entries) ? entries.filter(isReview).slice(0, maximum) : [];
  } catch {
    return [];
  }
}

export function pruneRecentReviews(keep: (review: RecentReview) => boolean): RecentReview[] {
  const next = readRecentReviews().filter(keep);
  try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  return next;
}

export function saveRecentReview(review: RecentReview, current: RecentReview[] = []): RecentReview[] {
  const insert = (entries: RecentReview[]) => [review, ...entries.filter((r) => r.key !== review.key)].slice(0, maximum);
  try {
    const next = insert(readRecentReviews());
    localStorage.setItem(storageKey, JSON.stringify(next));
    return next;
  } catch {
    return insert(current);
  }
}

export function removeRecentReview(review: RecentReview, current: RecentReview[]): RecentReview[] {
  const without = (entries: RecentReview[]) => entries.filter((r) => r.key !== review.key);
  try {
    if (review.kind === "pr" && JSON.parse(localStorage.getItem(omittedKey) ?? "[]")[0] === listingKey(parsePreview(new URLSearchParams(review.params)))) keepListing([]);
    const next = without(readRecentReviews());
    localStorage.setItem(storageKey, JSON.stringify(next));
    return next;
  } catch {
    return without(current);
  }
}

export function clearRecentReviews() {
  try { localStorage.removeItem(storageKey); } catch { /* Storage can be disabled. */ }
  keepListing([]);
}

// Links carry no names of unpaired files. Those of the last such list stay in
// this browser, also for a reader in another tab.
const omittedKey = "compair:pr-omitted:v1";
const listingKey = ({ repo, pr, base, head }: Preview) => JSON.stringify([repo, pr, base, head]);

function keepListing(listing: unknown[]): boolean {
  try {
    localStorage.setItem(omittedKey, JSON.stringify(listing));
    return true;
  } catch {
    return false; // the reader then counts these files without naming them
  }
}

export function keepOmitted(preview: Preview): boolean {
  return !preview.omitted || keepListing([listingKey(preview), preview.omitted]);
}

export function withOmitted(preview: Preview): Preview {
  try {
    const [key, omitted] = JSON.parse(localStorage.getItem(omittedKey) ?? "[]");
    const named = Array.isArray(omitted) && omitted.every((f) => typeof f?.path === "string" && typeof f?.reason === "string");
    return key === listingKey(preview) && preview.total && named ? { ...preview, omitted } : preview;
  } catch {
    return preview;
  }
}
