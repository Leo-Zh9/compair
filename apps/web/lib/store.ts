"use client";
import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { useDispatch, useSelector } from "react-redux";

// Shared interaction state only. Server data stays in props and fetch hooks.

export type Side = "base" | "head";
export type ViewMode = "overlay" | "side";

export interface Selection {
  side: Side;
  // Occurrence key (component instance ids joined by "."), "" for the root.
  key: string;
}

export interface WorkbenchState {
  revisionId: number | null;
  comparisonId: number | null;
  selection: Selection | null;
  selectedChangeId: number | null;
  // A pair of occurrences to mark, e.g. from an interference finding (head side).
  markedPair: [string, string] | null;
  hidden: string[];
  isolated: string[] | null;
  search: string;
  partsOnly: boolean;
  viewMode: ViewMode;
  // Bumped whenever a panel asks the viewport to frame the current selection.
  frameNonce: number;
  fitNonce: number;
}

const initialState: WorkbenchState = {
  revisionId: null,
  comparisonId: null,
  selection: null,
  selectedChangeId: null,
  markedPair: null,
  hidden: [],
  isolated: null,
  search: "",
  partsOnly: false,
  viewMode: "overlay",
  frameNonce: 0,
  fitNonce: 0,
};

const slice = createSlice({
  name: "workbench",
  initialState,
  reducers: {
    selectOccurrence(state, a: PayloadAction<{ selection: Selection | null; frame?: boolean }>) {
      state.selection = a.payload.selection;
      state.markedPair = null;
      if (a.payload.frame) state.frameNonce++;
    },
    selectChange(state, a: PayloadAction<{ changeId: number | null; selection?: Selection | null; frame?: boolean }>) {
      state.selectedChangeId = a.payload.changeId;
      if (a.payload.selection !== undefined) state.selection = a.payload.selection;
      state.markedPair = null;
      if (a.payload.frame) state.frameNonce++;
    },
    markPair(state, a: PayloadAction<[string, string] | null>) {
      state.markedPair = a.payload;
      if (a.payload) {
        state.selection = { side: "head", key: a.payload[0] };
        state.frameNonce++;
      }
    },
    hide(state, a: PayloadAction<string>) {
      if (!state.hidden.includes(a.payload)) state.hidden.push(a.payload);
      if (state.isolated) state.isolated = state.isolated.filter((k) => k !== a.payload);
    },
    isolate(state, a: PayloadAction<string>) {
      state.isolated = [a.payload];
      state.hidden = state.hidden.filter((k) => !(k === a.payload || k.startsWith(a.payload + ".")));
      state.fitNonce++;
    },
    showAll(state) {
      state.hidden = [];
      state.isolated = null;
      state.fitNonce++;
    },
    fit(state) {
      state.fitNonce++;
    },
    setSearch(state, a: PayloadAction<string>) {
      state.search = a.payload;
    },
    setPartsOnly(state, a: PayloadAction<boolean>) {
      state.partsOnly = a.payload;
    },
    setViewMode(state, a: PayloadAction<ViewMode>) {
      state.viewMode = a.payload;
      state.fitNonce++;
    },
  },
});

export const actions = slice.actions;

export function makeStore(preloaded: Partial<WorkbenchState>) {
  return configureStore({
    reducer: { workbench: slice.reducer },
    preloadedState: { workbench: { ...initialState, ...preloaded } },
  });
}

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore["getState"]>;
export type AppDispatch = AppStore["dispatch"];

export const useAppDispatch = useDispatch.withTypes<AppDispatch>();
export const useAppSelector = useSelector.withTypes<RootState>();
export const useWorkbench = <T,>(pick: (s: WorkbenchState) => T) => useAppSelector((s) => pick(s.workbench));
