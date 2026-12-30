import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

const MIN = 320;
const DEFAULT = 340;
/** How far past its smallest width the inspector is pulled before it closes. */
const CLOSE_AFTER = 48;
/** As in studio.css. */
const SETTLE_MS = 180;

/** The widest it can be: the docked panel leaves room for the model, the drawer a strip beside it. As in studio.css. */
const widest = (space: number, drawer: boolean) => drawer ? Math.min(Math.max(space - 48, 360), space) : space - 420;

/** The edge of the inspector. A drag moves it without a render. Past its smallest width the inspector slides away under
 * the pointer, and closes when it is let go there. */
export function PanelResizer({ width, drawer, onResize, onClose }: { width?: number; drawer: boolean; onResize: (width?: number) => void; onClose: () => void }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ offset: number; before: string; width?: number; slide: number }>(undefined);
  const settling = useRef<number>(undefined);
  const room = (el: HTMLElement) => widest(el.parentElement!.clientWidth, drawer);
  const fit = (el: HTMLElement, value: number) => Math.round(Math.max(MIN, Math.min(value, room(el))));
  const shown = (el: HTMLElement) => el.parentElement!.querySelector<HTMLElement>(".studio-panel")!.offsetWidth;

  const settle = (space: HTMLElement) => {
    window.clearTimeout(settling.current);
    space.style.removeProperty("--panel-slide");
    delete space.dataset.panelSettling;
  };
  // Runs once the inspector is gone, so that it is not seen again for a frame.
  useLayoutEffect(() => {
    const space = handle.current!.parentElement!;
    return () => settle(space);
  }, []);

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.preventDefault();
    const el = e.currentTarget, space = el.parentElement!;
    settle(space);
    el.setPointerCapture(e.pointerId);
    drag.current = { offset: shown(el) + e.clientX, before: space.style.getPropertyValue("--panel-size"), slide: 0 };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const wanted = drag.current.offset - e.clientX, { style } = e.currentTarget.parentElement!;
    drag.current.width = fit(e.currentTarget, wanted);
    drag.current.slide = Math.min(Math.max(MIN - wanted, 0), MIN);
    style.setProperty("--panel-size", `${drag.current.width}px`);
    style.setProperty("--panel-slide", `${drag.current.slide}px`);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const last = drag.current, space = e.currentTarget.parentElement!;
    drag.current = undefined;
    if (!last?.width) return;
    const closing = last.slide > CLOSE_AFTER;
    if (last.slide) {
      space.dataset.panelSettling = closing ? "closed" : "open";
      space.style.setProperty("--panel-slide", closing ? `${MIN}px` : "0px");
    }
    if (!closing) onResize(last.width);
    settling.current = window.setTimeout(() => {
      if (!closing) return settle(space);
      onClose();
      space.style.setProperty("--panel-size", last.before);
    }, last.slide ? SETTLE_MS : 0);
  };
  const step = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const next = { ArrowLeft: shown(el) + 16, ArrowRight: shown(el) - 16, Home: room(el), End: MIN }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    onResize(fit(el, next));
  };

  return (
    <div
      ref={handle}
      className="studio-panel-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize inspector"
      aria-valuemin={MIN}
      aria-valuemax={Math.max(MIN, widest(window.innerWidth, drawer))}
      aria-valuenow={width ?? DEFAULT}
      // The drawer keeps the keyboard focus within itself.
      tabIndex={drawer ? -1 : 0}
      title="Drag to resize or close, double-click to reset"
      onPointerDown={start}
      onPointerMove={move}
      onLostPointerCapture={end}
      onKeyDown={step}
      onDoubleClick={() => onResize(undefined)}
    />
  );
}
