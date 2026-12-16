// Reads one STEP file with occt-import-js (Open CASCADE compiled to WebAssembly)
// and returns its solids as typed arrays. Runs in a classic Web Worker so the
// unmodified library can be loaded as a separate file.
self.onmessage = async (e) => {
  const { buffer, params, vendor } = e.data;
  try {
    importScripts(vendor + "occt-import-js.js");
    const occt = await self.occtimportjs({ locateFile: (f) => vendor + f });
    const r = occt.ReadStepFile(new Uint8Array(buffer), params);
    if (!r || !r.success) {
      self.postMessage({ ok: false, error: "not a STEP file this reader understands" });
      return;
    }
    const transfer = [];
    const meshes = r.meshes.map((m) => {
      const positions = Float32Array.from(m.attributes.position.array);
      const index = Uint32Array.from(m.index.array);
      transfer.push(positions.buffer, index.buffer);
      return { name: m.name || "", positions, index };
    });
    const strip = (n) => ({ name: n.name || "", meshes: n.meshes, children: n.children.map(strip) });
    self.postMessage({ ok: true, root: strip(r.root), meshes }, transfer);
  } catch (err) {
    self.postMessage({ ok: false, error: String((err && err.message) || err) });
  }
};
