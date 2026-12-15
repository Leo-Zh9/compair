"use client";
import { useRef } from "react";
import { Provider } from "react-redux";
import { makeStore, type AppStore, type WorkbenchState } from "@/lib/store";

export default function StoreProvider({ preloaded, children }: { preloaded: Partial<WorkbenchState>; children: React.ReactNode }) {
  const store = useRef<AppStore | null>(null);
  if (!store.current) store.current = makeStore(preloaded);
  return <Provider store={store.current}>{children}</Provider>;
}
