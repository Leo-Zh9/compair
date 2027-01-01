export const FULL = "full"; // the last run of the light in a loading bar

/** The entrances of an element and what is in it, not its loops, progress or hover effects. */
const entrances = (el: Element) => el.getAnimations({ subtree: true })
  .filter(a => a instanceof CSSAnimation && a.animationName !== "studio-progress-fill" && Number.isFinite(a.effect?.getComputedTiming().endTime));

/** A ref for what is removed as soon as it closes. It stays on the screen just long enough to play its entrance
 * backwards, so that opening and closing always match. Without an entrance, or with reduced motion, it goes at once. */
export function leaves(el: HTMLElement | null) {
  if (!el) return;
  // One loading message replaces another without both on the screen.
  const message = el.role === "status" ? `.${el.classList[0]}` : null;
  if (message) document.querySelector(`${message}[data-leaving]`)?.remove();
  return () => {
    const parent = el.parentElement, next = el.nextSibling, box = el.getBoundingClientRect();
    const scrolled = [el, ...el.querySelectorAll("*")].filter(e => e.scrollTop).map(e => [e, e.scrollTop] as const);
    const entrance = entrances(el);
    const reached = Math.min(...entrance.map(a => Number(a.currentTime)));
    const unseen = entrance.some(a => Number(a.currentTime) <= (a.effect?.getComputedTiming().delay ?? 0));
    queueMicrotask(() => {
      if (el.isConnected || !parent?.isConnected || unseen) return;
      if (message && document.querySelector(message)) return;
      el.inert = true;
      el.setAttribute("aria-hidden", "true");
      parent.insertBefore(el, next?.parentNode === parent ? next : null);
      const exit = entrances(el);
      if (!exit.length) return el.remove();
      el.dataset.leaving = "";
      const filling = el.getAnimations({ subtree: true }).find(a => a.id === FULL);
      for (const a of exit) {
        a.currentTime = Math.min(reached, Number(a.effect!.getComputedTiming().endTime));
        a.playbackRate = -1.25;
        if (!filling) continue;
        a.pause();
        void filling.finished.then(() => a.play());
      }
      // What takes its place may move the others.
      if (!["absolute", "fixed"].includes(getComputedStyle(el).position)) {
        Object.assign(el.style, { position: "absolute", left: "0", top: "0", width: `${box.width}px` });
        const now = el.getBoundingClientRect();
        Object.assign(el.style, { left: `${box.left - now.left}px`, top: `${box.top - now.top}px` });
      }
      for (const [e, top] of scrolled) e.scrollTop = top;
      void Promise.allSettled(exit.map(a => a.finished)).then(() => el.remove());
    });
  };
}
