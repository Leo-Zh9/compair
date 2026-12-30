"use client";

import { useEffect, useRef } from "react";

const DELAY = 450, GAP = 8;

/** The one tooltip of the site. It shows the data-tip of what the mouse rests on or the keyboard reaches, with the
 * shortcut in data-key. A tip that repeats the text of its element shows only while that text is cut off. */
export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tip = ref.current!, [text, key] = tip.children as unknown as HTMLElement[];
    const listeners = new AbortController(), on = { signal: listeners.signal, capture: true, passive: true };
    let owner: HTMLElement | null = null, timer = 0, closed = -Infinity, tabbed = false, x = 0, y = 0;

    const close = () => {
      clearTimeout(timer);
      if (!tip.matches(":popover-open")) return;
      if (owner?.getAttribute("aria-describedby") === tip.id) owner.removeAttribute("aria-describedby");
      tip.hidePopover();
      closed = performance.now();
    };
    const open = (byKeyboard: boolean) => {
      const label = owner?.isConnected && owner.dataset.tip;
      if (!owner || !label) return;
      const cut = [owner, ...owner.querySelectorAll("*")].some(el => el.scrollWidth > el.clientWidth + 1 && el.clientWidth);
      if (owner.textContent?.includes(label) && !owner.dataset.key && !cut) return;
      text.textContent = label;
      key.textContent = owner.dataset.key ?? "";
      if (!(owner.ariaLabel ?? owner.textContent ?? "").includes(label)) owner.setAttribute("aria-describedby", tip.id);
      tip.toggleAttribute("data-next", !byKeyboard && performance.now() - closed < 300);
      // Its width depends on the room to its right.
      tip.style.left = "0";
      tip.showPopover();
      // A long edge has its tip at the pointer.
      const box = owner.getBoundingClientRect(), long = !byKeyboard && box.height > 200;
      const middle = long ? x : box.left + box.width / 2, top = long ? y - GAP : box.top, bottom = long ? y + GAP * 2 : box.bottom;
      const { offsetWidth: width, offsetHeight: height } = tip;
      const above = bottom + GAP + height > innerHeight - GAP && top - GAP - height >= GAP;
      tip.dataset.side = above ? "above" : "below";
      tip.style.left = `${Math.max(GAP, Math.min(innerWidth - width - GAP, middle - width / 2))}px`;
      tip.style.top = `${above ? top - GAP - height : Math.min(bottom + GAP, innerHeight - height - GAP)}px`;
    };
    const reach = (el: Element | null, byKeyboard: boolean) => {
      const next = el?.closest<HTMLElement>("[data-tip]") ?? null;
      if (next === owner) return;
      close();
      owner = next;
      if (next) timer = window.setTimeout(open, byKeyboard || performance.now() - closed < 300 ? 0 : DELAY, byKeyboard);
    };

    addEventListener("pointerover", e => { if (e.pointerType !== "touch") reach(e.target as Element, false); }, on);
    addEventListener("pointermove", e => { x = e.clientX; y = e.clientY; }, on);
    document.documentElement.addEventListener("pointerleave", () => reach(null, false), { signal: on.signal });
    addEventListener("focusin", e => { if (tabbed) reach(e.target as Element, true); }, on);
    addEventListener("focusout", () => reach(null, true), on);
    // Not where the focus returns to when a window closes.
    addEventListener("keydown", e => { tabbed = e.key === "Tab"; }, on);
    addEventListener("pointerdown", () => { tabbed = false; }, on);
    // What was pressed is known, so its tip stays away until the next visit.
    for (const event of ["pointerdown", "keydown", "wheel", "scroll", "blur"]) addEventListener(event, close, on);
    return () => { listeners.abort(); close(); };
  }, []);
  return <div ref={ref} id="tip" className="tip" role="tooltip" popover="manual"><span /><kbd /></div>;
}
