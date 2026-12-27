import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import occt from "occt-import-js";
import { model } from "../src/formats/model.ts";
import { alignedNativeBounds, nativeExtentDiagnostic, readNativeBounds } from "../src/formats/nativeBounds.ts";

const box = (ext, origin = 0) => ({ name: "box." + ext,
  bytes: new Uint8Array(readFileSync(new URL(`../../fixtures/cad-coordinate-precision/${origin}-base.${ext}`, import.meta.url))) });
const annotation = (bounds = [0,0,0,10,10,10]) =>
  ({ status:"measured", bounds, maxEntityTolerance: 1e-7, topologyOccurrences: 24 });
const position=[0,0,0,10,10,10], index=[0,1];
const identity={r:[[1,0,0],[0,1,0],[0,0,1]],t:[0,0,0]};
const measured=raw=>readNativeBounds(raw,1,position,index);

test("numeric annotations, finite and ordered bounds, and refusal statuses",()=>{
  assert.deepEqual(measured(annotation()),{status:"measured",scope:"imported-solid",frame:"placed-mm",
    bounds:[0,0,0,10,10,10],maxEntityToleranceMm:1e-7,topologyOccurrences:24});
  for(const status of ["unsupported","invalid","unbounded","budget","kernel_error"])
    assert.deepEqual(measured({status}),{status:"unavailable",reason:status});
  assert.deepEqual(measured(undefined),{status:"unavailable",reason:"absent"});
  for(const raw of [
    null, {status:"bogus"}, annotation([0,0,0,NaN,10,10]), annotation([9,0,0,8,10,10]),
    annotation(new Array(6)), {...annotation(),topologyOccurrences:20001}, {...annotation(),maxEntityTolerance:-1},
    {...annotation(),topologyOccurrences:1.5}
  ]) assert.deepEqual(measured(raw),{status:"unavailable",reason:"malformed"});
  assert.equal(measured(annotation([0,0,0,9,10,10])).reason,"contradictory_mesh");
  assert.equal(measured({...annotation([0,0,0,9,10,10]),maxEntityTolerance:100}).reason,"contradictory_mesh");
  assert.equal(readNativeBounds(annotation(),1,position,[1/3]).reason,"contradictory_mesh");
  assert.equal(readNativeBounds(annotation(),1,position,[]).reason,"incomplete_import");
});

test("bounds are shifted only in an independently accepted axis-preserving proper pose",()=>{
  const a=measured(annotation()), b=measured(annotation());
  assert.equal(nativeExtentDiagnostic(a,b,undefined),undefined);
  const moved=readNativeBounds(annotation([1,2,3,11,12,13]),1,[1,2,3,11,12,13],index);
  assert.equal(nativeExtentDiagnostic(a,moved,{...identity,t:[1,2,3]}),0);
  assert.equal(nativeExtentDiagnostic(a,b,{r:[[0,-1,0],[1,0,0],[0,0,1]],t:[10,0,0]}),0);
  const rotate45={r:[[Math.SQRT1_2,-Math.SQRT1_2,0],[Math.SQRT1_2,Math.SQRT1_2,0],[0,0,1]],t:[0,0,0]};
  assert.equal(nativeExtentDiagnostic(a,b,rotate45),undefined);
  assert.equal(alignedNativeBounds(a.bounds,{r:[[-1,0,0],[0,1,0],[0,0,1]],t:[0,0,0]}),undefined);
  assert.equal(alignedNativeBounds(a.bounds,{r:[[1,0,0],[1,0,0],[0,0,1]],t:[0,0,0]}),undefined);
  const extended=readNativeBounds(annotation([0,0,0,10.16,10,10]),1,[0,0,0,10.16,10,10],index);
  assert.ok(Math.abs(nativeExtentDiagnostic(a,extended,identity)-.16)<1e-10);
  assert.equal(nativeExtentDiagnostic(a,{status:"unavailable",reason:"budget"},identity),undefined);
});

let kernel;
const mocked = async (ext, inject, requested=true) => {
  kernel ??= await occt();
  const method = ext === "brep" ? "ReadBrepFile" : ext === "iges" ? "ReadIgesFile" : "ReadStepFile";
  const seen=[];
  const reader = async()=>({[method]:(bytes,opts)=>{
    seen.push(opts);
    const result=kernel[method](bytes,opts);
    inject(result);
    return result;
  }});
  if(requested) reader.sourceBounds=true;
  return {reader,seen};
};

