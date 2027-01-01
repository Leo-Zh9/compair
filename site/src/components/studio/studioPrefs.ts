export type PersistedTheme = "light" | "dark";
export type PersistedLayout = "single" | "split";
export type PersistedSingleMode = "standard" | "wipe" | "overlay";

export interface StudioPrefs {
  theme: PersistedTheme;
  layout?: PersistedLayout;
  singleMode?: PersistedSingleMode;
  fadeUnchanged?: boolean;
  synced?: boolean;
  lit?: boolean;
  panelOpen?: boolean;
  panelWidth?: number;
  versionNames: Record<string, string>;
}

const STORAGE_KEY = "compair:prefs:v1";

const DEFAULT_PREFS: StudioPrefs = {
  theme: "light",
  versionNames: {},
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function readStudioPrefs(): StudioPrefs {
  if (typeof window === "undefined") return { ...DEFAULT_PREFS, versionNames: {} };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS, versionNames: {} };
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) return { ...DEFAULT_PREFS, versionNames: {} };

    const out: StudioPrefs = {
      theme: parsed.theme === "dark" ? "dark" : "light",
      versionNames: {},
    };
    if (parsed.layout === "single" || parsed.layout === "split") out.layout = parsed.layout;
    if (
      parsed.singleMode === "standard" ||
      parsed.singleMode === "wipe" ||
      parsed.singleMode === "overlay"
    ) {
      out.singleMode = parsed.singleMode;
    }
    if (typeof parsed.fadeUnchanged === "boolean") out.fadeUnchanged = parsed.fadeUnchanged;
    if (typeof parsed.synced === "boolean") out.synced = parsed.synced;
    if (typeof parsed.lit === "boolean") out.lit = parsed.lit;
    if (typeof parsed.panelOpen === "boolean") out.panelOpen = parsed.panelOpen;
    if (typeof parsed.panelWidth === "number" && parsed.panelWidth > 0) out.panelWidth = parsed.panelWidth;
    if (isObject(parsed.versionNames)) {
      const names: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.versionNames)) {
        if (typeof v === "string" && v.trim()) names[k] = v.trim().slice(0, 48);
      }
      out.versionNames = names;
    }
    return out;
  } catch {
    return { ...DEFAULT_PREFS, versionNames: {} };
  }
}

export function writeStudioPrefs(patch: Partial<StudioPrefs>): void {
  if (typeof window === "undefined") return;
  try {
    const current = readStudioPrefs();
    const next: StudioPrefs = {
      ...current,
      ...patch,
      versionNames: patch.versionNames
        ? { ...patch.versionNames }
        : current.versionNames,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private browsing / quota exceeded)
  }
}

export function subscribeStudioTheme(cb: (theme: PersistedTheme) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY) return;
    cb(readStudioPrefs().theme);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
