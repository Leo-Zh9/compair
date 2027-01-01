import { FULL, leaves } from "./leaves";
import { loadingStep } from "./loadingSteps";

/** The current step, with light that fills the bar behind it. Without a known `part` of the work, from 0 to 1,
 * the light moves ever slower and does not reach the end by itself. */
export function LoadingBar({ step, part, onCancel }: { step: string; part?: number; onCancel?: () => void }) {
  const [full, phone] = loadingStep(step);
  return (
    <div ref={leaves} className={"studio-loading-bar studio-surface-bar" + (onCancel ? " studio-progress-hud" : "")} role="status" aria-live="polite">
      <span className="studio-progress-light" data-known={part !== undefined || undefined} aria-hidden="true"
        style={part === undefined ? undefined : { transform: `translateX(${100 * part - 100}%)` }} />
      <span className="studio-progress-text studio-tabular">{full}</span>
      <span className="studio-progress-text is-phone studio-tabular">{phone}</span>
      {onCancel && <button type="button" className="studio-progress-cancel" onClick={onCancel}>Cancel</button>}
    </div>
  );
}

/** The work is done, so the light runs to the end. The bar leaves after that. */
export function fillLoadingBar() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const light of document.querySelectorAll(".studio-loading-bar:not([data-leaving]) .studio-progress-light"))
    light.animate({ transform: [getComputedStyle(light).transform, "none"] }, { duration: 260, easing: "cubic-bezier(0.3, 0, 0.2, 1)", fill: "forwards", id: FULL });
}
