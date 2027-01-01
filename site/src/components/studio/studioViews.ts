// How the visitor last looked at each model, so that it opens that way again. Kept in this browser only.
import { isOrientation, type Orientation } from "./orientation.ts";

export interface ModelView {
  orientation: Orientation;
  camera: number[] | null; // position and target, or none for the whole model
}

const KEY = "compair:views:v1", MOST = 100;

function views(): [string, ModelView][] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(all) ? all.filter((entry) => Array.isArray(entry) && typeof entry[0] === "string") : [];
  } catch {
    return [];
  }
}

export function readView(key: string): ModelView | null {
  const view = views().find(([name]) => name === key)?.[1];
  if (!isOrientation(view?.orientation)) return null;
  const { orientation, camera } = view;
  return { orientation,
    camera: Array.isArray(camera) && camera.length === 6 && camera.every(Number.isFinite) ? camera : null };
}

/** Without a view the model opens as it did the first time. */
export function writeView(key: string, view: ModelView | null) {
  try {
    const others = views().filter(([name]) => name !== key);
    localStorage.setItem(KEY, JSON.stringify([...others, ...(view ? [[key, view]] : [])].slice(-MOST)));
  } catch {
    // Without storage the view lasts as long as the page.
  }
}
