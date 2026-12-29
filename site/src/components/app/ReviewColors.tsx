import { useEffect, useRef, useState } from "react";
import { COLOR, type Category } from "@/types";

const storageKey = "compair:review-colors:v1";
const earlierKey = "datam:review-colors:v1";
const groups: [string, Category, ...Category[]][] = [
  ["Added", "added"],
  ["Removed", "removed"],
  ["Reshaped", "geometry_modified"],
  ["Moved", "position_modified"],
  ["Property", "property_changed"],
  ["Quantity", "quantity_changed"],
  ["Needs verification", "geometry_inconclusive", "unresolved_identity"],
  ["File details", "metadata_changed", "hierarchy_changed"],
];

// Keep colored labels readable on the selected row (#101010).
function readable(hex: string) {
  if (!/^#[\da-f]{6}$/i.test(hex)) return false;
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b >= .199;
}

export function useReviewColors() {
  const [colors, setColors] = useState(COLOR);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? localStorage.getItem(earlierKey) ?? "null");
      if (!saved) return;
      const next = { ...COLOR };
      for (const [, key, ...aliases] of groups) {
        if (typeof saved[key] !== "string" || !readable(saved[key])) continue;
        for (const cat of [key, ...aliases]) next[cat] = saved[key];
      }
      setColors(next);
    } catch { /* Storage is optional. */ }
  }, []);
  function save(next: typeof COLOR) {
    setColors(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch { /* The palette still applies for this session. */ }
  }
  return { colors, save };
}

export function ReviewColors({ colors, save }: ReturnType<typeof useReviewColors>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(colors);
  const invalid = groups.find(([, key]) => !readable(draft[key]!));
  return <>
    <button type="button" className="palette-trigger studio-top-btn" aria-label="Change colors" title="Change colors"
      aria-haspopup="dialog" onClick={() => { setDraft(colors); dialog.current?.showModal(); }}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
        <path d="M12 21a9 9 0 1 1 9-9c0 3-2 4-4 4h-2a2 2 0 0 0-2 2c0 1 1 3-1 3Z"/>
        {[[7,12],[10,8],[15,8],[17,12]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="1.3" stroke="none" fill="currentColor"/>)}
      </svg>
      <span>Colors</span>
    </button>
    <dialog ref={dialog} className="palette-dialog" aria-labelledby="palette-title">
      <form method="dialog" className="dialog-inner" onSubmit={() => save(draft)}>
        <h2 id="palette-title">Change colors</h2>
        <button type="button" className="close" aria-label="Cancel" onClick={() => dialog.current?.close()}>×</button>
        <p>Use these highlight colors for two-file reviews in this browser.</p>
        <div className="palette-list">
          {groups.map(([label, key, ...aliases]) => (
            <label key={key}>
              {label}
              <input type="color" value={draft[key]} aria-invalid={!readable(draft[key]!)}
                onChange={event => {
                  const next = { ...draft };
                  for (const cat of [key, ...aliases]) next[cat] = event.target.value;
                  setDraft(next);
                }}/>
            </label>
          ))}
        </div>
        {invalid && <p role="alert">Choose a lighter color for {invalid[0]} so highlights stay readable on the dark model view.</p>}
        <div className="palette-actions">
          <button type="button" onClick={() => setDraft(COLOR)}>Restore defaults</button>
          <button className="btn btn-primary" disabled={!!invalid}>Apply</button>
        </div>
      </form>
    </dialog>
  </>;
}
