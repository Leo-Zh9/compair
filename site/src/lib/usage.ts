import { SITE_URL } from "./site.ts";

export type Use = "own-files" | "sample" | "pull-request";

const KEY = "compair:used";
const ACTIONS = ["pointerdown", "keydown", "wheel"];
let counted: unknown[] = []; // the UTC day, then what this tab has counted on it
let waiting: [Use, string] | undefined;
let acted = false;
if (typeof window !== "undefined")
  for (const action of ACTIONS) window.addEventListener(action, act, { capture: true, passive: true });

function act(event: Event) {
  if (!event.isTrusted) return;
  for (const action of ACTIONS) window.removeEventListener(action, act, { capture: true });
  acted = true;
  count();
}

// Called when a comparison is shown. The kind is all that is sent. What was compared stays in this
// tab, so that the same comparison counts once a day.
export function used(kind: Use, thing: string): void {
  if (!counts()) return;
  waiting = [kind, thing];
  if (acted) count();
}

// For a sample that nobody chose. It is in the address afterwards, so a reload would look like a choice.
export function notUsed(kind: Use, thing: string): void {
  if (counts()) isNew(`${kind} ${thing}`);
}

const counts = () => location.origin + "/" === SITE_URL && !navigator.webdriver;

function count() {
  if (waiting && isNew(waiting.join(" "))) void send(waiting[0]);
  waiting = undefined;
}

function isNew(entry: string): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const today = [counted, saved()].filter((list) => list[0] === day).flat();
  counted = [...new Set([day, ...today])];
  if (counted.includes(entry)) return false;
  counted.push(entry);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(counted));
  } catch {
    return true; // no storage, so only this page remembers
  }
  return true;
}

function saved(): unknown[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// Whether it arrives changes nothing on the page.
async function send(kind: Use) {
  try {
    await fetch("/api/used/", { method: "POST", body: kind, keepalive: true, credentials: "omit", priority: "low" });
  } catch {
    return;
  }
}
