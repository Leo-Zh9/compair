import type { ReactNode } from "react";
import { leaves } from "./leaves";

/** The current step, with light that sweeps behind it. The steps have no known length, so it shows no percentage. */
export function LoadingBar({ children, onCancel }: { children: ReactNode; onCancel?: () => void }) {
  return (
    <div ref={leaves} className={"studio-loading-bar studio-surface-bar" + (onCancel ? " studio-progress-hud" : "")} role="status" aria-live="polite">
      <span className="studio-progress-light" aria-hidden="true" />
      <span className="studio-progress-text studio-tabular">{children}</span>
      {onCancel && <button type="button" className="studio-progress-cancel" onClick={onCancel}>Cancel</button>}
    </div>
  );
}
