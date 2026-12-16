"use client";

import { useMemo, useState } from "react";
import { leavesUnder, type ModelIndex } from "@/lib/model";
import type { ChangeMap } from "@/lib/review";
import { actions, useAppDispatch, useWorkbench } from "@/lib/store";

export function useVisibility(base: ModelIndex, head: ModelIndex, pairs: [number, number][], changes: ChangeMap) {
  const dispatch = useAppDispatch();
  const selection = useWorkbench(s => s.selection);
  const changeId = useWorkbench(s => s.selectedChangeId);
  const marked = useWorkbench(s => s.markedPair);
  const [history, setHistory] = useState<Set<string>[]>([new Set()]);
  const hidden = history[history.length - 1];

  // Match the entire placement path. A shared subassembly may contain the same edge many times.
  const ids = useMemo(() => {
    const edges = new Map(pairs);
    const b = new Map(base.leaves.map(o => [o.key, "b:" + o.key]));
    const h = new Map(head.leaves.map(o => [o.key, "h:" + o.key]));
    for (const o of base.leaves) {
      if (!o.path.length || !o.path.every(edge => edges.has(edge))) continue;
      const key = o.path.map(edge => edges.get(edge)).join(".");
      if (h.has(key)) b.set(o.key, h.get(key)!);
    }
    return { base: b, head: h, all: new Set([...b.values(), ...h.values()]) };
  }, [base, head, pairs]);

  const targets = useMemo(() => {
    const change = changeId !== null ? changes.targets.get(changeId) : null;
    const keys = marked ? { base: [], head: marked } : change ?? {
      base: selection?.side === "base" ? [selection.key] : [],
      head: selection?.side === "head" ? [selection.key] : [],
    };
    return new Set([
      ...leavesUnder(base, keys.base).map(o => ids.base.get(o.key)!),
      ...leavesUnder(head, keys.head).map(o => ids.head.get(o.key)!),
    ]);
  }, [base, head, changes, changeId, selection, marked, ids]);

  const visible = useMemo(() => ({
    base: { ...base, leaves: base.leaves.filter(o => !hidden.has(ids.base.get(o.key)!)) },
    head: { ...head, leaves: head.leaves.filter(o => !hidden.has(ids.head.get(o.key)!)) },
  }), [base, head, hidden, ids]);

  function apply(next: Set<string>) {
    if (next.size === hidden.size && [...next].every(id => hidden.has(id))) return;
    setHistory([...history.slice(-30), next]);
    dispatch(actions.fit());
  }
  const off = targets.size > 0 && [...targets].every(id => hidden.has(id));
  return {
    visible, off, count: targets.size, hidden: hidden.size, canUndo: history.length > 1,
    toggle() {
      const next = new Set(hidden);
      for (const id of targets) {
        if (off) next.delete(id);
        else next.add(id);
      }
      apply(next);
    },
    isolate: () => apply(new Set([...ids.all].filter(id => !targets.has(id)))),
    showAll: () => apply(new Set()),
    undo() {
      setHistory(history.slice(0, -1));
      dispatch(actions.fit());
    },
  };
}
