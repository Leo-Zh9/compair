import type { Coordinates } from "../approx/precision.ts";
// Local import budgets. Public GitHub downloads and compressed 3MFs have separate limits.
export const maxParts = 5_000;
export const maxShapes = 15_000; // of an SVG or LightBurn file. With 40,000 the page moves at 8 frames a second instead of 30.
export const maxTriangles = 4_000_000;
export const standardBytes = 100 * 1024 * 1024;
export const dwgBytes = 20 * 1024 * 1024; // reading one can take a hundred times its size in memory
export const binaryStlBytes = 84 + maxTriangles * 50;

// The CAD kernel needs about 1.5 s for each MB on a fast laptop. The time is for files that never end.
export const timeLimit = (bytes: number, cad: boolean) => 120_000 + (cad ? (6 * bytes) / 1000 : 0); // ms

export const CAD_IDLE_TIMEOUT_MS = 120_000;
export const NON_CAD_IDLE_TIMEOUT_MS = 60_000;

export type WatchdogReason = "idle" | "ceiling";
export type WatchdogOptions = {
  bytes: number;
  cad: boolean;
  idleMs?: number;
  ceilingMs?: number;
  onTimeout: (reason: WatchdogReason) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
};

export type Watchdog = {
  touch: () => void;
  stop: () => void;
  readonly active: boolean;
  readonly lastActivityAt: number;
  readonly startedAt: number;
  readonly idleMs: number;
  readonly ceilingMs: number;
};

// Activity-aware watchdog: resets idle timer on stage progress or heartbeats,
// while bounding total elapsed time at a finite hard ceiling.
export function createWatchdog(options: WatchdogOptions): Watchdog {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  const idleMs = options.idleMs ?? (options.cad ? CAD_IDLE_TIMEOUT_MS : NON_CAD_IDLE_TIMEOUT_MS);
  const ceilingMs =
    options.ceilingMs ??
    Math.max(timeLimit(options.bytes, options.cad), options.cad ? 3 * CAD_IDLE_TIMEOUT_MS : 2 * NON_CAD_IDLE_TIMEOUT_MS);
  const startedAt = now();
  let lastActivityAt = startedAt;
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };

  const schedule = () => {
    clear();
    if (!active) return;
    const current = now();
    const idleRemaining = lastActivityAt + idleMs - current;
    const ceilingRemaining = startedAt + ceilingMs - current;
    if (ceilingRemaining <= 0) {
      active = false;
      options.onTimeout("ceiling");
      return;
    }
    if (idleRemaining <= 0) {
      active = false;
      options.onTimeout("idle");
      return;
    }
    timer = setTimer(() => {
      timer = undefined;
      if (!active) return;
      const t = now();
      if (t >= startedAt + ceilingMs) {
        active = false;
        options.onTimeout("ceiling");
        return;
      }
      if (t >= lastActivityAt + idleMs) {
        active = false;
        options.onTimeout("idle");
        return;
      }
      schedule();
    }, Math.min(idleRemaining, ceilingRemaining));
  };

  schedule();

  return {
    touch() {
      if (!active) return;
      lastActivityAt = now();
      schedule();
    },
    stop() {
      active = false;
      clear();
    },
    get active() {
      return active;
    },
    get lastActivityAt() {
      return lastActivityAt;
    },
    get startedAt() {
      return startedAt;
    },
    idleMs,
    ceilingMs,
  };
}

// Two CAD kernels can work at the same time where the budget has room for both (budget.ts). Small files gain nothing.
export const together = (bytes: number, cores: number, room: boolean) => room && cores >= 4 && bytes >= 1e6;

// How long to wait for the second reader once the first file is read, which took `spent` ms. It started at the same time.
export const patience = (spent: number, ratio: number) => 5_000 + 3 * spent * ratio;

export const buffersOf = ({ parts }: { parts: { positions: Coordinates; index: Uint32Array }[] }) =>
  [...new Set(parts.flatMap((p) => [p.positions.buffer, p.index.buffer]))];

export function sizeError(file: { name: string; size: number }) {
  if (/\.dwg$/i.test(file.name) && file.size > dwgBytes) return "Choose DWG files up to 20 MB each.";
  if (file.size <= standardBytes) return "";
  if (!/\.stl$/i.test(file.name)) return "Choose files up to 100 MB each.";
  return file.size <= binaryStlBytes ? "" : "Choose a binary STL with at most 4 million triangles (about 200 MB).";
}
