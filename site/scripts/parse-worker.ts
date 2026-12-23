import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import type { Parsed } from "../src/approx/diff.ts";
import { buffersOf } from "../src/formats/limits.ts";
import { model, type Reader } from "../src/formats/model.ts";

// The new file of a pair, when another worker reads it
let arrive: (from: { parsed?: Parsed; error?: string }) => void;
const second = new Promise<{ parsed?: Parsed; error?: string }>((resolve) => (arrive = resolve)).then(({ parsed, error }) => {
  if (!parsed) throw new Error("The second reader failed. " + error);
  return parsed;
});

self.onmessage = async ({ data }) => {
  if (data.second) return arrive(data.second);
  const { base, head, settings, vendor, kernel, helped, file, unit } = data;
  try {
    let cad: ReturnType<Reader> | undefined;
    const load = () => {
      if (!cad) {
        importScripts(vendor + "occt-import-js.js");
        // The page has the kernel already, unless its download failed.
        cad = new Promise((resolve, reject) => {
          const instantiateWasm = (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) =>
            void WebAssembly.instantiate(kernel as WebAssembly.Module, imports).then(done, reject);
          self.occtimportjs({ locateFile: (file: string) => vendor + file, ...(kernel && { instantiateWasm }) }).then(resolve, reject);
        });
      }
      return cad!;
    };
    if (file) {
      const parsed = await model(file, unit, load);
      return self.postMessage({ parsed }, buffersOf(parsed));
    }
    const result = await compare(base, head, load, settings, (progress) => self.postMessage({ progress }), helped ? () => second : undefined);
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
