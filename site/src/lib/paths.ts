import vendor from "./vendor.json";

// Files in public/ are served under the base path (/datum on GitHub Pages, empty on
// Vercel). next/link adds it to page links; fetches, workers and plain <a> need this.
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");

export const asset = (path: string) => `${BASE_PATH}${path}`;

// The CAD reader and comparison worker, in a directory named by their content hash
// (scripts/copy-vendor.mjs), so it can be cached for good.
export const VENDOR = asset(`/vendor/${vendor.dir}/`);
export const OCCT_VERSION = vendor.version;
