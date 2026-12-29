/** Glides a frame from its old height to its new one when something inside it changes. Returns the undo. */
export function glideHeight(frame: HTMLElement) {
  let shown = frame.offsetHeight; // the height at rest; 0 while not on screen
  let glide: Animation | undefined;
  const changed = new MutationObserver(() => {
    const from = glide?.playState === "running" ? frame.offsetHeight : shown;
    glide?.cancel();
    shown = frame.offsetHeight;
    if (!from || !shown || from === shown || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // A scroller that is short of its content only for the glide must not flash a scrollbar.
    glide = frame.animate(
      { height: [from + "px", shown + "px"], overflow: ["hidden", "hidden"], "--glide-overflow": ["hidden", "hidden"] },
      { duration: 180, easing: "ease-out" },
    );
  });
  // The window can resize the frame too. The next glide starts from that height.
  const resized = new ResizeObserver(() => {
    if (glide?.playState !== "running") shown = frame.offsetHeight;
  });
  changed.observe(frame, { subtree: true, childList: true, attributes: true, characterData: true });
  resized.observe(frame);
  return () => {
    changed.disconnect();
    resized.disconnect();
    glide?.cancel();
  };
}
