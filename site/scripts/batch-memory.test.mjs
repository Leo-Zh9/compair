import assert from "node:assert/strict";
import test from "node:test";
import { adaptivePrecision, budget, counted, deviceBudget, MB, reserveCadBudget } from "../src/formats/budget.ts";
import { assertBatchMemory, batchResidentBytes } from "../src/components/studio/batchMemory.ts";

const desktop = { memory: 8, touch: false, touches: 0, apple: false };
const tight = { ...desktop, memory: 0.5 };
const sample = (meshes) => ({ meshes, base: [], head: [], pairs: [] });
const mesh = (buffer = new ArrayBuffer(120)) => ({ positions: new Float32Array(buffer, 0, 9), index: new Uint16Array(buffer, 36, 3) });
const step = (faces) => counted({ name: "model.step", bytes: new TextEncoder().encode(Array.from({ length: faces }, (_, i) => `#${i + 1}=ADVANCED_FACE();\n`).join("")) });

test("counts full unique packed backing buffers while renderer remains per scene", () => {
  const buffer = new ArrayBuffer(120), a = sample([mesh(buffer), mesh(buffer)]), b = sample([mesh(buffer)]);
  assert.equal(batchResidentBytes([], [a, b, a]), 120);
  const perMesh = 36 + 144 + 72 + 6;
  assert.equal(batchResidentBytes([a], [b]), 120 + 2 * perMesh);
  assert.equal(batchResidentBytes([a], [b], true), 120 + 3 * perMesh);
  const marked = sample([{ ...mesh(buffer), changedFaces: new Uint8Array([1]), changedCuts: new Float32Array(16) }]);
  assert.equal(batchResidentBytes([marked], []), 120 + 1 + 64 + 36 + 217 * 3 + 144);
});

test("the existing device limit and ordinary pair precision remain unchanged", () => {
  assert.deepEqual(deviceBudget(desktop), {small:false,page:300,forKernel:1,forMb:6,limit:3500});
  assert.equal(deviceBudget(tight).limit, 450);
  assert.deepEqual(deviceBudget({ memory: undefined, touch: true, touches: 5, apple: true }), {small:true,page:360,forKernel:4,forMb:14,limit:800});
  const small = step(30), plan = budget(small, small, desktop);
  assert.equal(reserveCadBudget(small, small, desktop, plan, 0), plan);
  assert.equal(reserveCadBudget(small, small, desktop, plan, 8 * MB), plan);
  const serial = reserveCadBudget(small, small, desktop, plan, 3000 * MB);
  assert.equal(plan.both, true);
  assert.equal(serial.kernel, plan.kernel);
  assert.equal(serial.both, false);
  assert.equal(adaptivePrecision(small, small, plan, {mode:"auto"}).tier, "ultra");
  assert.equal(reserveCadBudget(small, small, desktop, undefined, 500 * MB), undefined);
  const larger = step(1400), lowPlan = budget(larger, larger, tight);
  assert.equal(lowPlan.refuse, undefined);
  assert.match(reserveCadBudget(larger, larger, tight, lowPlan, 43 * MB).refuse, /batch and the current review/);
  const capped = reserveCadBudget(larger, larger, tight, lowPlan, 10 * MB);
  assert.ok(capped.kernel < lowPlan.kernel && capped.kernel >= larger.low);
  assert.equal(capped.both, false);
  assert.match(capped.stopped("old"), /fewer revisions/);
  // Already-refused and kernel-free pairs retain the original result/message.
  const huge = step(3000), refusal = budget(huge, huge, tight);
  assert.equal(reserveCadBudget(huge, huge, tight, refusal, 43 * MB), refusal);
});

test("postflight includes both current and prospective render arrays under the same device limit", () => {
  const a = sample([mesh()]);
  assert.doesNotThrow(() => assertBatchMemory(tight, [a], [a]));
  // A shared buffer view still retains the full backing allocation. A sparse
  // mock object avoids allocating large real buffers just to exercise refusal.
  const sparse = sample([{ positions: { byteLength: 36, buffer: { byteLength: 160 * MB } }, index: new Uint16Array(3) }]);
  assert.throws(() => assertBatchMemory(tight, [a], [sparse]), /batch and the current review/);
});
