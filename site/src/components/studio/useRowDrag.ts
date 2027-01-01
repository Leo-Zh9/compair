import { useCallback, useEffect, useRef, useState } from "react";

const EDGE = 32; // px at the ends of the list where a drag scrolls it

let watch: ResizeObserver | undefined;

/** Keeps a row in the list while the details open below it, which makes the list shorter. */
function keepInView(row: Element) {
  const list = row.closest(".studio-list-scroll");
  watch?.disconnect();
  if (!list) return;
  let timer: ReturnType<typeof setTimeout>;
  const observer = watch = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => observer.disconnect(), 1000); // from the last change that was drawn, which a slow computer does late
    const box = list.getBoundingClientRect(), { top, bottom } = row.getBoundingClientRect();
    if (bottom > box.bottom) list.scrollTop += bottom - box.bottom + 8;
    else if (top < box.top + EDGE) list.scrollTop += top - box.top - EDGE;
  });
  observer.observe(list); // it also reports the size at the start
}

/**
 * Picks rows by dragging over them: from anywhere on a row with a mouse, from its checkbox with a finger, which scrolls
 * the list otherwise. A row has its ids in `data-rows`. `onDrag` gets the ids from the first row to the pointer, and
 * whether they come off: a drag from a checkbox that is on takes out.
 */
export function useRowDrag(onDrag: (ids: string[], off: boolean) => void) {
  const [dragging, setDragging] = useState(false);
  const moved = useRef(false);
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    stop.current?.();
    moved.current = false;
    const list = e.currentTarget, target = e.target as Element, { pointerId } = e;
    const tick = target.closest(".studio-row-tick"), first = target.closest("[data-rows]");
    if (!first || e.button || !e.isPrimary || (e.pointerType !== "mouse" && !tick)) return;
    const off = tick?.getAttribute("aria-checked") === "true";
    let y = e.clientY, frame = 0, last: Element = first;

    const update = () => {
      const rows = [...list.querySelectorAll("[data-rows]")], box = list.getBoundingClientRect();
      const at = Math.min(Math.max(y, box.top), box.bottom - 1);
      const row = rows.filter((r) => r.getBoundingClientRect().top <= at).at(-1) ?? rows[0];
      if (!row || row === last) return;
      last = row;
      if (!moved.current) setDragging(moved.current = true);
      const [a, b] = [rows.indexOf(first), rows.indexOf(row)].sort((m, n) => m - n);
      onDrag(rows.slice(a, b + 1).flatMap((r) => r.getAttribute("data-rows")!.split(" ")), off);
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      if (!moved.current) return;
      const box = list.getBoundingClientRect();
      const past = Math.min(y - box.top - EDGE, 0) || Math.max(y - box.bottom + EDGE, 0);
      if (!past) return;
      list.scrollTop += Math.max(-16, Math.min(16, past / 3));
      update();
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      y = event.clientY;
      update();
    };
    const end = (event: PointerEvent) => { if (event.pointerId === pointerId) stop.current?.(); };
    stop.current = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      stop.current = undefined;
      setDragging(false);
      if (moved.current) keepInView(last);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    frame = requestAnimationFrame(scroll);
  };

  // A drag that ends on its first row is not a click on it. A click by keyboard has no detail.
  const onClickCapture = useCallback((e: React.MouseEvent) => {
    if (!moved.current || !e.detail) return;
    moved.current = false;
    e.stopPropagation();
  }, []);

  const onClick = useCallback((e: React.MouseEvent) => {
    const row = (e.target as Element).closest("[data-rows]");
    if (row) keepInView(row);
  }, []);

  return { dragging, handlers: { onPointerDown, onClickCapture, onClick } };
}
