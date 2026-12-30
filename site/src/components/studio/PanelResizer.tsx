import { useRef, type KeyboardEvent, type PointerEvent } from "react";

const MIN = 320;
const DEFAULT = 340;

/** The widest it can be: the docked panel leaves room for the model, the drawer a strip beside it. As in studio.css. */
const widest = (space: number, drawer: boolean) => drawer ? Math.min(Math.max(space - 48, 360), space) : space - 420;

/** The edge of the inspector. A drag moves it without a render; the width is kept when the drag ends. */
export function PanelResizer({ width, drawer, onResize }: { width?: number; drawer: boolean; onResize: (width?: number) => void }) {
  const drag = useRef<{ offset: number; width?: number }>(undefined);
  const room = (el: HTMLElement) => widest(el.parentElement!.clientWidth, drawer);
  const fit = (el: HTMLElement, value: number) => Math.round(Math.max(MIN, Math.min(value, room(el))));
  const shown = (el: HTMLElement) => el.parentElement!.querySelector<HTMLElement>(".studio-panel")!.offsetWidth;

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    drag.current = { offset: shown(el) + e.clientX };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current.width = fit(e.currentTarget, drag.current.offset - e.clientX);
    e.currentTarget.parentElement!.style.setProperty("--panel-size", `${drag.current.width}px`);
  };
  const end = () => {
    const next = drag.current?.width;
    drag.current = undefined;
    if (next) onResize(next);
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
      className="studio-panel-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize inspector"
      aria-valuemin={MIN}
      aria-valuemax={Math.max(MIN, widest(window.innerWidth, drawer))}
      aria-valuenow={width ?? DEFAULT}
      // The drawer keeps the keyboard focus within itself.
      tabIndex={drawer ? -1 : 0}
      title="Drag to resize, double-click to reset"
      onPointerDown={start}
      onPointerMove={move}
      onLostPointerCapture={end}
      onKeyDown={step}
      onDoubleClick={() => onResize(undefined)}
    />
  );
}
