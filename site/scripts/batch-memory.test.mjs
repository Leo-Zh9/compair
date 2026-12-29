import assert from "node:assert/strict";
import test from "node:test";
import { adaptivePrecision, assertCadBatchInputMemory, budget, counted, deviceBudget, MB, reserveCadBudget } from "../src/formats/budget.ts";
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


test("known impossible CAD batch input sizes are refused before reading, without guessing STEP faces", () => {
  const file = (type, mb) => ({ name: "file." + type, size: mb * MB });
  const countMin = (type, mb) => ({ type, mb, kernel: 30, low: 30, faces: 0, curvedFaces: 0 });
  const old = countMin("step", 12), now = countMin("step", 12);
  assert.match(budget(old, now, tight).refuse, /450 MB/);
  assert.throws(() => assertCadBatchInputMemory(file("step",12),file("step",12),tight,0), /estimated 450 MB/);
  assert.doesNotThrow(() => assertCadBatchInputMemory(file("step",12),file("step",12),desktop,0));
  // Exactly at the existing minimum is not refused before inspecting faces.
  assert.equal(budget(countMin("step",10),countMin("step",10),tight).refuse, undefined);
  assert.doesNotThrow(() => assertCadBatchInputMemory(file("step",10),file("stp",10),tight,0));
  assert.throws(() => assertCadBatchInputMemory(file("step",10),file("stp",10),tight,1), /estimated 450 MB/);
  assert.throws(() => assertCadBatchInputMemory(file("iges",10),file("brep",10),tight,0), /estimated 450 MB/);
  assert.doesNotThrow(() => assertCadBatchInputMemory(file("obj",100),file("stl",190),tight,160 * MB));
  assert.throws(() => assertCadBatchInputMemory(file("step",2),file("obj",30),tight,0), /estimated 450 MB/);
  for (const size of [NaN, Infinity, -1, undefined, 0.5]) {
    assert.doesNotThrow(() => assertCadBatchInputMemory({ name:"file.step",size },file("step",100),tight,0));
    assert.doesNotThrow(() => assertCadBatchInputMemory(file("step",100),{ name:"file.step",size },tight,0));
  }
  for (const resident of [-1, NaN, Infinity, undefined])
    assert.doesNotThrow(() => assertCadBatchInputMemory(file("step",100),file("step",100),tight,resident));
  assert.doesNotThrow(() => assertCadBatchInputMemory(file("step",100),file("step",100),{...tight,memory:NaN},0));
});

test("pre-read refusal implies the existing CAD budget or resident reservation also refuses", () => {
  const files = [];
  for (const type of ["step","iges","brep","obj"]) for (const mb of [0,0.5,1,8,10,12,20,100]) {
    const input = { name:"file."+type,size:mb*MB };
    const count = type === "step" ? {type,mb,kernel:30,low:30,faces:0,curvedFaces:0}
      : type === "obj" ? {type,mb,kernel:0,low:0}
      : {type,mb,kernel:30+(type === "iges"?30:120)*mb,low:30+4*mb};
    files.push({input,count});
  }
  let rejected = 0, allowed = 0;
  for (const a of files) for (const b of files) for (const device of [desktop,tight,{memory:undefined,touch:true,touches:5,apple:true}]) {
    for (const resident of [0,1,12*MB,100*MB]) {
      let refusal = false;
      try { assertCadBatchInputMemory(a.input,b.input,device,resident); }
      catch(e) { refusal = true; assert.match(e.message,/estimated .* memory budget/); }
      const ordinary = budget(a.count,b.count,device);
      const reserved = reserveCadBudget(a.count,b.count,device,ordinary,resident);
      if (refusal) {
        rejected++;
        assert.notEqual(reserved?.refuse, undefined, JSON.stringify({a,b,device,resident}));
      } else allowed++;
    }
  }
  assert.ok(rejected > 0 && allowed > 0);
});


test("the installed-only reservation is a lower bound throughout staging, including shared payloads", () => {
  const backing = new ArrayBuffer(120);
  const original = sample([mesh(backing)]);
  const shared = sample([mesh(backing)]);
  const independent = sample([mesh(new ArrayBuffer(240))]);
  const installed = [original];
  const reservations = [[], [shared], [shared, independent]].map(staged =>
    batchResidentBytes(installed, staged));
  assert.equal(reservations[0], reservations[1]);
  assert.equal(reservations[2] - reservations[0], 240);
  assert.ok(reservations.every(n => n >= reservations[0]));
});
