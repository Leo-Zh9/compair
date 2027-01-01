import { LABEL, PRIORITY, type Category } from "@/types";
import { IconCheck, IconChevronDown, IconX } from "../TopBar";
import { leaves } from "./leaves";

export function categoryShortLabel(cat: Category): string {
  const label = LABEL[cat];
  return label[0].toUpperCase() + label.slice(1);
}

/** The square of a checkbox. A dash stands for some of them. */
function Tick({ on }: { on: boolean | "mixed" }) {
  return (
    <span className="studio-check" data-on={!!on || undefined} aria-hidden="true">
      {on === "mixed" ? <span className="studio-check-some" /> : on && <IconCheck />}
    </span>
  );
}

/** The dot of a row, which is a checkbox under the pointer and for a finger. Shift-click on the row does the same. */
export function RowTick({ on, color, name, onToggle }: { on: boolean | "mixed"; color: string; name: string; onToggle: () => void }) {
  return (
    <button type="button" role="checkbox" tabIndex={-1} className="studio-row-tick" aria-checked={on} aria-label={`Select ${name}`}
      style={{ "--tick": color } as React.CSSProperties} onClick={onToggle}>
      <Tick on={on} />
    </button>
  );
}

/** Chooses which groups of changes show, in the list and in the model. */
export function ChangeGroups({ groups, hidden, colors, open, onOpen, onChange, onKeyDown }: {
  groups: { cat: Category; count: number }[];
  hidden: ReadonlySet<Category>;
  colors: Record<Category, string>;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (hidden: Set<Category>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
}) {
  const shown = groups.filter(({ cat }) => !hidden.has(cat)), all = shown.length === groups.length;
  const one = !all && shown.length === 1 ? shown[0].cat : null;
  const sum = (list: typeof groups) => list.reduce((n, { count }) => n + count, 0);
  const label = all ? "All changes" : one ? categoryShortLabel(one) : `${shown.length} of ${groups.length} groups`;
  // Another revision can have groups that this one lacks. They come back together with the last one of these.
  const change = (next: Set<Category>) => onChange(groups.some(({ cat }) => next.has(cat)) ? next : new Set());
  const toggle = (cat: Category) => {
    const next = new Set(hidden);
    if (!next.delete(cat)) next.add(cat);
    change(next);
  };

  return (
    <>
      <div className="studio-filter-left">
        <button type="button" className="studio-cat-trigger" aria-haspopup="dialog" aria-expanded={open}
          aria-label={`Filter changes by category: ${label}`} data-tip={label} onClick={() => onOpen(!open)}>
          {one && <span className="studio-cat-swatch" style={{ background: colors[one] }} aria-hidden="true" />}
          <span className="studio-cat-trigger-label">{all || one ? label : <>{shown.length} of {groups.length}<span className="studio-cat-unit"> groups</span></>}</span>
          {!all && <span className="studio-cat-trigger-count">{sum(shown)}</span>}
          <span className="studio-chevron" aria-hidden="true"><IconChevronDown /></span>
        </button>
        {!all && (
          <button type="button" className="studio-cat-clear" aria-label="Show all changes" data-tip="Show all changes" onClick={() => change(new Set())}>
            <IconX />
          </button>
        )}
        {open && (
          <div ref={leaves} className="studio-cat-popover studio-popover-surface" role="dialog" aria-label="Change categories" onKeyDown={onKeyDown}>
            <div className="studio-cat-row">
              <button type="button" role="checkbox" className="studio-cat-option" aria-checked={all || (shown.length > 0 && "mixed")}
                onClick={() => change(new Set(all ? PRIORITY : []))}>
                <Tick on={all || (shown.length > 0 && "mixed")} />
                <span className="studio-cat-option-label">All changes</span>
                <span className="studio-cat-option-count">{sum(groups)}</span>
              </button>
            </div>
            {groups.map(({ cat, count }) => (
              <div key={cat} className="studio-cat-row">
                <button type="button" role="checkbox" className="studio-cat-option" aria-checked={!hidden.has(cat)} onClick={() => toggle(cat)}>
                  <Tick on={!hidden.has(cat)} />
                  <span className="studio-cat-swatch" style={{ background: colors[cat] }} aria-hidden="true" />
                  <span className="studio-cat-option-label">{categoryShortLabel(cat)}</span>
                  <span className="studio-cat-option-count">{count}</span>
                </button>
                {groups.length > 1 && (
                  <button type="button" className="studio-cat-only" aria-label={`Only ${categoryShortLabel(cat)}`}
                    onClick={() => change(new Set(PRIORITY.filter(other => other !== cat)))}>
                    Only
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="studio-cat-quick" role="group" aria-label="Show or hide groups">
        {groups.slice(0, 4).map(({ cat, count }) => {
          const name = categoryShortLabel(cat), on = !hidden.has(cat);
          return (
            <button key={cat} type="button" className="studio-cat-quick-btn" aria-pressed={on} aria-label={`Show ${name} (${count})`}
              data-tip={`${on ? "Hide" : "Show"} ${name}`} onClick={() => toggle(cat)}>
              <span className="studio-cat-swatch" style={{ background: colors[cat] }} aria-hidden="true" />
              <span className="studio-cat-quick-count">{count}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}
