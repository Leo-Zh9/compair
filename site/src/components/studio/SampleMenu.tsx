import { useEffect, useRef, useState } from "react";
import { IconCheck, IconChevronDown } from "../TopBar";
import { STUDIO_SAMPLES } from "./studioSamples";
import { leaves } from "./leaves";

export function SampleMenu({ current, onOpen }: { current: string; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const options = root.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [];
    ([...options].find(option => option.ariaSelected === "true") ?? options[0])?.focus();
    const leave = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", leave);
    document.addEventListener("focusin", leave);
    return () => {
      document.removeEventListener("mousedown", leave);
      document.removeEventListener("focusin", leave);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  // Keys pressed in the open menu are not shortcuts for the view behind it.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    e.stopPropagation();
    if (e.key === "Escape") return close();
    const options = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const index = options.indexOf(e.target as HTMLElement);
    const next = { ArrowDown: index + 1, ArrowUp: Math.max(index - 1, 0), Home: 0, End: options.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    options[next]?.focus();
  };

  return (
    <div className="studio-sample-menu" ref={root} onKeyDown={onKeyDown}>
      <button type="button" ref={trigger} className="studio-sample-trigger" aria-haspopup="listbox" aria-expanded={open}
        data-tip="Switch sample" onClick={() => setOpen(v => !v)}>
        <span className="sr-only">Sample: </span>
        <span className="studio-files-trigger-name">{STUDIO_SAMPLES.find(sample => sample.id === current)?.label}</span>
        <span className="studio-chevron" aria-hidden="true"><IconChevronDown /></span>
      </button>
      {open && (
        <div ref={leaves} className="studio-cat-popover studio-popover-surface" role="listbox" aria-label="Samples">
          {STUDIO_SAMPLES.filter(sample => !sample.unlisted).map(({ id, label }) => (
            <button key={id} type="button" role="option" aria-selected={id === current} className="studio-cat-option"
              onClick={() => {
                close();
                onOpen(id);
              }}>
              <span className="studio-cat-option-label">{label}</span>
              <span className="studio-cat-option-check" aria-hidden="true">{id === current && <IconCheck />}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
