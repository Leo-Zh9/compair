import { flushSync } from "react-dom";

// Cross-fades the page from one theme to the other. The fade itself is the view transition in globals.css.
export function fadeTheme(change: () => void): void {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) change();
  else document.startViewTransition(() => flushSync(change));
}