for (const ext of ["step","iges","brep"]) {
  test(ext+" native evidence retains placed coordinates and BREP user units only",async()=>{
    const origin=1e6, raw=annotation([origin,0,0,origin+10,10,10]);
    const {reader,seen}=await mocked(ext,r=>r.meshes[0].native_bounds=raw);
    const parsed=await model(box(ext,origin),"in",reader);
    assert.equal(seen[0].sourceBounds,true);
    assert.equal(parsed.parts.length,1);
    const v=parsed.parts[0].nativeBounds, scale=ext==="brep"?25.4:1;
    assert.equal(v.status,"measured");
    assert.deepEqual(v.bounds,raw.bounds.map(x=>x*scale));
    assert.equal(v.maxEntityToleranceMm,raw.maxEntityTolerance*scale);
    const off=await mocked(ext,r=>r.meshes[0].native_bounds=raw,false);
    const old=await model(box(ext,origin),"in",off.reader);
    assert.ok(!("sourceBounds" in off.seen[0]));
    assert.ok(!("nativeBounds" in old.parts[0]));
    const {nativeBounds,...part}=parsed.parts[0];
    assert.deepEqual(part,old.parts[0],"default geometry and placement unchanged");
  });
}

test("requested stock importer has unavailable evidence; missing mesh scope cannot produce measurements",async()=>{
  const absent=await mocked("brep",()=>{});
  assert.equal((await model(box("brep"),"mm",absent.reader)).parts[0].nativeBounds.reason,"absent");
  const unreferenced=await mocked("brep",r=>{
    r.meshes[0].native_bounds=annotation();
    r.meshes.push({...r.meshes[0]});
  });
  assert.equal((await model(box("brep"),"mm",unreferenced.reader)).parts[0].nativeBounds.reason,"incomplete_import");
  const duplicate=await mocked("brep",r=>{
    r.meshes[0].native_bounds=annotation();
    r.root={name:"",meshes:[],children:[{name:"a",meshes:[0],children:[]},{name:"b",meshes:[0],children:[]}]};
  });
  const dup=await model(box("brep"),"mm",duplicate.reader);
  assert.equal(dup.parts.length,2);
  assert.ok(dup.parts.every(p=>p.nativeBounds.reason==="ambiguous_occurrence"));
});

test("joined face meshes cannot inherit an annotation from one of their constituents",async()=>{
  const {reader}=await mocked("brep",r=>{
    const face=(positions)=>({name:"face",attributes:{position:{array:positions}},
      index:{array:[0,1,2]},brep_faces:[{first:0,last:0}],native_bounds:annotation()});
    r.meshes=[face([0,0,0,1,0,0,0,1,0]),face([1,0,0,0,0,0,0,-1,0])];
    r.root={name:"",meshes:[0,1],children:[]};
  });
  const r=await model(box("brep"),"mm",reader);
  assert.equal(r.parts.length,1);
  assert.equal(r.parts[0].nativeBounds.reason,"joined_or_reconstructed");
});

test("experimental annotations do not change the current comparison verdict or scene", async()=>{
  const { compare }=await import("../src/formats/compare.ts");
  const base=box("brep"), head={name:"box.brep",bytes:new Uint8Array(readFileSync(new URL("../../fixtures/cad-coordinate-precision/0-head.brep",import.meta.url)))};
  const make=async requested=>{
    kernel ??= await occt();
    const reader=async()=>({ReadBrepFile:(bytes,opts)=>{
      const r=kernel.ReadBrepFile(bytes,opts);
      // This fixture's analytic dimensions come from its checked-in generator.
      r.meshes[0].native_bounds=annotation([0,0,0,Buffer.compare(Buffer.from(bytes),Buffer.from(head.bytes))===0?10.02:10,10,10]);
      return r;
    }});
    if(requested) reader.sourceBounds=true;
    return reader;
  };
  const settings={base:"mm",head:"mm",tolerance:.001};
  const off=await compare(base,head,await make(false),settings);
  const on=await compare(base,head,await make(true),settings);
  assert.deepEqual(on.report,off.report);
  const { outlined }=await import("../src/formats/cuts.ts");
  outlined(on.scene);
  outlined(off.scene);
  assert.deepEqual(on.scene,off.scene);
});
