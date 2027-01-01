import { loadSample } from "@/data";
import { sampleByName } from "@/lib/samples";
import { prepareGeometries } from "./builtGeometry";

type Sample = Awaited<ReturnType<typeof loadSample>>;
interface Opening { sample: Promise<Sample>; stop: AbortController; done: number }

const DOWNLOAD = 0.9; // of the work, the rest is making the model ready
const openings = new Map<string, Opening>(); // kept, so that a sample opens at once the next time

function start(name: string) {
  const stop = new AbortController(), total = sampleByName(name).bytes;
  let bytes = 0;
  const load = async () => {
    const loaded = await loadSample(name, stop.signal, (more) => { opening.done = DOWNLOAD * Math.min(1, (bytes += more) / total); });
    await prepareGeometries([loaded.scene], stop.signal, (part) => { opening.done = DOWNLOAD + (1 - DOWNLOAD) * part; });
    opening.done = 1;
    return loaded;
  };
  const opening: Opening = { stop, done: 0, sample: Promise.resolve().then(load) };
  opening.sample.catch(() => { if (openings.get(name) === opening) openings.delete(name); });
  openings.set(name, opening);
  return opening;
}

/** A sample that is ready to show. Its download stops when the visitor cancels or opens something else. */
export async function openSample(name: string, signal: AbortSignal, onPart: (part: number) => void) {
  signal.throwIfAborted();
  const opening = openings.get(name) ?? start(name);
  const cancel = () => {
    if (opening.done === 1) return;
    openings.delete(name);
    opening.stop.abort();
  };
  signal.addEventListener("abort", cancel, { once: true });
  const told = setInterval(() => onPart(opening.done), 60);
  try {
    return await opening.sample;
  } finally {
    clearInterval(told);
    signal.removeEventListener("abort", cancel);
  }
}

let early = false;
/** Gets the samples while the visitor is still choosing one, the smallest first. */
export async function preloadSamples(names: string[]) {
  if (early || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  early = true;
  for (const name of [...names].sort((a, b) => sampleByName(a).bytes - sampleByName(b).bytes))
    await (openings.get(name) ?? start(name)).sample.catch(() => {});
}
