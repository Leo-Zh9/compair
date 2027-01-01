import { useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type Ref } from "react";

/** The narrowest inspector whose tabs, counts and part names still have room. Also where it starts. */
const MIN = 360;
/** How far the pointer goes past the smallest width before the inspector hides, and back before it shows. */
const PULL = 32;
/** As in studio.css. */
const SETTLE_MS = 180;

interface Drag {
  /** Where the pointer would be with an inspector of no width. */
  edge: number;
  startX: number;
  moved: boolean;
  hidden: boolean;
  /** The pointer's furthest point since the inspector last hid or showed. */
  turn: number;
  width?: number;
}

const least = (space: HTMLElement) => Math.min(MIN, space.clientWidth);
/** The docked panel leaves room for the model, the drawer a strip beside it. As in studio.css. */
const widest = (space: number, drawer: boolean) => drawer ? Math.min(Math.max(space - 48, MIN), space) : space - 420;
const slide = (space: HTMLElement, to: "open" | "closed") => {
  const shown = space.querySelector<HTMLElement>(".studio-panel")!.offsetWidth;
  space.dataset.panelSettling = to;
  space.style.setProperty("--panel-slide", to === "open" ? "0px" : `${shown}px`);
};

export interface PanelEdge {
  /** Slides the inspector away, then closes it. A second call on the way brings it back. */
  hide: () => void;
}

/** The edge of the inspector. A drag resizes it without a render. Dragged under its smallest width the inspector hides,
 * and leaves a tab to click or drag it back with. */
export function PanelResizer({ ref, open, width, drawer, onResize, onOpen, onClose }: {
  ref: Ref<PanelEdge>;
  open: boolean;
  width?: number;
  drawer: boolean;
  onResize: (width?: number) => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(undefined);
  const settling = useRef<number>(undefined);
  const wasOpen = useRef(open);

  const fit = (space: HTMLElement, value: number) =>
    Math.round(Math.max(least(space), Math.min(value, widest(space.clientWidth, drawer))));
  const shown = (space: HTMLElement) => space.querySelector<HTMLElement>(".studio-panel")!.offsetWidth;
  const settle = (space: HTMLElement, then?: () => void) => {
    window.clearTimeout(settling.current);
    settling.current = window.setTimeout(() => {
      if (then) return then();
      space.style.removeProperty("--panel-slide");
      delete space.dataset.panelSettling;
    }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : SETTLE_MS);
  };
  const hide = () => {
    const space = handle.current!.parentElement!;
    if (!open) return;
    if (space.dataset.panelSettling === "closed") {
      slide(space, "open");
      settle(space);
    } else {
      slide(space, "closed");
      settle(space, onClose);
    }
  };
  useImperativeHandle(ref, () => ({ hide }));

  // The inspector glides in from the edge of the screen when it is opened, not when the page loads.
  useLayoutEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    const space = handle.current!.parentElement!;
    window.clearTimeout(settling.current);
    delete space.dataset.panelSettling;
    space.style.setProperty("--panel-slide", open ? `${shown(space)}px` : "0px");
    if (!open) return;
    getComputedStyle(space).getPropertyValue("--panel-slide"); // the glide starts from here
    slide(space, "open");
    if (!drag.current) settle(space);
  }, [open]);
  useLayoutEffect(() => () => window.clearTimeout(settling.current), []);

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button) return;
    e.preventDefault();
    const space = e.currentTarget.parentElement!;
    window.clearTimeout(settling.current);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      edge: e.clientX + (open ? shown(space) : 0), startX: e.clientX, turn: e.clientX, moved: false,
      hidden: !open || space.dataset.panelSettling === "closed",
    };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const at = drag.current, x = e.clientX;
    if (!at || !(at.moved ||= Math.abs(x - at.startX) > 3)) return;
    const space = e.currentTarget.parentElement!, wanted = at.edge - x;
    at.turn = at.hidden ? Math.max(at.turn, x) : Math.min(at.turn, x);
    if (at.hidden) {
      if (at.turn - x <= PULL) return;
      if (open) slide(space, "open");
      else onOpen();
      at.hidden = false;
      at.turn = x;
    } else if (wanted < least(space) - PULL && x - at.turn > PULL) {
      slide(space, "closed");
      at.hidden = true;
      at.turn = x;
    }
    at.width = fit(space, wanted);
    space.style.setProperty("--panel-size", `${at.width}px`);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const at = drag.current, space = e.currentTarget.parentElement!;
    drag.current = undefined;
    if (!at || !open) return;
    if (at.hidden) return settle(space, () => {
      onResize(undefined);
      onClose();
    });
    if (at.width) onResize(at.width);
    settle(space);
  };
  const step = (e: KeyboardEvent<HTMLDivElement>) => {
    const space = e.currentTarget.parentElement!;
    if (!open) {
      if (e.key !== "Enter" && e.key !== " " && e.key !== "ArrowLeft") return;
      e.preventDefault();
      e.stopPropagation();
      return onOpen();
    }
    const now = shown(space);
    const next = { ArrowLeft: now + 16, ArrowRight: now - 16, Home: Infinity, End: MIN }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "ArrowRight" && now <= least(space)) hide();
    else onResize(fit(space, next));
  };

  const shared = {
    ref: handle,
    className: "studio-panel-resizer",
    onPointerDown: start,
    onPointerMove: move,
    onLostPointerCapture: end,
    onKeyDown: step,
  };
  // One element for both, so that a drag carries on as the inspector hides and shows.
  return open ? (
    <div
      key="edge"
      {...shared}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize inspector"
      aria-valuemin={MIN}
      aria-valuemax={Math.max(MIN, widest(window.innerWidth, drawer))}
      aria-valuenow={width ?? MIN}
      // The drawer keeps the keyboard focus within itself.
      tabIndex={drawer ? -1 : 0}
      data-tip="Drag to resize or hide, double-click to reset"
      onDoubleClick={() => onResize(undefined)}
    />
  ) : (
    <div
      key="edge"
      {...shared}
      role="button"
      aria-label="Show inspector"
      tabIndex={0}
      data-tip="Click or drag to show the inspector"
      data-hidden
      onClick={onOpen}
    />
  );
}
