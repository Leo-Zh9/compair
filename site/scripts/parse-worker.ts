import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import type { Reader } from "../src/formats/model.ts";
self.onmessage = async ({ data: { base, head, settings, vendor, kernel } }) => {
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
    const result = await compare(base, head, load, settings, (progress) => self.postMessage({ progress }));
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
