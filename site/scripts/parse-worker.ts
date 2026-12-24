import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { buffersOf, patience } from "../src/formats/limits.ts";
import { freshWhenFull, model, type Input } from "../src/formats/model.ts";
import type { Settings } from "../src/formats/settings.ts";
import type { Parsed } from "../src/approx/diff.ts";
import type { Side } from "../src/types.ts";

// The new file of a pair, when another worker reads it.
type Answer = { parsed: Parsed; at: number; error?: undefined } | { parsed?: undefined; error?: string }; // when it was read, in ms
let arrive: (answer: Answer) => void;
const other = new Promise<Answer>((resolve) => (arrive = resolve));
async function second(wait: number) {
  const silent = new Promise<Answer>((resolve) => setTimeout(resolve, wait, { error: "It did not answer." }));
  const answer = await Promise.race([other, silent]);
  if (answer.parsed) return answer;
  self.postMessage({ alone: true }); // the page stops the other worker, which gives its memory back
  throw new Error("The second reader failed. " + answer.error);
}

// Two large files are read while the person still looks at the window. The settings come with the click on Compare.
let clicked = 0, choose: (settings: Settings) => void;
const chosen = new Promise<Settings>((resolve) => (choose = resolve));

self.onmessage = async ({ data }) => {
  if (data.second) return arrive(data.second);
  if (data.settings) {
    clicked = Date.now();
    return choose(data.settings);
  }
  const { base, head, vendor, kernel, helped, file, side } = data, began = Date.now();
  try {
    const load = freshWhenFull(() => {
      if (!self.occtimportjs) importScripts(vendor + "occt-import-js.js");
      return new Promise((resolve, reject) => {
        // The page has the kernel already, unless its download failed.
        const instantiateWasm = (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) =>
          void WebAssembly.instantiate(kernel as WebAssembly.Module, imports).then(done, reject);
        self.occtimportjs({ locateFile: (file: string) => vendor + file, ...(kernel && { instantiateWasm }) }).then(resolve, reject);
      });
    });
    const read = async (file: Input, side: Side) => {
      let at = 0; // a BREP file waits for its unit, which is no time that it took to read
      const unit = () => {
        at = Date.now();
        return chosen.then((settings) => settings[side]);
      };
      const parsed = await model(file, unit, load);
      return { parsed, at: at || Date.now() };
    };
    if (file) {
      const answer = await read(file, side);
      return self.postMessage(answer, buffersOf(answer.parsed));
    }
    const first = helped && read(base, "base");
    if (first) first.catch(() => self.postMessage({ failed: true }));
    const settings = await chosen;
    let ended = began;
    const take = (answer: { parsed: Parsed; at: number }) => {
      ended = Math.max(ended, answer.at);
      return answer.parsed;
    };
    const result = await compare(base, head, load, settings, (progress) => self.postMessage({ progress }),
      first ? {
        base: () => first.then(take),
        head: () => second(patience(ended - began, head.bytes.length / base.bytes.length)).then(take),
      } : undefined);
    result.timing.readMs += Math.max(0, Math.min(clicked, ended) - began); // what was read before the click counts, too
    outlined(result.scene);
    const buffers = new Set(
      result.scene.meshes.flatMap((m) => [
        m.positions.buffer,
        m.index.buffer,
        ...(m.changedFaces ? [m.changedFaces.buffer] : []),
        ...(m.changedCuts ? [m.changedCuts.buffer] : []),
      ]),
    );
    self.postMessage({ result }, [...buffers]);
  } catch (error) {
    if (error instanceof Error && error.cause) console.warn(error.cause);
    self.postMessage({ error: error instanceof Error ? error.message : "Could not read the files." });
  }
};
