// Test-only worker: no production wiring. Measure exactly the importer the
// browser loaded, with the same opt-in and no extra rendering dependencies.
importScripts("/vendor/occt-import-js.js");
const kernel = self.occtimportjs({ locateFile: file => "/vendor/" + file });
const options = { linearUnit: "millimeter", linearDeflectionType: "absolute_value",
  linearDeflection: 0.1, angularDeflection: 0.5 };
const heap = api => api.HEAP8?.byteLength ?? null;
self.onmessage = async ({ data }) => {
  try {
    const api = await kernel;
    const method = data.name.endsWith(".step") ? "ReadStepFile" :
      data.name.endsWith(".iges") ? "ReadIgesFile" : "ReadBrepFile";
    const read = extra => api[method](data.bytes, { ...options, ...extra });
    self.postMessage({ started: true });
    if (data.repeat) {
      // This deliberately keeps the synchronous worker busy. The parent
      // must be able to terminate it without waiting for a kernel call.
      for (let i = 0; i < data.repeat; i++) read({ sourceBounds: true });
      return self.postMessage({ completedLoop: true });
    }
    const initialHeap = heap(api), t0 = performance.now();
    const plain = read({}), plainMs = performance.now() - t0, plainHeap = heap(api);
    const t1 = performance.now(), probed = read({ sourceBounds: true });
    const probeMs = performance.now() - t1, probeHeap = heap(api);
    if (!plain.success || !probed.success) throw Error("Import failed");
    const displayUnchanged = JSON.stringify(plain.root) === JSON.stringify(probed.root) &&
      JSON.stringify(plain.meshes) === JSON.stringify(probed.meshes.map(({ native_bounds, ...m }) => m));
    self.postMessage({ report: { name: data.name, plainMs, probeMs, initialHeap, plainHeap, probeHeap,
      displayUnchanged, defaultOptInOnly: plain.meshes.every(m => !("native_bounds" in m)),
      evidence: probed.meshes.map(m => m.native_bounds ?? null) } });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
