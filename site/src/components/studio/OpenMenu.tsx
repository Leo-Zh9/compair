import { useEffect, useRef, useState } from "react";
import { IconExternal } from "../PrScope";
import { glideHeight } from "../glideHeight";
import { IconCheck, IconChevronDown, IconX } from "../TopBar";
import type { RecentReview } from "@/lib/recentReviews";
import { STUDIO_SAMPLES } from "./studioSamples";
import { leaves } from "./leaves";

const FEW = 5;
const day = (time: number) => {
  const date = new Date(time), today = new Date();
  return date.toDateString() === today.toDateString() ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric", ...(date.getFullYear() !== today.getFullYear() && { year: "numeric" }) });
};
const fileName = (path: string) => path.split("/").at(-1);

interface OpenMenuProps {
  name: string;
  detail?: string;
  tip?: string;
  recent: RecentReview[];
  current: string | null; // the key of the recent comparison or the id of the sample on the screen
  folded: boolean; // whether the recent comparisons start folded away
  onRecent: (review: RecentReview) => void;
  onRemove: (review: RecentReview) => void;
  onClear: () => void;
  onSample: (id: string) => void;
  onNear: () => void; // before the visitor chooses, so that a sample can load early
  change?: { label: string; open: () => void };
  source?: { href: string; title: string } | null;
}

/** The name of what is open, and the way to what was open before. */
export function OpenMenu({ name, detail, tip, recent, current, folded, onRecent, onRemove, onClear, onSample, onNear, change, source }: OpenMenuProps) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const menu = root.current!.querySelector<HTMLElement>('[role="menu"]')!, stopGlide = glideHeight(menu);
    const items = menu.querySelectorAll<HTMLElement>('[role^="menuitem"]');
    ([...items].find(item => item.ariaChecked === "true") ?? items[0])?.focus();
    const leave = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", leave);
    document.addEventListener("focusin", leave);
    return () => {
      stopGlide();
      document.removeEventListener("mousedown", leave);
      document.removeEventListener("focusin", leave);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const choose = (action: () => void) => () => {
    close();
    action();
  };

  const remove = (review: RecentReview) => {
    const rows = [...root.current!.querySelectorAll<HTMLElement>(".studio-open-row > .studio-open-item")];
    const at = recent.indexOf(review);
    (rows[at + 1] ?? rows[at - 1] ?? root.current!.querySelector<HTMLElement>('[aria-label="Samples"] .studio-open-item'))?.focus();
    onRemove(review);
  };

  // Keys pressed in the open menu are not shortcuts for the view behind it.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    e.stopPropagation();
    if (e.key === "Escape") return close();
    const target = e.target as HTMLElement, row = target.closest(".studio-open-row");
    if (row && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      return row.querySelector<HTMLElement>(e.key === "ArrowRight" ? ".studio-open-remove" : ".studio-open-item")!.focus();
    }
    if (row && (e.key === "Delete" || e.key === "Backspace")) return row.querySelector<HTMLElement>(".studio-open-remove")!.click();
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(.studio-open-remove)')];
    const index = items.indexOf(row?.querySelector<HTMLElement>(".studio-open-item") ?? target);
    const next = { ArrowDown: Math.min(index + 1, items.length - 1), ArrowUp: Math.max(index - 1, 0), Home: 0, End: items.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    items[next]?.focus();
  };

  const item = (key: string, label: string, note: string | undefined, side: string | undefined, onClick: () => void) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={key === current} className="studio-open-item" onClick={onClick}>
      <span className="studio-open-item-name">{label}</span>
      <span className="studio-open-item-side">{key === current ? <IconCheck /> : side}</span>
      {note && <small>{note}</small>}
    </button>
  );

  return (
    <div className="studio-open-menu" ref={root} onKeyDown={onKeyDown} onPointerEnter={onNear} onFocus={onNear}>
      <button type="button" ref={trigger} className="studio-open-trigger" aria-haspopup="menu" aria-expanded={open}
        data-tip={tip ?? "Recent and samples"} onClick={() => { setAll(false); setUnfolded(!folded); setOpen(v => !v); }}>
        <span className="sr-only">Open: </span>
        <span className="studio-open-name">{name}</span>
        {detail && <span className="studio-open-detail">{detail}</span>}
        <span className="studio-chevron" aria-hidden="true"><IconChevronDown /></span>
      </button>
      {open && (
        <div ref={leaves} className="studio-cat-popover studio-popover-surface" role="menu" aria-label="Recent and samples">
          {change && (
            <div role="group" className="studio-open-group">
              <button type="button" role="menuitem" className="studio-open-item" onClick={choose(change.open)}>{change.label}</button>
            </div>
          )}
          {(recent.length > 0 || !folded) && <div role="group" aria-label="Recent" className="studio-open-group">
            <div className="studio-open-head">
              {recent.length ? (
                <button type="button" role="menuitem" className="studio-open-fold" aria-expanded={unfolded} onClick={() => setUnfolded(v => !v)}>
                  Recent <span>{recent.length}</span>
                  <span className="studio-chevron" aria-hidden="true"><IconChevronDown /></span>
                </button>
              ) : <span aria-hidden="true">Recent</span>}
              {recent.length > 0 && unfolded && <button type="button" role="menuitem" onClick={() => { onClear(); trigger.current?.focus(); }}>Clear</button>}
            </div>
            {unfolded && recent.slice(0, all ? undefined : FEW).map(review => (
              <div key={review.key} role="none" className="studio-open-row">
                {item(review.key, review.title, review.files.map(fileName).join(", "), day(review.viewedAt), choose(() => onRecent(review)))}
                <button type="button" role="menuitem" className="studio-open-remove" aria-label={`Remove ${review.title} from recent`} data-tip="Remove from recent"
                  tabIndex={-1} onClick={() => remove(review)}><IconX /></button>
              </div>
            ))}
            {unfolded && !all && recent.length > FEW && (
              <button type="button" role="menuitem" className="studio-open-item is-quiet"
                onClick={(e) => { (e.currentTarget.previousElementSibling!.firstElementChild as HTMLElement).focus(); setAll(true); }}>Show all {recent.length}</button>
            )}
            {!recent.length && <p>Your comparisons will show here.</p>}
          </div>}
          <div role="group" aria-label="Samples" className="studio-open-group">
            <div className="studio-open-head" aria-hidden="true">Samples</div>
            {STUDIO_SAMPLES.filter(sample => !sample.unlisted).map(({ id, label }) => item(id, label, undefined, undefined, choose(() => onSample(id))))}
          </div>
          {source && (
            <div role="group" className="studio-open-group">
              <a role="menuitem" className="studio-open-item" href={source.href} target="_blank" rel="noopener noreferrer" title={source.title} onClick={close}>
                View source files <IconExternal />
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
