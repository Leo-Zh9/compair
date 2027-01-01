import { memo, useCallback, useLayoutEffect, useRef } from "react";
import type { Decision } from "@/lib/review";
import { IconCheck } from "../TopBar";
import { RowTick } from "./ChangeGroups";
import { addsToSelection } from "./studioActions";

/** A callback that stays the same and always runs the latest `fn`, so that rows do not draw again for it. */
export function useSteady<A extends unknown[], R>(fn: (...args: A) => R) {
  const latest = useRef(fn);
  useLayoutEffect(() => { latest.current = fn; });
  return useCallback((...args: A) => latest.current(...args), []);
}

export function IconFlag() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 13.5V2.8M3.5 3.3h8l-1.5 2.8 1.5 2.8h-8" />
    </svg>
  );
}

export function IconEyeOff() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.2 2.2l11.6 11.6M6.8 6.8a1.7 1.7 0 0 0 2.4 2.4" />
      <path d="M4 5.2C2.8 6.1 2 7.2 1.6 8c1.1 2.4 3.5 4.2 6.4 4.2 1 0 2-.2 2.8-.6M12 10.6c1.1-.8 1.9-1.7 2.4-2.6C13.3 5.6 10.9 3.8 8 3.8c-.6 0-1.2.1-1.7.2" />
    </svg>
  );
}

interface ListRowProps {
  id: number; // its change, or its place in the list of parts
  name: string;
  fullName?: string; // for the checkbox and the unhide button, when the name alone says too little
  tip?: string;
  sub?: string;
  subTip?: string;
  status?: string;
  spoken?: string; // a status for screen readers only
  delta?: string;
  decision?: Decision;
  selected: boolean;
  hidden: boolean;
  dimmed?: boolean;
  child?: boolean;
  change?: boolean;
  color: string;
  onPick: (id: number, add: boolean) => void;
  onUnhide: (id: number) => void;
}

/** One change or part of the side panel. A list can have a thousand, so each draws again only when it changes. */
export const ListRow = memo(function ListRow({
  id, name, fullName = name, tip, sub, subTip, status, spoken, delta, decision, selected, hidden, dimmed, child, change, color, onPick, onUnhide,
}: ListRowProps) {
  return (
    <div className={child ? "studio-list-row-wrap is-child" : "studio-list-row-wrap"} data-rows={id} data-hidden={hidden || dimmed || undefined}>
      <button type="button" aria-pressed={selected} className="studio-list-row" data-review-change={change ? id : undefined}
        onClick={(e) => onPick(id, addsToSelection(e))}>
        <span />
        <span className="studio-row-main">
          <span className="studio-row-name" data-tip={tip}>{name}</span>
          {spoken && <span className="sr-only">{spoken}</span>}
          {sub && <span className="studio-row-sub" data-tip={subTip}>{sub}</span>}
        </span>
        {status ? <span className="studio-row-status">{status}</span> : (
          <span className="studio-row-meta">
            {delta && <span className="studio-row-delta">{delta}</span>}
            {decision && (
              <span className="studio-decision-mark" data-state={decision} data-tip={decision === "accepted" ? "Approved" : "Flagged"}>
                {decision === "accepted" ? <IconCheck /> : <IconFlag />}
              </span>
            )}
          </span>
        )}
      </button>
      <RowTick on={selected} color={color} name={fullName} onToggle={() => onPick(id, true)} />
      {hidden && (
        <button type="button" className="studio-row-unhide" data-tip="Unhide" aria-label={`Unhide ${fullName}`}
          onClick={(e) => { e.stopPropagation(); onUnhide(id); }}>
          <IconEyeOff />
        </button>
      )}
    </div>
  );
});
