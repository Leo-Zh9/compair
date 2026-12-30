export const studioActions = {
  standard: { label: "Standard", key: "1" },
  wipe: { label: "Wipe", key: "2" },
  overlay: { label: "Overlay", key: "3" },
  layout: { label: "Single view / Side by side", key: "L" },
  fade: { label: "Fade unchanged", key: "F" },
  hideRemoved: { label: "Hide removed", key: "D" },
  pan: { label: "Pan", key: "P" },
  sync: { label: "Sync views", key: "S" },
  reset: { label: "Reset view", key: "R" },
  isolate: { label: "Isolate", key: "I" },
  hide: { label: "Hide / Unhide", key: "H" },
  clear: { label: "Clear selection", key: "Escape" },
  theme: { label: "Dark mode", key: "T" },
  shortcuts: { label: "Keyboard shortcuts", key: "/" },
} as const;

export const studioHint = ({ label, key }: { label: string; key: string }) =>
  `${label} (${key === "Escape" ? "Esc" : key})`;

// Whether a click adds to the selection instead of replacing it.
export const addsToSelection = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => e.shiftKey || e.metaKey || e.ctrlKey;
