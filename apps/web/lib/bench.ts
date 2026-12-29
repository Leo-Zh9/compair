"use client";
import { createContext, useContext } from "react";

// Benchmark E switches (docs/evaluation.md). All of them come from the query string:
//   render=baseline  one Mesh per occurrence with its own geometry and material, tree not virtualised
//   tree=expanded    open every node of the structure tree on load
//   bench=1          publish timings on window.__compairBench

export type RenderVariant = "optimised" | "baseline";

export interface BenchConfig {
  render: RenderVariant;
  expandAll: boolean;
  bench: boolean;
}

export const DEFAULT_BENCH: BenchConfig = { render: "optimised", expandAll: false, bench: false };

export function parseBench(q: { render?: string; tree?: string; bench?: string }): BenchConfig {
  return {
    render: q.render === "baseline" ? "baseline" : "optimised",
    expandAll: q.tree === "expanded",
    bench: q.bench === "1",
  };
}

export const BenchContext = createContext<BenchConfig>(DEFAULT_BENCH);
export const useBenchConfig = () => useContext(BenchContext);

interface PendingSelect {
  key: string;
  t0: number;
  applied: boolean;
}

export interface BenchState {
  variant: RenderVariant;
  // Occurrences the viewport should draw, and how many have a mesh on screen.
  expected: number;
  drawn: number;
  // performance.now() (ms since navigation start) after the first frame with every mesh drawn.
  loadMs: number | null;
  // Frames rendered by the 3D view so far, and the main-thread time spent drawing them
  // (from before the scene update to after the draw calls are issued; not GPU time).
  frames: number;
  renderMs: number;
  selections: number[];
  orbit: ((ms?: number) => Promise<{ frames: number; ms: number; rafs: number }>) | null;
  digest: (() => string[]) | null;
  pending: PendingSelect | null;
  rendered: boolean;
  frameStart: number;
  parts: Map<string, number>;
}

let state: BenchState | null = null;

export function benchStart(cfg: BenchConfig) {
  if (!cfg.bench || typeof window === "undefined" || state) return;
  state = {
    variant: cfg.render,
    expected: -1,
    drawn: 0,
    loadMs: null,
    frames: 0,
    renderMs: 0,
    selections: [],
    orbit: null,
    digest: null,
    pending: null,
    rendered: false,
    frameStart: 0,
    parts: new Map(),
  };
  (window as unknown as { __compairBench: BenchState }).__compairBench = state;
}

export const benchActive = () => state;

export function benchExpected(n: number) {
  if (state) state.expected = n;
}

// A render group reports how many occurrences it currently draws (0 when it unmounts).
export function benchDrawn(id: string, n: number) {
  if (!state) return;
  state.drawn += n - (state.parts.get(id) ?? 0);
  if (n === 0) state.parts.delete(id);
  else state.parts.set(id, n);
}

export function benchMarkSelect(key: string, t0: number) {
  if (state) state.pending = { key, t0, applied: false };
}

// Called when colours reach the GPU buffers; the next rendered frame shows them.
export function benchColoursApplied(items: { key: string; color: string }[], selectedColor: string) {
  const p = state?.pending;
  if (!p || p.applied) return;
  for (const it of items) {
    if (it.color === selectedColor && (it.key === p.key || it.key.startsWith(p.key + "."))) {
      p.applied = true;
      return;
    }
  }
}

// Runs inside the render loop before the scene is drawn.
export function benchBeforeRender() {
  if (!state) return;
  state.rendered = true;
  state.frames++;
  state.frameStart = performance.now();
}

// Runs after every render-loop iteration, after the scene is drawn.
export function benchAfterRender() {
  if (!state || !state.rendered) return;
  state.rendered = false;
  const now = performance.now();
  state.renderMs += now - state.frameStart;
  if (state.loadMs === null && state.expected > 0 && state.drawn >= state.expected) state.loadMs = now;
  const p = state.pending;
  if (p && p.applied) {
    state.selections.push(now - p.t0);
    state.pending = null;
  }
}
